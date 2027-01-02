"""Index Tree diagnostics router — read-only ``ensure`` / ``shadow`` CLI envelopes.

Canonical ``discover`` / ``navigate`` live under ``/api/v1/search/index-tree``.
"""

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse

from backend.core.cli_runner import CLIRunner
from backend.core.errors import CLIError, map_cli_error
from backend.core.presentation import scrub_host_paths
from backend.core.security import RoutePosture, apply_router_posture
from backend.models.response import APIResponse

router = APIRouter(prefix="/index-tree", tags=["index-tree"])


_runner = CLIRunner()


def get_cli_runner() -> CLIRunner:
    return _runner


@router.get("/ensure")
async def ensure(
    date_from: str | None = Query(None, alias="from"),
    date_to: str | None = Query(None, alias="to"),
    runner: CLIRunner = Depends(get_cli_runner),
) -> JSONResponse:
    """Ensure Index B freshness or return CLI journal fallback pointers."""
    args = ["index-tree", "ensure"]
    _append_date_range(args, date_from, date_to)
    args.append("--json")
    return await _run_index_tree(args, runner)


@router.get("/shadow")
async def get_shadow(
    query: str = Query(..., description="Shadow diagnostic query"),
    runner: CLIRunner = Depends(get_cli_runner),
) -> JSONResponse:
    """Return index-tree shadow diagnostics.

    Diagnostic-only. Must not affect default search or smart-search ranking.
    """
    return await _run_index_tree(
        ["index-tree", "shadow", "--query", query, "--json"],
        runner,
    )


def _append_date_range(args: list[str], date_from: str | None, date_to: str | None) -> None:
    if date_from:
        args.extend(["--from", date_from])
    if date_to:
        args.extend(["--to", date_to])


async def _run_index_tree(args: list[str], runner: CLIRunner) -> JSONResponse:
    try:
        payload = await runner.run_json(args)
    except CLIError as exc:
        # Never surface raw CLI stderr: the closed error table owns the
        # status, code and user-facing message; structured recovery facts
        # ride in host-path-scrubbed details.
        mapped = map_cli_error(exc)
        return JSONResponse(
            status_code=mapped.http_status,
            content=APIResponse.error_response(
                mapped.code,
                mapped.message,
                scrub_host_paths(exc.details, drop_path_keys=False),
            ).model_dump(),
        )

    return JSONResponse(
        status_code=200,
        content=APIResponse.success(payload).model_dump(),
    )


apply_router_posture(router, RoutePosture.REMOTE_DATA)
