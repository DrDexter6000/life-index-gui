"""Channel-isolated security guards for the GUI 1.0 backend (pure functions).

Consolidates the loopback/origin/env guards currently inlined in
``backend/main.py`` and the remote-listener gate from
``backend/public_link_auth.py`` so routers and middleware share one
implementation:

- **Desktop mode** (auth env off): requests must come from loopback Hosts
  and loopback Origins on mutating methods — blocks DNS rebinding and
  drive-by cross-origin writes.
- **Remote listener mode** (auth env on): local-only control paths
  (``/api/public-link/*``, ``/api/system/config*``, host repair writes such
  as ``/api/index/rebuild`` and ``/api/maintenance/repair/apply``) and AI
  routes (``/api/host-agent/*``, ``/api/ask/*`` when
  ``LIFE_INDEX_REMOTE_AI_DISABLED=1``) are blocked with 403.

``contains_local_host_path`` additionally screens user-provided journal
text for local filesystem locators (Windows drives, UNC shares, Unix
absolute paths) so a remote-channel write can never trigger the CLI's
automatic local-file archival on paths the writer never intended to import.
"""

from __future__ import annotations

import os
import re
from collections.abc import Iterable

from backend.public_link_auth import auth_env_enabled

#: Hosts a desktop (non-remote) listener accepts on ``/api/*``.
DESKTOP_ALLOWED_HOSTNAMES = frozenset({"127.0.0.1", "localhost", "::1", "testserver"})

#: Path prefixes that must never be reachable on a remote (tunneled) listener.
#: Host-side write/repair surfaces (``/api/index/rebuild``,
#: ``/api/maintenance/repair/apply``) are local-only exactly like config and
#: public-link controls: a remote channel may read diagnostics but never
#: trigger a host repair write.
_LOCAL_ONLY_CONTROL_PREFIXES = (
    "/api/public-link/",
    "/api/v1/remote/",
    "/api/system/config",
    "/api/v1/system/config",
    "/api/ask/orbit-config",
    "/api/ask/orbit-reset",
    "/api/index/rebuild",
    "/api/maintenance/repair/apply",
    "/api/geocode",
    "/api/weather",
)

#: Path prefixes that carry host-agent/AI traffic (blockable per-channel).
_AI_ROUTE_PREFIXES = ("/api/host-agent/", "/api/ask/")


def is_remote_listener_mode() -> bool:
    """True when the backend runs as an authenticated remote listener.

    Delegates to ``auth_env_enabled()``: any configured public-link auth
    env var switches the backend into the remote channel posture.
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


def is_local_only_control_path(path: str) -> bool:
    """True for control/config routes that must never serve on remote listeners."""
    return path.startswith(_LOCAL_ONLY_CONTROL_PREFIXES)


def is_ai_route_path(path: str) -> bool:
    """True for host-agent / AI+ streaming routes."""
    return path.startswith(_AI_ROUTE_PREFIXES)


# ── local host path detection inside free text ────────────────────────────

# Windows drive paths ("C:\Users\...", "D:/x/y").  The lookbehind keeps
# "https://…" URLs from matching via their "s:/" substring.
_WINDOWS_DRIVE_PATTERN = re.compile(
    r"(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s\"'<>|]*"
)

# UNC shares ("\\server\share\..." or "//server/share/...").
_UNC_PATTERN = re.compile(r"(?<![\w:])(?://|\\\\)[\w.-]+[/\\][^\s\"'<>|]*")

# POSIX absolute paths: any multi-segment `/dir/file` token (e.g. `/srv/x`,
# `/Volumes/disk/a.jpg`, `/private/tmp/x`, `/etc/passwd`) plus well-known
# single-segment system roots. The lookbehind keeps URLs (`https://host/a/b`),
# dates (`2026/09/06`), and inline slashes (`foo/bar`) from matching.
_UNIX_ABSOLUTE_PATTERN = re.compile(
    r"(?<![\w:/.\-])(?:/[A-Za-z0-9._-]+/[^\s\"'<>|]*|/(?:etc|home|Users|tmp|var|mnt|opt|root|srv|data|Volumes|private)\b)"
)

_TRAILING_PUNCTUATION = ".,;:!?)}]»"


def contains_local_host_path(text: str) -> list[str]:
    """Return local filesystem locators found inside *text* (deduplicated).

    Detects Windows drive paths (``C:\\Users\\a\\secret.txt``), UNC shares
    (``\\\\nas\\share\\a.jpg``) and Unix absolute paths under common system
    roots (``/etc/passwd``, ``/home/user/doc.pdf``).  Never flags ordinary
    ``http://``/``https://`` URLs or date-like strings (``2026/09/06``).
    Used to block remote-channel writes whose text would make the CLI
    auto-archive local files (``extract_file_paths_from_content``).
    """
    if not text:
        return []
    found: list[str] = []
    seen: set[str] = set()
    for pattern in (_WINDOWS_DRIVE_PATTERN, _UNC_PATTERN, _UNIX_ABSOLUTE_PATTERN):
        for match in pattern.finditer(text):
            candidate = _trim_trailing_punctuation(match.group(0))
            if candidate and candidate not in seen:
                seen.add(candidate)
                found.append(candidate)
    return found


def _trim_trailing_punctuation(candidate: str) -> str:
    while len(candidate) > 1 and candidate[-1] in _TRAILING_PUNCTUATION:
        candidate = candidate[:-1]
    return candidate


__all__ = [
    "DESKTOP_ALLOWED_HOSTNAMES",
    "contains_local_host_path",
    "extract_hostname",
    "is_ai_route_path",
    "is_local_only_control_path",
    "is_loopback_host",
    "is_loopback_origin",
    "is_remote_ai_disabled",
    "is_remote_listener_mode",
]
