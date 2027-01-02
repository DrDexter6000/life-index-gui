"""Tests for the unified ``RemoteSession`` auth/pairing authority.

Covers config path rules, SHA-256-only shared state persistence, persistent
Tailscale Serve / Custom HTTPS pairing, true cross-process revocation through
the real HTTP ``/auth/exchange`` + middleware + ``/api/v1/remote/*`` routes,
legacy env-seeded Quick Tunnel compatibility, and remote-listener blocking of
every local-only control endpoint.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from backend import config
from backend.core.tunnel_launcher import validate_custom_https_origin
from backend.features.remote import auth, session_store
from backend.features.remote.session_store import RemoteSessionStore
import backend.features.remote.router as remote_router
from backend.features.system import get_cli_runner as get_system_cli_runner
from backend.main import app

PROJECT_ROOT = Path(__file__).resolve().parents[3]
TS_URL = "https://my-box.tail-net-1234.ts.net"
COOKIE_NAME = "life_index_public_link_session"

_REMOTE_ENV_KEYS = (
    "LIFE_INDEX_REMOTE_STATE_PATH",
    "LIFE_INDEX_REMOTE_AUTH_ENABLED",
    "LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED",
    "LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN",
    "LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE",
    "LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT",
    "LIFE_INDEX_PUBLIC_LINK_SESSION_COOKIE",
    "LIFE_INDEX_PUBLIC_LINK_ISSUED_AT",
    "LIFE_INDEX_REMOTE_AI_DISABLED",
    "LIFE_INDEX_GUI_RUNTIME_CONFIG_DISABLE",
)


@pytest.fixture(autouse=True)
def _clean_remote_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in _REMOTE_ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    client = TestClient(app)
    client.cookies.clear()
    yield


def _mock_tailscale(
    monkeypatch: pytest.MonkeyPatch,
    url: str | None,
    serve_configured: bool | None = None,
) -> None:
    if serve_configured is None:
        serve_configured = url is not None
    monkeypatch.setattr(remote_router, "detect_tailscale_serve_https_url", lambda: url)
    monkeypatch.setattr(
        remote_router,
        "detect_tailscale_serve_configured",
        lambda: serve_configured,
    )


def _enable_env_triple(
    monkeypatch: pytest.MonkeyPatch,
    *,
    token: str = "env-session-token",
    code: str = "env-one-time-code",
    expires_at: float | str | None = None,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", token)
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", code)
    if expires_at is None:
        expires_at = time.time() + 120
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT", str(expires_at))


def _extract_cookie_token(response, cookie_name: str = COOKIE_NAME) -> str:
    set_cookie = response.headers.get("set-cookie", "")
    prefix = f"{cookie_name}="
    assert prefix in set_cookie, set_cookie
    return set_cookie.split(prefix, 1)[1].split(";", 1)[0]


# =========================================================================
# Config: shared state path + atomic persistence
# =========================================================================


def test_remote_sessions_path_rules(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("LIFE_INDEX_REMOTE_STATE_PATH", raising=False)
    monkeypatch.setenv("PYTEST_CURRENT_TEST", "backend/features/remote/test_remote.py::x")
    assert config._remote_sessions_path() is None

    monkeypatch.setenv("LIFE_INDEX_GUI_RUNTIME_CONFIG_DISABLE", "1")
    assert config._remote_sessions_path() is None

    override = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(override))
    assert config._remote_sessions_path() == override

    monkeypatch.delenv("LIFE_INDEX_GUI_RUNTIME_CONFIG_DISABLE", raising=False)
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.delenv("LIFE_INDEX_REMOTE_STATE_PATH", raising=False)
    assert config._remote_sessions_path() == (
        Path.home() / ".life-index-gui" / "remote-sessions.json"
    )


def test_remote_session_state_atomic_save_and_load(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "nested" / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(path))

    assert config.load_remote_session_state() is None
    state = {"version": 1, "codes": [], "sessions": []}
    config.save_remote_session_state(state)
    assert path.exists()
    assert config.load_remote_session_state() == state
    # No leftover sibling temp files after the atomic replace (only the lock).
    assert sorted(p.name for p in path.parent.iterdir()) == [
        "remote-sessions.json",
        "remote-sessions.json.lock",
    ]

    # Corrupt state is never mistaken for "no state".
    for broken in (b"{not valid json", b"[1, 2]", b"\xff\xfe"):
        path.write_bytes(broken)
        with pytest.raises(config.RemoteSessionStateError) as raised:
            config.load_remote_session_state()
        assert raised.value.code == "REMOTE_STATE_CORRUPT"


# =========================================================================
# Shared store: hashed secrets, replay protection, TTL, true revocation
# =========================================================================


def test_session_store_stores_only_hashes_and_revokes_across_instances(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(path))

    raw_code, expires_at = session_store.mint_pairing_code(
        channel="custom_https",
        origin="https://home.example.com",
        ttl_seconds=60,
        session_ttl_seconds=3600,
    )
    assert expires_at > time.time()

    raw_text = path.read_text(encoding="utf-8")
    assert raw_code not in raw_text
    assert hashlib.sha256(raw_code.encode("utf-8")).hexdigest() in raw_text
    state = json.loads(raw_text)
    assert state["version"] == 1
    assert len(state["codes"]) == 1
    code_record = state["codes"][0]
    assert code_record["code_hash"] == hashlib.sha256(raw_code.encode("utf-8")).hexdigest()
    assert code_record["channel"] == "custom_https"
    assert code_record["origin"] == "https://home.example.com"
    assert code_record["used"] is False

    token = session_store.exchange_pairing_code(raw_code)
    assert token
    assert session_store.exchange_pairing_code(raw_code) is None  # replay rejected

    raw_text = path.read_text(encoding="utf-8")
    assert raw_code not in raw_text
    assert token not in raw_text
    state = json.loads(raw_text)
    assert state["codes"][0]["used"] is True
    session_record = state["sessions"][0]
    assert session_record["token_hash"] == hashlib.sha256(token.encode("utf-8")).hexdigest()
    assert session_record["channel"] == "custom_https"
    assert session_record["revoked"] is False
    assert session_record["expires_at"] > time.time()

    assert session_store.active_counts() == {"active_codes": 0, "active_sessions": 1}
    assert session_store.verify_session_token(token) is True
    # A different store instance reads the same file (cross-process semantics).
    assert RemoteSessionStore().verify_session_token(token) is True

    result = session_store.revoke_all()
    assert result == {"revoked_codes": 0, "revoked_sessions": 1}
    assert session_store.verify_session_token(token) is False
    assert RemoteSessionStore().verify_session_token(token) is False
    revoked_state = json.loads(path.read_text(encoding="utf-8"))
    assert revoked_state["sessions"][0]["revoked"] is True


def test_session_store_rejects_expired_codes_and_sessions(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(path))

    expired_code, _ = session_store.mint_pairing_code(
        channel="custom_https",
        origin="https://home.example.com",
        ttl_seconds=-1,
    )
    assert session_store.exchange_pairing_code(expired_code) is None

    short_code, _ = session_store.mint_pairing_code(
        channel="custom_https",
        origin="https://home.example.com",
        ttl_seconds=60,
        session_ttl_seconds=0,
    )
    short_token = session_store.exchange_pairing_code(short_code)
    assert short_token
    time.sleep(0.01)
    assert session_store.verify_session_token(short_token) is False


# =========================================================================
# Env-driven auth gate + legacy env-seeded Quick Tunnel compatibility
# =========================================================================


def test_auth_env_detection_and_completeness(monkeypatch: pytest.MonkeyPatch) -> None:
    assert auth.auth_env_enabled() is False
    assert auth.auth_env_complete() is False

    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "t")
    assert auth.auth_env_enabled() is True
    assert auth.auth_env_complete() is False

    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", "c")
    assert auth.auth_env_complete() is False

    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT", str(time.time() + 120))
    assert auth.auth_env_complete() is True

    for key in (
        "LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN",
        "LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE",
        "LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT",
    ):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("LIFE_INDEX_REMOTE_AUTH_ENABLED", "1")
    assert auth.auth_env_enabled() is True
    assert auth.auth_env_complete() is True

    monkeypatch.delenv("LIFE_INDEX_REMOTE_AUTH_ENABLED")
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED", "1")
    assert auth.auth_env_enabled() is True
    assert auth.auth_env_complete() is True


def test_env_seeded_exchange_fallback_returns_env_token_single_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_env_triple(monkeypatch, token="env-tok-xyz", code="env-code-abc")

    assert auth.exchange_code("wrong-code") is None
    assert auth.exchange_code("env-code-abc") == "env-tok-xyz"
    assert auth.exchange_code("env-code-abc") is None

    assert auth.verify_session_cookie("env-tok-xyz") is True
    assert auth.verify_session_cookie("other-token") is False
    assert auth.verify_session_cookie(None) is False
    assert auth.verify_session_cookie("") is False


def test_env_seeded_exchange_rejects_expired_and_malformed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_env_triple(monkeypatch, token="tok", code="env-expired", expires_at=time.time() - 10)
    assert auth.exchange_code("env-expired") is None

    _enable_env_triple(monkeypatch, token="tok", code="env-malformed", expires_at="not-a-number")
    assert auth.exchange_code("env-malformed") is None

    _enable_env_triple(monkeypatch, token="tok", code="env-no-expiry")
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT", raising=False)
    assert auth.exchange_code("env-no-expiry") is None

    _enable_env_triple(monkeypatch, token="tok", code="env-no-token")
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", raising=False)
    assert auth.exchange_code("env-no-token") is None

    # Partial env (only token) is never a complete auth configuration.
    _enable_env_triple(monkeypatch, token="partial-token", code="unused")
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", raising=False)
    assert auth.auth_env_enabled() is True
    assert auth.auth_env_complete() is False
    assert auth.verify_session_cookie("partial-token") is False


def test_env_seeded_http_exchange_sets_cookie_and_rejects_replay(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_env_triple(monkeypatch, token="env-cookie-token", code="env-cookie-code")
    client = TestClient(app)
    client.cookies.clear()

    exchange = client.post("/auth/exchange", json={"code": "env-cookie-code"})
    assert exchange.status_code == 200
    assert exchange.json()["data"]["redirectTo"] == "/"
    set_cookie = exchange.headers.get("set-cookie", "")
    assert f"{COOKIE_NAME}=env-cookie-token" in set_cookie
    assert "httponly" in set_cookie.lower()
    assert "secure" in set_cookie.lower()
    assert "samesite=lax" in set_cookie.lower()
    assert "path=/" in set_cookie.lower()

    client.cookies.clear()
    replay = client.post("/auth/exchange", json={"code": "env-cookie-code"})
    assert replay.status_code == 401
    assert replay.json()["error"]["code"] == "PUBLIC_LINK_CODE_INVALID"


def test_unauthenticated_api_health_returns_401_in_auth_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_env_triple(monkeypatch, token="env-token", code="env-code")
    client = TestClient(app)
    client.cookies.clear()
    with patch(
        "backend.features.system.router.run_handshake", new_callable=AsyncMock
    ) as mock_handshake:
        response = client.get("/api/health")
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "PUBLIC_LINK_AUTH_REQUIRED"
    mock_handshake.assert_not_called()


def test_valid_cookie_allows_api_health_in_auth_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable_env_triple(monkeypatch, token="env-token-ok", code="env-code-ok")
    client = TestClient(app)
    client.cookies.clear()

    class StubRunner:
        pass

    with patch(
        "backend.features.system.router.run_handshake",
        new_callable=AsyncMock,
        return_value={"status": "ok"},
    ):
        app.dependency_overrides[get_system_cli_runner] = lambda: StubRunner()
        try:
            response = client.get(
                "/api/health",
                headers={"Cookie": f"{COOKIE_NAME}=env-token-ok"},
            )
        finally:
            app.dependency_overrides.pop(get_system_cli_runner, None)

    assert response.status_code == 200
    assert response.json()["ok"] is True


def test_partial_auth_env_blocks_api_fail_closed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "partial-token")
    client = TestClient(app)
    client.cookies.clear()
    with patch("backend.features.system.router.run_handshake") as mock_handshake:
        response = client.get(
            "/api/health",
            headers={"Cookie": f"{COOKIE_NAME}=partial-token"},
        )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "PUBLIC_LINK_AUTH_REQUIRED"
    mock_handshake.assert_not_called()


def test_auth_exchange_not_configured_on_desktop() -> None:
    client = TestClient(app)
    client.cookies.clear()
    response = client.post("/auth/exchange", json={"code": "anything"})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "PUBLIC_LINK_AUTH_NOT_CONFIGURED"


def test_auth_exchange_validation_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_REMOTE_AUTH_ENABLED", "1")
    client = TestClient(app)
    client.cookies.clear()

    missing = client.post("/auth/exchange", json={})
    assert missing.status_code == 401
    assert missing.json()["error"]["code"] == "PUBLIC_LINK_CODE_REQUIRED"

    wrong = client.post("/auth/exchange", json={"code": "wrong-code"})
    assert wrong.status_code == 401
    assert wrong.json()["error"]["code"] == "PUBLIC_LINK_CODE_INVALID"

    invalid_body = client.post(
        "/auth/exchange",
        content=b"not-json",
        headers={"content-type": "application/json"},
    )
    assert invalid_body.status_code == 400
    assert invalid_body.json()["error"]["code"] == "INVALID_REQUEST_BODY"


def test_cookie_name_override_via_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_COOKIE", "my_custom_cookie")
    assert auth.get_cookie_name() == "my_custom_cookie"
    header = auth.cookie_header_value("my_custom_cookie", "tok")
    lowered = header.lower()
    assert header.startswith("my_custom_cookie=tok")
    assert "httponly=true" in lowered
    assert "secure=true" in lowered
    assert "samesite=lax" in lowered
    assert "path=/" in lowered


def test_env_seeded_code_cannot_replay_after_shared_store_consumption(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """If the same code exists in both the shared store and env, store wins once."""
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(tmp_path / "remote-sessions.json"))
    _enable_env_triple(monkeypatch, token="env-token", code="shared-env-code")
    raw_code, _ = session_store.mint_pairing_code(
        channel="cloudflare_quick_tunnel",
        origin="",
        ttl_seconds=60,
    )
    # Align the env code with the store-minted code to simulate Quick Tunnel start.
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", raw_code)

    token = auth.exchange_code(raw_code)
    assert token is not None
    assert token != "env-token"  # shared store minted a new session token
    assert auth.exchange_code(raw_code) is None  # replay rejected, no env fallback


# =========================================================================
# Persistent pairing control surface + channel capability matrix
# =========================================================================


def test_channels_reports_honest_availability_and_recommendation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = TestClient(app)
    client.cookies.clear()

    _mock_tailscale(monkeypatch, TS_URL, True)
    data = client.get("/api/v1/remote/channels").json()["data"]
    assert data["tailscale_serve"]["available"] is True
    assert data["tailscale_serve"]["serve_configured"] is True
    assert data["tailscale_serve"]["https_url"] == TS_URL
    assert data["tailscale_serve"]["supports_pwa"] is True
    assert data["tailscale_serve"]["supports_ai_plus"] is True
    assert data["tailscale_serve"]["recommended"] is True
    assert data["custom_https"]["available"] is True
    assert data["custom_https"]["supports_pwa"] is True
    assert data["custom_https"]["supports_ai_plus"] is True
    assert data["custom_https"]["recommended"] is False
    assert data["cloudflare_quick_tunnel"]["available"] is True
    assert data["cloudflare_quick_tunnel"]["supports_ai_plus"] is False
    assert data["cloudflare_quick_tunnel"]["recommended"] is False
    assert data["session_summary"] == {"active_codes": 0, "active_sessions": 0}

    _mock_tailscale(monkeypatch, TS_URL, False)
    data = client.get("/api/v1/remote/channels").json()["data"]
    assert data["tailscale_serve"]["available"] is False
    assert data["tailscale_serve"]["serve_configured"] is False
    assert data["tailscale_serve"]["recommended"] is False
    assert data["cloudflare_quick_tunnel"]["recommended"] is True

    _mock_tailscale(monkeypatch, None, False)
    data = client.get("/api/v1/remote/channels").json()["data"]
    assert data["tailscale_serve"]["available"] is False
    assert data["tailscale_serve"]["https_url"] is None
    assert data["custom_https"]["available"] is True
    assert data["cloudflare_quick_tunnel"]["recommended"] is True


def test_channels_session_summary_tracks_codes_and_sessions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_tailscale(monkeypatch, TS_URL, True)
    client = TestClient(app)
    client.cookies.clear()
    code, _ = session_store.mint_pairing_code(
        channel="custom_https",
        origin="https://home.example.com",
        ttl_seconds=60,
    )
    data = client.get("/api/v1/remote/channels").json()["data"]
    assert data["session_summary"] == {"active_codes": 1, "active_sessions": 0}

    token = session_store.exchange_pairing_code(code)
    assert token
    data = client.get("/api/v1/remote/channels").json()["data"]
    assert data["session_summary"] == {"active_codes": 0, "active_sessions": 1}


def test_pair_tailscale_serve_requires_available_url_and_serve_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = TestClient(app)
    client.cookies.clear()

    _mock_tailscale(monkeypatch, None, False)
    unavailable = client.post("/api/v1/remote/pair", json={"channel": "tailscale_serve"})
    assert unavailable.status_code == 400
    assert unavailable.json()["error"]["code"] == "TAILSCALE_UNAVAILABLE"

    _mock_tailscale(monkeypatch, TS_URL, False)
    not_configured = client.post("/api/v1/remote/pair", json={"channel": "tailscale_serve"})
    assert not_configured.status_code == 400
    assert not_configured.json()["error"]["code"] == "TAILSCALE_SERVE_NOT_CONFIGURED"


@pytest.mark.parametrize(
    "custom_origin",
    [
        None,
        "",
        "http://insecure.example.com",
        "https://user:pass@host.example.com",
        "https://host.example.com/path",
    ],
)
def test_pair_custom_https_rejects_invalid_origin(
    custom_origin: str | None,
) -> None:
    client = TestClient(app)
    client.cookies.clear()
    response = client.post(
        "/api/v1/remote/pair",
        json={"channel": "custom_https", "custom_origin": custom_origin},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "INVALID_ORIGIN"

    # Failed validation must not mint an orphan code.
    assert session_store.active_counts()["active_codes"] == 0


def test_revoke_returns_counts_and_clears_pending_codes() -> None:
    code, _ = session_store.mint_pairing_code(
        channel="custom_https",
        origin="https://home.example.com",
        ttl_seconds=60,
    )
    client = TestClient(app)
    client.cookies.clear()
    response = client.post("/api/v1/remote/revoke")
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["revoked"] is True
    assert data["revoked_codes"] >= 1
    assert data["revoked_sessions"] == 0
    assert auth.exchange_code(code) is None
    assert session_store.active_counts() == {"active_codes": 0, "active_sessions": 0}


# =========================================================================
# Real HTTP E2E: desktop pair -> remote listener exchange -> revoke
# =========================================================================


@pytest.mark.parametrize(
    ("channel", "request_body", "tailscale_url", "expected_origin"),
    [
        (
            "custom_https",
            {
                "channel": "custom_https",
                "custom_origin": "https://home.example.com/",
                "code_ttl_seconds": 60,
            },
            None,
            "https://home.example.com",
        ),
        (
            "tailscale_serve",
            {"channel": "tailscale_serve", "code_ttl_seconds": 60},
            TS_URL,
            TS_URL,
        ),
    ],
)
def test_remote_pairing_end_to_end_cross_process_auth_replay_and_revocation(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    channel: str,
    request_body: dict,
    tailscale_url: str | None,
    expected_origin: str,
) -> None:
    state_path = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(state_path))
    if tailscale_url:
        _mock_tailscale(monkeypatch, tailscale_url, True)

    # --- Desktop process mints a persistent pairing code + QR ---
    desktop = TestClient(app)
    desktop.cookies.clear()
    pair_response = desktop.post("/api/v1/remote/pair", json=request_body)
    assert pair_response.status_code == 200
    pair_payload = pair_response.json()
    assert pair_payload["ok"] is True
    pair_data = pair_payload["data"]
    assert pair_data["channel"] == channel
    assert pair_data["origin"] == expected_origin
    one_time_code = pair_data["one_time_code"]
    assert one_time_code
    assert pair_data["pairing_url"] == f"{expected_origin}/link?code={one_time_code}"
    assert pair_data["qr_data_url"].startswith("data:image/png;base64,")
    assert pair_data["expires_at"] > time.time()
    assert pair_data["code_ttl_seconds"] == 60
    assert pair_data["active_sessions"] == 0

    raw_state = state_path.read_text(encoding="utf-8")
    assert one_time_code not in raw_state
    assert hashlib.sha256(one_time_code.encode("utf-8")).hexdigest() in raw_state

    # Desktop mode keeps /auth/exchange closed (404).
    desktop_exchange = desktop.post("/auth/exchange", json={"code": one_time_code})
    assert desktop_exchange.status_code == 404
    assert desktop_exchange.json()["error"]["code"] == "PUBLIC_LINK_AUTH_NOT_CONFIGURED"

    # --- Remote listener process (shared state file) redeems the code ---
    monkeypatch.setenv("LIFE_INDEX_REMOTE_AUTH_ENABLED", "1")
    listener = TestClient(app)
    listener.cookies.clear()
    exchange = listener.post("/auth/exchange", json={"code": one_time_code})
    assert exchange.status_code == 200
    assert exchange.json()["data"]["redirectTo"] == "/"
    set_cookie = exchange.headers.get("set-cookie", "")
    assert f"{COOKIE_NAME}=" in set_cookie
    assert "httponly" in set_cookie.lower()
    assert "secure" in set_cookie.lower()
    assert "samesite=lax" in set_cookie.lower()
    session_token = _extract_cookie_token(exchange)
    assert session_token and session_token != one_time_code

    state_after_exchange = state_path.read_text(encoding="utf-8")
    assert one_time_code not in state_after_exchange
    assert session_token not in state_after_exchange
    assert hashlib.sha256(session_token.encode("utf-8")).hexdigest() in state_after_exchange

    # Replaying the same one-time code fails.
    listener.cookies.clear()
    replay = listener.post("/auth/exchange", json={"code": one_time_code})
    assert replay.status_code == 401
    assert replay.json()["error"]["code"] == "PUBLIC_LINK_CODE_INVALID"

    cookie_headers = {"Cookie": f"{COOKIE_NAME}={session_token}"}
    mock_handshake = AsyncMock(return_value={"status": "ok"})
    with patch("backend.features.system.router.run_handshake", mock_handshake):
        unauthenticated = listener.get("/api/v1/system/handshake")
        assert unauthenticated.status_code == 401
        assert unauthenticated.json()["error"]["code"] == "PUBLIC_LINK_AUTH_REQUIRED"

        authenticated = listener.get(
            "/api/v1/system/handshake", headers=cookie_headers
        )
        assert authenticated.status_code == 200
        assert authenticated.json()["ok"] is True

    # Local-only control surfaces stay blocked even with a valid cookie.
    blocked_remote = listener.get("/api/v1/remote/channels", headers=cookie_headers)
    assert blocked_remote.status_code == 403
    assert blocked_remote.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"

    blocked_public_link = listener.get(
        "/api/public-link/status", headers=cookie_headers
    )
    assert blocked_public_link.status_code == 403
    assert blocked_public_link.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"

    # --- Desktop process revokes every active session in the shared file ---
    monkeypatch.delenv("LIFE_INDEX_REMOTE_AUTH_ENABLED")
    desktop.cookies.clear()
    revoke = desktop.post("/api/v1/remote/revoke")
    assert revoke.status_code == 200
    revoke_data = revoke.json()["data"]
    assert revoke_data["revoked"] is True
    assert revoke_data["revoked_sessions"] >= 1

    state_after_revoke = state_path.read_text(encoding="utf-8")
    assert session_token not in state_after_revoke
    assert any(
        record["revoked"] is True
        for record in json.loads(state_after_revoke)["sessions"]
    )

    # --- Remote listener immediately rejects the same cookie ---
    monkeypatch.setenv("LIFE_INDEX_REMOTE_AUTH_ENABLED", "1")
    listener.cookies.clear()
    revoked_response = listener.get(
        "/api/v1/system/handshake", headers=cookie_headers
    )
    assert revoked_response.status_code == 401
    assert revoked_response.json()["error"]["code"] == "PUBLIC_LINK_AUTH_REQUIRED"


# =========================================================================
# Remote-listener defense-in-depth on every control endpoint
# =========================================================================


def test_remote_listener_mode_blocks_every_remote_control_endpoint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "session-token")
    bare_app = FastAPI()
    bare_app.include_router(remote_router.router, prefix="/api")
    client = TestClient(bare_app)
    calls = (
        ("get", "/api/public-link/status", None),
        ("get", "/api/public-link/events", None),
        ("post", "/api/public-link/start", {"accept_risk": True}),
        ("post", "/api/public-link/stop", {}),
        ("get", "/api/v1/remote/channels", None),
        (
            "post",
            "/api/v1/remote/pair",
            {"channel": "custom_https", "custom_origin": "https://a.example.com"},
        ),
        ("post", "/api/v1/remote/revoke", None),
    )
    for method, path, body in calls:
        kwargs = {"json": body} if body is not None else {}
        response = getattr(client, method)(path, **kwargs)
        assert response.status_code == 403, f"{method} {path}"
        assert response.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"


def test_revoke_all_blocks_env_fallback_code_replay_and_token(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Revoking after a Quick Tunnel code is redeemed must never let the legacy
    env-seeded fallback re-accept that code or keep its env token alive."""
    state_path = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(state_path))

    raw_code, expires_at = session_store.mint_pairing_code(
        channel="cloudflare_quick_tunnel",
        origin="https://demo.trycloudflare.com",
        ttl_seconds=120,
    )
    _enable_env_triple(
        monkeypatch,
        token="legacy-env-token",
        code=raw_code,
        expires_at=expires_at,
    )

    store_token = auth.exchange_code(raw_code)
    assert store_token is not None
    assert store_token != "legacy-env-token"
    assert auth.exchange_code(raw_code) is None

    revoked = session_store.revoke_all()
    assert revoked == {"revoked_codes": 0, "revoked_sessions": 1}
    assert auth.verify_session_cookie(store_token) is False
    # Calling revoke_all() a second time reports 0 (idempotent accounting).
    assert session_store.revoke_all() == {"revoked_codes": 0, "revoked_sessions": 0}
    # Same code must NOT fall back to the legacy env token after revoke_all().
    assert auth.exchange_code(raw_code) is None
    assert auth.verify_session_cookie("legacy-env-token") is False
    assert session_store.active_counts() == {"active_codes": 0, "active_sessions": 0}


def test_revoke_all_before_exchange_blocks_env_fallback(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """Revoking a pending Quick Tunnel code before first redemption blocks both
    shared-store exchange and legacy env-seeded fallback."""
    state_path = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(state_path))

    raw_code, expires_at = session_store.mint_pairing_code(
        channel="cloudflare_quick_tunnel",
        origin="https://demo.trycloudflare.com",
        ttl_seconds=120,
    )
    _enable_env_triple(
        monkeypatch,
        token="legacy-env-token-pending",
        code=raw_code,
        expires_at=expires_at,
    )

    revoked = session_store.revoke_all()
    assert revoked == {"revoked_codes": 1, "revoked_sessions": 0}
    assert auth.exchange_code(raw_code) is None
    assert auth.verify_session_cookie("legacy-env-token-pending") is False


# =========================================================================
# Cross-process lock: two REAL interpreters sharing one state file
# =========================================================================

_STORE_WORKER = """
import json, sys
from backend.features.remote import session_store

mode = sys.argv[1]
print("ready", flush=True)
payload = json.loads(sys.stdin.readline())
if mode == "mint":
    out = [
        session_store.mint_pairing_code(
            channel="custom_https", origin="https://a.example.com", ttl_seconds=300
        )[0]
        for _ in range(payload)
    ]
else:
    out = [session_store.exchange_pairing_code(code) for code in payload]
print(json.dumps(out), flush=True)
"""

_LOCK_HOLDER = """
import sys
from backend import config

def hold(state):
    print("locked", flush=True)
    sys.stdin.readline()
    return state, None

config.update_remote_session_state(hold)
"""


@contextlib.contextmanager
def _children(script: str, *args: str, count: int):
    """Start *count* real interpreters on the inherited state path."""
    processes = [
        subprocess.Popen(
            [sys.executable, "-c", script, *args],
            cwd=PROJECT_ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
        )
        for _ in range(count)
    ]
    try:
        yield processes
    finally:
        for process in processes:
            if process.poll() is None:
                process.kill()
            process.communicate(timeout=30)


def _race(mode: str, payload: object) -> list[list]:
    """Release two store workers at the same moment and collect their results."""
    with _children(_STORE_WORKER, mode, count=2) as workers:
        for worker in workers:
            assert worker.stdout.readline().strip() == "ready"
        for worker in workers:
            worker.stdin.write(json.dumps(payload) + "\n")
            worker.stdin.flush()
        results = [json.loads(worker.stdout.readline()) for worker in workers]
        assert [worker.wait(timeout=60) for worker in workers] == [0, 0]
    return results


def test_concurrent_mint_across_two_processes_loses_no_codes(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(path))

    first, second = _race("mint", 30)

    stored = {record["code_hash"] for record in json.loads(path.read_text("utf-8"))["codes"]}
    assert stored == {session_store.hash_secret(code) for code in first + second}
    assert len(stored) == 60


def test_concurrent_exchange_across_two_processes_is_single_use(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(tmp_path / "remote-sessions.json"))
    codes = [
        session_store.mint_pairing_code(
            channel="custom_https", origin="https://a.example.com", ttl_seconds=300
        )[0]
        for _ in range(20)
    ]

    first, second = _race("exchange", codes)

    winners = [[token for token in pair if token] for pair in zip(first, second)]
    assert [len(tokens) for tokens in winners] == [1] * len(codes)
    # Every winning session survived the other process's writes.
    assert all(session_store.verify_session_token(tokens[0]) for tokens in winners)


def test_held_lock_times_out_fail_closed_and_is_released_by_process_death(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(path))
    code, _ = session_store.mint_pairing_code(
        channel="custom_https", origin="https://a.example.com", ttl_seconds=300
    )
    token = session_store.exchange_pairing_code(code)
    assert token

    with _children(_LOCK_HOLDER, count=1) as (holder,):
        assert holder.stdout.readline().strip() == "locked"
        monkeypatch.setattr(config, "REMOTE_STATE_LOCK_TIMEOUT", 0.2)

        assert session_store.verify_session_token(token) is False
        with pytest.raises(config.RemoteSessionStateError) as raised:
            session_store.revoke_all()
        assert raised.value.code == "REMOTE_STATE_LOCK_TIMEOUT"

        # A crashed holder leaves a lock *file* behind, but no lock.
        holder.kill()
        holder.wait(timeout=30)
        monkeypatch.setattr(config, "REMOTE_STATE_LOCK_TIMEOUT", 5.0)
        assert path.with_name(f"{path.name}.lock").exists()
        assert session_store.verify_session_token(token) is True
        assert session_store.revoke_all()["revoked_sessions"] == 1


# =========================================================================
# Fail-closed persistence
# =========================================================================


def _paired_session(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> tuple[Path, str]:
    path = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(path))
    code, _ = session_store.mint_pairing_code(
        channel="custom_https", origin="https://a.example.com", ttl_seconds=300
    )
    token = session_store.exchange_pairing_code(code)
    assert token
    return path, token


def test_revoke_reports_503_when_the_commit_fails(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path, token = _paired_session(monkeypatch, tmp_path)
    before = path.read_bytes()
    client = TestClient(app)

    def sharing_violation(source, target):
        raise PermissionError(13, "sharing violation")

    with monkeypatch.context() as patched:
        patched.setattr(os, "replace", sharing_violation)
        response = client.post("/api/v1/remote/revoke")

    assert response.status_code == 503
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "REMOTE_STATE_WRITE_FAILED"
    assert payload["data"] is None
    assert path.read_bytes() == before
    assert list(tmp_path.glob("*.tmp")) == []
    assert session_store.verify_session_token(token) is True


def test_transient_replace_sharing_violation_is_retried(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _, token = _paired_session(monkeypatch, tmp_path)
    real_replace = os.replace
    failures = [PermissionError(13, "busy"), PermissionError(13, "busy")]

    def flaky_replace(source, target):
        if failures:
            raise failures.pop()
        real_replace(source, target)

    with monkeypatch.context() as patched:
        patched.setattr(os, "replace", flaky_replace)
        assert session_store.revoke_all()["revoked_sessions"] == 1

    assert failures == []
    assert session_store.verify_session_token(token) is False


@pytest.mark.parametrize(
    "corrupt",
    [
        "{not valid json",
        '{"codes": [], "sessions": [], "revoked_before": "yesterday"}',
        '{"codes": [], "sessions": [], "revoked_before": NaN}',
        '{"codes": [], "sessions": [], "channel_revoked_before": []}',
        '{"codes": [], "sessions": [], "job_codes": {"job-a": "not-a-list"}}',
        '{"codes": [], "sessions": [], "revoked_code_hashes": {}}',
    ],
)
def test_corrupt_state_denies_everything_and_never_uses_the_env_fallback(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, corrupt: str
) -> None:
    path, token = _paired_session(monkeypatch, tmp_path)
    path.write_text(corrupt, encoding="utf-8")
    _mock_tailscale(monkeypatch, TS_URL, True)
    client = TestClient(app)

    responses = (
        client.get("/api/v1/remote/channels"),
        client.post("/api/v1/remote/pair", json={"channel": "tailscale_serve"}),
        client.post("/api/v1/remote/revoke"),
    )
    for response in responses:
        assert response.status_code == 503
        assert response.json()["error"]["code"] == "REMOTE_STATE_CORRUPT"
        assert response.json()["data"] is None

    assert session_store.verify_session_token(token) is False
    assert session_store.exchange_pairing_code("any-code") is None

    _enable_env_triple(monkeypatch, token="env-token", code="env-code")
    assert client.post("/auth/exchange", json={"code": "env-code"}).status_code == 401
    assert auth.verify_session_cookie("env-token") is False
    assert path.read_text(encoding="utf-8") == corrupt


def test_read_only_checks_never_write(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path, token = _paired_session(monkeypatch, tmp_path)
    # An expired record is on disk and would be pruned by a writing check.
    expired, _ = session_store.mint_pairing_code(
        channel="custom_https", origin="https://a.example.com", ttl_seconds=-1
    )
    before = path.read_bytes()

    with patch.object(config, "_write_state_file", side_effect=AssertionError("wrote")):
        assert session_store.verify_session_token(token) is True
        assert session_store.knows_pairing_code(expired) is False
        assert session_store.is_code_revoked(expired) is False
        assert session_store.is_issued_before_revocation(time.time()) is False
        assert session_store.active_counts() == {"active_codes": 0, "active_sessions": 1}

    assert path.read_bytes() == before


# =========================================================================
# Permanent revocation watermarks for env-seeded credentials
# =========================================================================


@pytest.mark.parametrize("launcher_passes_issue_time", [True, False])
def test_revoked_env_token_stays_dead_after_code_expiry_and_pruning(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, launcher_passes_issue_time: bool
) -> None:
    path = tmp_path / "remote-sessions.json"
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(path))
    if launcher_passes_issue_time:
        monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ISSUED_AT", f"{time.time():.6f}")
    raw_code, expires_at = session_store.mint_pairing_code(
        channel="cloudflare_quick_tunnel", origin="", ttl_seconds=120
    )
    _enable_env_triple(monkeypatch, token="legacy-env-token", code=raw_code, expires_at=expires_at)
    assert auth.verify_session_cookie("legacy-env-token") is True

    session_store.revoke_all()
    assert auth.verify_session_cookie("legacy-env-token") is False

    monkeypatch.setattr(time, "time", lambda: expires_at + 10)
    session_store.mint_pairing_code(  # a write transaction prunes the expired code
        channel="custom_https", origin="https://a.example.com", ttl_seconds=60
    )
    stored = json.loads(path.read_text(encoding="utf-8"))
    assert [record["channel"] for record in stored["codes"]] == ["custom_https"]
    assert stored["revoked_before"] > 0

    assert auth.exchange_code(raw_code) is None
    assert auth.verify_session_cookie("legacy-env-token") is False


def test_env_only_code_and_token_are_dead_after_revocation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A standalone listener whose code never entered the store is covered too."""
    _enable_env_triple(monkeypatch, token="env-token", code="env-only-code")
    session_store.revoke_all()

    assert auth.exchange_code("env-only-code") is None
    assert auth.verify_session_cookie("env-token") is False


def test_channel_watermark_is_scoped_and_newer_credentials_still_work(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ISSUED_AT", f"{time.time() - 1:.6f}")
    _enable_env_triple(monkeypatch, token="env-token", code="env-code")

    session_store.revoke_channel("custom_https")
    assert auth.verify_session_cookie("env-token") is True

    session_store.revoke_channel("cloudflare_quick_tunnel")
    assert auth.verify_session_cookie("env-token") is False
    assert auth.exchange_code("env-code") is None

    # A tunnel started after the revocation is unaffected.
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ISSUED_AT", f"{time.time() + 1:.6f}")
    assert auth.verify_session_cookie("env-token") is True
    assert auth.exchange_code("env-code") == "env-token"


def test_unreadable_issue_time_counts_as_older_than_any_revocation(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ISSUED_AT", "nan")
    _enable_env_triple(monkeypatch, token="env-token", code="env-code")
    session_store.revoke_all()

    assert auth.verify_session_cookie("env-token") is False


@pytest.mark.parametrize("stopped_after_code_expiry", [False, True])
def test_env_token_of_a_stopped_job_stays_dead(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, stopped_after_code_expiry: bool
) -> None:
    """A listener that survives its job's teardown is not re-accepted later."""
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(tmp_path / "remote-sessions.json"))
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ISSUED_AT", f"{time.time():.6f}")
    raw_code, expires_at = session_store.mint_pairing_code(
        channel="cloudflare_quick_tunnel", origin="", ttl_seconds=120, job_id="job-a"
    )
    _enable_env_triple(monkeypatch, token="job-a-token", code=raw_code, expires_at=expires_at)
    assert auth.verify_session_cookie("job-a-token") is True

    if not stopped_after_code_expiry:
        session_store.revoke_job("job-a")
    monkeypatch.setattr(time, "time", lambda: expires_at + 10)
    session_store.mint_pairing_code(  # a write transaction prunes the expired code
        channel="custom_https", origin="https://a.example.com", ttl_seconds=60
    )
    if stopped_after_code_expiry:
        assert auth.verify_session_cookie("job-a-token") is True
        session_store.revoke_job("job-a")

    assert auth.verify_session_cookie("job-a-token") is False
    assert auth.exchange_code(raw_code) is None


def test_revoke_job_leaves_other_jobs_alone() -> None:
    def pair(job_id: str | None) -> tuple[str, str]:
        used, _ = session_store.mint_pairing_code(
            channel="cloudflare_quick_tunnel", origin="", ttl_seconds=60, job_id=job_id
        )
        token = session_store.exchange_pairing_code(used)
        pending, _ = session_store.mint_pairing_code(
            channel="cloudflare_quick_tunnel", origin="", ttl_seconds=60, job_id=job_id
        )
        assert token
        return token, pending

    token_a, pending_a = pair("job-a")
    token_b, pending_b = pair("job-b")
    token_untagged, _ = pair(None)

    assert session_store.revoke_job("") == {"revoked_codes": 0, "revoked_sessions": 0}
    assert session_store.revoke_job("job-a") == {"revoked_codes": 1, "revoked_sessions": 1}

    assert session_store.verify_session_token(token_a) is False
    assert session_store.exchange_pairing_code(pending_a) is None
    assert session_store.verify_session_token(token_b) is True
    assert session_store.verify_session_token(token_untagged) is True
    assert session_store.exchange_pairing_code(pending_b)


# =========================================================================
# Input hygiene
# =========================================================================


@pytest.mark.parametrize("supplied", ["\u9a8c\u8bc1\u7801", "caf\u00e9", "\ud800"])
def test_non_ascii_exchange_code_is_a_clean_401(
    monkeypatch: pytest.MonkeyPatch, supplied: str
) -> None:
    _enable_env_triple(monkeypatch, token="env-token", code="env-code")
    client = TestClient(app)

    response = client.post(
        "/auth/exchange",
        content=json.dumps({"code": supplied}).encode("ascii"),
        headers={"content-type": "application/json"},
    )

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "PUBLIC_LINK_CODE_INVALID"


def test_non_ascii_session_cookie_is_a_clean_401(monkeypatch: pytest.MonkeyPatch) -> None:
    _enable_env_triple(monkeypatch, token="env-token", code="env-code")
    client = TestClient(app)

    response = client.get(
        "/api/version", headers={"Cookie": f"{COOKIE_NAME}=caf\u00e9".encode("latin-1")}
    )

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "PUBLIC_LINK_AUTH_REQUIRED"


@pytest.mark.parametrize("port", ["0", "65536", "99999", "abc", "-1"])
def test_custom_https_origin_rejects_invalid_ports(port: str) -> None:
    with pytest.raises(ValueError):
        validate_custom_https_origin(f"https://host.example.com:{port}")

    response = TestClient(app).post(
        "/api/v1/remote/pair",
        json={"channel": "custom_https", "custom_origin": f"https://host.example.com:{port}"},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "INVALID_ORIGIN"


def test_custom_https_origin_keeps_valid_ports() -> None:
    for port in ("1", "8443", "65535"):
        origin = f"https://host.example.com:{port}"
        assert validate_custom_https_origin(origin + "/") == origin


# =========================================================================
# Test isolation
# =========================================================================


def test_pytest_never_touches_a_developer_shell_state_file(tmp_path: Path) -> None:
    real_file = tmp_path / "developer-remote-sessions.json"
    content = b'{"codes": [], "sessions": [{"token_hash": "keep-me", "expires_at": 4102444800}]}'
    real_file.write_bytes(content)

    completed = subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "backend/features/remote/test_remote.py::test_auth_exchange_not_configured_on_desktop",
            "-q",
            "-p",
            "no:cacheprovider",
        ],
        cwd=PROJECT_ROOT,
        env={**os.environ, "LIFE_INDEX_REMOTE_STATE_PATH": str(real_file)},
        capture_output=True,
        text=True,
        timeout=120,
    )

    assert completed.returncode == 0, completed.stdout
    assert real_file.read_bytes() == content
    assert not real_file.with_name(f"{real_file.name}.lock").exists()


def test_env_credentials_stay_revoked_and_consumed_across_process_restart(
    tmp_path: Path,
) -> None:
    """Restarting a listener with the same legacy env triple after consumption
    or revoke_all() must never resurrect the code or session cookie."""
    state_path = tmp_path / "remote-sessions.json"
    expires_at = str(int(time.time()) + 300)
    env = {
        **os.environ,
        "LIFE_INDEX_REMOTE_STATE_PATH": str(state_path),
        "LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN": "restart-env-token",
        "LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE": "restart-env-code",
        "LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT": expires_at,
    }
    env.pop("LIFE_INDEX_PUBLIC_LINK_ISSUED_AT", None)

    def run_py(code: str) -> str:
        proc = subprocess.run(
            [sys.executable, "-c", code],
            cwd=PROJECT_ROOT,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        assert proc.returncode == 0, proc.stderr
        return proc.stdout.strip()

    # Process 1 redeems the legacy env code once.
    assert (
        run_py("from backend.features.remote import auth; print(auth.exchange_code('restart-env-code'))")
        == "restart-env-token"
    )
    # Process 2 (fresh interpreter, same env triple) cannot redeem it again.
    assert (
        run_py("from backend.features.remote import auth; print(auth.exchange_code('restart-env-code'))")
        == "None"
    )
    # Desktop revokes all sessions.
    run_py("from backend.features.remote import session_store; session_store.revoke_all()")
    # Process 3 (fresh interpreter started AFTER revoke_all with same env triple)
    # rejects BOTH the cookie and the one-time code permanently.
    out = run_py(
        "from backend.features.remote import auth; "
        "print(auth.verify_session_cookie('restart-env-token'), auth.exchange_code('restart-env-code'))"
    )
    assert out == "False None"
