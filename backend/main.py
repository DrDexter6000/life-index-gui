"""Life Index GUI Backend -- FastAPI application entry point."""

import json
import logging
import os
import re
from secrets import compare_digest
import tempfile

from fastapi import FastAPI, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from backend.adapter.cli_adapter import CLIAdapter, CLIError
from backend import config
from backend.core.security import (
    is_ai_route_path,
    is_local_only_control_path,
    is_loopback_host,
    is_loopback_origin,
    is_remote_ai_disabled,
    is_remote_listener_mode,
)
from backend.features.ask.router import router as ask_feature_router
from backend.features.brief.router import router as brief_feature_router
from backend.features.capture.router import router as capture_feature_router
from backend.features.media.router import router as media_feature_router
from backend.features.public_link.router import router as public_link_feature_router
from backend.features.reader.router import router as reader_feature_router
from backend.features.search.router import router as search_feature_router
from backend.features.system.router import router as system_feature_router
from backend.models.response import APIResponse
from backend.version_info import get_gui_version
from backend.public_link_auth import (
    auth_env_complete,
    auth_env_enabled,
    cookie_header_value,
    exchange_code,
    get_cookie_name,
    get_session_token,
)
from backend.routers import (
    aggregate,
    dashboard,
    geocode,
    health,
    host_agent,
    index_diag,
    index_tree,
    journals,
    maintenance,
    public_link,
    search,
)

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
    - Every ``/api/*`` request requires the session cookie matching
      ``LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN``.
    - Local-only control & configuration routes (``/api/public-link/*``,
      ``/api/v1/remote/*``, ``/api/system/config*``) are blocked with 403.
    - When ``LIFE_INDEX_REMOTE_AI_DISABLED=1`` (e.g. Cloudflare Quick Tunnel,
      which does not support SSE), AI+ routes are blocked with 403.
    """
    path: str = request.url.path or ""

    if not path.startswith("/api/"):
        return await call_next(request)

    if is_remote_listener_mode():
        # Block local-only control and config-mutation endpoints in remote auth mode
        if is_local_only_control_path(path):
            payload = APIResponse.error_response(
                "PUBLIC_LINK_AUTH_BLOCKED",
                "Local control and configuration endpoints are unavailable on remote listeners.",
            )
            return JSONResponse(status_code=403, content=payload.model_dump())

        if is_remote_ai_disabled() and is_ai_route_path(path):
            payload = APIResponse.error_response(
                "REMOTE_CHANNEL_AI_DISABLED",
                "AI+ streaming is unavailable on this remote transport channel.",
            )
            return JSONResponse(status_code=403, content=payload.model_dump())

        expected_token = get_session_token()
        cookie_name = get_cookie_name()
        cookie_header = request.headers.get("cookie", "")
        cookie_value: str | None = None
        for part in cookie_header.split(";"):
            candidate = part.strip()
            if candidate.startswith(f"{cookie_name}="):
                cookie_value = candidate[len(cookie_name) + 1:]
                break

        if (
            not auth_env_complete()
            or not expected_token
            or cookie_value is None
            or not compare_digest(cookie_value, expected_token)
        ):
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

    if not exchange_code(code):
        payload = APIResponse.error_response(
            "PUBLIC_LINK_CODE_INVALID",
            "Code is missing, wrong, expired, or already used.",
        )
        return JSONResponse(status_code=401, content=payload.model_dump())

    token = get_session_token()
    cookie_name = get_cookie_name()
    set_cookie = cookie_header_value(cookie_name, token)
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

app.include_router(health.router, prefix="/api")
app.include_router(geocode.router, prefix="/api")
app.include_router(index_diag.router, prefix="/api")
app.include_router(aggregate.router, prefix="/api")
app.include_router(dashboard.router, prefix="/api")
app.include_router(journals.router, prefix="/api")
app.include_router(search.router, prefix="/api")
app.include_router(index_tree.router, prefix="/api")
app.include_router(host_agent.router, prefix="/api")
app.include_router(maintenance.router, prefix="/api")
app.include_router(public_link.router, prefix="/api")

# GUI 1.0 CLI v2.1.0 feature routers (stateless BFF)
app.include_router(system_feature_router, prefix="/api")
app.include_router(capture_feature_router, prefix="/api")
app.include_router(reader_feature_router, prefix="/api")
app.include_router(media_feature_router, prefix="/api")
app.include_router(search_feature_router, prefix="/api")
app.include_router(brief_feature_router, prefix="/api")
app.include_router(ask_feature_router, prefix="/api")
app.include_router(public_link_feature_router, prefix="/api")


@app.api_route("/api/attachments/{file_path:path}", methods=["GET", "HEAD"])
async def download_attachment(
    request: Request,
    file_path: str,
    variant: str | None = None,
    max_px: int | None = Query(None, ge=32, le=4096),
) -> Response:
    """Serve attachment bytes through the CLI attachment media contract."""
    if variant not in (None, "", "thumbnail", "preview", "original"):
        api_payload = APIResponse.error_response(
            "ATTACHMENT_VARIANT_INVALID",
            "Unsupported attachment variant.",
        )
        return JSONResponse(status_code=400, content=api_payload.model_dump())

    adapter = CLIAdapter()
    media_variant = variant or "original"
    try:
        media_response = await _try_cli_attachment_media_contract(
            adapter=adapter,
            file_path=file_path,
            variant=media_variant,
            max_px=max_px,
            range_header=request.headers.get("range"),
        )
    except CLIError as exc:
        return _attachment_cli_error_response(exc)
    return media_response


async def _try_cli_attachment_media_contract(
    adapter: CLIAdapter,
    file_path: str,
    variant: str,
    max_px: int | None,
    range_header: str | None,
) -> Response:

    metadata_fd, metadata_path = tempfile.mkstemp(
        prefix="life-index-attachment-media-",
        suffix=".json",
    )
    os.close(metadata_fd)
    args = [
        "attachment",
        "media",
        file_path,
        "--variant",
        variant,
        "--output",
        "-",
        "--metadata-output",
        metadata_path,
    ]
    if variant in ("thumbnail", "preview"):
        effective_max_px = max_px or (1400 if variant == "preview" else 160)
        args.extend(["--max-px", str(effective_max_px)])
    if variant == "original" and range_header:
        args.extend(["--range", range_header])

    try:
        content = await adapter.run_bytes(args)

        metadata = _read_attachment_media_metadata(metadata_path)
        error_payload = _attachment_media_error_payload(metadata)
        if error_payload is not None:
            return _attachment_contract_error_response(error_payload)
        if _attachment_media_success_payload(metadata, content) is None:
            return _attachment_invalid_payload_response(
                "Attachment media CLI did not write a valid m17.attachment-media.v1 success envelope."
            )

        return _attachment_media_response(content, metadata, variant)
    finally:
        try:
            os.unlink(metadata_path)
        except FileNotFoundError:
            pass


def _read_attachment_media_metadata(metadata_path: str) -> dict | None:
    metadata_fd = -1
    try:
        metadata_fd = os.open(metadata_path, os.O_RDONLY)
        raw_metadata = os.read(metadata_fd, 1024 * 1024)
        payload = json.loads(raw_metadata.decode("utf-8"))
        return payload if isinstance(payload, dict) else None
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    finally:
        if metadata_fd >= 0:
            os.close(metadata_fd)


def _attachment_media_response(
    content: bytes,
    metadata: dict,
    variant: str,
) -> Response:
    headers = _attachment_media_headers(metadata)
    media_type = headers.pop("Content-Type", None) or _attachment_media_content_type(
        metadata
    )
    headers["X-Life-Index-Attachment-Variant"] = variant
    return Response(
        content=content,
        status_code=_attachment_media_status_code(metadata),
        media_type=media_type,
        headers=headers,
    )


def _attachment_media_headers(metadata: dict) -> dict[str, str]:
    raw_headers = _attachment_media_raw_headers(metadata)
    allowed_headers = {
        "accept-ranges": "Accept-Ranges",
        "cache-control": "Cache-Control",
        "content-disposition": "Content-Disposition",
        "content-length": "Content-Length",
        "content-range": "Content-Range",
        "content-type": "Content-Type",
        "etag": "ETag",
        "last-modified": "Last-Modified",
    }
    headers: dict[str, str] = {}
    for key, value in raw_headers.items():
        canonical_key = allowed_headers.get(str(key).lower())
        if canonical_key is None or value is None:
            continue
        header_value = str(value)
        if "\r" in header_value or "\n" in header_value:
            continue
        headers[canonical_key] = header_value
    return headers


def _attachment_media_raw_headers(metadata: dict) -> dict:
    headers = metadata.get("headers")
    if isinstance(headers, dict):
        return headers
    data = metadata.get("data")
    if isinstance(data, dict) and isinstance(data.get("headers"), dict):
        return data["headers"]
    return {}


def _attachment_media_content_type(metadata: dict) -> str:
    for holder in (metadata.get("data"), metadata):
        if isinstance(holder, dict) and isinstance(holder.get("content_type"), str):
            return holder["content_type"]
    return "application/octet-stream"


def _attachment_media_status_code(metadata: dict) -> int:
    data = metadata.get("data")
    candidates = [metadata.get("stream")]
    if isinstance(data, dict):
        candidates.append(data.get("stream"))
    candidates.append(metadata)
    for holder in candidates:
        if not isinstance(holder, dict):
            continue
        raw_status = holder.get("status_code")
        try:
            status_code = int(raw_status)
        except (TypeError, ValueError):
            continue
        if 100 <= status_code <= 599:
            return status_code
    return 200


def _attachment_cli_error_response(exc: CLIError) -> JSONResponse:
    for channel in (exc.stderr, exc.stdout):
        payload = _parse_attachment_media_error(channel)
        if payload is not None:
            return _attachment_contract_error_response(payload)
        payload = _parse_gui_error(channel)
        if payload is not None:
            return _attachment_contract_error_response(payload)

    api_payload = APIResponse.error_response(
        "ATTACHMENT_MEDIA_CLI_ERROR",
        "Attachment media CLI failed without a valid structured error envelope.",
    )
    return JSONResponse(status_code=502, content=api_payload.model_dump())


def _parse_attachment_media_error(channel: str) -> dict | None:
    try:
        payload = json.loads(channel) if channel else None
    except (TypeError, json.JSONDecodeError):
        return None
    return _attachment_media_error_payload(payload)


def _parse_gui_error(channel: str) -> dict | None:
    try:
        payload = json.loads(channel) if channel else None
    except (TypeError, json.JSONDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    if payload.get("ok") is not False:
        return None
    error = payload.get("error")
    if not isinstance(error, dict):
        return None
    if not isinstance(error.get("code"), str) or not error["code"].strip():
        return None
    if not isinstance(error.get("message"), str) or not error["message"].strip():
        return None
    return payload


def _attachment_media_error_payload(payload: object) -> dict | None:
    if not isinstance(payload, dict):
        return None
    if payload.get("schema_version") != "m17.attachment-media.v1":
        return None
    if payload.get("success") is not False or payload.get("data") is not None:
        return None
    error = payload.get("error")
    if not isinstance(error, dict):
        return None
    if not isinstance(error.get("code"), str) or not error["code"].strip():
        return None
    if not isinstance(error.get("message"), str) or not error["message"].strip():
        return None
    return payload


def _attachment_media_success_payload(payload: object, content: bytes) -> dict | None:
    if not isinstance(payload, dict):
        return None
    if payload.get("schema_version") != "m17.attachment-media.v1":
        return None
    if payload.get("success") is not True or "error" not in payload or payload.get("error") is not None:
        return None
    data = payload.get("data")
    if not isinstance(data, dict):
        return None
    headers = data.get("headers")
    if not isinstance(headers, dict):
        return None
    stream = data.get("stream")
    if not isinstance(stream, dict):
        return None
    status_code = stream.get("status_code")
    if (
        isinstance(status_code, bool)
        or not isinstance(status_code, int)
        or status_code not in (200, 206)
    ):
        return None
    content_type = data.get("content_type")
    if (
        not isinstance(content_type, str)
        or not content_type.strip()
        or "\r" in content_type
        or "\n" in content_type
    ):
        return None
    size = data.get("size")
    if isinstance(size, bool) or not isinstance(size, int) or size < 0 or size != len(content):
        return None
    for key, value in headers.items():
        if "\r" in str(key) or "\n" in str(key):
            return None
        if isinstance(value, str) and ("\r" in value or "\n" in value):
            return None

    content_length_values = _attachment_media_header_values(headers, "content-length")
    if len(content_length_values) != 1:
        return None
    content_length = content_length_values[0]
    if not isinstance(content_length, str) or not re.fullmatch(
        r"[0-9]+", content_length
    ):
        return None
    try:
        content_length_value = int(content_length)
    except ValueError:
        return None
    if content_length_value != len(content):
        return None

    content_range_values = _attachment_media_header_values(headers, "content-range")
    if status_code == 200:
        if content_range_values:
            return None
    else:
        accept_ranges_values = _attachment_media_header_values(headers, "accept-ranges")
        if len(accept_ranges_values) != 1:
            return None
        accept_ranges = accept_ranges_values[0]
        if (
            not isinstance(accept_ranges, str)
            or accept_ranges.strip().lower() != "bytes"
        ):
            return None
        if len(content_range_values) != 1:
            return None
        content_range = content_range_values[0]
        if not isinstance(content_range, str):
            return None
        range_match = re.fullmatch(
            r"bytes ([0-9]+)-([0-9]+)/([0-9]+)", content_range
        )
        if range_match is None:
            return None
        try:
            range_start, range_end, range_total = (
                int(part) for part in range_match.groups()
            )
        except ValueError:
            return None
        if range_start > range_end or range_end >= range_total:
            return None
        if range_end - range_start + 1 != len(content):
            return None
    return payload


def _attachment_media_header_values(headers: dict, name: str) -> list[object]:
    """Return case-insensitive values for one sidecar response header."""
    return [
        value
        for key, value in headers.items()
        if isinstance(key, str) and key.lower() == name
    ]


def _attachment_contract_error_response(payload: object) -> JSONResponse:
    error = payload.get("error") if isinstance(payload, dict) else None
    error_data = error if isinstance(error, dict) else {}
    code = str(error_data.get("code") or "INVALID_CLI_ATTACHMENT_PAYLOAD")
    message = str(error_data.get("message") or "Attachment CLI returned an invalid payload.")
    api_payload = APIResponse.error_response(code, message)
    return JSONResponse(
        status_code=_attachment_http_status(code),
        content=api_payload.model_dump(),
    )


def _attachment_invalid_payload_response(message: str) -> JSONResponse:
    api_payload = APIResponse.error_response("INVALID_CLI_ATTACHMENT_PAYLOAD", message)
    return JSONResponse(status_code=502, content=api_payload.model_dump())


def _attachment_http_status(code: str) -> int:
    return {
        "ATTACHMENT_PATH_INVALID": 400,
        "ATTACHMENT_NOT_FILE": 400,
        "ATTACHMENT_NOT_FOUND": 404,
    }.get(code, 502)


@app.get("/api")
async def api_root() -> dict:
    return {"name": "Life Index GUI Backend", "version": get_gui_version()}
