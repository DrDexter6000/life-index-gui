"""Unified remote access feature router (desktop-only control surface).

Owns both route groups under one ``RemoteSession`` authority:

- ``/api/public-link/*`` — temporary Cloudflare Quick Tunnel lifecycle
  (``gui.remote_link.v1`` contract preserved for scripts and the GUI dialog).
- ``/api/v1/remote/*`` — persistent channel capability matrix, one-time
  pairing code/QR handoff for Tailscale Serve / Custom HTTPS, and true
  session revocation backed by the shared :mod:`session_store`.

Every endpoint is ``RoutePosture.LOCAL_ONLY_CONTROL`` and additionally
re-checks the remote-listener gate (defense-in-depth alongside middleware):
pairing and tunnel control must never be reachable from a remote listener.
"""

from __future__ import annotations

import logging
from typing import Any, Literal

from fastapi import APIRouter, Body
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field

from backend.config import RemoteSessionStateError
from backend.core.security import (
    RoutePosture,
    apply_router_posture,
    is_remote_listener_mode,
)
from backend.core.tunnel_launcher import (
    detect_tailscale_serve_configured,
    detect_tailscale_serve_https_url,
    generate_pairing_qr_data_url,
    validate_custom_https_origin,
)
from backend.features.remote import session_store, tunnel
from backend.models.response import APIResponse

logger = logging.getLogger(__name__)

router = APIRouter()

_STATE_UNAVAILABLE_MESSAGE = "远程会话状态不可用，本次操作未生效，请稍后重试。"
_AUTH_BLOCKED_MESSAGE = "远程通道不可访问配对控制面。"

_TAILSCALE_NOTE = (
    "Tailscale Serve 长期私有 HTTPS 通道；一次性配对码可兑换长期会话，可在桌面端随时吊销。"
)
_CUSTOM_HTTPS_NOTE = (
    "自定义 HTTPS 反向代理长期通道；请自行确保 TLS 与来源可信，配对码可兑换长期会话。"
)
_QUICK_TUNNEL_NOTE = (
    "临时通道：Quick Tunnel 一次性码 + 会话 cookie；不支持 SSE，AI+ 自动禁用。"
)


class RemotePairRequest(BaseModel):
    channel: Literal["tailscale_serve", "custom_https"]
    custom_origin: str | None = None
    code_ttl_seconds: int = Field(120, ge=30, le=600)


class RemoteChannelInfo(BaseModel):
    """Capabilities of one transport channel."""

    available: bool
    serve_configured: bool = Field(default_factory=bool)
    https_url: str | None = None
    supports_pwa: bool
    supports_ai_plus: bool
    recommended: bool
    note: str


class RemoteSessionSummary(BaseModel):
    """Live RemoteSession counters from the shared session store."""

    active_codes: int
    active_sessions: int


class RemoteChannelsData(BaseModel):
    """Transport channel capability matrix."""

    tailscale_serve: RemoteChannelInfo
    cloudflare_quick_tunnel: RemoteChannelInfo
    custom_https: RemoteChannelInfo
    session_summary: RemoteSessionSummary


class RemotePairData(BaseModel):
    """One-time pairing code plus QR handoff."""

    channel: Literal["tailscale_serve", "custom_https"]
    origin: str
    pairing_url: str
    one_time_code: str
    expires_at: float = Field(description="Code expiry as Unix epoch seconds.")
    code_ttl_seconds: int
    qr_data_url: str
    active_sessions: int


class RemoteRevokeData(BaseModel):
    """Pending codes cleared and sessions revoked."""

    revoked: Literal[True]
    revoked_codes: int
    revoked_sessions: int


def _error(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=APIResponse.error_response(code, message).model_dump(),
    )


def _auth_blocked() -> JSONResponse:
    return _error(403, "PUBLIC_LINK_AUTH_BLOCKED", _AUTH_BLOCKED_MESSAGE)


def _state_unavailable(exc: RemoteSessionStateError) -> JSONResponse:
    logger.warning("Remote session state unavailable: %s", exc.code, exc_info=exc)
    return _error(503, exc.code, _STATE_UNAVAILABLE_MESSAGE)


# ---------------------------------------------------------------------------
# /api/public-link/* — Quick Tunnel lifecycle (gui.remote_link.v1)
# ---------------------------------------------------------------------------


@router.get("/public-link/status", tags=["public-link"])
def public_link_status() -> APIResponse[dict[str, Any]]:
    if is_remote_listener_mode():
        return _auth_blocked()
    return tunnel.public_link_status()


@router.get("/public-link/events", tags=["public-link"])
async def public_link_events():
    if is_remote_listener_mode():
        return _auth_blocked()
    return StreamingResponse(tunnel.stream_events(), media_type="text/event-stream")


@router.post("/public-link/start", tags=["public-link"])
def start_public_link(body: dict[str, Any] = Body(default_factory=dict)):
    if is_remote_listener_mode():
        return _auth_blocked()
    return tunnel.start_public_link(body)


@router.post("/public-link/stop", tags=["public-link"])
def stop_public_link(body: dict[str, Any] | None = Body(default=None)):
    if is_remote_listener_mode():
        return _auth_blocked()
    return tunnel.stop_public_link(body)


# ---------------------------------------------------------------------------
# /api/v1/remote/* — persistent pairing + revocation control surface
# ---------------------------------------------------------------------------


@router.get(
    "/v1/remote/channels",
    tags=["remote"],
    response_model=APIResponse[RemoteChannelsData],
    response_model_exclude_unset=True,
)
def remote_channels():
    if is_remote_listener_mode():
        return _auth_blocked()
    ts_url = detect_tailscale_serve_https_url()
    serve_configured = detect_tailscale_serve_configured() if ts_url else False
    tailscale_ready = bool(ts_url and serve_configured)
    try:
        counts = session_store.active_counts()
    except RemoteSessionStateError as exc:
        return _state_unavailable(exc)
    # Dumped to a plain dict so ``response_model_exclude_unset`` keeps exactly the
    # keys built here: other channels gain no ``serve_configured`` / ``https_url``.
    return APIResponse.success(
        {
            "tailscale_serve": {
                "available": tailscale_ready,
                "serve_configured": serve_configured,
                "https_url": ts_url,
                "supports_pwa": True,
                "supports_ai_plus": True,
                "recommended": tailscale_ready,
                "note": _TAILSCALE_NOTE,
            },
            "custom_https": {
                "available": True,
                "supports_pwa": True,
                "supports_ai_plus": True,
                "recommended": False,
                "note": _CUSTOM_HTTPS_NOTE,
            },
            "cloudflare_quick_tunnel": {
                "available": True,
                "supports_pwa": True,
                "supports_ai_plus": False,
                "recommended": not tailscale_ready,
                "note": _QUICK_TUNNEL_NOTE,
            },
            "session_summary": {
                "active_codes": counts["active_codes"],
                "active_sessions": counts["active_sessions"],
            },
        }
    ).model_dump()


@router.post("/v1/remote/pair", tags=["remote"], response_model=APIResponse[RemotePairData])
def remote_pair(body: RemotePairRequest):
    if is_remote_listener_mode():
        return _auth_blocked()

    if body.channel == "tailscale_serve":
        ts_url = detect_tailscale_serve_https_url()
        if not ts_url:
            return _error(400, "TAILSCALE_UNAVAILABLE", "Tailscale Serve HTTPS URL is unavailable.")
        if not detect_tailscale_serve_configured():
            return _error(
                400,
                "TAILSCALE_SERVE_NOT_CONFIGURED",
                "Tailscale Serve is not configured for HTTPS.",
            )
        origin = ts_url.rstrip("/")
    else:
        try:
            origin = validate_custom_https_origin(body.custom_origin or "")
        except ValueError as exc:
            return _error(400, "INVALID_ORIGIN", str(exc))

    try:
        one_time_code, expires_at = session_store.mint_pairing_code(
            channel=body.channel,
            origin=origin,
            ttl_seconds=body.code_ttl_seconds,
            session_ttl_seconds=session_store.DEFAULT_SESSION_TTL_SECONDS,
        )
        counts = session_store.active_counts()
    except RemoteSessionStateError as exc:
        return _state_unavailable(exc)
    pairing_url = f"{origin}/link?code={one_time_code}"
    qr_data_url = generate_pairing_qr_data_url(pairing_url)
    return APIResponse.success(
        {
            "channel": body.channel,
            "origin": origin,
            "pairing_url": pairing_url,
            "one_time_code": one_time_code,
            "expires_at": expires_at,
            "code_ttl_seconds": body.code_ttl_seconds,
            "qr_data_url": qr_data_url,
            "active_sessions": counts["active_sessions"],
        }
    )


@router.post("/v1/remote/revoke", tags=["remote"], response_model=APIResponse[RemoteRevokeData])
def remote_revoke():
    if is_remote_listener_mode():
        return _auth_blocked()
    try:
        result = session_store.revoke_all()
    except RemoteSessionStateError as exc:
        return _state_unavailable(exc)
    return APIResponse.success(
        {
            "revoked": True,
            "revoked_codes": result["revoked_codes"],
            "revoked_sessions": result["revoked_sessions"],
        }
    )


apply_router_posture(router, RoutePosture.LOCAL_ONLY_CONTROL)
