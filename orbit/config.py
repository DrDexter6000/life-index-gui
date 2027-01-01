"""Configuration loader for the Orbit companion daemon.

Reads provider settings from environment variables first, falling back to an
optional user-local JSON file (`~/.life-index-orbit/config.json`) that never
lives inside the Life Index archive or git repository.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DEFAULT_ORBIT_HOST = "127.0.0.1"
DEFAULT_ORBIT_PORT = 8791
DEFAULT_MAX_TOOL_ROUNDS = 6
DEFAULT_CONVERSATION_TTL_SECONDS = 3600
DEFAULT_MAX_CONVERSATIONS = 64
DEFAULT_MAX_TURNS_PER_CONVERSATION = 16
VALID_REASONING_EFFORTS = frozenset({"default", "low", "medium", "high", "max"})


def normalize_reasoning_effort(value: object) -> str:
    if not isinstance(value, str):
        return "default"
    cleaned = value.strip().lower()
    return cleaned if cleaned in VALID_REASONING_EFFORTS else "default"


def default_orbit_config_path() -> Path:
    override = os.environ.get("ORBIT_CONFIG_PATH", "").strip()
    if override:
        return Path(override)
    return Path.home() / ".life-index-orbit" / "config.json"


def _read_config_file(path: Path) -> dict[str, Any]:
    if not path.exists() or not path.is_file():
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        return raw if isinstance(raw, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def _pick_str(env_keys: tuple[str, ...], file_cfg: dict[str, Any], file_key: str, default: str = "") -> str:
    for key in env_keys:
        val = os.environ.get(key, "").strip()
        if val:
            return val
    raw = file_cfg.get(file_key)
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    return default


def _pick_int(env_key: str, file_cfg: dict[str, Any], file_key: str, default: int, minimum: int = 1) -> int:
    raw = os.environ.get(env_key, "").strip()
    if raw:
        try:
            return max(minimum, int(raw))
        except ValueError:
            return default
    fval = file_cfg.get(file_key)
    if isinstance(fval, int):
        return max(minimum, fval)
    return default


@dataclass(frozen=True)
class OrbitConfig:
    host: str
    port: int
    provider: str  # "openai" (covers DeepSeek / Gemini-compat / OpenRouter / Z.ai / Ollama) | "anthropic"
    model: str
    api_key: str
    base_url: str | None
    cli_command: str
    mcp_command: str | None
    max_tool_rounds: int
    conversation_ttl_seconds: int
    max_conversations: int
    max_turns_per_conversation: int
    reasoning_effort: str = "default"

    @property
    def is_local_ollama(self) -> bool:
        if not self.base_url:
            return False
        lowered = self.base_url.lower()
        return "127.0.0.1:11434" in lowered or "localhost:11434" in lowered

    @property
    def provider_configured(self) -> bool:
        if not self.model:
            return False
        if self.provider == "anthropic":
            return bool(self.api_key)
        # OpenAI-compatible allows keyless local servers (Ollama / vLLM / LM Studio)
        return bool(self.api_key or self.is_local_ollama or self.base_url)


def load_orbit_config(config_path: Path | None = None) -> OrbitConfig:
    """Load Orbit configuration from env vars + optional user-local config.json."""
    file_cfg = _read_config_file(config_path or default_orbit_config_path())

    provider = _pick_str(("ORBIT_PROVIDER",), file_cfg, "provider", "").lower()
    base_url = _pick_str(
        ("ORBIT_BASE_URL", "OPENAI_BASE_URL", "DEEPSEEK_BASE_URL"),
        file_cfg,
        "base_url",
        "",
    ) or None

    # Infer provider cleanly when user sets a single familiar API key
    if not provider:
        if os.environ.get("ANTHROPIC_API_KEY", "").strip() and not (
            os.environ.get("ORBIT_API_KEY", "").strip()
            or os.environ.get("OPENAI_API_KEY", "").strip()
            or os.environ.get("DEEPSEEK_API_KEY", "").strip()
        ):
            provider = "anthropic"
        else:
            provider = "openai"

    if provider == "anthropic":
        api_key = _pick_str(("ORBIT_API_KEY", "ANTHROPIC_API_KEY"), file_cfg, "api_key", "")
        default_model = "claude-sonnet-4-5"
    else:
        provider = "openai"
        api_key = _pick_str(
            ("ORBIT_API_KEY", "DEEPSEEK_API_KEY", "OPENAI_API_KEY"),
            file_cfg,
            "api_key",
            "",
        )
        if not base_url and os.environ.get("DEEPSEEK_API_KEY", "").strip() and not os.environ.get("OPENAI_API_KEY", "").strip():
            base_url = "https://api.deepseek.com"
            default_model = "deepseek-chat"
        else:
            default_model = "deepseek-chat" if (base_url and "deepseek" in base_url.lower()) else "gpt-4o-mini"

    model = _pick_str(("ORBIT_MODEL",), file_cfg, "model", default_model)
    reasoning_effort = normalize_reasoning_effort(
        _pick_str(("ORBIT_REASONING_EFFORT",), file_cfg, "reasoning_effort", "default")
    )
    host = _pick_str(("ORBIT_HOST",), file_cfg, "host", DEFAULT_ORBIT_HOST)
    port = _pick_int("ORBIT_PORT", file_cfg, "port", DEFAULT_ORBIT_PORT, minimum=1)
    cli_command = _pick_str(("LIFE_INDEX_CLI",), file_cfg, "cli_command", "life-index")
    mcp_command = _pick_str(("LIFE_INDEX_MCP_COMMAND",), file_cfg, "mcp_command", "") or None

    return OrbitConfig(
        host=host,
        port=port,
        provider=provider,
        model=model,
        api_key=api_key,
        base_url=base_url,
        cli_command=cli_command,
        mcp_command=mcp_command,
        max_tool_rounds=_pick_int("ORBIT_MAX_TOOL_ROUNDS", file_cfg, "max_tool_rounds", DEFAULT_MAX_TOOL_ROUNDS, minimum=1),
        conversation_ttl_seconds=_pick_int(
            "ORBIT_CONVERSATION_TTL_SECONDS",
            file_cfg,
            "conversation_ttl_seconds",
            DEFAULT_CONVERSATION_TTL_SECONDS,
            minimum=60,
        ),
        max_conversations=_pick_int("ORBIT_MAX_CONVERSATIONS", file_cfg, "max_conversations", DEFAULT_MAX_CONVERSATIONS, minimum=1),
        max_turns_per_conversation=_pick_int(
            "ORBIT_MAX_TURNS_PER_CONVERSATION",
            file_cfg,
            "max_turns_per_conversation",
            DEFAULT_MAX_TURNS_PER_CONVERSATION,
            minimum=1,
        ),
        reasoning_effort=reasoning_effort,
    )


def save_orbit_config(
    *,
    provider: str,
    model: str,
    base_url: str | None = None,
    api_key: str | None = None,
    clear_api_key: bool = False,
    reasoning_effort: str | None = None,
    config_path: Path | None = None,
) -> Path:
    """Persist Orbit provider config into user-local `~/.life-index-orbit/config.json`.

    Never writes into the git repo or Life Index archive. Preserves any existing
    saved `api_key` when `api_key` is omitted/blank unless `clear_api_key=True`.
    """
    target = config_path or default_orbit_config_path()
    existing = _read_config_file(target)
    updated: dict[str, Any] = dict(existing)

    cleaned_provider = "anthropic" if provider.strip().lower() == "anthropic" else "openai"
    updated["provider"] = cleaned_provider
    updated["model"] = model.strip()
    if base_url and base_url.strip():
        updated["base_url"] = base_url.strip().rstrip("/")
    else:
        updated.pop("base_url", None)

    if clear_api_key:
        updated.pop("api_key", None)
    elif api_key is not None and api_key.strip():
        updated["api_key"] = api_key.strip()

    if reasoning_effort is not None:
        normalized_effort = normalize_reasoning_effort(reasoning_effort)
        if normalized_effort == "default":
            updated.pop("reasoning_effort", None)
        else:
            updated["reasoning_effort"] = normalized_effort

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(updated, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return target
