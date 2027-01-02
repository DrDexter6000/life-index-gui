"""Life Index GUI Backend -- FastAPI application entry point."""

import logging

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from backend import config
from backend.core.security import (
    RoutePosture,
    is_loopback_host,
    is_loopback_origin,
    is_remote_ai_disabled,
    is_remote_listener_mode,
    resolve_route_posture,
    route_posture,
)
from backend.features.ask.host_agent import router as host_agent_router
from backend.features.ask.router import router as ask_feature_router
from backend.features.brief.router import router as brief_feature_router
from backend.features.capture.router import router as capture_feature_router
from backend.features.dashboard.router import router as dashboard_router
from backend.features.geocode.router import router as geocode_router
from backend.features.media.router import router as media_feature_router
from backend.features.maintenance.index_diag import router as index_diag_router
from backend.features.maintenance.index_tree import router as index_tree_router
from backend.features.maintenance.router import router as maintenance_router
from backend.features.reader.router import router as reader_feature_router
from backend.features.remote.auth import (
    auth_env_complete,
    auth_env_enabled,
    cookie_header_value,
    exchange_code,
    get_cookie_name,
    verify_session_cookie,
)
from backend.features.remote.router import router as remote_feature_router
from backend.features.search.router import router as search_feature_router
from backend.features.system.router import router as system_feature_router
from backend.models.response import APIResponse
from backend.version_info import get_gui_version

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)-8s %(name)s  %(message)s",
)

logger = logging.getLogger(__name__)

app = FastAPI(
    title="Life Index GUI Backend",
    version=get_gui_version(),
    description="Thin L4 BFF between Life Index GUI 1.0 and life-index CLI v2.1.0+",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=config.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Security & channel-isolation middleware
# ---------------------------------------------------------------------------

_MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


@app.middleware("http")
async def public_link_auth_middleware(request: Request, call_next):  # noqa: ANN001
    """Enforce desktop loopback host/origin guards and fail-closed remote auth.

    Desktop mode (auth env off):
    - Rejects non-loopback ``Host`` headers on ``/api/*`` (blocks DNS rebinding).
    - Rejects cross-origin ``Origin`` headers on mutating ``/api/*`` requests.

    Remote listener mode (auth env on):
    - Every ``/api/*`` route is classified by its declarative
      :class:`RoutePosture` metadata (resolved from the matched route, with
      wrong-method probes failing closed).
    - ``LOCAL_ONLY_CONTROL`` routes and unclassified routes are blocked with
      403 ``PUBLIC_LINK_AUTH_BLOCKED``.
    - When ``LIFE_INDEX_REMOTE_AI_DISABLED=1`` (e.g. Cloudflare Quick Tunnel,
      which does not support SSE), ``AI_REMOTE`` routes are blocked with 403
      ``REMOTE_CHANNEL_AI_DISABLED``.
    - Every remaining ``/api/*`` request requires a valid session cookie
      (verified against the shared ``RemoteSessionStore`` or, for standalone
      Quick Tunnel listeners, the env-seeded ``LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN``).
    """
    path: str = request.url.path or ""

    # The exact ``/api`` root is a mounted route with its own REMOTE_DATA
    # posture: gate it like every other ``/api/*`` path instead of letting
    # only the ``/api/`` prefix through.
    if path != "/api" and not path.startswith("/api/"):
        return await call_next(request)

    if is_remote_listener_mode():
        matched, posture = resolve_route_posture(app.routes, request.scope)
        if matched:
            # Fail closed: unclassified routes and local-only control surfaces
            # are never reachable on a remote listener.
            if posture is None or posture is RoutePosture.LOCAL_ONLY_CONTROL:
                payload = APIResponse.error_response(
                    "PUBLIC_LINK_AUTH_BLOCKED",
                    "Local control and configuration endpoints are unavailable on remote listeners.",
                )
                return JSONResponse(status_code=403, content=payload.model_dump())

            if posture is RoutePosture.AI_REMOTE and is_remote_ai_disabled():
                payload = APIResponse.error_response(
                    "REMOTE_CHANNEL_AI_DISABLED",
                    "AI+ streaming is unavailable on this remote transport channel.",
                )
                return JSONResponse(status_code=403, content=payload.model_dump())

        cookie_name = get_cookie_name()
        cookie_header = request.headers.get("cookie", "")
        cookie_value: str | None = None
        for part in cookie_header.split(";"):
            candidate = part.strip()
            if candidate.startswith(f"{cookie_name}="):
                cookie_value = candidate[len(cookie_name) + 1:]
                break

        if not auth_env_complete() or not verify_session_cookie(cookie_value):
            payload = APIResponse.error_response(
                "PUBLIC_LINK_AUTH_REQUIRED",
                "Valid session cookie required.",
            )
            return JSONResponse(status_code=401, content=payload.model_dump())
    else:
        host_header = request.headers.get("host", "")
        if host_header and not is_loopback_host(host_header):
            payload = APIResponse.error_response(
                "HOST_NOT_ALLOWED",
                "Non-loopback Host header rejected on local desktop backend.",
            )
            return JSONResponse(status_code=403, content=payload.model_dump())

        if request.method.upper() in _MUTATING_METHODS:
            origin = request.headers.get("origin")
            if origin and not is_loopback_origin(origin, config.CORS_ORIGINS):
                payload = APIResponse.error_response(
                    "ORIGIN_NOT_ALLOWED",
                    "Cross-origin write request rejected on local desktop backend.",
                )
                return JSONResponse(status_code=403, content=payload.model_dump())

    return await call_next(request)


# ---------------------------------------------------------------------------
# /auth/exchange — one-time code → session cookie
# ---------------------------------------------------------------------------

@app.post("/auth/exchange")
async def auth_exchange(request: Request):  # noqa: ANN001
    """Exchange a one-time code for a session cookie.

    Returns 200 with {redirectTo: "/"} and sets the HttpOnly/Secure/SameSite=Lax
    cookie on success.  Returns 401 for missing/wrong/expired/used codes.
    """
    if not auth_env_enabled():
        payload = APIResponse.error_response(
            "PUBLIC_LINK_AUTH_NOT_CONFIGURED",
            "Public-link auth is not configured on this backend.",
        )
        return JSONResponse(status_code=404, content=payload.model_dump())

    try:
        body = await request.json()
    except Exception:
        payload = APIResponse.error_response(
            "INVALID_REQUEST_BODY",
            "Request body must be valid JSON.",
        )
        return JSONResponse(status_code=400, content=payload.model_dump())

    code = body.get("code") if isinstance(body, dict) else None
    if not isinstance(code, str) or not code:
        payload = APIResponse.error_response(
            "PUBLIC_LINK_CODE_REQUIRED",
            "A non-empty 'code' field is required.",
        )
        return JSONResponse(status_code=401, content=payload.model_dump())

    session_token = exchange_code(code)
    if not session_token:
        payload = APIResponse.error_response(
            "PUBLIC_LINK_CODE_INVALID",
            "Code is missing, wrong, expired, or already used.",
        )
        return JSONResponse(status_code=401, content=payload.model_dump())

    cookie_name = get_cookie_name()
    set_cookie = cookie_header_value(cookie_name, session_token)
    response = JSONResponse(
        status_code=200,
        content=APIResponse.success({"redirectTo": "/"}).model_dump(),
    )
    response.headers["Set-Cookie"] = set_cookie
    return response


async def unhandled_exception_handler(
    request: Request, exc: Exception
) -> JSONResponse:
    """Convert any unhandled exception into the standard error envelope.

    Without this, an unexpected error (e.g. a platform-specific subprocess
    failure) surfaces as a bare HTTP 500 with no error code, which the GUI
    then mislabels as a network failure — hiding the real cause and forcing
    a dig through backend logs. We log the full traceback so the cause is
    never lost again, and return the standard envelope so the frontend can
    show an honest, mapped message.
    """
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    payload = APIResponse.error_response(
        "INTERNAL_ERROR", "服务器内部错误，请稍后重试"
    )
    return JSONResponse(status_code=500, content=payload.model_dump())


app.add_exception_handler(Exception, unhandled_exception_handler)

app.include_router(system_feature_router, prefix="/api")  # /health, /version, /health/data-audit, /v1/system/handshake, /system/config
app.include_router(geocode_router, prefix="/api")
app.include_router(index_diag_router, prefix="/api")
app.include_router(dashboard_router, prefix="/api")
app.include_router(index_tree_router, prefix="/api")
app.include_router(host_agent_router, prefix="/api")
app.include_router(maintenance_router, prefix="/api")

# GUI 1.0 CLI v2.1.0 feature routers (stateless BFF)
app.include_router(capture_feature_router, prefix="/api")
app.include_router(reader_feature_router, prefix="/api")
app.include_router(media_feature_router, prefix="/api")
app.include_router(search_feature_router, prefix="/api")
app.include_router(brief_feature_router, prefix="/api")
app.include_router(ask_feature_router, prefix="/api")
app.include_router(remote_feature_router, prefix="/api")


@app.get("/api")
@route_posture(RoutePosture.REMOTE_DATA)
async def api_root() -> dict:
    return {"name": "Life Index GUI Backend", "version": get_gui_version()}
