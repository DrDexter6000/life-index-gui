"""Tests for application-level API boundaries."""

import importlib.util
import json
import shlex
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
import pytest

from backend import config
from backend.core.security import (
    RoutePosture,
    get_route_posture,
)
from backend.main import app

client = TestClient(app)

#: Complete remote-listener auth env + the cookie header the middleware expects.
_REMOTE_HEADERS = {"Cookie": "life_index_public_link_session=secret-token"}


def _enable_remote_listener(
    monkeypatch: pytest.MonkeyPatch, *, ai_disabled: bool = False
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED", "1")
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "secret-token")
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", "one-time-code")
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT", "4102444800")
    if ai_disabled:
        monkeypatch.setenv("LIFE_INDEX_REMOTE_AI_DISABLED", "1")
    else:
        monkeypatch.delenv("LIFE_INDEX_REMOTE_AI_DISABLED", raising=False)


def _mounted_api_postures() -> dict[tuple[str, str], RoutePosture | None]:
    postures: dict[tuple[str, str], RoutePosture | None] = {}
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        for method in route.methods:
            postures[(method, route.path)] = get_route_posture(route)
    return postures


def test_default_backend_host_binds_loopback_only(monkeypatch):
    """Desktop backend must never default to 0.0.0.0 unauthenticated LAN exposure."""
    monkeypatch.delenv("BACKEND_HOST", raising=False)
    # Execute a private copy: reloading the live module would replace
    # RemoteSessionStateError under the modules that already imported it.
    spec = importlib.util.spec_from_file_location("backend_config_probe", config.__file__)
    probe = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(probe)
    assert probe.HOST == "127.0.0.1"


def test_desktop_mode_rejects_non_loopback_host_header(monkeypatch):
    """Block DNS rebinding against the unauthenticated desktop backend."""
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED", raising=False)
    response = client.get("/api/health", headers={"Host": "evil.example.com:8000"})
    assert response.status_code == 403
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "HOST_NOT_ALLOWED"


def test_desktop_mode_rejects_cross_origin_write(monkeypatch):
    """Block cross-origin mutating API requests in desktop mode."""
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED", raising=False)
    response = client.post(
        "/api/v1/search/query",
        json={"query": "test"},
        headers={"Origin": "https://evil.example.com"},
    )
    assert response.status_code == 403
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "ORIGIN_NOT_ALLOWED"


def test_remote_auth_mode_blocks_config_and_disabled_ai_routes(monkeypatch):
    """Remote listeners must block config endpoints and disabled AI+ routes."""
    _enable_remote_listener(monkeypatch, ai_disabled=True)

    cfg_resp = client.post("/api/system/config", json={}, headers=_REMOTE_HEADERS)
    assert cfg_resp.status_code == 403
    assert cfg_resp.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"

    ai_resp = client.get("/api/host-agent/health", headers=_REMOTE_HEADERS)
    assert ai_resp.status_code == 403
    assert ai_resp.json()["error"]["code"] == "REMOTE_CHANNEL_AI_DISABLED"

    ask_resp = client.post("/api/ask/stream", json={}, headers=_REMOTE_HEADERS)
    assert ask_resp.status_code == 403
    assert ask_resp.json()["error"]["code"] == "REMOTE_CHANNEL_AI_DISABLED"

    remote_ctrl_resp = client.get("/api/v1/remote/channels", headers=_REMOTE_HEADERS)
    assert remote_ctrl_resp.status_code == 403
    assert remote_ctrl_resp.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"


def test_remote_auth_mode_blocks_host_repair_apply(monkeypatch):
    """Remote listeners can never trigger a host Data Doctor repair write.

    ``/api/maintenance/repair/apply`` is a local-only control surface like
    ``/api/index/rebuild``: even a well-formed, confirmed, proof-bearing body
    carrying the valid session cookie is refused with 403 before any proof is
    consumed or the CLI is reached.
    """
    from backend.features.maintenance import router as maintenance

    _enable_remote_listener(monkeypatch)

    mock_runner = MagicMock()
    mock_runner.run_write_json = AsyncMock(
        return_value={"success": True, "applied": True}
    )
    app.dependency_overrides[maintenance.get_cli_runner] = lambda: mock_runner
    try:
        response = client.post(
            "/api/maintenance/repair/apply",
            json={
                "issueId": "layout.missing_generated_index:INDEX.md",
                "confirmed": True,
                "dryRunProof": "any-token",
            },
            headers=_REMOTE_HEADERS,
        )
    finally:
        app.dependency_overrides.pop(maintenance.get_cli_runner, None)

    assert response.status_code == 403
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"
    mock_runner.run_write_json.assert_not_awaited()


def test_v1_system_handshake_and_desktop_config(monkeypatch):
    """Desktop backend exposes /api/v1/system/handshake and local config posture."""
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED", raising=False)
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", raising=False)
    monkeypatch.delenv("LIFE_INDEX_HOST_AGENT_URL", raising=False)

    mock_handshake = AsyncMock(
        return_value={
            "status": "ok",
            "cli_available": True,
            "compatible": True,
            "upgrade_required": False,
            "package_version": "2.1.0",
            "repo_version": "2.1.0",
            "onboarding_schema_version": "2.0",
            "minimum_repo_version": "2.1.0",
            "health_status": "healthy",
            "checks": [],
            "health": None,
            "error": None,
        }
    )
    with patch("backend.features.system.router.run_handshake", mock_handshake):
        hs_resp = client.get("/api/v1/system/handshake")

    assert hs_resp.status_code == 200
    assert hs_resp.json()["ok"] is True
    assert hs_resp.json()["data"]["status"] == "ok"

    cfg_get = client.get("/api/system/config")
    assert cfg_get.status_code == 200
    assert cfg_get.json()["data"]["listener_mode"] == "desktop"
    assert cfg_get.json()["data"]["host_agent_configured"] is False

    cfg_bad = client.put("/api/system/config", json={"host_agent_url": "ftp://invalid"})
    assert cfg_bad.status_code == 400
    assert cfg_bad.json()["error"]["code"] == "VALIDATION_ERROR"

    cfg_put = client.put(
        "/api/system/config",
        json={"host_agent_url": "http://127.0.0.1:8791/"},
    )
    assert cfg_put.status_code == 200
    assert cfg_put.json()["data"]["host_agent_url"] == "http://127.0.0.1:8791"

    cfg_clear = client.put("/api/system/config", json={"host_agent_url": ""})
    assert cfg_clear.status_code == 200
    assert cfg_clear.json()["data"]["host_agent_configured"] is False


# ── Declarative RoutePosture metadata ─────────────────────────────────────


def test_every_mounted_api_route_declares_a_route_posture():
    """Zero unclassified /api/* routes: every mounted APIRoute carries a posture."""
    unclassified: list[str] = []
    for route in app.routes:
        if not isinstance(route, APIRoute) or not route.path.startswith("/api"):
            continue
        if get_route_posture(route) not in set(RoutePosture):
            unclassified.append(route.path)

    assert not unclassified, (
        "Every /api route must declare a RoutePosture (route_posture/apply_router_posture): "
        f"{sorted(unclassified)}"
    )


def test_sensitive_control_and_ai_routes_have_explicit_postures():
    """Pin the security posture of every sensitive control and AI route."""
    postures = _mounted_api_postures()

    local_only = {
        ("GET", "/api/public-link/status"),
        ("GET", "/api/public-link/events"),
        ("POST", "/api/public-link/start"),
        ("POST", "/api/public-link/stop"),
        ("GET", "/api/v1/remote/channels"),
        ("POST", "/api/v1/remote/pair"),
        ("POST", "/api/v1/remote/revoke"),
        ("GET", "/api/geocode"),
        ("GET", "/api/geocode/ip"),
        ("GET", "/api/weather"),
        ("GET", "/api/system/config"),
        ("PUT", "/api/system/config"),
        ("GET", "/api/ask/orbit-config"),
        ("PUT", "/api/ask/orbit-config"),
        ("POST", "/api/ask/orbit-reset"),
        ("POST", "/api/index/rebuild"),
        ("POST", "/api/maintenance/repair/apply"),
    }
    ai_remote = {
        ("GET", "/api/host-agent/health"),
        ("POST", "/api/host-agent/query/stream"),
        ("POST", "/api/host-agent/metadata/propose"),
        ("GET", "/api/ask/health"),
        ("POST", "/api/ask/stream"),
    }
    remote_data = {
        ("GET", "/api"),
        ("GET", "/api/health"),
        ("GET", "/api/version"),
        ("GET", "/api/health/data-audit"),
        ("GET", "/api/index/check"),
        ("GET", "/api/index/verify"),
        ("GET", "/api/index/cache-dry-run"),
        ("GET", "/api/dashboard"),
        ("GET", "/api/v1/search/index-tree/discover"),
        ("POST", "/api/v1/search/index-tree/navigate"),
        ("GET", "/api/index-tree/ensure"),
        ("GET", "/api/index-tree/shadow"),
        ("GET", "/api/maintenance/audit"),
        ("GET", "/api/maintenance/plan"),
        ("GET", "/api/maintenance/repair/dry-run"),
        ("GET", "/api/v1/system/handshake"),
        ("POST", "/api/v1/fragments"),
        ("POST", "/api/v1/journals"),
        ("GET", "/api/v1/reader/entries"),
        ("GET", "/api/v1/reader/journal"),
        ("POST", "/api/v1/reader/batch-get"),
        ("GET", "/api/v1/reader/digest"),
        ("POST", "/api/v1/reader/digest/link"),
        ("POST", "/api/v1/search/query"),
        ("GET", "/api/v1/brief"),
        ("GET", "/api/v1/brief/heatmap"),
    }

    for key in local_only:
        assert postures.get(key) is RoutePosture.LOCAL_ONLY_CONTROL, key
    for key in ai_remote:
        assert postures.get(key) is RoutePosture.AI_REMOTE, key
    for key in remote_data:
        assert postures.get(key) is RoutePosture.REMOTE_DATA, key


def test_remote_mode_unclassified_route_fails_closed_even_with_session(monkeypatch):
    """A mounted route without RoutePosture is blocked in remote listener mode."""
    _enable_remote_listener(monkeypatch)
    previous_routes = list(app.router.routes)
    try:

        @app.get("/api/v1/_unclassified_probe")
        async def _unclassified_probe():
            return {"ok": True}

        response = client.get("/api/v1/_unclassified_probe", headers=_REMOTE_HEADERS)
    finally:
        app.router.routes[:] = previous_routes

    assert response.status_code == 403
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/index/rebuild"),
        ("GET", "/api/maintenance/repair/apply"),
        ("DELETE", "/api/system/config"),
        ("GET", "/api/ask/orbit-reset"),
    ],
)
def test_remote_mode_wrong_method_probes_fail_closed_with_403(
    monkeypatch: pytest.MonkeyPatch, method: str, path: str
) -> None:
    """Wrong-method probes on local-only control paths must 403, never leak 405."""
    _enable_remote_listener(monkeypatch)

    response = client.request(method, path, headers=_REMOTE_HEADERS)

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"


def test_remote_mode_unmatched_api_route_requires_auth_then_404(monkeypatch):
    """Unknown /api paths stay behind the auth gate: 401 unauthenticated, 404 authed."""
    _enable_remote_listener(monkeypatch)

    unauthenticated = client.get("/api/unknown")
    assert unauthenticated.status_code == 401
    assert unauthenticated.json()["error"]["code"] == "PUBLIC_LINK_AUTH_REQUIRED"

    authenticated = client.get("/api/unknown", headers=_REMOTE_HEADERS)
    assert authenticated.status_code == 404


def test_remote_mode_allows_authenticated_remote_data_and_ai_routes(monkeypatch):
    """Authenticated remote listeners reach REMOTE_DATA and enabled AI_REMOTE routes."""
    _enable_remote_listener(monkeypatch, ai_disabled=False)
    monkeypatch.delenv("LIFE_INDEX_HOST_AGENT_URL", raising=False)

    mock_handshake = AsyncMock(return_value={"status": "ok"})
    with patch("backend.features.system.router.run_handshake", mock_handshake):
        handshake_resp = client.get("/api/v1/system/handshake", headers=_REMOTE_HEADERS)
    assert handshake_resp.status_code == 200
    assert handshake_resp.json()["ok"] is True

    ask_resp = client.get("/api/ask/health", headers=_REMOTE_HEADERS)
    assert ask_resp.status_code == 200
    assert ask_resp.json()["state"] == "not_configured"


# ── Exact ``/api`` root is gated like every other API path ─────────────────


def test_exact_api_root_requires_session_on_remote_listeners(monkeypatch):
    """/api enforces its declared REMOTE_DATA posture: 401 unauthenticated, 200 authed."""
    _enable_remote_listener(monkeypatch)

    unauthenticated = client.get("/api")
    assert unauthenticated.status_code == 401
    assert unauthenticated.json()["error"]["code"] == "PUBLIC_LINK_AUTH_REQUIRED"

    authenticated = client.get("/api", headers=_REMOTE_HEADERS)
    assert authenticated.status_code == 200
    assert authenticated.json()["name"] == "Life Index GUI Backend"


def test_exact_api_root_rejects_non_loopback_host_in_desktop_mode(monkeypatch):
    """Desktop mode blocks a non-loopback Host on /api exactly like /api/*."""
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED", raising=False)
    response = client.get("/api", headers={"Host": "evil.example.com:8000"})
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "HOST_NOT_ALLOWED"


# ── Trailing-slash paths resolve their declared posture directly (no 307) ──


@pytest.mark.parametrize(
    ("method", "path", "expected_code"),
    [
        ("GET", "/api/system/config/", "PUBLIC_LINK_AUTH_BLOCKED"),
        ("POST", "/api/index/rebuild/", "PUBLIC_LINK_AUTH_BLOCKED"),
        ("POST", "/api/maintenance/repair/apply/", "PUBLIC_LINK_AUTH_BLOCKED"),
    ],
)
def test_remote_mode_trailing_slash_control_routes_403_directly(
    monkeypatch: pytest.MonkeyPatch, method: str, path: str, expected_code: str
) -> None:
    """A trailing slash must not dodge (or redirect) a local-only control route."""
    _enable_remote_listener(monkeypatch)

    response = client.request(method, path, headers=_REMOTE_HEADERS)

    assert response.status_code == 403
    assert response.json()["error"]["code"] == expected_code
    # Answered by the middleware's declared posture — never a 307 redirect.
    assert response.history == []


def test_remote_mode_trailing_slash_ai_route_403_when_ai_disabled(monkeypatch):
    """GET /api/host-agent/health/ fails closed on AI-disabled remote listeners."""
    _enable_remote_listener(monkeypatch, ai_disabled=True)

    response = client.get("/api/host-agent/health/", headers=_REMOTE_HEADERS)

    assert response.status_code == 403
    assert response.json()["error"]["code"] == "REMOTE_CHANNEL_AI_DISABLED"
    assert response.history == []


# ── B1: shared CLI compatibility gate at the real HTTP boundary ────────────


def _incompatible_cli(version: str = "2.0.0"):
    """Route every CLI spawn through a fake answering version probes with *version*.

    Returns ``(spawned_args, patcher)``; ``spawned_args`` collects the argv of
    every spawn (without the executable prefix).
    """
    spawned: list[list[str]] = []

    def fake_subprocess_run(cmd, capture_output=False, env=None, timeout=None, **_kwargs):
        args = list(cmd)[len(shlex.split(config.CLI_COMMAND)):]
        spawned.append(args)
        if args[:2] == ["version", "--json"]:
            stdout = json.dumps(
                {"package_version": version, "bootstrap_manifest": {"repo_version": version}}
            ).encode("utf-8")
        else:
            stdout = b"{}"
        return MagicMock(returncode=0, stdout=stdout, stderr=b"")

    return spawned, patch(
        "backend.core.cli_runner.subprocess.run", side_effect=fake_subprocess_run
    )


def test_incompatible_cli_dashboard_spawns_no_aggregate_or_index_tree(monkeypatch):
    """GET /api/dashboard on a 2.0.0 CLI degrades every source to warnings
    without spawning a single ``aggregate`` / ``index-tree`` subprocess."""
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED", raising=False)
    spawned, patcher = _incompatible_cli()
    with patcher:
        response = client.get("/api/dashboard")

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    # Sources degrade to explicit warnings and nulls — never fabricated zeros.
    assert body["data"]["totals"] == {
        "journal_count": None,
        "month_entry_count": None,
        "month_active_day_count": None,
        "today_entry_count": None,
    }
    warning_codes = {warning["code"] for warning in body["data"]["warnings"]}
    assert "CLI_ERROR" in warning_codes
    assert "HEALTH_JOURNAL_COUNT_UNAVAILABLE" in warning_codes
    # Zero aggregate / index-tree subprocesses — only version probes ran.
    assert spawned and all(args[0] == "version" for args in spawned)
