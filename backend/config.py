"""Backend configuration — loaded from environment variables with sensible defaults."""

from collections.abc import Callable, Iterator
import contextlib
import copy
import json
import os
from pathlib import Path
import tempfile
import time
from typing import Any, TypeVar


def _load_package_version() -> str:
    package_path = Path(__file__).resolve().parents[1] / "package.json"
    try:
        return str(json.loads(package_path.read_text(encoding="utf-8")).get("version") or "0.0.0")
    except (OSError, json.JSONDecodeError):
        return "0.0.0"


GUI_VERSION: str = os.environ.get("LIFE_INDEX_GUI_VERSION", _load_package_version())

# CLI
CLI_COMMAND: str = os.environ.get("LIFE_INDEX_CLI", "life-index")
# A read takes 1-3 s normally but can pass 10 s on a laptop on battery with other work running.
CLI_TIMEOUT: float = float(os.environ.get("CLI_TIMEOUT", "30"))
CLI_HEALTH_TIMEOUT: float = float(os.environ.get("CLI_HEALTH_TIMEOUT", "30"))

# Server — bind strictly to loopback by default so unauthenticated desktop
# sessions are never exposed on the LAN. Remote channels run as separate
# authenticated listeners.
HOST: str = os.environ.get("BACKEND_HOST", "127.0.0.1")
PORT: int = int(os.environ.get("BACKEND_PORT", "8000"))

# CORS
CORS_ORIGINS: list[str] = os.environ.get(
    "CORS_ORIGINS",
    "http://127.0.0.1:5173,http://127.0.0.1:3000,http://127.0.0.1:3001,"
    "http://localhost:5173,http://localhost:3000,http://localhost:3001",
).split(",")

# Data directory is owned by the CLI (tools/lib/paths.py).
# GUI/backend must not resolve, cache, or pass a default path.
# If LIFE_INDEX_DATA_DIR is set in the backend process environment,
# CLIRunner passes it through to CLI subprocesses so the CLI can
# honour the override.  Otherwise the CLI falls back to its own
# platform default (Path.home()/Documents/Life-Index).


def _runtime_config_path() -> Path | None:
    if os.environ.get("PYTEST_CURRENT_TEST") or os.environ.get("LIFE_INDEX_GUI_RUNTIME_CONFIG_DISABLE") == "1":
        override = os.environ.get("LIFE_INDEX_GUI_RUNTIME_CONFIG_PATH", "").strip()
        return Path(override) if override else None
    override = os.environ.get("LIFE_INDEX_GUI_RUNTIME_CONFIG_PATH", "").strip()
    if override:
        return Path(override)
    return Path.home() / ".life-index-gui" / "runtime.json"


def load_persisted_host_agent_url() -> str | None:
    """Read desktop-persisted Host Agent URL from user-local GUI config (never L1 archive)."""
    path = _runtime_config_path()
    if path is None or not path.exists() or not path.is_file():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(payload, dict):
        return None
    raw = payload.get("host_agent_url")
    if isinstance(raw, str) and raw.strip():
        return raw.strip().rstrip("/")
    return None


def save_persisted_host_agent_url(url: str | None) -> None:
    """Persist or clear desktop Host Agent URL in user-local GUI config."""
    path = _runtime_config_path()
    if path is None:
        return
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        existing: dict[str, object] = {}
        if path.exists() and path.is_file():
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                existing = loaded
        if url:
            existing["host_agent_url"] = url
        else:
            existing.pop("host_agent_url", None)
        path.write_text(json.dumps(existing, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    except OSError:
        return


def resolve_host_agent_url() -> str | None:
    """Resolve active Host Agent URL: process env first, then persisted desktop config."""
    env_val = (os.environ.get("LIFE_INDEX_HOST_AGENT_URL") or "").strip().rstrip("/")
    if env_val:
        return env_val
    return load_persisted_host_agent_url()


# ---------------------------------------------------------------------------
# Remote session runtime state (owner-private GUI config, never L1 archive)
#
# The desktop backend and a remote listener are separate processes sharing one
# file, so every access goes through an OS lock and every failure is raised:
# callers must fail closed, never treat "could not read/commit" as success.
# ---------------------------------------------------------------------------

_T = TypeVar("_T")

#: Budget for acquiring the cross-process state lock (seconds).
REMOTE_STATE_LOCK_TIMEOUT = 5.0
_LOCK_POLL_SECONDS = 0.01
#: Windows refuses to read/replace a file that a scanner or indexer holds open.
_IO_ATTEMPTS = 21
_IO_RETRY_SECONDS = 0.025


class RemoteSessionStateError(RuntimeError):
    """The shared remote-session state could not be read or committed.

    ``code`` is one of ``REMOTE_STATE_READ_FAILED``, ``REMOTE_STATE_CORRUPT``,
    ``REMOTE_STATE_WRITE_FAILED`` or ``REMOTE_STATE_LOCK_TIMEOUT``.
    """

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def remote_sessions_path() -> Path | None:
    """Resolve the shared remote-session state file path.

    An explicit ``LIFE_INDEX_REMOTE_STATE_PATH`` override always wins (used by
    tests and cross-process persistence checks).  Under pytest or when the GUI
    runtime config is disabled, no path is returned unless explicitly
    overridden, so unit tests stay on a clean in-memory store.  Otherwise the
    state lives beside the desktop runtime config under the owner's home
    directory — never inside the Life Index user archive.
    """
    override = os.environ.get("LIFE_INDEX_REMOTE_STATE_PATH", "").strip()
    if override:
        return Path(override)
    if (
        os.environ.get("PYTEST_CURRENT_TEST")
        or os.environ.get("LIFE_INDEX_GUI_RUNTIME_CONFIG_DISABLE") == "1"
    ):
        return None
    return Path.home() / ".life-index-gui" / "remote-sessions.json"


_remote_sessions_path = remote_sessions_path


def remote_session_storage_enabled() -> bool:
    return remote_sessions_path() is not None


def _try_lock_fd(fd: int) -> None:
    """Take a non-blocking exclusive OS lock on *fd*; ``OSError`` if held."""
    if os.name == "nt":
        import msvcrt

        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
    else:
        import fcntl

        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)


def _unlock_fd(fd: int) -> None:
    if os.name == "nt":
        import msvcrt

        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
    else:
        import fcntl

        fcntl.flock(fd, fcntl.LOCK_UN)


@contextlib.contextmanager
def _remote_state_lock(path: Path, failure_code: str) -> Iterator[None]:
    """Hold the OS lock on the sibling ``<name>.lock`` file.

    The OS drops the lock when its holder exits or crashes, so a leftover lock
    file never blocks anyone.
    """
    lock_path = path.with_name(f"{path.name}.lock")
    try:
        lock_path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o600)
    except OSError as exc:
        raise RemoteSessionStateError(failure_code, "Remote session lock file is unavailable.") from exc
    try:
        # msvcrt locks a byte range, so keep one byte at offset 0.  The write
        # only fails while another process holds that byte, i.e. it exists.
        with contextlib.suppress(OSError):
            if os.fstat(fd).st_size == 0:
                os.write(fd, b"\0")
        deadline = time.monotonic() + REMOTE_STATE_LOCK_TIMEOUT
        while True:
            try:
                _try_lock_fd(fd)
                break
            except OSError as exc:
                if time.monotonic() >= deadline:
                    raise RemoteSessionStateError(
                        "REMOTE_STATE_LOCK_TIMEOUT",
                        "Timed out waiting for the remote session state lock.",
                    ) from exc
                time.sleep(_LOCK_POLL_SECONDS)
        try:
            yield
        finally:
            with contextlib.suppress(OSError):
                _unlock_fd(fd)
    finally:
        os.close(fd)


def _read_state_file(path: Path) -> dict[str, Any] | None:
    """Parse the state file; ``None`` only when it does not exist."""
    try:
        for attempt in range(1, _IO_ATTEMPTS + 1):
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
                break
            except FileNotFoundError:
                return None
            except OSError as exc:
                if attempt == _IO_ATTEMPTS:
                    raise RemoteSessionStateError(
                        "REMOTE_STATE_READ_FAILED", "Remote session state could not be read."
                    ) from exc
                time.sleep(_IO_RETRY_SECONDS)
    except ValueError as exc:  # invalid UTF-8 or JSON
        raise RemoteSessionStateError(
            "REMOTE_STATE_CORRUPT", "Remote session state is not valid JSON."
        ) from exc
    if not isinstance(payload, dict):
        raise RemoteSessionStateError(
            "REMOTE_STATE_CORRUPT", "Remote session state is not a JSON object."
        )
    return payload


def _write_state_file(path: Path, state: dict[str, Any]) -> None:
    """Replace the state file atomically (sibling temp file + ``os.replace``).

    Best-effort ``0o600`` on POSIX keeps the owner-private file private.
    """
    tmp_path: Path | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{path.name}.",
            suffix=".tmp",
            dir=str(path.parent),
        )
        tmp_path = Path(tmp_name)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(json.dumps(state, indent=2, ensure_ascii=False, sort_keys=True) + "\n")
            handle.flush()
            os.fsync(handle.fileno())
        if os.name != "nt":
            with contextlib.suppress(OSError):
                os.chmod(tmp_path, 0o600)
        for attempt in range(1, _IO_ATTEMPTS + 1):
            try:
                os.replace(tmp_path, path)
                return
            except PermissionError:
                if attempt == _IO_ATTEMPTS:
                    raise
                time.sleep(_IO_RETRY_SECONDS)
    except OSError as exc:
        if tmp_path is not None:
            with contextlib.suppress(OSError):
                tmp_path.unlink()
        raise RemoteSessionStateError(
            "REMOTE_STATE_WRITE_FAILED", "Remote session state could not be saved."
        ) from exc


def read_remote_session_state() -> dict[str, Any] | None:
    """Read the shared state under the lock; ``None`` when there is none yet."""
    path = remote_sessions_path()
    if path is None:
        return None
    with _remote_state_lock(path, "REMOTE_STATE_READ_FAILED"):
        return _read_state_file(path)


def update_remote_session_state(
    mutator: Callable[[dict[str, Any] | None], tuple[dict[str, Any], _T]],
) -> _T:
    """Run one read -> *mutator* -> atomic replace under the cross-process lock.

    *mutator* receives the current state (``None`` when absent) and returns
    ``(new_state, result)``.  *result* is returned only once *new_state* is on
    disk; an unchanged state is not rewritten.  The mutator must not call back
    into these helpers (the lock is not re-entrant).
    """
    path = remote_sessions_path()
    if path is None:
        raise RemoteSessionStateError(
            "REMOTE_STATE_WRITE_FAILED", "No remote session state path is configured."
        )
    with _remote_state_lock(path, "REMOTE_STATE_WRITE_FAILED"):
        current = _read_state_file(path)
        before = copy.deepcopy(current)
        state, result = mutator(current)
        if state != before:
            _write_state_file(path, state)
        return result


def load_remote_session_state() -> dict[str, Any] | None:
    """Alias of :func:`read_remote_session_state`."""
    return read_remote_session_state()


def save_remote_session_state(state: dict[str, Any]) -> None:
    """Overwrite the shared state; raises when the write does not commit.

    A no-op only when no state path is configured (in-memory store).
    """
    path = remote_sessions_path()
    if path is None:
        return
    with _remote_state_lock(path, "REMOTE_STATE_WRITE_FAILED"):
        _write_state_file(path, state)
