"""Unified remote auth gate: pairing-code exchange + session verification.

Two auth sources share one interface:

1. **Shared :class:`RemoteSessionStore`** — persistent Tailscale Serve / Custom
   HTTPS pairing codes and Quick Tunnel codes minted by the desktop process.
   ``exchange_code`` consumes a code from the shared store and returns a newly
   minted raw session token (persisted only as a SHA-256 hash).  This is the
   cross-process path: the desktop mints/revokes, the remote listener redeems
   and verifies against the same owner-private state file.
2. **Legacy env-seeded Quick Tunnel auth** — a standalone spawned backend with
   ``LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN`` +
   ``LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE`` +
   ``LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT`` still redeems its one-time env
   code once and accepts its env session token, unless it was issued
   (``LIFE_INDEX_PUBLIC_LINK_ISSUED_AT``) before a revocation recorded in the
   shared store.

Remote-listener mode is enabled by any legacy Quick Tunnel auth env var, by
``LIFE_INDEX_REMOTE_AUTH_ENABLED=1`` (persistent remote listener backed by the
shared store) or by the legacy ``LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED=1`` flag.
"""

from __future__ import annotations

import math
import os
from secrets import compare_digest
import threading
import time

from backend.core.security import auth_env_enabled, shared_store_auth_enabled
from backend.features.remote import session_store

_used_env_codes: dict[str, float] = {}
_env_code_lock = threading.Lock()


# ---------------------------------------------------------------------------
# Environment-driven gate
# ---------------------------------------------------------------------------


def _read_env_expiry() -> float | None:
    """Read and validate CODE_EXPIRES_AT from env.  Returns None if absent/malformed."""
    raw = os.environ.get("LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT")
    if not raw:
        return None
    try:
        return float(raw)
    except (TypeError, ValueError):
        return None


def _quick_tunnel_env_complete() -> bool:
    return (
        bool(get_session_token())
        and bool(os.environ.get("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", ""))
        and _read_env_expiry() is not None
    )


def auth_env_complete() -> bool:
    """True when shared-store remote auth OR complete Quick Tunnel env is active."""
    return shared_store_auth_enabled() or _quick_tunnel_env_complete()


def get_session_token() -> str:
    return os.environ.get("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "")


def get_cookie_name() -> str:
    return os.environ.get("LIFE_INDEX_PUBLIC_LINK_SESSION_COOKIE", "life_index_public_link_session")


# ---------------------------------------------------------------------------
# Cookie helpers (pure functions — no framework dependency)
# ---------------------------------------------------------------------------


def _cookie_flags() -> dict[str, str]:
    """Standard cookie attributes for the session cookie."""
    return {
        "httponly": "True",
        "secure": "True",
        "samesite": "Lax",
        "path": "/",
    }


def cookie_header_value(name: str, value: str) -> str:
    """Build a Set-Cookie header line."""
    parts = [f"{name}={value}"]
    for key, val in _cookie_flags().items():
        parts.append(f"{key}={val}")
    return "; ".join(parts)


# ---------------------------------------------------------------------------
# Code exchange + session verification
# ---------------------------------------------------------------------------


def _same_secret(supplied: str, expected: str) -> bool:
    """Constant-time comparison that accepts any text (non-ASCII -> mismatch)."""
    return compare_digest(
        supplied.encode("utf-8", "surrogatepass"),
        expected.encode("utf-8", "surrogatepass"),
    )


def _env_issued_at() -> float:
    raw = os.environ.get("LIFE_INDEX_PUBLIC_LINK_ISSUED_AT")
    if not raw:
        # Missing issue timestamp cannot prove credentials post-date a
        # revocation: stays valid while no revocation watermark exists (0.0),
        # and fails closed permanently once any revocation has been recorded —
        # even if the listener process is later restarted with the same env.
        return 0.0
    try:
        issued_at = float(raw)
    except ValueError:
        return 0.0  # unreadable: treat as older than any revocation
    return issued_at if math.isfinite(issued_at) else 0.0


def _env_credentials_revoked() -> bool:
    """True when the env-seeded code/token predates a revocation (fail closed)."""
    return session_store.is_issued_before_revocation(
        _env_issued_at(), channel=session_store.QUICK_TUNNEL_CHANNEL
    )


def exchange_code(code: str) -> str | None:
    """Validate and consume *code*, returning a raw session token or ``None``.

    Shared-store pairing codes are checked first.  If the code is known to the
    shared store (including already-used/expired records) the env fallback is
    skipped so a redeemed Quick Tunnel code can never be replayed through the
    legacy env path.  Otherwise the legacy single-use env-seeded code is
    validated (token present, matching code, parseable unexpired expiry).
    """
    if not isinstance(code, str) or not code:
        return None

    token = session_store.exchange_pairing_code(code)
    if token:
        with _env_code_lock:
            _used_env_codes[code] = time.time()
        return token
    if session_store.knows_pairing_code(code):
        return None

    # --- legacy env-seeded fallback (standalone Quick Tunnel listener) ---
    env_token = get_session_token()
    env_code = os.environ.get("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", "")
    if not env_token or not env_code or not _same_secret(code, env_code):
        return None
    expires_at = _read_env_expiry()
    if expires_at is None or time.time() > expires_at:
        return None
    if _env_credentials_revoked():
        return None
    if not session_store.record_env_code_used(code, expires_at):
        return None

    with _env_code_lock:
        if code in _used_env_codes:
            return None
        _used_env_codes[code] = expires_at
    return env_token


def verify_session_cookie(cookie_value: str | None) -> bool:
    """True iff *cookie_value* is an active shared-store or env session token."""
    if not isinstance(cookie_value, str) or not cookie_value:
        return False

    if session_store.verify_session_token(cookie_value):
        return True

    # Legacy env-seeded Quick Tunnel token remains valid while the complete
    # env-seeded triple is configured and neither its paired store code nor its
    # issue time has been revoked.
    if not _quick_tunnel_env_complete():
        return False
    if not _same_secret(cookie_value, get_session_token()):
        return False
    env_code = os.environ.get("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", "")
    if session_store.is_code_revoked(env_code):
        return False
    return not _env_credentials_revoked()


def reset_env_code_usage_for_tests() -> None:
    """Clear the in-process single-use env-code tracking (test isolation)."""
    with _env_code_lock:
        _used_env_codes.clear()


__all__ = [
    "auth_env_complete",
    "auth_env_enabled",
    "cookie_header_value",
    "exchange_code",
    "get_cookie_name",
    "get_session_token",
    "reset_env_code_usage_for_tests",
    "verify_session_cookie",
]
