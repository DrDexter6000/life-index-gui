"""Feature tests for the desktop-only remote channel status surface.

v1.0 contract honesty: long-term pairing is planned (501 REMOTE_PAIRING_PLANNED),
channels report the pairing channels honestly unavailable, and the desktop
process never mints redeemable-looking codes. Every claim below goes through
the real HTTP routes (TestClient), including a desktop-mode ``/auth/exchange``
call against the real ``backend.main`` app.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import backend.features.public_link.router as public_link_module
from backend import public_link_auth
from backend.main import app as main_app
from backend.public_link_auth import clear_code_store, exchange_code, set_code

TS_URL = "https://my-box.tail-net-1234.ts.net"

AUTH_ENV_KEYS = (
    "LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN",
    "LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE",
    "LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT",
)


@pytest.fixture(autouse=True)
def _desktop_mode_with_clean_code_store(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in AUTH_ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    clear_code_store()
    yield
    clear_code_store()


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(public_link_module.router, prefix="/api")
    return TestClient(app)


def _mock_tailscale(
    monkeypatch: pytest.MonkeyPatch,
    url: str | None,
    *,
    serve_configured: bool | None = None,
) -> None:
    if serve_configured is None:
        serve_configured = url is not None
    monkeypatch.setattr(public_link_module, "detect_tailscale_serve_https_url", lambda: url)
    monkeypatch.setattr(
        public_link_module,
        "detect_tailscale_serve_configured",
        lambda: serve_configured,
    )


# ---------------------------------------------------------------------------
# Desktop-only guard
# ---------------------------------------------------------------------------


def test_remote_listener_mode_blocks_every_remote_control_endpoint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "session-token")
    client = _client()
    calls = (
        ("get", "/api/v1/remote/channels", None),
        ("post", "/api/v1/remote/pair", {"channel": "custom_https", "custom_origin": "https://a.example.com"}),
        ("post", "/api/v1/remote/revoke", None),
    )
    for method, path, body in calls:
        kwargs = {"json": body} if body is not None else {}
        response = getattr(client, method)(path, **kwargs)
        assert response.status_code == 403, f"{method} {path}"
        assert response.json()["error"]["code"] == "PUBLIC_LINK_AUTH_BLOCKED"


# ---------------------------------------------------------------------------
# GET /api/v1/remote/channels — honest v1.0 capability matrix
# ---------------------------------------------------------------------------


def test_channels_reports_long_term_pairing_honestly_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_tailscale(monkeypatch, TS_URL)
    data = _client().get("/api/v1/remote/channels").json()["data"]

    assert data["tailscale_serve"]["available"] is False
    assert data["custom_https"]["available"] is False
    assert data["cloudflare_quick_tunnel"]["available"] is True

    # Probe info stays read-only for display even though pairing is planned.
    assert data["tailscale_serve"]["https_url"] == TS_URL
    assert data["tailscale_serve"]["serve_configured"] is True

    # Honest notes: long-term pairing + revocation planned for v1.1,
    # v1.0 falls back to the temporary cloudflared public link.
    for channel in ("tailscale_serve", "custom_https"):
        assert "v1.1" in data[channel]["note"], channel
        assert "cloudflared" in data[channel]["note"], channel
        assert "公开链接" in data[channel]["note"], channel
    assert data["cloudflare_quick_tunnel"]["note"]
    assert "v1.0" in data["cloudflare_quick_tunnel"]["note"]

    # Quick Tunnel is the only usable v1.0 channel, so it is the honest pick.
    assert data["tailscale_serve"]["recommended"] is False
    assert data["cloudflare_quick_tunnel"]["recommended"] is True


def test_channels_reports_tailscale_domain_but_serve_not_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_tailscale(monkeypatch, TS_URL, serve_configured=False)
    data = _client().get("/api/v1/remote/channels").json()["data"]
    assert data["tailscale_serve"]["available"] is False
    assert data["tailscale_serve"]["serve_configured"] is False
    assert data["tailscale_serve"]["https_url"] == TS_URL


def test_channels_reports_tailscale_probe_absent(monkeypatch: pytest.MonkeyPatch) -> None:
    _mock_tailscale(monkeypatch, None)
    data = _client().get("/api/v1/remote/channels").json()["data"]
    assert data["tailscale_serve"]["available"] is False
    assert data["tailscale_serve"]["serve_configured"] is False
    assert data["tailscale_serve"]["https_url"] is None


# ---------------------------------------------------------------------------
# POST /api/v1/remote/pair — fail-closed 501, never issues dead codes
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("body", [
    {"channel": "tailscale_serve"},
    {"channel": "custom_https", "custom_origin": "https://home.example.com/"},
])
def test_pair_fail_closed_501_planned_and_writes_no_orphan_code(
    monkeypatch: pytest.MonkeyPatch,
    body: dict,
) -> None:
    # Even a fully working Tailscale Serve setup must not mint codes: the
    # desktop process cannot redeem them itself.
    _mock_tailscale(monkeypatch, TS_URL)
    response = _client().post("/api/v1/remote/pair", json=body)
    assert response.status_code == 501
    payload = response.json()["error"]
    assert payload["code"] == "REMOTE_PAIRING_PLANNED"
    assert "长期安全配对" in payload["message"]
    assert "v1.1" in payload["message"]
    assert "公开链接" in payload["message"]
    assert "npm run remote-link:start" in payload["message"]
    assert response.json()["ok"] is False
    assert response.json()["data"] is None

    # No orphan code may land in the in-memory store, redeemable or not.
    assert public_link_auth._code_store == {}


def test_pair_never_issues_a_qr_even_with_quick_tunnel_style_codes_present(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_tailscale(monkeypatch, None)
    response = _client().post(
        "/api/v1/remote/pair",
        json={"channel": "tailscale_serve", "code_ttl_seconds": 60},
    )
    assert response.status_code == 501
    assert response.json()["error"]["code"] == "REMOTE_PAIRING_PLANNED"
    assert public_link_auth._code_store == {}


# ---------------------------------------------------------------------------
# POST /api/v1/remote/revoke — interface kept, store still cleared
# ---------------------------------------------------------------------------


def test_revoke_returns_revoked_and_clears_pending_codes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mock_tailscale(monkeypatch, None)
    set_code("pending-code", expires_in=60)
    assert "pending-code" in public_link_auth._code_store

    response = _client().post("/api/v1/remote/revoke")
    assert response.status_code == 200
    assert response.json()["data"] == {"revoked": True}
    assert public_link_auth._code_store == {}
    assert exchange_code("pending-code") is False


# ---------------------------------------------------------------------------
# Real HTTP /auth/exchange (backend.main app) — desktop never opens redemption
# ---------------------------------------------------------------------------


def test_desktop_auth_exchange_returns_404_so_desktop_issued_codes_stay_unredeemable() -> None:
    """Desktop mode must not open /auth/exchange: that is exactly why the
    old desktop-minted pairing codes were dead — guard the topology."""
    client = TestClient(main_app)
    response = client.post("/auth/exchange", json={"code": "any-desktop-code"})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "PUBLIC_LINK_AUTH_NOT_CONFIGURED"
