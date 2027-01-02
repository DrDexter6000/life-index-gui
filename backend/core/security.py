"""Channel-isolated security guards for the GUI 1.0 backend (pure functions).

Consolidates the loopback/origin/env guards currently inlined in
``backend/main.py`` and the remote-listener mode detection so routers,
middleware and ``backend.features.remote.auth`` share one implementation
(``core`` never imports ``features``):

- **Desktop mode** (auth env off): requests must come from loopback Hosts
  and loopback Origins on mutating methods — blocks DNS rebinding and
  drive-by cross-origin writes.
- **Remote listener mode** (auth env on): every ``/api/*`` route carries a
  declarative :class:`RoutePosture` stamped on its endpoint/router.  Remote
  listeners refuse ``LOCAL_ONLY_CONTROL`` routes and unclassified routes
  (fail-closed 403), refuse ``AI_REMOTE`` routes when
  ``LIFE_INDEX_REMOTE_AI_DISABLED=1`` (403), and require the session cookie
  for the remaining ``REMOTE_DATA`` routes.

``contains_local_host_path`` additionally screens user-provided journal
text for local filesystem locators (Windows drives, UNC shares, Unix
absolute paths) so a remote-channel write can never trigger the CLI's
automatic local-file archival on paths the writer never intended to import.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from enum import Enum
import os
from typing import Any, TypeVar

from fastapi.routing import APIRoute
from starlette.routing import Match

from backend.core.host_paths import find_local_host_paths

#: Any of these env vars switches the backend into remote-listener mode.
_REQUIRED_AUTH_ENV_KEYS = (
    "LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN",
    "LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE",
    "LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT",
)

#: Remote listener backed by the shared session store (no env-seeded triple).
_SHARED_STORE_MODE_FLAGS = (
    "LIFE_INDEX_REMOTE_AUTH_ENABLED",
    "LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED",
)

#: Hosts a desktop (non-remote) listener accepts on ``/api/*``.
DESKTOP_ALLOWED_HOSTNAMES = frozenset({"127.0.0.1", "localhost", "::1", "testserver"})

_ROUTE_POSTURE_ATTR = "__route_posture__"
EndpointT = TypeVar("EndpointT", bound=Callable[..., Any])


class RoutePosture(str, Enum):
    """Declarative remote-listener security posture for one API route."""

    #: Ordinary data/health endpoints allowed on authenticated remote listeners.
    REMOTE_DATA = "remote_data"
    #: Host control/config/repair/geocode/remote-pairing endpoints: always
    #: blocked (403 PUBLIC_LINK_AUTH_BLOCKED) on remote listeners.
    LOCAL_ONLY_CONTROL = "local_only_control"
    #: Host-agent / AI+ endpoints: allowed on authenticated remote listeners
    #: unless ``LIFE_INDEX_REMOTE_AI_DISABLED=1``.
    AI_REMOTE = "ai_remote"


def route_posture(posture: RoutePosture) -> Callable[[EndpointT], EndpointT]:
    """Decorator stamping an explicit :class:`RoutePosture` on an endpoint.

    The posture lives on the endpoint function (not in OpenAPI metadata) so
    ``app.include_router(...)`` route copies keep it automatically.
    """

    def decorator(endpoint: EndpointT) -> EndpointT:
        setattr(endpoint, _ROUTE_POSTURE_ATTR, posture)
        return endpoint

    return decorator


def get_route_posture(route: Any) -> RoutePosture | None:
    """Read the :class:`RoutePosture` declared on *route* (or its endpoint)."""
    posture = getattr(route, _ROUTE_POSTURE_ATTR, None)
    if not isinstance(posture, RoutePosture):
        posture = getattr(getattr(route, "endpoint", None), _ROUTE_POSTURE_ATTR, None)
    return posture if isinstance(posture, RoutePosture) else None


def apply_router_posture(router: Any, default_posture: RoutePosture) -> Any:
    """Stamp *default_posture* on every route without an explicit override.

    Routes whose endpoint already declares ``@route_posture(...)`` keep their
    explicit posture.  The default is written to both the route and its
    endpoint so it is visible before and after ``app.include_router(...)``
    wraps the route in a fresh ``APIRoute``.
    """
    for route in getattr(router, "routes", ()):
        if not isinstance(route, APIRoute):
            continue
        if get_route_posture(route) is not None:
            continue
        setattr(route, _ROUTE_POSTURE_ATTR, default_posture)
        endpoint = getattr(route, "endpoint", None)
        if endpoint is not None:
            setattr(endpoint, _ROUTE_POSTURE_ATTR, default_posture)
    return router


def resolve_route_posture(
    routes: Iterable[Any],
    scope: Mapping[str, Any],
) -> tuple[bool, RoutePosture | None]:
    """Resolve the posture for *scope* from mounted ``APIRoute`` instances.

    Returns ``(matched_any_route, posture)``:

    - A ``Match.FULL`` route returns its own posture (``None`` when the route
      is unclassified — the middleware fails closed).
    - When only ``Match.PARTIAL`` routes match (same path, wrong method),
      fail closed in strictness order: any unclassified or
      ``LOCAL_ONLY_CONTROL`` route -> ``LOCAL_ONLY_CONTROL``; else any
      ``AI_REMOTE`` route -> ``AI_REMOTE``; else ``REMOTE_DATA``.  A
      wrong-method probe on a remote listener therefore gets 403, never 405.
    - No matching route -> ``(False, None)`` — unless the requested path
      merely carries trailing slashes (``/api/system/config/``): the posture
      is then resolved against the normalized (trailing-slash-stripped) path
      so the middleware answers with the route's declared verdict directly,
      never a router 307 redirect.
    """
    matched, posture = _match_route_posture(routes, scope)
    if not matched:
        path = scope.get("path")
        if isinstance(path, str) and path.endswith("/") and len(path) > 1:
            return _match_route_posture(routes, {**scope, "path": path.rstrip("/")})
    return matched, posture


def _match_route_posture(
    routes: Iterable[Any],
    scope: Mapping[str, Any],
) -> tuple[bool, RoutePosture | None]:
    """Resolve the posture for exactly *scope* (no path normalization)."""
    partial_postures: list[RoutePosture | None] = []
    for route in routes:
        if not isinstance(route, APIRoute):
            continue
        match, _child_scope = route.matches(scope)
        if match is Match.FULL:
            return True, get_route_posture(route)
        if match is Match.PARTIAL:
            partial_postures.append(get_route_posture(route))
    if not partial_postures:
        return False, None
    if any(
        posture is None or posture is RoutePosture.LOCAL_ONLY_CONTROL
        for posture in partial_postures
    ):
        return True, RoutePosture.LOCAL_ONLY_CONTROL
    if any(posture is RoutePosture.AI_REMOTE for posture in partial_postures):
        return True, RoutePosture.AI_REMOTE
    return True, RoutePosture.REMOTE_DATA


def shared_store_auth_enabled() -> bool:
    """True when a shared-store remote auth flag is set."""
    return any(os.environ.get(key) == "1" for key in _SHARED_STORE_MODE_FLAGS)


def auth_env_enabled() -> bool:
    """Return True when the backend must run in authenticated remote mode."""
    if any(os.environ.get(key, "") for key in _REQUIRED_AUTH_ENV_KEYS):
        return True
    return shared_store_auth_enabled()


def is_remote_listener_mode() -> bool:
    """True when the backend runs as an authenticated remote listener.

    Delegates to ``auth_env_enabled()``: any configured remote auth env var
    or shared-store remote auth flag switches the backend into the remote
    channel posture.
    """
    return auth_env_enabled()


def is_remote_ai_disabled() -> bool:
    """True when AI routes are disabled for remote transport channels."""
    return os.environ.get("LIFE_INDEX_REMOTE_AI_DISABLED") == "1"


def extract_hostname(host_header: str) -> str:
    """Extract the lowercase hostname from a ``Host`` header value.

    Handles ``host``, ``host:port`` and bracketed ``[::1]:port`` forms.
    """
    value = host_header.strip().lower()
    if not value:
        return ""
    if value.startswith("["):
        end = value.find("]")
        return value[1:end] if end > 1 else ""
    return value.split(":", 1)[0]


def is_loopback_host(host_header: str) -> bool:
    """True when a ``Host`` header points at a desktop-allowed loopback name."""
    return extract_hostname(host_header) in DESKTOP_ALLOWED_HOSTNAMES


def is_loopback_origin(origin: str, allowed_origins: Iterable[str]) -> bool:
    """True when an ``Origin`` header is an accepted local origin.

    Accepts configured origins (case/trailing-slash-insensitive) plus plain
    loopback HTTP origins with or without port.
    """
    normalized = origin.strip().lower().rstrip("/")
    if normalized in {o.strip().lower().rstrip("/") for o in allowed_origins}:
        return True
    if normalized.startswith(("http://127.0.0.1:", "http://localhost:", "http://[::1]:")):
        return True
    return normalized in {"http://127.0.0.1", "http://localhost", "http://[::1]"}


# ── local host path detection inside free text ────────────────────────────

def contains_local_host_path(text: str) -> list[str]:
    """Return local filesystem locators found inside *text* (deduplicated).

    Detects Windows drive paths (``C:\\Users\\a\\secret.txt``), UNC shares
    (``\\\\nas\\share\\a.jpg``) and Unix absolute paths under common system
    roots (``/etc/passwd``, ``/home/user/doc.pdf``).  Never flags ordinary
    ``http://``/``https://`` URLs or date-like strings (``2026/09/06``).
    Used to block remote-channel writes whose text would make the CLI
    auto-archive local files (``extract_file_paths_from_content``).
    """
    return find_local_host_paths(text)


__all__ = [
    "DESKTOP_ALLOWED_HOSTNAMES",
    "RoutePosture",
    "apply_router_posture",
    "auth_env_enabled",
    "contains_local_host_path",
    "extract_hostname",
    "get_route_posture",
    "is_loopback_host",
    "is_loopback_origin",
    "is_remote_ai_disabled",
    "is_remote_listener_mode",
    "resolve_route_posture",
    "route_posture",
    "shared_store_auth_enabled",
]
