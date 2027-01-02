"""Feature tests for the ultra-thin ask HTTP/SSE relay."""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import backend.features.ask.router as ask_module


AUTH_ENV_KEYS = (
    "LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN",
    "LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE",
    "LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT",
    "LIFE_INDEX_REMOTE_AI_DISABLED",
)
ASK_ENV_KEYS = (
    "LIFE_INDEX_HOST_AGENT_URL",
    "LIFE_INDEX_HOST_AGENT_HTTP_TIMEOUT_SECONDS",
    "LIFE_INDEX_ASK_HEARTBEAT_SECONDS",
)


@pytest.fixture(autouse=True)
def _desktop_mode_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in AUTH_ENV_KEYS + ASK_ENV_KEYS:
        monkeypatch.delenv(key, raising=False)


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(ask_module.router, prefix="/api")
    return TestClient(app)


def _patch_transport(monkeypatch: pytest.MonkeyPatch, transport: httpx.AsyncBaseTransport) -> None:
    monkeypatch.setattr(
        ask_module,
        "_create_async_client",
        lambda timeout: httpx.AsyncClient(transport=transport, timeout=timeout),
    )


class _SlowSseTransport(httpx.AsyncBaseTransport):
    """Streams canned SSE frames with a real async gap for heartbeat tests."""

    def __init__(self, sequence: list[bytes | float], captured: dict) -> None:
        self._sequence = sequence
        self.captured = captured

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.captured["request"] = request

        async def stream() -> httpx.AsyncByteStream:  # type: ignore[valid-type]
            for item in self._sequence:
                if isinstance(item, float):
                    await asyncio.sleep(item)
                else:
                    yield item

        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=stream(),
        )


# ---------------------------------------------------------------------------
# Config helpers
# ---------------------------------------------------------------------------


def test_config_helpers_strip_url_and_clamp_minimums(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "  http://127.0.0.1:9999/  ")
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_HTTP_TIMEOUT_SECONDS", "0.2")
    monkeypatch.setenv("LIFE_INDEX_ASK_HEARTBEAT_SECONDS", "0.001")
    assert ask_module.get_ask_agent_url() == "http://127.0.0.1:9999"
    assert ask_module.get_ask_timeout_seconds() == 1.0
    assert ask_module.get_ask_heartbeat_seconds() == 0.05

    monkeypatch.delenv("LIFE_INDEX_HOST_AGENT_URL", raising=False)
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_HTTP_TIMEOUT_SECONDS", "not-a-number")
    monkeypatch.delenv("LIFE_INDEX_ASK_HEARTBEAT_SECONDS", raising=False)
    assert ask_module.get_ask_agent_url() is None
    assert ask_module.get_ask_timeout_seconds() == 120.0
    assert ask_module.get_ask_heartbeat_seconds() == 15.0


# ---------------------------------------------------------------------------
# GET /api/ask/health — 4 clean states
# ---------------------------------------------------------------------------


def test_health_not_configured() -> None:
    data = _client().get("/api/ask/health").json()
    assert data == {
        "state": "not_configured",
        "configured": False,
        "ready": False,
        "reason": "host_agent_not_configured",
    }


def test_health_ready(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://host-agent.invalid")

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "running": True,
                "ready": True,
                "degraded": False,
                "runtime": {"kind": "external-host-agent", "interface_version": "v1"},
            },
        )

    _patch_transport(monkeypatch, httpx.MockTransport(handler))
    data = _client().get("/api/ask/health").json()
    assert data == {
        "state": "ready",
        "configured": True,
        "ready": True,
        "runtime": {"kind": "external-host-agent", "interface_version": "v1"},
    }


def test_health_configured_unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://host-agent.invalid")

    def failing_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    _patch_transport(monkeypatch, httpx.MockTransport(failing_handler))
    data = _client().get("/api/ask/health").json()
    assert data["state"] == "configured_unreachable"
    assert data["configured"] is True
    assert data["ready"] is False
    assert data["reason"].startswith("host_agent_probe_failed:")

    def not_ready_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"running": True, "ready": False, "degraded": False})

    _patch_transport(monkeypatch, httpx.MockTransport(not_ready_handler))
    data = _client().get("/api/ask/health").json()
    assert data == {
        "state": "configured_unreachable",
        "configured": True,
        "ready": False,
        "reason": "host_agent_not_ready",
    }


def test_health_disabled_on_channel(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "session-token")
    monkeypatch.setenv("LIFE_INDEX_REMOTE_AI_DISABLED", "1")
    client = _client()
    data = client.get("/api/ask/health").json()
    assert data == {
        "state": "disabled_on_channel",
        "configured": False,
        "ready": False,
        "reason": "remote_channel_ai_disabled",
    }
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://host-agent.invalid")
    data = client.get("/api/ask/health").json()
    assert data["state"] == "disabled_on_channel"
    assert data["configured"] is True


# ---------------------------------------------------------------------------
# POST /api/ask/stream — guards
# ---------------------------------------------------------------------------


def test_stream_empty_query_returns_400(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://host-agent.invalid")
    response = _client().post("/api/ask/stream", json={"query": "   "})
    assert response.status_code == 400
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "VALIDATION_ERROR"


def test_stream_unconfigured_returns_503() -> None:
    response = _client().post("/api/ask/stream", json={"query": "你好"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "HOST_AGENT_NOT_CONFIGURED"


def test_stream_remote_ai_disabled_returns_403(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "session-token")
    monkeypatch.setenv("LIFE_INDEX_REMOTE_AI_DISABLED", "1")
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://host-agent.invalid")
    response = _client().post("/api/ask/stream", json={"query": "你好"})
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "REMOTE_CHANNEL_AI_DISABLED"


# ---------------------------------------------------------------------------
# POST /api/ask/stream — transparent SSE relay
# ---------------------------------------------------------------------------


def test_stream_relays_sse_verbatim_with_heartbeat_and_no_cookie_forwarding(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://host-agent.invalid")
    monkeypatch.setenv("LIFE_INDEX_ASK_HEARTBEAT_SECONDS", "0.05")
    captured: dict = {}
    _patch_transport(
        monkeypatch,
        _SlowSseTransport(
            [
                'event: status\ndata: {"stage": "thinking"}\n\n'.encode("utf-8"),
                0.25,
                'event: text.delta\ndata: {"text": "今天"}\n\n'.encode("utf-8"),
                'event: citation\ndata: {"id": "j-1"}\n\n'.encode("utf-8"),
                'event: done\ndata: {"ok": true}\n\n'.encode("utf-8"),
            ],
            captured,
        ),
    )

    response = _client().post(
        "/api/ask/stream",
        json={"query": "  最近状态如何  ", "module": "search"},
        headers={"Cookie": "life_index_public_link_session=secret-value"},
    )

    assert response.status_code == 200
    assert response.headers["x-accel-buffering"] == "no"
    assert response.headers["cache-control"] == "no-cache, no-transform"
    assert response.headers["connection"] == "keep-alive"
    assert response.headers["content-type"].startswith("text/event-stream")

    body = response.text
    assert body.index("event: status") < body.index("event: text.delta")
    assert body.index("event: text.delta") < body.index("event: citation")
    assert body.index("event: citation") < body.index("event: done")
    assert '{"stage": "thinking"}' in body
    assert '{"text": "今天"}' in body
    assert '{"id": "j-1"}' in body
    assert '{"ok": true}' in body
    # heartbeat kept the connection alive across the slow upstream gap
    assert body.count(": ping") >= 2

    outgoing = captured["request"]
    assert "cookie" not in outgoing.headers
    assert "authorization" not in outgoing.headers
    relayed = json.loads(outgoing.content)
    assert relayed["query"] == "最近状态如何"
    assert relayed["module"] == "search"


def _sse_error_payload(body: str) -> dict:
    for frame in body.split("\n\n"):
        lines = frame.splitlines()
        if "event: error" in lines:
            for line in lines:
                if line.startswith("data: "):
                    return json.loads(line.removeprefix("data: "))
    raise AssertionError(f"no structured error frame found in: {body!r}")


def test_stream_upstream_connect_error_emits_structured_error_frame(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://host-agent.invalid")

    def failing_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    _patch_transport(monkeypatch, httpx.MockTransport(failing_handler))
    response = _client().post("/api/ask/stream", json={"query": "你好"})
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/event-stream")
    payload = _sse_error_payload(response.text)
    assert payload["code"] == "HOST_AGENT_STREAM_ERROR"
    assert payload["source"] == "transport"
    assert payload["message"]
    assert "Traceback" not in response.text
    assert "connection refused" not in response.text


def test_stream_upstream_non_2xx_emits_error_frame(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://host-agent.invalid")
    _patch_transport(
        monkeypatch,
        httpx.MockTransport(lambda request: httpx.Response(503, text="upstream boom")),
    )
    response = _client().post("/api/ask/stream", json={"query": "你好"})
    assert response.status_code == 200
    payload = _sse_error_payload(response.text)
    assert payload["code"] == "HOST_AGENT_STREAM_ERROR"
    assert payload["source"] == "transport"
    assert "503" in payload["message"]


def test_orbit_config_relay_blocked_in_remote_listener_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "remote-session-token")
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://127.0.0.1:8791")
    client = _client()

    get_resp = client.get("/api/ask/orbit-config")
    assert get_resp.status_code == 403
    assert get_resp.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"

    put_resp = client.put(
        "/api/ask/orbit-config",
        json={"provider": "openai", "model": "deepseek-chat", "api_key": "sk-blocked"},
    )
    assert put_resp.status_code == 403
    assert put_resp.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"


def test_orbit_reset_route_is_registered_exactly_once() -> None:
    """Regression: the duplicate POST /orbit-reset registration is gone."""
    reset_routes = [
        route
        for route in ask_module.router.routes
        if getattr(route, "path", None) == "/ask/orbit-reset"
        and "POST" in getattr(route, "methods", set())
    ]
    assert len(reset_routes) == 1


def test_orbit_reset_relay_blocked_in_remote_listener_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "remote-session-token")
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://127.0.0.1:8791")

    resp = _client().post("/api/ask/orbit-reset")

    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"


def test_orbit_reset_relay_proxies_desktop_post(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://127.0.0.1:8791")
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"cleared": True})

    _patch_transport(monkeypatch, httpx.MockTransport(handler))

    resp = _client().post("/api/ask/orbit-reset")

    assert resp.status_code == 200
    assert resp.json()["data"] == {"cleared": True}
    assert len(captured) == 1
    assert captured[0].url == httpx.URL("http://127.0.0.1:8791/conversations/reset")


def test_orbit_config_relay_proxies_desktop_get_and_put(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://127.0.0.1:8791")
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        if request.method == "GET":
            return httpx.Response(
                200,
                json={
                    "provider": "openai",
                    "model": "deepseek-chat",
                    "base_url": "https://api.deepseek.com",
                    "api_key_set": False,
                    "provider_configured": False,
                },
            )
        return httpx.Response(
            200,
            json={
                "provider": "openai",
                "model": "deepseek-chat",
                "base_url": "https://api.deepseek.com",
                "api_key_set": True,
                "provider_configured": True,
            },
        )

    _patch_transport(monkeypatch, httpx.MockTransport(handler))
    client = _client()

    get_resp = client.get(
        "/api/ask/orbit-config",
        headers={"Cookie": "life_index_public_link_session=secret"},
    )
    assert get_resp.status_code == 200
    assert get_resp.json()["data"]["model"] == "deepseek-chat"
    assert "cookie" not in captured[0].headers

    put_resp = client.put(
        "/api/ask/orbit-config",
        json={"provider": "openai", "model": "deepseek-chat", "api_key": "sk-123"},
        headers={"X-Expected-Host-Agent-Url": "http://127.0.0.1:8791/"},
    )
    assert put_resp.status_code == 200
    assert put_resp.json()["data"]["api_key_set"] is True
    assert captured[1].url == httpx.URL("http://127.0.0.1:8791/config")


def test_orbit_relays_reject_stale_expected_host_url_with_409(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://127.0.0.1:9791")
    called = False

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal called
        called = True
        return httpx.Response(200, json={})

    _patch_transport(monkeypatch, httpx.MockTransport(handler))
    client = _client()
    stale = {"X-Expected-Host-Agent-Url": "http://127.0.0.1:8791"}

    get_resp = client.get("/api/ask/orbit-config", headers=stale)
    put_resp = client.put(
        "/api/ask/orbit-config",
        json={"provider": "openai", "model": "deepseek-chat", "api_key": "sk-secret"},
        headers=stale,
    )
    reset_resp = client.post("/api/ask/orbit-reset", headers=stale)

    for resp in (get_resp, put_resp, reset_resp):
        assert resp.status_code == 409
        assert resp.json()["error"]["code"] == "HOST_AGENT_CHANGED"
    assert called is False


def test_orbit_relays_accept_percent_encoded_unicode_expected_host_url(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_HOST_AGENT_URL", "http://127.0.0.1:8791/中文")
    captured: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        captured.append(request)
        return httpx.Response(200, json={"cleared": True})

    _patch_transport(monkeypatch, httpx.MockTransport(handler))
    resp = _client().post(
        "/api/ask/orbit-reset",
        headers={"X-Expected-Host-Agent-Url": "http://127.0.0.1:8791/%E4%B8%AD%E6%96%87"},
    )
    assert resp.status_code == 200
    assert resp.json()["data"] == {"cleared": True}
    assert len(captured) == 1
