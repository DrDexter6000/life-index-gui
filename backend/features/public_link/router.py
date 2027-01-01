"""Desktop-only remote channel status surface.

v1.0 honesty: the desktop process cannot redeem codes it mints —
``/auth/exchange`` only answers on the spawned tunneled listener (desktop
mode returns 404, listener mode only accepts its env-seeded code). So the
long-term pairing flow (tailscale serve / custom HTTPS one-time codes + QR)
stays unplanned-in-code and ``POST /pair`` fails closed with ``501
REMOTE_PAIRING_PLANNED`` instead of issuing dead codes and QRs; it ships
with v1.1's unified ``RemoteSession`` (M1.1-ARCH ARCH-2). ``GET /channels``
keeps the Tailscale probe (``https_url`` / ``serve_configured``) read-only
for display. Every endpoint re-checks the remote-listener gate
(defense-in-depth alongside middleware): pairing control must never be
reachable from a tunneled listener. Process launching stays in
``backend/core/tunnel_launcher``.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from backend.core.security import is_remote_listener_mode
from backend.core.tunnel_launcher import (
    detect_tailscale_serve_configured,
    detect_tailscale_serve_https_url,
)
from backend.models.response import APIResponse
from backend.public_link_auth import clear_code_store

router = APIRouter(prefix="/v1/remote", tags=["remote"])

_AUTH_BLOCKED_MESSAGE = "远程通道不可访问配对控制面。"

_REMOTE_PAIRING_PLANNED_MESSAGE = (
    "长期安全配对（Tailscale Serve / 自定义 HTTPS）规划在 v1.1 提供，"
    "当前 v1.0 请使用右上角「公开链接」或 `npm run remote-link:start` 启动临时加密通道。"
)

_QUICK_TUNNEL_NOTE = (
    "v1.0 可用的临时通道：右上角「公开链接」即基于 Quick Tunnel；"
    "不支持 SSE，AI+ 自动禁用。"
)

_LONG_TERM_PLANNED_NOTE = (
    "长期安全配对与会话吊销规划在 v1.1 的统一 RemoteSession 架构交付；"
    "v1.0 请使用临时 cloudflared 公开链接（右上角「公开链接」或 `npm run remote-link:start`）。"
)


class RemotePairRequest(BaseModel):
    channel: Literal["tailscale_serve", "custom_https"]
    custom_origin: str | None = None
    code_ttl_seconds: int = Field(120, ge=30, le=600)


def _error(status_code: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=APIResponse.error_response(code, message).model_dump(),
    )


@router.get("/channels")
def remote_channels():
    if is_remote_listener_mode():
        return _error(403, "PUBLIC_LINK_AUTH_BLOCKED", _AUTH_BLOCKED_MESSAGE)
    ts_url = detect_tailscale_serve_https_url()
    serve_configured = detect_tailscale_serve_configured() if ts_url else False
    return APIResponse.success(
        {
            "tailscale_serve": {
                # v1.0: probe info stays read-only; pairing ships with v1.1.
                "available": False,
                "serve_configured": serve_configured,
                "https_url": ts_url,
                "supports_pwa": True,
                "supports_ai_plus": True,
                "recommended": False,
                "note": _LONG_TERM_PLANNED_NOTE,
            },
            "cloudflare_quick_tunnel": {
                "available": True,
                "supports_pwa": True,
                "supports_ai_plus": False,
                "recommended": True,
                "note": _QUICK_TUNNEL_NOTE,
            },
            "custom_https": {
                "available": False,
                "supports_pwa": True,
                "supports_ai_plus": True,
                "recommended": False,
                "note": _LONG_TERM_PLANNED_NOTE,
            },
        }
    )


@router.post("/pair")
def remote_pair(body: RemotePairRequest):  # noqa: ARG001 - body kept for stable request contract
    if is_remote_listener_mode():
        return _error(403, "PUBLIC_LINK_AUTH_BLOCKED", _AUTH_BLOCKED_MESSAGE)
    # Fail closed: issuing a code + QR here would create a pairing URL the
    # desktop process itself can never redeem (/auth/exchange is 404 on the
    # desktop and only trusts the listener's env-seeded code), and /revoke
    # cannot retract already-open listener sessions. Planned for v1.1.
    return _error(501, "REMOTE_PAIRING_PLANNED", _REMOTE_PAIRING_PLANNED_MESSAGE)


@router.post("/revoke")
def remote_revoke():
    if is_remote_listener_mode():
        return _error(403, "PUBLIC_LINK_AUTH_BLOCKED", _AUTH_BLOCKED_MESSAGE)
    clear_code_store()
    return APIResponse.success({"revoked": True})
