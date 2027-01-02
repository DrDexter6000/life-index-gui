"""Single ``RemoteSession`` authority shared by desktop and remote listeners.

One owner-private JSON state file (``~/.life-index-gui/remote-sessions.json``
or ``LIFE_INDEX_REMOTE_STATE_PATH``) backs both pairing-code redemption and
session validation.  Only SHA-256 hex digests of pairing codes and session
tokens are ever written to disk — zero plaintext secrets.  All file I/O and
locking lives in :mod:`backend.config` (the L1-allowlisted GUI runtime config
module); this module never opens files directly and never touches Life Index
archive data.

When no state path is configured (unit tests under pytest without an explicit
``LIFE_INDEX_REMOTE_STATE_PATH``), the store mirrors into an in-memory state
dict so tests stay fast and isolated.  When a path IS configured:

- every mutation is one cross-process read -> mutate -> atomic replace, so a
  revocation made by the desktop process is never overwritten by, and takes
  effect immediately in, a separate remote-listener process;
- read-only checks never write (expired records are filtered in memory and
  pruned by the next mutation);
- any :class:`RemoteSessionStateError` fails closed.  Checks deny, and
  mutations raise so no caller can report an uncommitted revocation.
"""

from __future__ import annotations

from collections.abc import Callable
import copy
import hashlib
import math
from secrets import compare_digest
import secrets
import threading
import time
from typing import Any, TypeVar

from backend import config
from backend.config import RemoteSessionStateError

STATE_VERSION = 1

#: Long-lived persistent remote channels (Tailscale Serve / Custom HTTPS).
DEFAULT_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60

#: Quick Tunnel sessions follow the default 12-hour tunnel TTL.
DEFAULT_QUICK_TUNNEL_SESSION_TTL_SECONDS = 12 * 60 * 60

PERSISTENT_CHANNELS = frozenset({"tailscale_serve", "custom_https"})

#: Temporary Cloudflare Quick Tunnel channel.
QUICK_TUNNEL_CHANNEL = "cloudflare_quick_tunnel"

_T = TypeVar("_T")


def hash_secret(value: str) -> str:
    """Return the SHA-256 hex digest stored on disk for a secret string."""
    # surrogatepass: a lone surrogate in a JSON body must hash, not crash.
    return hashlib.sha256(value.encode("utf-8", "surrogatepass")).hexdigest()


def _empty_state() -> dict[str, Any]:
    return {
        "version": STATE_VERSION,
        "codes": [],
        "sessions": [],
        "revoked_before": 0.0,
        "channel_revoked_before": {},
        "job_codes": {},
        "revoked_code_hashes": [],
    }


def _watermark(value: Any) -> float:
    """Parse a stored revocation watermark; a damaged one never means "none"."""
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
        return float(value)
    raise RemoteSessionStateError(
        "REMOTE_STATE_CORRUPT", "Remote session revocation record is invalid."
    )


def _normalize_state(raw: Any) -> dict[str, Any]:
    """Return a well-formed state dict, discarding malformed codes/sessions."""
    if not isinstance(raw, dict):
        return _empty_state()
    codes_raw = raw.get("codes")
    sessions_raw = raw.get("sessions")
    codes = (
        [
            dict(item)
            for item in codes_raw
            if isinstance(item, dict) and isinstance(item.get("code_hash"), str)
        ]
        if isinstance(codes_raw, list)
        else []
    )
    sessions = (
        [
            dict(item)
            for item in sessions_raw
            if isinstance(item, dict) and isinstance(item.get("token_hash"), str)
        ]
        if isinstance(sessions_raw, list)
        else []
    )
    channel_watermarks = raw.get("channel_revoked_before", {})
    job_codes = raw.get("job_codes", {})
    revoked_hashes = raw.get("revoked_code_hashes", [])
    if (
        not isinstance(channel_watermarks, dict)
        or not isinstance(job_codes, dict)
        or not all(isinstance(hashes, list) for hashes in job_codes.values())
        or not isinstance(revoked_hashes, list)
    ):
        raise RemoteSessionStateError(
            "REMOTE_STATE_CORRUPT", "Remote session revocation record is invalid."
        )
    return {
        "version": STATE_VERSION,
        "codes": codes,
        "sessions": sessions,
        "revoked_before": _watermark(raw.get("revoked_before", 0.0)),
        "channel_revoked_before": {
            str(channel): _watermark(value) for channel, value in channel_watermarks.items()
        },
        "job_codes": {str(job): list(hashes) for job, hashes in job_codes.items()},
        "revoked_code_hashes": list(revoked_hashes),
    }


def _as_float(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _prune_state(state: dict[str, Any], now: float) -> None:
    """Drop expired codes/sessions from *state*; revocation records are permanent."""
    for key in ("codes", "sessions"):
        state[key] = [
            record for record in state[key] if _as_float(record.get("expires_at"), 0.0) > now
        ]


def _find_code(state: dict[str, Any], code_hash: str) -> dict[str, Any] | None:
    for record in state["codes"]:
        record_hash = record.get("code_hash")
        if isinstance(record_hash, str) and compare_digest(record_hash, code_hash):
            return record
    return None


def _revoke_matching(
    state: dict[str, Any], matches: Callable[[dict[str, Any]], bool]
) -> dict[str, int]:
    """Mark matching codes/sessions revoked; count only what was still live."""
    revoked_codes = 0
    for record in state["codes"]:
        if not matches(record):
            continue
        if record.get("used") is not True and record.get("revoked") is not True:
            revoked_codes += 1
        record["revoked"] = True
    revoked_sessions = 0
    for record in state["sessions"]:
        if not matches(record) or record.get("revoked") is True:
            continue
        record["revoked"] = True
        revoked_sessions += 1
    return {"revoked_codes": revoked_codes, "revoked_sessions": revoked_sessions}


def _default_session_ttl(channel: str) -> float:
    if channel in PERSISTENT_CHANNELS:
        return float(DEFAULT_SESSION_TTL_SECONDS)
    return float(DEFAULT_QUICK_TUNNEL_SESSION_TTL_SECONDS)


class RemoteSessionStore:
    """Thread-safe, cross-process pairing-code and session authority."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._memory_state: dict[str, Any] = _empty_state()

    # ── storage helpers ────────────────────────────────────────────────

    def _storage_enabled(self) -> bool:
        return config.remote_session_storage_enabled()

    def _snapshot(self) -> dict[str, Any]:
        """Current state for read-only checks; never writes."""
        with self._lock:
            if self._storage_enabled():
                raw = config.read_remote_session_state()
            else:
                raw = copy.deepcopy(self._memory_state)
        state = _normalize_state(raw)
        _prune_state(state, time.time())
        return state

    def _transaction(self, mutate: Callable[[dict[str, Any], float], _T]) -> _T:
        """Run one serialized read -> prune -> *mutate* -> commit."""

        def apply(raw: dict[str, Any] | None) -> tuple[dict[str, Any], _T]:
            now = time.time()
            state = _normalize_state(raw)
            _prune_state(state, now)
            result = mutate(state, now)
            return state, result

        with self._lock:
            if self._storage_enabled():
                return config.update_remote_session_state(apply)
            self._memory_state, result = apply(copy.deepcopy(self._memory_state))
            return result

    # ── public API ─────────────────────────────────────────────────────

    def mint_pairing_code(
        self,
        *,
        channel: str,
        origin: str,
        ttl_seconds: float,
        session_ttl_seconds: float | None = None,
        job_id: str | None = None,
    ) -> tuple[str, float]:
        """Mint a single-use pairing code; return ``(raw_code, expires_at_epoch)``.

        Only the SHA-256 hash of the code is persisted.  *job_id* ties the code
        (and the session it is exchanged for) to one Quick Tunnel job.
        """

        def mint(state: dict[str, Any], now: float) -> tuple[str, float]:
            raw_code = secrets.token_urlsafe(24)
            expires_at = now + float(ttl_seconds)
            default_session_ttl = _default_session_ttl(channel)
            session_ttl = (
                float(session_ttl_seconds)
                if session_ttl_seconds is not None
                else default_session_ttl
            )
            code_record: dict[str, Any] = {
                "code_hash": hash_secret(raw_code),
                "channel": channel,
                "origin": origin,
                "created_at": now,
                "expires_at": expires_at,
                "used": False,
            }
            # Preserve the documented schema for default TTLs; only store the
            # extra override key when a caller explicitly requests another TTL.
            if session_ttl != default_session_ttl:
                code_record["session_ttl_seconds"] = session_ttl
            if job_id:
                code_record["job_id"] = job_id
                # Outlives the code record, so a later revoke_job can still
                # name the env-seeded credentials of this job.
                state["job_codes"].setdefault(job_id, []).append(code_record["code_hash"])
            state["codes"].append(code_record)
            return raw_code, expires_at

        return self._transaction(mint)

    def exchange_pairing_code(self, raw_code: str) -> str | None:
        """Consume *raw_code* once and return a freshly minted raw session token."""
        if not isinstance(raw_code, str) or not raw_code:
            return None
        candidate_hash = hash_secret(raw_code)

        def consume(state: dict[str, Any], now: float) -> str | None:
            matched = _find_code(state, candidate_hash)
            if matched is None or matched.get("used") is True or matched.get("revoked") is True:
                return None
            matched["used"] = True
            channel = str(matched.get("channel") or "")
            session_ttl = _as_float(
                matched.get("session_ttl_seconds"), _default_session_ttl(channel)
            )
            raw_token = secrets.token_urlsafe(32)
            session: dict[str, Any] = {
                "session_id": secrets.token_hex(16),
                "token_hash": hash_secret(raw_token),
                "channel": channel,
                "origin": str(matched.get("origin") or ""),
                "created_at": now,
                "expires_at": now + session_ttl,
                "revoked": False,
            }
            if matched.get("job_id"):
                session["job_id"] = matched["job_id"]
            state["sessions"].append(session)
            return raw_token

        try:
            return self._transaction(consume)
        except RemoteSessionStateError:
            return None

    def knows_pairing_code(self, raw_code: str) -> bool:
        """True when *raw_code* has a live record in the store (used or pending).

        Used by the auth gate to prevent the env-seeded fallback from
        re-accepting a Quick Tunnel code that was already redeemed through the
        shared store.  Unreadable state answers True (fallback stays shut).
        """
        if not isinstance(raw_code, str) or not raw_code:
            return False
        try:
            state = self._snapshot()
        except RemoteSessionStateError:
            return True
        code_hash = hash_secret(raw_code)
        return code_hash in state["revoked_code_hashes"] or _find_code(state, code_hash) is not None

    def is_code_revoked(self, raw_code: str) -> bool:
        """True when *raw_code* is revoked, or the state cannot be read."""
        if not isinstance(raw_code, str) or not raw_code:
            return False
        try:
            state = self._snapshot()
        except RemoteSessionStateError:
            return True
        code_hash = hash_secret(raw_code)
        if code_hash in state["revoked_code_hashes"]:
            return True
        record = _find_code(state, code_hash)
        return record is not None and record.get("revoked") is True

    def is_issued_before_revocation(self, issued_at: float, channel: str | None = None) -> bool:
        """True when a credential issued at *issued_at* has since been revoked.

        Covers credentials that outlive their store records (the env-seeded
        Quick Tunnel token).  Unreadable state answers True.
        """
        try:
            state = self._snapshot()
        except RemoteSessionStateError:
            return True
        watermark = state["revoked_before"]
        if channel:
            watermark = max(watermark, state["channel_revoked_before"].get(channel, 0.0))
        return watermark > 0.0 and issued_at <= watermark

    def record_env_code_used(self, raw_code: str, expires_at: float) -> bool:
        """Persist a single-use consumption record for a legacy env-seeded code.

        Returns False if the code was already consumed/revoked or if the state
        could not be committed (fail closed).
        """
        if not isinstance(raw_code, str) or not raw_code:
            return False
        code_hash = hash_secret(raw_code)

        def mutate(state: dict[str, Any], now: float) -> bool:
            if code_hash in state["revoked_code_hashes"]:
                return False
            if _find_code(state, code_hash) is not None:
                return False
            state["codes"].append(
                {
                    "code_hash": code_hash,
                    "channel": QUICK_TUNNEL_CHANNEL,
                    "origin": "",
                    "created_at": now,
                    "expires_at": float(expires_at),
                    "used": True,
                }
            )
            return True

        try:
            return self._transaction(mutate)
        except RemoteSessionStateError:
            return False

    def verify_session_token(self, raw_token: str) -> bool:
        """True iff *raw_token* maps to an active, unexpired, unrevoked session."""
        if not isinstance(raw_token, str) or not raw_token:
            return False
        try:
            state = self._snapshot()
        except RemoteSessionStateError:
            return False
        candidate_hash = hash_secret(raw_token)
        for record in state["sessions"]:
            if record.get("revoked") is True:
                continue
            token_hash = record.get("token_hash")
            if isinstance(token_hash, str) and compare_digest(token_hash, candidate_hash):
                return True
        return False

    def revoke_all(self) -> dict[str, int]:
        """Revoke all pending pairing codes and every active session.

        Also moves the permanent ``revoked_before`` watermark, so env-seeded
        credentials issued until now stay dead after their records are pruned.
        """

        def revoke(state: dict[str, Any], now: float) -> dict[str, int]:
            state["revoked_before"] = max(state["revoked_before"], now)
            return _revoke_matching(state, lambda record: True)

        return self._transaction(revoke)

    def revoke_channel(self, channel: str) -> dict[str, int]:
        """Revoke pending codes and active sessions scoped to *channel*."""

        def revoke(state: dict[str, Any], now: float) -> dict[str, int]:
            watermarks = state["channel_revoked_before"]
            watermarks[channel] = max(watermarks.get(channel, 0.0), now)
            return _revoke_matching(state, lambda record: record.get("channel") == channel)

        return self._transaction(revoke)

    def revoke_job(self, job_id: str) -> dict[str, int]:
        """Revoke only the codes and sessions minted for tunnel job *job_id*.

        The job's code hashes are remembered for good: a listener that outlives
        its job must not get its env-seeded token back once records expire.
        """
        if not job_id:
            return {"revoked_codes": 0, "revoked_sessions": 0}

        def revoke(state: dict[str, Any], now: float) -> dict[str, int]:
            state["revoked_code_hashes"].extend(state["job_codes"].pop(job_id, []))
            return _revoke_matching(state, lambda record: record.get("job_id") == job_id)

        return self._transaction(revoke)

    def active_counts(self) -> dict[str, int]:
        """Return active (unexpired, unused/unrevoked) code and session counts."""
        state = self._snapshot()
        active_codes = sum(
            1
            for record in state["codes"]
            if record.get("used") is not True and record.get("revoked") is not True
        )
        active_sessions = sum(
            1 for record in state["sessions"] if record.get("revoked") is not True
        )
        return {
            "active_codes": active_codes,
            "active_sessions": active_sessions,
        }

    def reset_for_tests(self) -> None:
        """Clear all in-memory state (and any test-scoped state file)."""
        with self._lock:
            self._memory_state = _empty_state()
            if self._storage_enabled():
                config.save_remote_session_state(_empty_state())
        # Also clear single-use env-code tracking in the auth module.
        from backend.features.remote import auth as auth_module

        auth_module.reset_env_code_usage_for_tests()


_DEFAULT_STORE = RemoteSessionStore()
#: Convenience aliases for callers importing the shared authority object.
store = _DEFAULT_STORE
remote_session_store = _DEFAULT_STORE


def get_session_store() -> RemoteSessionStore:
    """Return the process-wide :class:`RemoteSessionStore` singleton."""
    return _DEFAULT_STORE


def mint_pairing_code(
    *,
    channel: str,
    origin: str,
    ttl_seconds: float,
    session_ttl_seconds: float | None = None,
    job_id: str | None = None,
) -> tuple[str, float]:
    return _DEFAULT_STORE.mint_pairing_code(
        channel=channel,
        origin=origin,
        ttl_seconds=ttl_seconds,
        session_ttl_seconds=session_ttl_seconds,
        job_id=job_id,
    )


def exchange_pairing_code(raw_code: str) -> str | None:
    return _DEFAULT_STORE.exchange_pairing_code(raw_code)


def knows_pairing_code(raw_code: str) -> bool:
    return _DEFAULT_STORE.knows_pairing_code(raw_code)


def is_code_revoked(raw_code: str) -> bool:
    return _DEFAULT_STORE.is_code_revoked(raw_code)


def is_issued_before_revocation(issued_at: float, channel: str | None = None) -> bool:
    return _DEFAULT_STORE.is_issued_before_revocation(issued_at, channel)


def record_env_code_used(raw_code: str, expires_at: float) -> bool:
    return _DEFAULT_STORE.record_env_code_used(raw_code, expires_at)


def verify_session_token(raw_token: str) -> bool:
    return _DEFAULT_STORE.verify_session_token(raw_token)


def revoke_all() -> dict[str, int]:
    return _DEFAULT_STORE.revoke_all()


def revoke_channel(channel: str) -> dict[str, int]:
    return _DEFAULT_STORE.revoke_channel(channel)


def revoke_job(job_id: str) -> dict[str, int]:
    return _DEFAULT_STORE.revoke_job(job_id)


def active_counts() -> dict[str, int]:
    return _DEFAULT_STORE.active_counts()


def reset_for_tests() -> None:
    _DEFAULT_STORE.reset_for_tests()


__all__ = [
    "DEFAULT_QUICK_TUNNEL_SESSION_TTL_SECONDS",
    "DEFAULT_SESSION_TTL_SECONDS",
    "PERSISTENT_CHANNELS",
    "QUICK_TUNNEL_CHANNEL",
    "RemoteSessionStateError",
    "RemoteSessionStore",
    "STATE_VERSION",
    "active_counts",
    "exchange_pairing_code",
    "get_session_store",
    "hash_secret",
    "is_code_revoked",
    "is_issued_before_revocation",
    "knows_pairing_code",
    "mint_pairing_code",
    "record_env_code_used",
    "remote_session_store",
    "reset_for_tests",
    "revoke_all",
    "revoke_channel",
    "revoke_job",
    "store",
    "verify_session_token",
]
