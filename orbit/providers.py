"""Thin async streaming LLM provider layer for Orbit.

Supports two stable wire protocols via official SDKs:
- `openai`: `AsyncOpenAI` (covers OpenAI, DeepSeek, Gemini OpenAI-compat,
  Z.ai API, OpenRouter, and local Ollama/vLLM servers).
- `anthropic`: `AsyncAnthropic` (native Anthropic Messages API).
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
from typing import Any, AsyncIterator, Literal, Protocol

from anthropic import AsyncAnthropic
from openai import AsyncOpenAI

from orbit.config import OrbitConfig

ToolChoiceMode = Literal["auto", "required", "none"]

_ANTHROPIC_THINKING_BUDGETS: dict[str, int] = {
    "low": 2048,
    "medium": 6144,
    "high": 12288,
    "max": 24576,
}


@dataclass(frozen=True)
class ToolCallRequest:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class UsageInfo:
    """Normalized per-turn token accounting across OpenAI-compat & Anthropic providers."""

    total_input_tokens: int = 0
    output_tokens: int = 0
    cached_input_tokens: int = 0
    cache_creation_tokens: int = 0

    def to_dict(self) -> dict[str, int]:
        return {
            "total_input_tokens": self.total_input_tokens,
            "output_tokens": self.output_tokens,
            "cached_input_tokens": self.cached_input_tokens,
            "cache_creation_tokens": self.cache_creation_tokens,
        }


@dataclass(frozen=True)
class ProviderEvent:
    kind: str  # "delta" | "tool_calls" | "usage" | "done"
    text: str = ""
    tool_calls: list[ToolCallRequest] = field(default_factory=list)
    usage: UsageInfo | None = None


class OrbitProvider(Protocol):
    async def stream_turn(
        self,
        *,
        system_prompt: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        allow_tools: bool = True,
        tool_choice: ToolChoiceMode | None = None,
    ) -> AsyncIterator[ProviderEvent]: ...


def _parse_json_args(raw: str) -> dict[str, Any]:
    cleaned = (raw or "").strip()
    if not cleaned:
        return {}
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        return {}


class OpenAICompatProvider:
    """Async streaming client for OpenAI Chat Completions & compatible endpoints."""

    def __init__(self, config: OrbitConfig) -> None:
        self._model = config.model
        self._reasoning_effort = config.reasoning_effort
        self._client = AsyncOpenAI(
            api_key=config.api_key or "orbit-local-key",
            base_url=config.base_url,
            timeout=90.0,
            max_retries=1,
        )

    async def stream_turn(
        self,
        *,
        system_prompt: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        allow_tools: bool = True,
        tool_choice: ToolChoiceMode | None = None,
    ) -> AsyncIterator[ProviderEvent]:
        effective_choice: ToolChoiceMode = tool_choice or ("auto" if allow_tools else "none")
        wire_messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}, *messages]
        wire_tools = [
            {
                "type": "function",
                "function": {
                    "name": t["name"],
                    "description": t["description"],
                    "parameters": t["parameters"],
                },
            }
            for t in tools
        ]

        kwargs: dict[str, Any] = {
            "model": self._model,
            "messages": wire_messages,
            "stream": True,
            "stream_options": {"include_usage": True},
        }
        if self._reasoning_effort != "default":
            kwargs["reasoning_effort"] = "high" if self._reasoning_effort == "max" else self._reasoning_effort
        if wire_tools:
            # Keep `tools` identical across rounds (protecting prefix KV cache);
            # control invocation via `tool_choice` instead of dropping tools.
            kwargs["tools"] = wire_tools
            kwargs["tool_choice"] = effective_choice

        stream = None
        for _ in range(4):
            try:
                stream = await self._client.chat.completions.create(**kwargs)
                break
            except Exception as exc:
                err_lower = str(exc).lower()
                if "stream_options" in kwargs and ("stream_options" in err_lower or "extra_forbidden" in err_lower):
                    kwargs.pop("stream_options", None)
                    continue
                if "reasoning_effort" in kwargs and (
                    "reasoning_effort" in err_lower
                    or "reasoning" in err_lower
                    or "unsupported" in err_lower
                    or "unknown parameter" in err_lower
                    or "invalid" in err_lower
                ):
                    kwargs.pop("reasoning_effort", None)
                    continue
                if kwargs.get("tool_choice") == "required" and (
                    "tool_choice" in err_lower or "required" in err_lower
                ):
                    kwargs["tool_choice"] = "auto"
                    continue
                raise
        assert stream is not None

        pending_calls: dict[int, dict[str, str]] = {}
        final_usage: UsageInfo | None = None

        async for chunk in stream:
            chunk_usage = getattr(chunk, "usage", None)
            if chunk_usage is not None:
                prompt_tokens = int(getattr(chunk_usage, "prompt_tokens", 0) or 0)
                completion_tokens = int(getattr(chunk_usage, "completion_tokens", 0) or 0)
                details = getattr(chunk_usage, "prompt_tokens_details", None)
                cached = int(
                    getattr(details, "cached_tokens", 0)
                    or getattr(chunk_usage, "prompt_cache_hit_tokens", 0)
                    or 0
                )
                final_usage = UsageInfo(
                    total_input_tokens=prompt_tokens,
                    output_tokens=completion_tokens,
                    cached_input_tokens=cached,
                )
            if not chunk.choices:
                continue
            delta = chunk.choices[0].delta
            if delta is None:
                continue
            if delta.content:
                yield ProviderEvent(kind="delta", text=delta.content)
            if delta.tool_calls:
                for tc in delta.tool_calls:
                    idx = tc.index if tc.index is not None else 0
                    slot = pending_calls.setdefault(idx, {"id": "", "name": "", "arguments": ""})
                    if tc.id:
                        slot["id"] = tc.id
                    if tc.function:
                        if tc.function.name:
                            slot["name"] += tc.function.name
                        if tc.function.arguments:
                            slot["arguments"] += tc.function.arguments

        if final_usage is not None:
            yield ProviderEvent(kind="usage", usage=final_usage)

        if pending_calls:
            calls = [
                ToolCallRequest(
                    id=slot["id"] or f"call_{idx}",
                    name=slot["name"],
                    arguments=_parse_json_args(slot["arguments"]),
                )
                for idx, slot in sorted(pending_calls.items())
                if slot["name"]
            ]
            if calls:
                yield ProviderEvent(kind="tool_calls", tool_calls=calls)
                return

        yield ProviderEvent(kind="done")


class AnthropicMessagesProvider:
    """Async streaming client for native Anthropic Messages API."""

    def __init__(self, config: OrbitConfig) -> None:
        self._model = config.model
        self._reasoning_effort = config.reasoning_effort
        kwargs: dict[str, Any] = {"api_key": config.api_key, "timeout": 90.0, "max_retries": 1}
        if config.base_url:
            kwargs["base_url"] = config.base_url
        self._client = AsyncAnthropic(**kwargs)

    @staticmethod
    def _to_anthropic_messages(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        converted: list[dict[str, Any]] = []
        for msg in messages:
            role = msg.get("role")
            if role == "tool":
                converted.append(
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "tool_result",
                                "tool_use_id": msg.get("tool_call_id", "call_0"),
                                "content": str(msg.get("content", "")),
                            }
                        ],
                    }
                )
            elif role == "assistant" and msg.get("tool_calls"):
                blocks: list[dict[str, Any]] = []
                if msg.get("content"):
                    blocks.append({"type": "text", "text": str(msg["content"])})
                for tc in msg["tool_calls"]:
                    fn = tc.get("function") or {}
                    blocks.append(
                        {
                            "type": "tool_use",
                            "id": tc.get("id", "call_0"),
                            "name": fn.get("name", ""),
                            "input": _parse_json_args(fn.get("arguments", "{}")),
                        }
                    )
                converted.append({"role": "assistant", "content": blocks})
            else:
                converted.append({"role": role, "content": str(msg.get("content", ""))})
        return converted

    async def stream_turn(
        self,
        *,
        system_prompt: str,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        allow_tools: bool = True,
        tool_choice: ToolChoiceMode | None = None,
    ) -> AsyncIterator[ProviderEvent]:
        effective_choice: ToolChoiceMode = tool_choice or ("auto" if allow_tools else "none")
        wire_tools = [
            {
                "name": t["name"],
                "description": t["description"],
                "input_schema": t["parameters"],
            }
            for t in tools
        ]
        if wire_tools:
            # Mark the end of the static tool prefix for Anthropic prompt caching.
            wire_tools[-1] = {**wire_tools[-1], "cache_control": {"type": "ephemeral"}}

        anth_messages = self._to_anthropic_messages(messages)

        kwargs: dict[str, Any] = {
            "model": self._model,
            "max_tokens": 2048,
            "system": [
                {
                    "type": "text",
                    "text": system_prompt,
                    "cache_control": {"type": "ephemeral"},
                }
            ],
            "messages": anth_messages,
        }
        # Anthropic disallows extended thinking combined with forced tool_choice={"type": "any"}.
        budget = _ANTHROPIC_THINKING_BUDGETS.get(self._reasoning_effort)
        if budget and effective_choice != "required":
            kwargs["thinking"] = {"type": "enabled", "budget_tokens": budget}
            kwargs["max_tokens"] = max(4096, budget + 2048)

        if wire_tools:
            # Keep tools intact across rounds to preserve prefix cache; control via tool_choice.
            kwargs["tools"] = wire_tools
            anth_choice = "any" if effective_choice == "required" else effective_choice
            kwargs["tool_choice"] = {"type": anth_choice}

        try:
            async with self._client.messages.stream(**kwargs) as stream:
                async for event in stream:
                    if event.type == "content_block_delta" and getattr(event.delta, "type", "") == "text_delta":
                        text = getattr(event.delta, "text", "")
                        if text:
                            yield ProviderEvent(kind="delta", text=text)
                final_msg = await stream.get_final_message()
        except Exception as exc:
            if "thinking" in kwargs and "thinking" in str(exc).lower():
                kwargs.pop("thinking", None)
                kwargs["max_tokens"] = 2048
                async with self._client.messages.stream(**kwargs) as stream:
                    async for event in stream:
                        if event.type == "content_block_delta" and getattr(event.delta, "type", "") == "text_delta":
                            text = getattr(event.delta, "text", "")
                            if text:
                                yield ProviderEvent(kind="delta", text=text)
                    final_msg = await stream.get_final_message()
            else:
                raise

        usage_obj = getattr(final_msg, "usage", None)
        if usage_obj is not None:
            # Anthropic `input_tokens` excludes cache reads and cache writes — sum all three
            # to report true total context window consumption.
            uncached_in = int(getattr(usage_obj, "input_tokens", 0) or 0)
            cache_read = int(getattr(usage_obj, "cache_read_input_tokens", 0) or 0)
            cache_create = int(getattr(usage_obj, "cache_creation_input_tokens", 0) or 0)
            output_tokens = int(getattr(usage_obj, "output_tokens", 0) or 0)
            yield ProviderEvent(
                kind="usage",
                usage=UsageInfo(
                    total_input_tokens=uncached_in + cache_read + cache_create,
                    output_tokens=output_tokens,
                    cached_input_tokens=cache_read,
                    cache_creation_tokens=cache_create,
                ),
            )

        tool_calls = [
            ToolCallRequest(
                id=block.id,
                name=block.name,
                arguments=dict(block.input) if isinstance(block.input, dict) else {},
            )
            for block in final_msg.content
            if getattr(block, "type", "") == "tool_use"
        ]
        if tool_calls:
            yield ProviderEvent(kind="tool_calls", tool_calls=tool_calls)
            return
        yield ProviderEvent(kind="done")


def create_provider(config: OrbitConfig) -> OrbitProvider:
    if config.provider == "anthropic":
        return AnthropicMessagesProvider(config)
    return OpenAICompatProvider(config)
