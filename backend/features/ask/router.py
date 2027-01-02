"""Ultra-thin HTTP/SSE relay to the external always-warm Host Agent daemon.

Pure transport only: validate a query, relay it upstream, stream the
upstream SSE frames back verbatim with keep-alive heartbeats and
client-disconnect cancellation. Zero intelligence: no CLI tool calls, no
citation verification (the frontend verifies citations in parallel via
Reader ``batch-get``), no answer synthesis.
"""

from __future__ import annotations

import asyncio
import json
import os
from contextlib import suppress
from typing import Any, AsyncIterator, Literal
from urllib.parse import unquote

import httpx
from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

from backend.config import resolve_host_agent_url
from backend.core.security import (
    RoutePosture,
    apply_router_posture,
    is_remote_ai_disabled,
    is_remote_listener_mode,
    route_posture,
)
from backend.models.response import APIResponse

router = APIRouter(prefix="/ask", tags=["ask"])

DEFAULT_ASK_TIMEOUT_SECONDS = 120.0
MIN_ASK_TIMEOUT_SECONDS = 1.0
DEFAULT_ASK_HEARTBEAT_SECONDS = 15.0
MIN_ASK_HEARTBEAT_SECONDS = 0.05
HEALTH_PROBE_TIMEOUT_SECONDS = 5.0

SSE_MEDIA_TYPE = "text/event-stream"
SSE_RESPONSE_HEADERS = {
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
}
# Explicit header set: incoming Cookie/Authorization headers are never re-sent.
UPSTREAM_REQUEST_HEADERS = {"Accept": "text/event-stream", "Content-Type": "application/json"}


class AskStreamRequest(BaseModel):
    query: str
    module: str = "search"
    conversation_id: str | None = None
    request_id: str | None = None
    context: dict[str, Any] = Field(default_factory=dict)


class OrbitConfigRelayRequest(BaseModel):
    provider: str = "openai"
    model: str
    base_url: str | None = None
    api_key: str | None = None
    clear_api_key: bool = False
    reasoning_effort: str = "default"


class AskHealthData(BaseModel):
    """Ask relay connection status: a bare payload WITHOUT the API envelope."""

    state: Literal["ready", "not_configured", "configured_unreachable", "disabled_on_channel"]
    configured: bool
    ready: bool
    reason: str = Field(default_factory=str)
    runtime: Any = None


class OrbitCompanionConfig(BaseModel):
    """Non-secret Orbit companion provider config, relayed verbatim."""

    model_config = ConfigDict(extra="allow")

    provider: str
    model: str
    base_url: str
    api_key_set: bool
    provider_configured: bool
    reasoning_effort: str = Field(default_factory=str)
    config_path: str = Field(default_factory=str)


class OrbitResetData(BaseModel):
    """Result of clearing Orbit's in-memory conversations, relayed verbatim."""

    model_config = ConfigDict(extra="allow")

    cleared: bool | int = Field(default_factory=bool)


def get_ask_agent_url() -> str | None:
    """Configured Host Agent endpoint (stripped, no trailing slash) or None."""
    return resolve_host_agent_url()


def get_ask_timeout_seconds() -> float:
    """Upstream HTTP timeout in seconds (default 120, floored at 1)."""
    value = os.environ.get("LIFE_INDEX_HOST_AGENT_HTTP_TIMEOUT_SECONDS", "").strip()
    if not value:
        return DEFAULT_ASK_TIMEOUT_SECONDS
    try:
        return max(MIN_ASK_TIMEOUT_SECONDS, float(value))
    except ValueError:
        return DEFAULT_ASK_TIMEOUT_SECONDS


def get_ask_heartbeat_seconds() -> float:
    """SSE keep-alive interval in seconds (default 15, floored at 0.05)."""
    value = os.environ.get("LIFE_INDEX_ASK_HEARTBEAT_SECONDS", "").strip()
    if not value:
        return DEFAULT_ASK_HEARTBEAT_SECONDS
    try:
        return max(MIN_ASK_HEARTBEAT_SECONDS, float(value))
    except ValueError:
        return DEFAULT_ASK_HEARTBEAT_SECONDS


def _create_async_client(timeout: float) -> httpx.AsyncClient:
    """Fresh client — deliberately carries no cookies or auth headers."""
    return httpx.AsyncClient(timeout=timeout)


def _error(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=APIResponse.error_response(code, message).model_dump(),
    )


def _sse_error_frame(code: str, message: str, *, source: str = "transport") -> str:
    text = json.dumps({"code": code, "message": message, "source": source}, ensure_ascii=False)
    return f"event: error\ndata: {text}\n\n"


def _resolve_target_host_url(
    expected_host_agent_url: str | None,
) -> tuple[str | None, JSONResponse | None]:
    """Resolve the active host URL and reject stale requests targeting another host."""
    url = get_ask_agent_url()
    if url is None:
        return None, _error(503, "HOST_AGENT_NOT_CONFIGURED", "Host Agent 未配置。")
    if expected_host_agent_url is not None and expected_host_agent_url.strip():
        raw_expected = expected_host_agent_url.strip().rstrip("/")
        decoded_expected = unquote(raw_expected).strip().rstrip("/")
        if raw_expected != url and decoded_expected != url:
            return None, _error(
                409,
                "HOST_AGENT_CHANGED",
                "Host Agent 地址已变更，请刷新后重试。",
            )
    return url, None


@router.get("/health", response_model=AskHealthData, response_model_exclude_unset=True)
async def ask_health() -> dict[str, Any]:
    """Three-state connection status (+channel-disabled) for the ask relay."""
    if is_remote_listener_mode() and is_remote_ai_disabled():
        return {
            "state": "disabled_on_channel",
            "configured": get_ask_agent_url() is not None,
            "ready": False,
            "reason": "remote_channel_ai_disabled",
        }
    url = get_ask_agent_url()
    if url is None:
        return {
            "state": "not_configured",
            "configured": False,
            "ready": False,
            "reason": "host_agent_not_configured",
        }
    try:
        async with _create_async_client(timeout=HEALTH_PROBE_TIMEOUT_SECONDS) as client:
            probe = await client.get(f"{url}/health")
    except Exception as exc:  # network boundary — never leak internals
        return {
            "state": "configured_unreachable",
            "configured": True,
            "ready": False,
            "reason": f"host_agent_probe_failed:{type(exc).__name__}",
        }
    if probe.status_code // 100 != 2:
        return {
            "state": "configured_unreachable",
            "configured": True,
            "ready": False,
            "reason": f"host_agent_probe_status_{probe.status_code}",
        }
    try:
        payload = probe.json()
    except ValueError:
        payload = None
    if (
        isinstance(payload, dict)
        and payload.get("running") is True
        and payload.get("ready") is True
        and payload.get("degraded") is False
    ):
        return {
            "state": "ready",
            "configured": True,
            "ready": True,
            "runtime": payload.get("runtime"),
        }
    return {
        "state": "configured_unreachable",
        "configured": True,
        "ready": False,
        "reason": "host_agent_not_ready",
    }


@router.get("/orbit-config", response_model=APIResponse[OrbitCompanionConfig])
@route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
async def get_orbit_config_relay(
    x_expected_host_agent_url: str | None = Header(default=None, alias="X-Expected-Host-Agent-Url"),
) -> JSONResponse:
    """Desktop-only relay to fetch non-secret Orbit companion provider config."""
    if is_remote_listener_mode():
        return _error(403, "PUBLIC_LINK_AUTH_BLOCKED", "远程模式下不可读取或修改 Orbit 模型配置。")
    url, error_resp = _resolve_target_host_url(x_expected_host_agent_url)
    if error_resp is not None or url is None:
        return error_resp or _error(503, "HOST_AGENT_NOT_CONFIGURED", "Host Agent 未配置。")
    try:
        async with _create_async_client(timeout=HEALTH_PROBE_TIMEOUT_SECONDS) as client:
            resp = await client.get(f"{url}/config")
    except Exception:
        return _error(503, "HOST_AGENT_UNREACHABLE", "无法连接 Orbit 配置接口。")
    if resp.status_code // 100 != 2:
        return _error(resp.status_code, "ORBIT_CONFIG_UNSUPPORTED", "当前外部宿主未提供 /config 接口。")
    try:
        payload = resp.json()
    except ValueError:
        return _error(502, "INVALID_UPSTREAM_RESPONSE", "Orbit 配置接口返回了非 JSON 响应。")
    return JSONResponse(status_code=200, content=APIResponse.success(payload).model_dump())


@router.post("/orbit-reset", response_model=APIResponse[OrbitResetData])
@route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
async def reset_orbit_conversations_relay(
    x_expected_host_agent_url: str | None = Header(default=None, alias="X-Expected-Host-Agent-Url"),
) -> JSONResponse:
    """Desktop-only relay to clear Orbit companion's in-memory conversation sessions."""
    if is_remote_listener_mode():
        return _error(403, "PUBLIC_LINK_AUTH_BLOCKED", "远程模式下不可重置 Orbit 对话状态。")
    url, error_resp = _resolve_target_host_url(x_expected_host_agent_url)
    if error_resp is not None or url is None:
        return error_resp or _error(503, "HOST_AGENT_NOT_CONFIGURED", "Host Agent 未配置。")
    try:
        async with _create_async_client(timeout=HEALTH_PROBE_TIMEOUT_SECONDS) as client:
            resp = await client.post(f"{url}/conversations/reset")
    except Exception:
        return _error(503, "HOST_AGENT_UNREACHABLE", "无法连接 Orbit 对话重置接口。")
    if resp.status_code // 100 != 2:
        return _error(resp.status_code, "ORBIT_RESET_UNSUPPORTED", "当前外部宿主未提供对话重置接口。")
    try:
        payload = resp.json()
    except ValueError:
        payload = {"cleared": True}
    return JSONResponse(status_code=200, content=APIResponse.success(payload).model_dump())


@router.put("/orbit-config", response_model=APIResponse[OrbitCompanionConfig])
@route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
async def put_orbit_config_relay(
    body: OrbitConfigRelayRequest,
    x_expected_host_agent_url: str | None = Header(default=None, alias="X-Expected-Host-Agent-Url"),
) -> JSONResponse:
    """Desktop-only relay to persist & hot-reload Orbit companion provider config."""
    if is_remote_listener_mode():
        return _error(403, "PUBLIC_LINK_AUTH_BLOCKED", "远程模式下不可修改 Orbit 模型配置。")
    url, error_resp = _resolve_target_host_url(x_expected_host_agent_url)
    if error_resp is not None or url is None:
        return error_resp or _error(503, "HOST_AGENT_NOT_CONFIGURED", "Host Agent 未配置。")
    try:
        async with _create_async_client(timeout=HEALTH_PROBE_TIMEOUT_SECONDS) as client:
            resp = await client.put(
                f"{url}/config",
                json=body.model_dump(),
                headers={"Content-Type": "application/json"},
            )
    except Exception:
        return _error(503, "HOST_AGENT_UNREACHABLE", "无法连接 Orbit 配置接口。")
    if resp.status_code // 100 != 2:
        return _error(resp.status_code, "ORBIT_CONFIG_UPDATE_FAILED", "保存 Orbit 模型配置失败。")
    try:
        payload = resp.json()
    except ValueError:
        return _error(502, "INVALID_UPSTREAM_RESPONSE", "Orbit 配置接口返回了非 JSON 响应。")
    return JSONResponse(status_code=200, content=APIResponse.success(payload).model_dump())


@router.post("/stream")
async def ask_stream(body: AskStreamRequest, request: Request):
    query = body.query.strip()
    if not query:
        return _error(400, "VALIDATION_ERROR", "查询内容不能为空")
    if is_remote_listener_mode() and is_remote_ai_disabled():
        return _error(403, "REMOTE_CHANNEL_AI_DISABLED", "远程通道已禁用 AI 路由。")
    url = get_ask_agent_url()
    if url is None:
        return _error(503, "HOST_AGENT_NOT_CONFIGURED", "Host Agent 未配置，无法转发提问。")
    return StreamingResponse(
        _relay_stream(url, body, request),
        media_type=SSE_MEDIA_TYPE,
        headers=SSE_RESPONSE_HEADERS,
    )


async def _relay_stream(url: str, body: AskStreamRequest, request: Request) -> AsyncIterator[str]:
    payload = body.model_dump()
    payload["query"] = body.query.strip()
    try:
        async with _create_async_client(timeout=get_ask_timeout_seconds()) as client:
            async with client.stream(
                "POST",
                f"{url}/query/stream",
                json=payload,
                headers=UPSTREAM_REQUEST_HEADERS,
            ) as upstream:
                if upstream.status_code // 100 != 2:
                    yield _sse_error_frame(
                        "HOST_AGENT_STREAM_ERROR",
                        f"Host Agent 流不可用（HTTP {upstream.status_code}）。",
                    )
                    return
                async for frame in _relay_upstream_frames(upstream, request):
                    yield frame
    except Exception:
        yield _sse_error_frame("HOST_AGENT_STREAM_ERROR", "Host Agent 流在完成前中断。")


async def _relay_upstream_frames(upstream: httpx.Response, request: Request) -> AsyncIterator[str]:
    """Verbatim passthrough with frame-safe heartbeats; cancels upstream on disconnect."""
    heartbeat_seconds = get_ask_heartbeat_seconds()
    chunks = upstream.aiter_text()
    pending = asyncio.ensure_future(chunks.__anext__())
    at_frame_boundary = True
    try:
        while True:
            if await request.is_disconnected():
                return
            done, _ = await asyncio.wait({pending}, timeout=heartbeat_seconds)
            if pending not in done:
                if at_frame_boundary:
                    yield ": ping\n\n"
                continue
            try:
                text = pending.result()
            except StopAsyncIteration:
                return
            pending = asyncio.ensure_future(chunks.__anext__())
            if text:
                at_frame_boundary = text.endswith(("\n\n", "\r\n\r\n"))
                yield text
    finally:
        if not pending.done():
            pending.cancel()
            with suppress(BaseException):
                await pending


apply_router_posture(router, RoutePosture.AI_REMOTE)
