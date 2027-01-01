"""System APIRouter — CLI v2.1.0 startup handshake & desktop-only host-agent config."""

from __future__ import annotations

import os
from urllib.parse import urlparse

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from backend.config import resolve_host_agent_url, save_persisted_host_agent_url
from backend.core.cli_runner import CLIRunner
from backend.core.handshake import run_handshake
from backend.core.security import is_remote_ai_disabled, is_remote_listener_mode
from backend.models.response import APIResponse

router = APIRouter(tags=["system"])

_runner = CLIRunner()


def get_cli_runner() -> CLIRunner:
    """Return the injectable CLI runner for system handshake probes."""
    return _runner


class SystemConfigUpdateRequest(BaseModel):
    """Desktop-only runtime update for the configured external Host Agent URL."""

    host_agent_url: str | None = None


def _current_config_payload() -> dict[str, object]:
    url = resolve_host_agent_url()
    return {
        "listener_mode": "remote" if is_remote_listener_mode() else "desktop",
        "host_agent_configured": url is not None,
        "host_agent_url": url,
        "remote_ai_disabled": is_remote_ai_disabled(),
    }


def _validate_host_agent_url(raw: str) -> str:
    cleaned = raw.strip().rstrip("/")
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("host_agent_url must be a valid http:// or https:// URL")
    return cleaned


@router.get("/v1/system/handshake")
async def system_handshake(
    runner: CLIRunner = Depends(get_cli_runner),
) -> JSONResponse:
    """Run the reader-first CLI v2.1.0 version + health handshake."""
    result = await run_handshake(runner)
    return JSONResponse(
        status_code=200,
        content=APIResponse.success(result).model_dump(),
    )


@router.get("/system/config")
async def get_system_config() -> JSONResponse:
    """Return desktop-only GUI runtime configuration posture (403 on remote listeners)."""
    if is_remote_listener_mode():
        return JSONResponse(
            status_code=403,
            content=APIResponse.error_response(
                "PUBLIC_LINK_AUTH_BLOCKED",
                "Local control and configuration endpoints are unavailable on remote listeners.",
            ).model_dump(),
        )
    return JSONResponse(
        status_code=200,
        content=APIResponse.success(_current_config_payload()).model_dump(),
    )


@router.put("/system/config")
async def update_system_config(body: SystemConfigUpdateRequest) -> JSONResponse:
    """Update the process-local Host Agent URL on the desktop backend only."""
    if is_remote_listener_mode():
        return JSONResponse(
            status_code=403,
            content=APIResponse.error_response(
                "PUBLIC_LINK_AUTH_BLOCKED",
                "Local control and configuration endpoints are unavailable on remote listeners.",
            ).model_dump(),
        )
    if body.host_agent_url is None or not body.host_agent_url.strip():
        os.environ.pop("LIFE_INDEX_HOST_AGENT_URL", None)
        save_persisted_host_agent_url(None)
    else:
        try:
            validated = _validate_host_agent_url(body.host_agent_url)
        except ValueError as exc:
            return JSONResponse(
                status_code=400,
                content=APIResponse.error_response("VALIDATION_ERROR", str(exc)).model_dump(),
            )
        os.environ["LIFE_INDEX_HOST_AGENT_URL"] = validated
        save_persisted_host_agent_url(validated)

    return JSONResponse(
        status_code=200,
        content=APIResponse.success(_current_config_payload()).model_dump(),
    )


__all__ = ["SystemConfigUpdateRequest", "get_cli_runner", "router"]
