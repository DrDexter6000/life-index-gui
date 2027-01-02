"""System APIRouter — CLI v2.1.0 startup handshake, legacy health/version surfaces, & desktop-only host-agent config.

``/api/health``, ``/api/version`` and ``/api/health/data-audit`` are the v1
compatibility surfaces agents and the GUI already consume; they are backed by
the same :func:`backend.core.handshake.run_handshake` engine as
``/api/v1/system/handshake`` so the whole backend shares one CLI execution
engine (:class:`CLIRunner`) and one ``MIN_CLI_REPO_VERSION`` floor.
"""

from __future__ import annotations

import os
from typing import Any, Literal
from urllib.parse import urlparse

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from typing_extensions import TypeAliasType

from backend.config import resolve_host_agent_url, save_persisted_host_agent_url
from backend.core.cli_runner import CLIRunner, run_diagnostic_json
from backend.core.commands.system import health_data_audit_args
from backend.core.handshake import run_handshake
from backend.core.presentation import scrub_host_paths
from backend.core.security import (
    RoutePosture,
    apply_router_posture,
    is_remote_ai_disabled,
    is_remote_listener_mode,
    route_posture,
)
from backend.models.response import APIResponse
from backend.version_info import compatibility_version_payload, enrich_handshake_version

router = APIRouter(tags=["system"])

_runner = CLIRunner()


def get_cli_runner() -> CLIRunner:
    """Return the injectable CLI runner for system handshake probes."""
    return _runner


class SystemConfigUpdateRequest(BaseModel):
    """Desktop-only runtime update for the configured external Host Agent URL."""

    host_agent_url: str | None = None


# ── response models ──────────────────────────────────────────────────────

SystemHandshakeStatus = TypeAliasType(
    "SystemHandshakeStatus",
    Literal["ok", "degraded", "incompatible", "unavailable", "unhealthy"],
)


class SystemHandshakeErrorDetail(BaseModel):
    """``run_handshake()`` terminal or health-probe error."""

    model_config = ConfigDict(extra="allow")

    code: str
    message: str
    returncode: int = Field(default_factory=int)
    detail: str = Field(default_factory=str)


class SystemHandshakeCapabilities(BaseModel):
    """Additive CLI subcommands probed through ``--help``."""

    model_config = ConfigDict(extra="allow")

    journal_delete: bool = Field(default_factory=bool)


class SystemHandshakeData(BaseModel):
    """CLI startup handshake result (reader-first: version, then health)."""

    status: SystemHandshakeStatus
    cli_available: bool
    compatible: bool
    upgrade_required: bool
    package_version: str | None
    repo_version: str | None
    onboarding_schema_version: str | None
    minimum_repo_version: str
    health_status: Literal["healthy", "degraded", "unhealthy"] | None
    checks: list[dict[str, Any]]
    health: dict[str, Any] | None
    capabilities: SystemHandshakeCapabilities = Field(
        default_factory=SystemHandshakeCapabilities
    )
    error: SystemHandshakeErrorDetail | None


class SystemConfigData(BaseModel):
    """Desktop-only GUI runtime configuration posture."""

    listener_mode: Literal["desktop", "remote"]
    host_agent_configured: bool
    host_agent_url: str | None
    remote_ai_disabled: bool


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


@router.get("/health")
async def health_check(runner: CLIRunner = Depends(get_cli_runner)) -> APIResponse:
    """Verify FastAPI is running and the stable CLI contract is reachable."""
    payload = enrich_handshake_version(await run_handshake(runner))
    return APIResponse.success(scrub_host_paths(payload, drop_path_keys=True))


@router.get("/version")
async def version_check(runner: CLIRunner = Depends(get_cli_runner)) -> APIResponse:
    """Return the single GUI/CLI compatibility version surface."""
    return APIResponse.success(compatibility_version_payload(await run_handshake(runner)))


@router.get("/health/data-audit")
async def health_data_audit(runner: CLIRunner = Depends(get_cli_runner)) -> APIResponse:
    """Return CLI ``health --data-audit --json`` diagnostics.

    Read-only data cleanliness report, through the shared diagnostic helper
    so a non-zero CLI exit still surfaces its stdout envelope and returned
    payloads are host-path-scrubbed (relative ``Journals/...`` locators
    kept).  GUI-safe per the M2 S1 maintenance surface inventory (section 1.2).
    """
    payload = await run_diagnostic_json(
        runner,
        health_data_audit_args(),
        {"success": False, "error": "data-audit-unavailable"},
        timeout=runner.health_timeout,
    )
    return APIResponse.success(payload)


@router.get("/v1/system/handshake", response_model=APIResponse[SystemHandshakeData])
async def system_handshake(
    runner: CLIRunner = Depends(get_cli_runner),
) -> JSONResponse:
    """Run the reader-first CLI v2.1.0 version + health handshake."""
    result = await run_handshake(runner)
    return JSONResponse(
        status_code=200,
        content=APIResponse.success(result).model_dump(),
    )


@router.get("/system/config", response_model=APIResponse[SystemConfigData])
@route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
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


@router.put("/system/config", response_model=APIResponse[SystemConfigData])
@route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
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


apply_router_posture(router, RoutePosture.REMOTE_DATA)


__all__ = ["SystemConfigUpdateRequest", "get_cli_runner", "router"]
