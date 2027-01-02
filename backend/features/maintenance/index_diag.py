"""Index diagnostics & desktop-only rebuild router."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from backend.core import CLIError, CLIRunner, index_check_args, index_rebuild_args, map_cli_error, verify_args
from backend.core.cli_runner import wait_for_pending_writes
from backend.core.presentation import scrub_host_paths
from backend.core.security import RoutePosture, apply_router_posture, route_posture
from backend.features.maintenance.diagnostics import maintenance_unavailable, run_diagnostic_json
from backend.models.response import APIResponse

router = APIRouter(tags=["index-diagnostics"])

_runner = CLIRunner()


class IndexRebuildRequest(BaseModel):
    """Desktop-only index refresh/rebuild request."""

    rebuild: bool = True


def get_cli_runner() -> CLIRunner:
    return _runner


@router.get("/index/check")
async def index_check(runner: CLIRunner = Depends(get_cli_runner)) -> APIResponse:
    """Return CLI ``index --check --json`` diagnostics.

    Read-only index health report.  GUI-safe per the M2 S1 maintenance
    surface inventory (section 3.1).
    """
    await wait_for_pending_writes()
    payload = await run_diagnostic_json(
        runner,
        index_check_args(),
        {"healthy": False, "error": "index-check-unavailable"},
    )
    return APIResponse.success(payload)


@router.get("/index/verify")
async def index_verify(runner: CLIRunner = Depends(get_cli_runner)) -> APIResponse:
    """Return CLI ``verify --json`` integrity diagnostics.

    Read-only integrity report.  GUI-safe per the M2 S1 maintenance
    surface inventory (section 2.1).
    """
    await wait_for_pending_writes()
    payload = await run_diagnostic_json(
        runner,
        verify_args(),
        {"success": False, "error": "verify-unavailable", "issues_count": 0},
    )
    return APIResponse.success(payload)


@router.get("/index/cache-dry-run")
async def index_cache_dry_run(runner: CLIRunner = Depends(get_cli_runner)) -> APIResponse:
    """Return CLI ``index --cache-dry-run`` cache metadata diagnostics.

    Read-only cache-only metadata check.  GUI-safe per the M2 S1 maintenance
    surface inventory (section 3.2).
    """
    payload = await run_diagnostic_json(
        runner,
        ["index", "--cache-dry-run"],
        maintenance_unavailable("cache-dry-run-unavailable"),
    )
    return APIResponse.success(payload)


@router.post("/index/rebuild")
@route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
async def index_rebuild(
    body: IndexRebuildRequest | None = None,
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """Run ``life-index index [--rebuild] --json`` over the serialized write channel.

    Uses ``run_write_json`` (serialized, never kills mid-rebuild on timeout) so
    large-archive rebuilds cannot corrupt derived indexes.  Surfaces ``fts``,
    ``index_b``, and ``warnings`` separately for truthful UI reporting.
    """
    req = body or IndexRebuildRequest()
    try:
        payload = await runner.run_write_json(index_rebuild_args(rebuild=req.rebuild))
    except CLIError as exc:
        mapped = map_cli_error(exc)
        return JSONResponse(
            status_code=mapped.http_status,
            content=APIResponse.error_response(
                mapped.code,
                mapped.message,
                # Recovery facts from the CLI are host-path-scrubbed before
                # they reach the response envelope.
                scrub_host_paths(exc.details, drop_path_keys=False),
            ).model_dump(),
        )
    if not isinstance(payload, dict):
        return JSONResponse(
            status_code=502,
            content=APIResponse.error_response(
                "INVALID_CLI_PAYLOAD", "index rebuild payload must be a JSON object"
            ).model_dump(),
        )

    fts_raw = payload.get("fts")
    index_b_raw = payload.get("index_b")
    warnings_raw = payload.get("warnings")
    result: dict[str, Any] = {
        "success": bool(payload.get("success", False)),
        "rebuild": req.rebuild,
        "fts": fts_raw if isinstance(fts_raw, dict) else None,
        "index_b": index_b_raw if isinstance(index_b_raw, dict) else None,
        "warnings": list(warnings_raw) if isinstance(warnings_raw, list) else [],
        "duration_seconds": payload.get("duration_seconds"),
    }
    return APIResponse.success(result)


apply_router_posture(router, RoutePosture.REMOTE_DATA)
