"""Orbit Companion FastAPI daemon implementing `docs/HOST_AGENT_HANDOFF.md` 1:1.

Endpoints:
- `GET /health` -> cached `gui.host_agent.health.v1` (<50ms, never calls LLM)
- `POST /query/stream` -> verbatim SSE (`status`, `evidence`, `delta`, `final`, `error`)
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
import logging
from typing import Any, AsyncIterator
import uuid

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from orbit.config import (
    OrbitConfig,
    default_orbit_config_path,
    load_orbit_config,
    normalize_reasoning_effort,
    save_orbit_config,
)
from orbit.ledger import (
    ConversationStore,
    build_query_response_v1,
    contains_raw_tool_markup,
    describe_tool_call,
    extract_evidence_from_tool_result,
    extract_mentioned_rel_paths,
    strip_raw_tool_markup,
)
from orbit.modules import compose_metadata_prompt, compose_search_prompt, resolve_module
from orbit.providers import OrbitProvider, create_provider
from orbit.tool_channel import MAX_TOOL_RESULT_CHARS, LifeIndexToolChannel, fit_search_page

logger = logging.getLogger("orbit.app")

SSE_HEADERS = {
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}


class QueryStreamRequest(BaseModel):
    query: str
    module: str = "search"
    conversation_id: str | None = None
    request_id: str | None = None
    context: dict[str, Any] = Field(default_factory=dict)


class OrbitConfigUpdateRequest(BaseModel):
    provider: str = "openai"
    model: str
    base_url: str | None = None
    api_key: str | None = None
    clear_api_key: bool = False
    reasoning_effort: str = "default"


class MetadataProposeRequest(BaseModel):
    request_id: str | None = None
    draft: dict[str, Any] = Field(default_factory=dict)
    policy: dict[str, Any] = Field(default_factory=lambda: {"preserve_user_fields": True})


_METADATA_STRING_FIELDS = frozenset({"title", "abstract", "project"})
_METADATA_LIST_FIELDS = frozenset({"topics", "moods", "people", "tags", "links"})
_METADATA_ALLOWED_FIELDS = _METADATA_STRING_FIELDS | _METADATA_LIST_FIELDS
_MAX_METADATA_DRAFT_CHARS = 40_000


def _draft_field_has_value(draft: dict[str, Any], key: str) -> bool:
    candidates = [key]
    if key == "topics":
        candidates.append("topic")
    elif key == "moods":
        candidates.append("mood")
    for name in candidates:
        val = draft.get(name)
        if isinstance(val, str) and val.strip():
            return True
        if isinstance(val, list) and any(isinstance(x, str) and x.strip() for x in val):
            return True
    return False


def _extract_json_object(raw_text: str) -> dict[str, Any] | None:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        lines = cleaned.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        cleaned = "\n".join(lines).strip()
    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        try:
            parsed = json.loads(cleaned[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            return None
    return None


def _coerce_metadata_fields(
    raw_obj: dict[str, Any],
    *,
    draft: dict[str, Any],
    preserve_user_fields: bool,
) -> dict[str, dict[str, Any]]:
    source = raw_obj.get("fields") if isinstance(raw_obj.get("fields"), dict) else raw_obj
    proposed: dict[str, dict[str, Any]] = {}
    for key, raw_val in source.items():
        if key not in _METADATA_ALLOWED_FIELDS:
            continue
        if preserve_user_fields and _draft_field_has_value(draft, key):
            continue
        val = raw_val.get("value") if isinstance(raw_val, dict) and "value" in raw_val else raw_val
        rationale = raw_val.get("rationale") if isinstance(raw_val, dict) and isinstance(raw_val.get("rationale"), str) else None
        if key in _METADATA_STRING_FIELDS:
            if not isinstance(val, str):
                continue
            text = val.strip()
            if not text:
                continue
            if key == "title" and len(text) > 20:
                text = text[:20].rstrip()
            coerced: Any = text
        else:
            if isinstance(val, str):
                items = [part.strip() for part in val.replace("，", ",").split(",") if part.strip()]
            elif isinstance(val, list):
                items = [str(part).strip() for part in val if isinstance(part, str) and part.strip()]
            else:
                continue
            if key == "topics":
                allowed_topics = {"work", "learn", "health", "relation", "think", "create", "life"}
                items = [t.lower() for t in items if t.lower() in allowed_topics]
            deduped: list[str] = []
            for item in items:
                if item not in deduped:
                    deduped.append(item)
            if not deduped:
                continue
            coerced = deduped[:5]
        entry: dict[str, Any] = {
            "value": coerced,
            "field_source": "orbit-companion",
            "confidence": 0.85,
            "evidence_spans": [],
        }
        if rationale:
            entry["rationale"] = rationale
        proposed[key] = entry
    return proposed


def _sse_frame(event_name: str, payload: Any) -> str:
    """Serialize one complete SSE frame (never half-written)."""
    encoded = json.dumps(payload, ensure_ascii=False)
    return f"event: {event_name}\ndata: {encoded}\n\n"


def create_orbit_app(
    *,
    config: OrbitConfig | None = None,
    tool_channel: LifeIndexToolChannel | None = None,
    provider: OrbitProvider | None = None,
) -> FastAPI:
    state: dict[str, Any] = {
        "cfg": config or load_orbit_config(),
        "provider": provider,
        "custom_provider": provider is not None,
    }
    if state["provider"] is None and state["cfg"].provider_configured:
        state["provider"] = create_provider(state["cfg"])

    channel = tool_channel or LifeIndexToolChannel(
        cli_command=state["cfg"].cli_command,
        mcp_command=state["cfg"].mcp_command,
    )
    conversations = ConversationStore(
        max_conversations=state["cfg"].max_conversations,
        ttl_seconds=state["cfg"].conversation_ttl_seconds,
        max_turns=state["cfg"].max_turns_per_conversation,
    )

    def _public_config_payload() -> dict[str, Any]:
        cur: OrbitConfig = state["cfg"]
        return {
            "provider": cur.provider,
            "model": cur.model,
            "base_url": cur.base_url or "",
            "api_key_set": bool(cur.api_key),
            "provider_configured": cur.provider_configured,
            "reasoning_effort": cur.reasoning_effort,
            "config_path": str(default_orbit_config_path()),
        }

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if not channel.is_ready:
            await channel.start()
        try:
            yield
        finally:
            await channel.stop()

    app = FastAPI(title="Life Index Orbit Companion", version="1.0.0", lifespan=lifespan)

    @app.get("/config")
    async def get_config() -> dict[str, Any]:
        """Return non-secret Orbit provider config (never echoes raw API key)."""
        return _public_config_payload()

    @app.put("/config")
    async def put_config(body: OrbitConfigUpdateRequest) -> JSONResponse:
        """Persist provider config to user-local JSON and hot-reload in-process (no restart)."""
        model_val = body.model.strip()
        if not model_val:
            return JSONResponse(
                status_code=400,
                content={"code": "VALIDATION_ERROR", "message": "Model name must not be empty."},
            )
        normalized_effort = normalize_reasoning_effort(body.reasoning_effort)
        prev_cfg: OrbitConfig = state["cfg"]
        save_orbit_config(
            provider=body.provider,
            model=model_val,
            base_url=body.base_url,
            api_key=body.api_key,
            clear_api_key=body.clear_api_key,
            reasoning_effort=normalized_effort,
        )
        reloaded = load_orbit_config()
        # Honor explicit config-file values immediately even if an older env var was unset
        effective_provider = "anthropic" if body.provider.strip().lower() == "anthropic" else "openai"
        effective_base_url = body.base_url.strip().rstrip("/") if body.base_url and body.base_url.strip() else None
        effective_api_key = (
            ""
            if body.clear_api_key
            else (body.api_key.strip() if body.api_key and body.api_key.strip() else reloaded.api_key)
        )
        new_cfg = OrbitConfig(
            host=reloaded.host,
            port=reloaded.port,
            provider=effective_provider,
            model=model_val,
            api_key=effective_api_key,
            base_url=effective_base_url,
            cli_command=reloaded.cli_command,
            mcp_command=reloaded.mcp_command,
            max_tool_rounds=reloaded.max_tool_rounds,
            conversation_ttl_seconds=reloaded.conversation_ttl_seconds,
            max_conversations=reloaded.max_conversations,
            max_turns_per_conversation=reloaded.max_turns_per_conversation,
            reasoning_effort=normalized_effort,
        )
        state["cfg"] = new_cfg
        if (
            prev_cfg.provider != new_cfg.provider
            or prev_cfg.model != new_cfg.model
            or prev_cfg.reasoning_effort != new_cfg.reasoning_effort
        ):
            conversations.clear()
        if not state["custom_provider"]:
            state["provider"] = create_provider(new_cfg) if new_cfg.provider_configured else None
        if not channel.is_ready:
            await channel.start()
        return JSONResponse(status_code=200, content=_public_config_payload())

    @app.post("/conversations/reset")
    async def reset_conversations() -> dict[str, Any]:
        """Clear all in-memory conversation history and provenance ledgers."""
        cleared = conversations.clear()
        return {"cleared": cleared}

    @app.get("/health")
    async def get_health() -> dict[str, Any]:
        """Cached health readiness check — responds immediately, never calls the LLM."""
        cur: OrbitConfig = state["cfg"]
        provider_ok = state["provider"] is not None and (state["custom_provider"] or cur.provider_configured)
        tools_ok = channel.is_ready
        ready = provider_ok and tools_ok
        degraded = not ready

        if ready:
            mode = "READY"
            reason = "configured"
        elif not provider_ok:
            mode = "NOT_CONFIGURED"
            reason = "orbit_api_key_or_model_missing"
        else:
            mode = "DEGRADED"
            reason = channel.last_error or "life_index_tool_channel_unavailable"

        return {
            "schema_version": "gui.host_agent.health.v1",
            "running": True,
            "ready": ready,
            "degraded": degraded,
            "mode": mode,
            "reason": reason,
            "runtime": {
                "kind": "orbit-companion",
                "interface_version": "v1",
                "provider": cur.provider,
                "model": cur.model,
                "tool_transport": channel.transport,
                "tool_schema_source": channel.schema_source,
                "skill_loaded": bool(channel.skill_text),
            },
            "checks": [
                {"name": "provider_config", "ok": provider_ok, "detail": cur.provider},
                {"name": "life_index_tools", "ok": tools_ok, "detail": channel.transport},
            ],
        }

    @app.post("/metadata/propose")
    async def propose_metadata(body: MetadataProposeRequest) -> JSONResponse:
        """Propose canonical journal metadata (`gui.host_agent.metadata_proposal.v1`)."""
        cur_provider: OrbitProvider | None = state["provider"]
        preserve_user_fields = bool(body.policy.get("preserve_user_fields", True))
        policy_out = {"preserve_user_fields": preserve_user_fields}

        if cur_provider is None:
            return JSONResponse(
                status_code=200,
                content={
                    "schema_version": "gui.host_agent.metadata_proposal.v1",
                    "request_id": body.request_id,
                    "mode": "UNAVAILABLE",
                    "reason": "orbit_provider_not_configured",
                    "fields": {},
                    "warnings": [],
                    "policy": policy_out,
                },
            )

        content_text = str(body.draft.get("content") or "").strip()
        title_text = str(body.draft.get("title") or "").strip()
        if not content_text and not title_text:
            return JSONResponse(
                status_code=200,
                content={
                    "schema_version": "gui.host_agent.metadata_proposal.v1",
                    "request_id": body.request_id,
                    "mode": "UNAVAILABLE",
                    "reason": "draft_content_empty",
                    "fields": {},
                    "warnings": [],
                    "policy": policy_out,
                },
            )

        draft_payload: dict[str, Any] = {
            "title": title_text,
            "content": content_text[:_MAX_METADATA_DRAFT_CHARS],
            "date": str(body.draft.get("date") or ""),
            "existing_fields": {
                k: body.draft.get(k)
                for k in _METADATA_ALLOWED_FIELDS
                if _draft_field_has_value(body.draft, k)
            },
        }
        if len(content_text) > _MAX_METADATA_DRAFT_CHARS:
            draft_payload["content_truncated"] = True
            draft_payload["original_length"] = len(content_text)

        user_prompt = json.dumps(
            {
                "draft": draft_payload,
                "preserve_user_fields": preserve_user_fields,
            },
            ensure_ascii=False,
        )

        collected: list[str] = []
        metadata_prompt = compose_metadata_prompt(channel.skill_text)
        try:
            async for event in cur_provider.stream_turn(
                system_prompt=metadata_prompt,
                messages=[{"role": "user", "content": user_prompt}],
                tools=[],
            ):
                if event.kind == "delta" and event.text:
                    collected.append(event.text)
        except Exception as exc:
            logger.exception("Orbit metadata proposal failed")
            return JSONResponse(
                status_code=200,
                content={
                    "schema_version": "gui.host_agent.metadata_proposal.v1",
                    "request_id": body.request_id,
                    "mode": "UNAVAILABLE",
                    "reason": f"orbit_metadata_exception:{type(exc).__name__}",
                    "fields": {},
                    "warnings": [],
                    "policy": policy_out,
                },
            )

        parsed = _extract_json_object("".join(collected))
        fields = (
            _coerce_metadata_fields(
                parsed,
                draft=body.draft,
                preserve_user_fields=preserve_user_fields,
            )
            if parsed
            else {}
        )
        if not fields:
            return JSONResponse(
                status_code=200,
                content={
                    "schema_version": "gui.host_agent.metadata_proposal.v1",
                    "request_id": body.request_id,
                    "mode": "UNAVAILABLE",
                    "reason": "no_applicable_metadata_fields",
                    "fields": {},
                    "warnings": [],
                    "policy": policy_out,
                },
            )

        return JSONResponse(
            status_code=200,
            content={
                "schema_version": "gui.host_agent.metadata_proposal.v1",
                "request_id": body.request_id,
                "mode": "PROPOSED",
                "reason": "orbit-metadata-proposed",
                "fields": fields,
                "warnings": [],
                "policy": policy_out,
            },
        )

    @app.post("/query/stream")
    async def post_query_stream(body: QueryStreamRequest, request: Request):
        cur: OrbitConfig = state["cfg"]
        active_provider: OrbitProvider | None = state["provider"]
        query = body.query.strip()
        if not query:
            return JSONResponse(
                status_code=400,
                content={"code": "VALIDATION_ERROR", "message": "Query must not be empty."},
            )

        module_spec = resolve_module(body.module)
        if module_spec is None:
            return JSONResponse(
                status_code=400,
                content={
                    "code": "UNKNOWN_MODULE",
                    "message": f"Unsupported Orbit module: {body.module!r}",
                },
            )

        if active_provider is None:
            return JSONResponse(
                status_code=503,
                content={
                    "code": "PROVIDER_NOT_CONFIGURED",
                    "message": "Orbit model provider is not configured (set ORBIT_API_KEY / DEEPSEEK_API_KEY / OPENAI_API_KEY / ANTHROPIC_API_KEY or local ORBIT_BASE_URL).",
                },
            )

        request_id = body.request_id or f"req_{uuid.uuid4().hex[:12]}"
        conversation_id = body.conversation_id or f"conv_{uuid.uuid4().hex[:12]}"

        async def event_stream() -> AsyncIterator[str]:
            session, existed = conversations.get_or_create(conversation_id)
            session.ledger.begin_turn()
            tool_trace: list[dict[str, Any]] = []

            yield _sse_frame(
                "status",
                {
                    "phase": "connecting",
                    "message": "已接通 Orbit 伴生服务" if existed or not body.conversation_id else "已开启新对话会话",
                },
            )

            await channel.recover_mcp()
            if not channel.is_ready:
                await channel.start()
            if not channel.is_ready:
                yield _sse_frame(
                    "error",
                    {
                        "code": "TOOL_CHANNEL_UNAVAILABLE",
                        "message": "无法连接到本机 Life Index 只读检索通道。",
                    },
                )
                return

            tool_schemas = channel.schemas_for_module(module_spec.allowed_tools)
            search_prompt = compose_search_prompt(channel.skill_text)
            working_messages: list[dict[str, Any]] = [*session.messages, {"role": "user", "content": query}]
            final_round_text = ""
            max_rounds = min(cur.max_tool_rounds, module_spec.max_tool_rounds)
            has_prior_evidence = len(session.ledger.all_evidence()) > 0
            recovery_used = False

            try:
                for round_idx in range(max_rounds + 1):
                    if await request.is_disconnected():
                        return

                    yield _sse_frame(
                        "status",
                        {
                            "phase": "planning" if round_idx == 0 else "answering",
                            "message": "正在想该查什么" if round_idx == 0 else "正在整理读到的内容",
                        },
                    )

                    # Keep `tools` identical across rounds to preserve provider prefix KV cache.
                    # Round 0 on an empty ledger requires tool retrieval; follow-ups use auto,
                    # with a single required recovery round if the model answers without tools
                    # or verified session citations.
                    allow_round_tools = round_idx < max_rounds
                    if not allow_round_tools:
                        round_tool_choice = "none"
                        working_messages.append(
                            {
                                "role": "user",
                                "content": (
                                    "档案检索轮次已达上限，工具调用通道现已关闭。"
                                    "请严禁输出任何工具调用、DSML 或 XML 标签；"
                                    "请直接根据上方已查到的档案证据，用清晰中文先给结论再列要点，并用 [[cite:rel_path]] 只引用真正符合条件的依据（不要引用排查后被排除的无关条目）；"
                                    "如果尚未查遍全部月份或条目，必须明确交代已查范围与未覆盖范围，绝不要断言“整个档案只有/仅有……”。"
                                ),
                            }
                        )
                    elif tool_schemas and (
                        (round_idx == 0 and not has_prior_evidence) or recovery_used
                    ):
                        round_tool_choice = "required"
                    else:
                        round_tool_choice = "auto"

                    round_text: list[str] = []
                    requested_calls = []
                    should_stream_deltas = round_tool_choice != "required"
                    leaked_markup_detected = False

                    async for event in active_provider.stream_turn(
                        system_prompt=search_prompt,
                        messages=working_messages,
                        tools=tool_schemas,
                        allow_tools=allow_round_tools,
                        tool_choice=round_tool_choice,
                    ):
                        if await request.is_disconnected():
                            return
                        if event.kind == "delta" and event.text:
                            round_text.append(event.text)
                            joined_so_far = "".join(round_text)
                            if not leaked_markup_detected and contains_raw_tool_markup(joined_so_far):
                                leaked_markup_detected = True
                            if should_stream_deltas and not leaked_markup_detected:
                                yield _sse_frame("delta", {"text": event.text})
                        elif event.kind == "tool_calls" and allow_round_tools:
                            requested_calls = event.tool_calls
                            break

                    if not requested_calls:
                        raw_candidate = "".join(round_text).strip()
                        candidate_text = strip_raw_tool_markup(raw_candidate)
                        if (leaked_markup_detected or contains_raw_tool_markup(raw_candidate)) and len(candidate_text) < 20:
                            # Some OpenAI-compat models (e.g. DeepSeek with tool_choice="none")
                            # leak raw DSML tool-call markup into text when tools stay attached.
                            # Recover with one clean synthesis call with tools=[] so the model
                            # must respond in clean natural language from gathered evidence.
                            yield _sse_frame(
                                "status",
                                {"phase": "answering", "message": "正在重新整理回答"},
                            )
                            retry_messages = [
                                *working_messages,
                                {
                                    "role": "user",
                                    "content": (
                                        "请仅用自然语言中文直接总结上方已检索到的档案记录（结论先行、附 [[cite:rel_path]] 引用），"
                                        "绝对不要输出任何工具调用语法、DSML 或 XML 标签。"
                                    ),
                                },
                            ]
                            retry_chunks: list[str] = []
                            async for retry_event in active_provider.stream_turn(
                                system_prompt=search_prompt,
                                messages=retry_messages,
                                tools=[],
                                allow_tools=False,
                                tool_choice=None,
                            ):
                                if await request.is_disconnected():
                                    return
                                if retry_event.kind == "delta" and retry_event.text:
                                    retry_chunks.append(retry_event.text)
                                    if not contains_raw_tool_markup("".join(retry_chunks)):
                                        yield _sse_frame("delta", {"text": retry_event.text})
                            candidate_text = strip_raw_tool_markup("".join(retry_chunks))

                        cited_prior = session.ledger.resolve_cited(extract_mentioned_rel_paths(candidate_text))
                        if (
                            not tool_trace
                            and not cited_prior
                            and allow_round_tools
                            and bool(tool_schemas)
                            and not recovery_used
                        ):
                            # Model attempted to answer a follow-up from memory without calling tools
                            # or citing any verified prior record: trigger one mandatory retrieval round.
                            recovery_used = True
                            working_messages.append(
                                {
                                    "role": "user",
                                    "content": (
                                        "请先调用只读检索工具（如 search 或 journal_get）核查真实档案记录，"
                                        "再基于工具返回的原文给出带 [[cite:rel_path]] 引用的回答。"
                                    ),
                                }
                            )
                            yield _sse_frame(
                                "status",
                                {"phase": "searching", "message": "正在翻日记核对"},
                            )
                            continue
                        final_round_text = candidate_text
                        break

                    # Record assistant tool-call message (tool-round text never pollutes final summary)
                    working_messages.append(
                        {
                            "role": "assistant",
                            "content": "".join(round_text) or None,
                            "tool_calls": [
                                {
                                    "id": tc.id,
                                    "type": "function",
                                    "function": {
                                        "name": tc.name,
                                        "arguments": json.dumps(tc.arguments, ensure_ascii=False),
                                    },
                                }
                                for tc in requested_calls
                            ],
                        }
                    )

                    for tc in requested_calls:
                        if await request.is_disconnected():
                            return
                        yield _sse_frame(
                            "status",
                            {
                                "phase": "searching",
                                "message": describe_tool_call(tc.name, tc.arguments, session.ledger),
                            },
                        )
                        try:
                            tool_result = await channel.call_tool(
                                tc.name,
                                tc.arguments,
                                module_allowed=module_spec.allowed_tools,
                            )
                        except PermissionError as exc:
                            tool_result = {"success": False, "error": {"code": "TOOL_FORBIDDEN", "message": str(exc)}}
                        except Exception as exc:
                            tool_result = {
                                "success": False,
                                "error": {"code": "TOOL_EXECUTION_FAILED", "message": type(exc).__name__},
                            }

                        if tc.name == "search":
                            tool_result = fit_search_page(tool_result)
                        extracted = extract_evidence_from_tool_result(tc.name, tool_result)
                        newly_verified = session.ledger.record(extracted)
                        if newly_verified:
                            yield _sse_frame(
                                "evidence",
                                [item.to_wire_dict() for item in session.ledger.turn_evidence()[:8]],
                            )

                        tool_trace.append(
                            {
                                "tool": tc.name,
                                "ok": bool(tool_result.get("success", True)),
                                "evidence_count": len(extracted),
                            }
                        )

                        serialized = json.dumps(tool_result, ensure_ascii=False)
                        if len(serialized) > MAX_TOOL_RESULT_CHARS:
                            serialized = serialized[:MAX_TOOL_RESULT_CHARS] + "...(truncated)"
                        working_messages.append(
                            {
                                "role": "tool",
                                "tool_call_id": tc.id,
                                "content": serialized,
                            }
                        )

                summary = final_round_text.strip()
                final_envelope = build_query_response_v1(
                    request_id=request_id,
                    conversation_id=conversation_id,
                    query=query,
                    summary=summary,
                    ledger=session.ledger,
                    tool_trace=tool_trace,
                )
                cited_paths = [
                    str(item.get("rel_path") or "")
                    for item in final_envelope.get("evidence", [])
                    if isinstance(item, dict) and item.get("rel_path")
                ]
                conversations.append_turn(
                    conversation_id,
                    query,
                    final_envelope["answer"]["summary"],
                    cited_paths=cited_paths,
                )
                yield _sse_frame("status", {"phase": "complete", "message": "检索完成"})
                yield _sse_frame("final", final_envelope)
            except asyncio.CancelledError:
                return
            except Exception as exc:
                logger.warning("Orbit stream failed (%s)", type(exc).__name__)
                yield _sse_frame(
                    "error",
                    {
                        "code": "ORBIT_UPSTREAM_ERROR",
                        "message": f"模型或检索服务异常（{type(exc).__name__}），请检查配置后重试。",
                    },
                )

        return StreamingResponse(event_stream(), media_type="text/event-stream", headers=SSE_HEADERS)

    return app


app = create_orbit_app()
