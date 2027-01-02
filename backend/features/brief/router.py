"""Brief feature router — single-call brief views + monthly heatmap.

Built strictly on the ``backend/core`` CLI v2.0.0 layer:

- ``brief --view session|day --json`` runs through :class:`CLIRunner.run_json`
  and is passed through verbatim (additive-safe ``brief.v1`` validation) plus
  one derived convenience field, ``incomplete_sections``, so the UI can never
  hide a partial-scan warning the CLI reported;
- the monthly heatmap is ONE ``aggregate --range <month> --unit day
  --predicate journal_count --json`` call. Missing days are never fabricated
  into zero counts: only CLI-reported buckets are projected, and a CLI
  failure surfaces as a mapped error instead of a fake empty heatmap.

This package imports ONLY ``backend/core`` and ``backend/models``; it never
imports sibling feature packages.
"""

from __future__ import annotations

import calendar
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict

from backend.core import (
    CLIRunner,
    CLIError,
    SCHEMA_AGGREGATE,
    SCHEMA_BRIEF,
    aggregate_daily_counts_args,
    brief_args,
    map_cli_error,
    require_schema_version,
)
from backend.core.security import RoutePosture, apply_router_posture
from backend.models.response import APIResponse

router = APIRouter(prefix="/v1/brief", tags=["brief"])

#: ``brief.v1`` sections carrying a partial-scan ``scan_complete`` flag.
_BRIEF_SECTIONS = (
    "calendar",
    "standing_ages",
    "digest_status",
    "recent_7_days",
    "archive_activity",
    "on_this_day",
)


def get_cli_runner() -> CLIRunner:
    """Injectable CLI runner dependency (tests override with a deterministic double)."""
    return CLIRunner()


# ── response models ─────────────────────────────────────────────────────────


class BriefData(BaseModel):
    """``brief.v1`` payload verbatim plus the derived ``incomplete_sections``."""

    model_config = ConfigDict(extra="allow")

    schema_version: str
    incomplete_sections: list[str]


class BriefHeatmapDay(BaseModel):
    """One CLI-reported day bucket."""

    date: str
    count: int


class BriefHeatmapData(BaseModel):
    """Projected aggregate buckets (days without a bucket are absent)."""

    month: str
    since: str
    until: str
    days: list[BriefHeatmapDay]
    active_days: int
    total_days_in_month: int


# ── routes ──────────────────────────────────────────────────────────────────


@router.get("", response_model=APIResponse[BriefData])
async def brief(
    view: Literal["session", "day"] = Query("day"),
    date: str | None = Query(None),
    runner: CLIRunner = Depends(get_cli_runner),
) -> JSONResponse:
    """Return the single-call ``brief.v1`` payload for the requested view.

    Every section the CLI emits survives verbatim (including additive
    ``digest_status.recently_touched`` / ``ingested_today_count`` /
    ``scan_complete`` / ``unreadable_paths``); ``incomplete_sections`` lists
    any section whose ``scan_complete`` is explicitly ``False``.
    """
    try:
        args = brief_args(view=view, date=date)
    except ValueError as exc:
        return _bad_request(str(exc))
    try:
        payload = await runner.run_json(args)
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        validated = require_schema_version(payload, SCHEMA_BRIEF)
    except ValueError:
        return _contract_error_response()
    return JSONResponse(
        status_code=200,
        content=APIResponse.success(_brief_payload(validated)).model_dump(),
    )


@router.get("/heatmap", response_model=APIResponse[BriefHeatmapData])
async def brief_heatmap(
    month: str = Query(..., pattern=r"^\d{4}-(0[1-9]|1[0-2])$"),
    runner: CLIRunner = Depends(get_cli_runner),
) -> JSONResponse:
    """Return one month's journal-count heatmap from a single aggregate call.

    Month bounds are computed exactly (``YYYY-MM-01`` .. last calendar day,
    leap years included) via :func:`calendar.monthrange`. Future months are
    rejected before any CLI invocation. A CLI failure yields a mapped error —
    never a fabricated all-zero month.
    """
    year, month_number = (int(part) for part in month.split("-"))
    last_day = calendar.monthrange(year, month_number)[1]
    since = f"{month}-01"
    until = f"{month}-{last_day:02d}"
    if month > datetime.now().strftime("%Y-%m"):
        return JSONResponse(
            status_code=400,
            content=APIResponse.error_response(
                "HEATMAP_MONTH_FUTURE",
                "不能查询未来月份的热力图",
            ).model_dump(),
        )
    try:
        args = aggregate_daily_counts_args(since=since, until=until)
    except ValueError as exc:  # unreachable after the pattern gate; kept closed-set
        return _bad_request(str(exc))
    try:
        payload = await runner.run_json(args)
    except CLIError as exc:
        # No fake zeros: a failed aggregate is a failed heatmap request.
        return _cli_error_response(exc)
    try:
        validated = require_schema_version(payload, SCHEMA_AGGREGATE)
    except ValueError:
        return _contract_error_response()
    try:
        days = _heatmap_days(validated)
        active_days = _heatmap_active_days(validated)
    except _AggregateContractError:
        return _contract_error_response()
    return JSONResponse(
        status_code=200,
        content=APIResponse.success(
            {
                "month": month,
                "since": since,
                "until": until,
                "days": days,
                "active_days": active_days,
                "total_days_in_month": last_day,
            }
        ).model_dump(),
    )


# ── helpers ─────────────────────────────────────────────────────────────────


class _AggregateContractError(Exception):
    """Raised when the aggregate payload violates the pinned bucket/total shape."""


def _brief_payload(validated: dict[str, Any]) -> dict[str, Any]:
    """Return the brief payload plus the derived ``incomplete_sections``."""
    incomplete = [
        section
        for section in _BRIEF_SECTIONS
        if isinstance(validated.get(section), dict)
        and validated[section].get("scan_complete") is False
    ]
    payload = {**validated, "incomplete_sections": incomplete}
    # Host-absolute file locations never reach the browser (rel_path stays).
    for section in ("steward", "user_profile"):
        if isinstance(payload.get(section), dict):
            payload[section] = {k: v for k, v in payload[section].items() if k != "path"}
    return payload


def _heatmap_days(validated: dict[str, Any]) -> list[dict[str, int]]:
    """Project CLI-reported buckets into ``{"date", "count"}`` days, date-ascending.

    Only buckets the CLI actually returned are projected — days without a
    bucket are absent from the list, never fabricated as zero counts.
    """
    buckets = validated.get("buckets")
    if not isinstance(buckets, list):
        raise _AggregateContractError()
    days: list[dict[str, int]] = []
    for bucket in buckets:
        if not isinstance(bucket, dict):
            raise _AggregateContractError()
        key = bucket.get("key")
        try:
            count = int(bucket.get("count"))
        except (TypeError, ValueError):
            raise _AggregateContractError() from None
        if not isinstance(key, str):
            raise _AggregateContractError()
        days.append({"date": key, "count": count})
    return sorted(days, key=lambda day: day["date"])


def _heatmap_active_days(validated: dict[str, Any]) -> int:
    result = validated.get("result")
    if not isinstance(result, dict):
        raise _AggregateContractError()
    try:
        return int(result["count"])
    except (KeyError, TypeError, ValueError):
        raise _AggregateContractError() from None


def _bad_request(message: str) -> JSONResponse:
    return JSONResponse(
        status_code=400,
        content=APIResponse.error_response("VALIDATION_ERROR", message).model_dump(),
    )


def _contract_error_response() -> JSONResponse:
    return JSONResponse(
        status_code=502,
        content=APIResponse.error_response(
            "CLI_CONTRACT_ERROR",
            "CLI 返回了不受支持的契约版本，请刷新后重试",
        ).model_dump(),
    )


def _cli_error_response(exc: CLIError) -> JSONResponse:
    mapped = map_cli_error(exc)
    return JSONResponse(
        status_code=mapped.http_status,
        content=APIResponse.error_response(mapped.code, mapped.message).model_dump(),
    )


apply_router_posture(router, RoutePosture.REMOTE_DATA)
