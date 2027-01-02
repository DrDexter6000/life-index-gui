"""Search feature router — sub-second compact search + index-tree navigation.

Built strictly on the ``backend/core`` CLI v2.1.0 layer:

- ``search --compact --json`` runs through :class:`CLIRunner.run_json` and is
  projected deterministically (entry-pointer-first, no GUI-side reasoning);
  every filter — ``--people`` included — is the CLI's job, so CLI hits and
  ``total_matches`` are passed through verbatim and a CLI-supplied ``has_more``
  is kept (derived only when the CLI omits it);
- ``index-tree discover`` / ``index-tree navigate`` payloads are validated
  additively against ``m31.index_tree.v1`` and passed through verbatim — the
  CLI executes only; value selection happens in the host agent / user.

This package imports ONLY ``backend/core`` and ``backend/models``; it never
imports sibling feature packages.
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from backend.core import (
    CLIRunner,
    CLIError,
    SCHEMA_INDEX_TREE,
    index_tree_discover_args,
    index_tree_navigate_args,
    journal_batch_get_args,
    map_cli_error,
    require_schema_version,
    search_compact_args,
)
from backend.core.commands.reader import BATCH_GET_MAX_ITEMS
from backend.core.security import RoutePosture, apply_router_posture
from backend.core.presentation import (
    best_entry_title,
    clean_body_lines,
    is_raw_journal_filename,
    non_empty_str,
)
from backend.models.response import APIResponse

router = APIRouter(prefix="/v1/search", tags=["search"])

#: Sub-second search budget; a hung CLI must never pin the request forever.
_SEARCH_TIMEOUT = 60.0

#: Compact payload keys probed in order for the projected result list.
_RESULT_LIST_KEYS = ("results", "merged_results", "l3_results", "l2_results", "l1_results")

#: Compact payload keys probed in order for the projected total.
_TOTAL_KEYS = ("total_matches", "total_found", "total_available")

#: Entry fields the clean compact projection preserves per result.
_ENTRY_FIELDS = (
    "entry_kind",
    "id",
    "rel_path",
    "title",
    "display_label",
    "date",
    "snippet",
    "abstract",
    "topics",
    "moods",
    "people",
    "tags",
    "location",
    "project",
    "match_level",
    "confidence",
    "matched_wordings",
    "matched_in",
    "attachment_count",
)


def get_cli_runner() -> CLIRunner:
    """Injectable CLI runner dependency (tests override with a deterministic double)."""
    return CLIRunner()


class SearchQueryRequest(BaseModel):
    """Body of ``POST /v1/search/query`` (compact deterministic search)."""

    query: str = ""
    topics: list[str] | None = None
    moods: list[str] | None = None
    people: list[str] | None = None
    tags: list[str] | None = None
    entry_kinds: list[str] | None = None
    has_attachments: bool = False
    date_from: str | None = None
    date_to: str | None = None
    level: int = Field(3, ge=1, le=3)
    limit: int = Field(20, ge=1, le=100)
    offset: int = Field(0, ge=0)


class IndexTreeFilter(BaseModel):
    """One ``facet=value1||value2`` navigation filter."""

    facet: str
    values: list[str] = Field(default_factory=list)


class IndexTreeNavigateRequest(BaseModel):
    """Body of ``POST /v1/search/index-tree/navigate``."""

    # A misspelled or legacy field name must fail loudly, never widen the result.
    model_config = ConfigDict(extra="forbid")

    date_from: str | None = None
    date_to: str | None = None
    filters: list[IndexTreeFilter] = Field(default_factory=list)


# ── response models ─────────────────────────────────────────────────────────


class SearchQueryResultEntry(BaseModel):
    """One compact result: exactly the ``_ENTRY_FIELDS`` projection."""

    entry_kind: Any = None
    id: Any = None
    rel_path: Any = None
    title: Any = None
    display_label: str | None = None
    date: Any = None
    snippet: Any = None
    abstract: Any = None
    topics: Any = None
    moods: Any = None
    people: Any = None
    tags: Any = None
    location: Any = None
    project: Any = None
    match_level: str | None = None
    confidence: str | float | None = None
    matched_wordings: list[str] = Field(default_factory=list)
    matched_in: list[str] = Field(default_factory=list)
    attachment_count: int | None = None


class SearchQueryData(BaseModel):
    """Projected compact search payload."""

    results: list[SearchQueryResultEntry]
    total: int
    total_matches: int
    has_more: bool
    compact: Literal[True] = True
    no_confident_match: bool = Field(default_factory=bool)
    entity_expansion: Any = None
    outside_filters: Any = None
    warnings: Any = None
    meta: Any = None


class IndexTreeInnerData(BaseModel):
    """Inner ``data`` object of an ``m31.index_tree.v1`` CLI payload."""

    model_config = ConfigDict(extra="allow")

    facets: dict[str, Any] = Field(default_factory=dict)
    entries: list[dict[str, Any]] = Field(default_factory=list)
    entry_pointers: list[str] = Field(default_factory=list)
    digests: list[dict[str, Any]] = Field(default_factory=list)
    freshness: dict[str, Any] = Field(default_factory=dict)


class IndexTreeData(BaseModel):
    """index-tree discover / navigate payload (``m31.index_tree.v1``), verbatim."""

    model_config = ConfigDict(extra="allow")

    schema_version: str
    success: bool = Field(default_factory=bool)
    command: str = Field(default_factory=str)
    generated_at: str = Field(default_factory=str)
    data: IndexTreeInnerData = Field(default_factory=IndexTreeInnerData)


# ── routes ──────────────────────────────────────────────────────────────────


@router.post("/query", response_model=APIResponse[SearchQueryData])
async def search_query(
    body: SearchQueryRequest,
    runner: CLIRunner = Depends(get_cli_runner),
) -> JSONResponse:
    """Run ``search --compact --json`` and project the compact payload."""
    try:
        args = search_compact_args(
            query=body.query,
            topics=body.topics,
            moods=body.moods,
            people=body.people,
            tags=body.tags,
            entry_kinds=body.entry_kinds,
            has_attachments=body.has_attachments,
            date_from=body.date_from,
            date_to=body.date_to,
            level=body.level,
            limit=body.limit,
            offset=body.offset,
        )
    except ValueError as exc:
        return _bad_request(str(exc))
    try:
        payload = await runner.run_json(args, timeout=_SEARCH_TIMEOUT)
    except CLIError as exc:
        return _cli_error_response(exc)
    projected = _project_compact(payload)
    await _hydrate_missing_presentation_fields(projected["results"], runner)
    _apply_total_and_pagination(projected, payload, limit=body.limit, offset=body.offset)
    return JSONResponse(
        status_code=200,
        content=APIResponse.success(projected).model_dump(),
    )


@router.get("/index-tree/discover", response_model=APIResponse[IndexTreeData])
async def index_tree_discover(
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    facet: list[str] | None = Query(None),
    runner: CLIRunner = Depends(get_cli_runner),
) -> JSONResponse:
    """Return canonical facet menus (discover ensures freshness internally)."""
    try:
        args = index_tree_discover_args(
            date_from=date_from, date_to=date_to, facets=facet
        )
    except ValueError as exc:
        return _bad_request(str(exc))
    return await _run_index_tree(args, runner)


@router.post("/index-tree/navigate", response_model=APIResponse[IndexTreeData])
async def index_tree_navigate(
    body: IndexTreeNavigateRequest,
    runner: CLIRunner = Depends(get_cli_runner),
) -> JSONResponse:
    """Run deterministic structured navigation over host/user-selected values."""
    try:
        args = index_tree_navigate_args(
            date_from=body.date_from,
            date_to=body.date_to,
            filters=[(item.facet, item.values) for item in body.filters],
        )
    except ValueError as exc:
        return _bad_request(str(exc))
    return await _run_index_tree(args, runner)


# ── helpers ─────────────────────────────────────────────────────────────────


async def _run_index_tree(args: list[str], runner: CLIRunner) -> JSONResponse:
    """Execute an index-tree read, validate its schema, pass it through verbatim.

    ``entries[]`` / ``digests[]`` / ``freshness`` and every other field the
    CLI emits survive untouched — the projection below is additive-only.
    """
    try:
        payload = await runner.run_json(args)
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        validated = require_schema_version(payload, SCHEMA_INDEX_TREE)
    except ValueError:
        return _contract_error_response()
    return JSONResponse(
        status_code=200,
        content=APIResponse.success(validated).model_dump(),
    )


def _project_compact(payload: dict[str, Any]) -> dict[str, Any]:
    """Project a compact CLI payload into the deterministic search response.

    The result list falls back through ``results`` / ``merged_results`` /
    ``l3_results`` / ``l2_results`` / ``l1_results``; each entry keeps only
    the pinned presentation fields. ``entity_expansion``, ``warnings``,
    ``meta`` and ``no_confident_match`` pass through when the CLI provides
    them, as does the overview's ``outside_filters`` (matches the given
    filters excluded).
    """
    results = _compact_results(payload)
    total = _compact_total(payload, len(results))
    data: dict[str, Any] = {
        "results": results,
        "total": total,
        "total_matches": total,
        "compact": True,
    }
    for key in ("entity_expansion", "warnings", "meta"):
        if key in payload:
            data[key] = payload[key]
    if isinstance(payload.get("no_confident_match"), bool):
        data["no_confident_match"] = payload["no_confident_match"]
    overview = payload.get("overview")
    if isinstance(overview, dict) and "outside_filters" in overview:
        data["outside_filters"] = overview["outside_filters"]
    return data


def _apply_total_and_pagination(
    projected: dict[str, Any],
    payload: dict[str, Any],
    *,
    limit: int,
    offset: int,
) -> None:
    """Keep the CLI's authoritative ``total_matches``; derive ``has_more`` only
    when the CLI omitted it (from its explicit total, else from a full page)."""
    explicit_total: int | None = None
    for key in _TOTAL_KEYS:
        value = payload.get(key)
        if value is None:
            continue
        try:
            explicit_total = int(value)
            break
        except (TypeError, ValueError):
            continue

    result_count = len(projected["results"])
    raw_has_more = payload.get("has_more")
    if isinstance(raw_has_more, bool):
        cli_has_more = raw_has_more
    elif explicit_total is not None:
        cli_has_more = (offset + result_count) < explicit_total
    else:
        cli_has_more = result_count >= limit

    projected["has_more"] = cli_has_more


def _compact_results(payload: dict[str, Any]) -> list[dict[str, Any]]:
    for key in _RESULT_LIST_KEYS:
        value = payload.get(key)
        if isinstance(value, list):
            return [_project_entry(item) for item in value if isinstance(item, dict)]
    return []


def _project_entry(item: dict[str, Any]) -> dict[str, Any]:
    projected = {field: item[field] for field in _ENTRY_FIELDS if field in item}
    if "attachment_count" in projected:
        raw_count = projected["attachment_count"]
        if isinstance(raw_count, bool) or (
            raw_count is not None and not isinstance(raw_count, int)
        ):
            projected.pop("attachment_count", None)
        elif isinstance(raw_count, int) and raw_count < 0:
            projected.pop("attachment_count", None)
    if "people" not in projected and isinstance(item.get("metadata"), dict):
        meta_people = item["metadata"].get("people")
        if meta_people:
            projected["people"] = meta_people
    return projected


def _needs_hydration(entry: dict[str, Any]) -> bool:
    rel_path = non_empty_str(entry.get("rel_path"))
    if not rel_path:
        return False
    if entry.get("entry_kind") == "digest":
        return False
    raw_title = non_empty_str(entry.get("title"))
    raw_label = non_empty_str(entry.get("display_label"))
    has_title = (
        (bool(raw_title) and not is_raw_journal_filename(raw_title))
        or (bool(raw_label) and not is_raw_journal_filename(raw_label))
    )
    has_summary = bool(non_empty_str(entry.get("abstract")) or non_empty_str(entry.get("snippet")))
    # Fragments & legacy heading-only journals may lack frontmatter title, and date-only L2 omits snippet/abstract.
    return (not has_title) or (not has_summary)


async def _hydrate_missing_presentation_fields(
    results: list[dict[str, Any]],
    runner: CLIRunner,
) -> None:
    """Hydrate missing titles/abstracts in ONE deterministic `journal batch-get` call.

    Fail-open by design: if batch-get fails or returns partial data, the compact
    search results still return untouched.
    """
    paths_to_fetch: list[str] = []
    seen: set[str] = set()
    for entry in results:
        if not _needs_hydration(entry):
            continue
        rel_path = non_empty_str(entry.get("rel_path"))
        if rel_path and rel_path not in seen:
            seen.add(rel_path)
            paths_to_fetch.append(rel_path)
        if len(paths_to_fetch) >= BATCH_GET_MAX_ITEMS:
            break

    if not paths_to_fetch:
        return

    try:
        batch_payload = await runner.run_json(
            journal_batch_get_args(rel_paths=paths_to_fetch),
            timeout=_SEARCH_TIMEOUT,
        )
    except Exception:
        return

    data = batch_payload.get("data") if isinstance(batch_payload, dict) else None
    raw_items = data.get("items") if isinstance(data, dict) else None
    if not isinstance(raw_items, list):
        return

    by_path: dict[str, dict[str, Any]] = {}
    for item in raw_items:
        if not isinstance(item, dict):
            continue
        rel = non_empty_str(item.get("rel_path"))
        if rel:
            by_path[rel.replace("\\", "/")] = item

    for entry in results:
        rel = non_empty_str(entry.get("rel_path")).replace("\\", "/")
        hydrated = by_path.get(rel)
        if not hydrated:
            continue
        metadata = hydrated.get("metadata") if isinstance(hydrated.get("metadata"), dict) else {}
        full_content = hydrated.get("content") if isinstance(hydrated.get("content"), str) else ""

        real_title = best_entry_title(hydrated)
        body_lines = clean_body_lines(full_content, title=real_title)
        body_joined = " ".join(body_lines)

        current_title = non_empty_str(entry.get("title"))
        current_label = non_empty_str(entry.get("display_label"))
        has_clean_label = bool(current_label) and not is_raw_journal_filename(current_label)
        if not has_clean_label and (not current_title or is_raw_journal_filename(current_title)):
            if real_title:
                entry["title"] = real_title
            elif body_lines:
                first_line = body_lines[0]
                entry["title"] = first_line[:48].rstrip() + ("…" if len(first_line) > 48 else "")

        if not non_empty_str(entry.get("abstract")):
            real_abstract = non_empty_str(hydrated.get("abstract")) or non_empty_str(metadata.get("abstract"))
            if real_abstract:
                entry["abstract"] = real_abstract
            elif body_joined:
                entry["abstract"] = body_joined[:160].rstrip()

        # CLI v2.1.0 (TOKENIZER_VERSION=3) snippets are lossless, so a matched
        # ``snippet`` is presentation truth and is never replaced by hydration.

        for list_field in ("topics", "moods", "tags", "people"):
            if not entry.get(list_field):
                val = hydrated.get(list_field) or metadata.get(list_field)
                if isinstance(val, list) and val:
                    entry[list_field] = val
        for str_field in ("location", "project"):
            if not non_empty_str(entry.get(str_field)):
                val = non_empty_str(hydrated.get(str_field)) or non_empty_str(metadata.get(str_field))
                if val:
                    entry[str_field] = val
        if entry.get("attachment_count") is None:
            hydrated_count = hydrated.get("attachment_count")
            if isinstance(hydrated_count, int) and not isinstance(hydrated_count, bool) and hydrated_count >= 0:
                entry["attachment_count"] = hydrated_count


def _compact_total(payload: dict[str, Any], fallback: int) -> int:
    for key in _TOTAL_KEYS:
        value = payload.get(key)
        if value is None:
            continue
        try:
            return int(value)
        except (TypeError, ValueError):
            continue
    return fallback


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
