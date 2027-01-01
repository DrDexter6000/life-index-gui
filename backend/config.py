"""Backend configuration — loaded from environment variables with sensible defaults."""

import json
import os
from pathlib import Path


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
# CLIAdapter passes it through to CLI subprocesses so the CLI can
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
