"""Reader APIRouter — journal/digest read paths over the CLI v2 contract.

Design rules (GUI = thin presentation; the CLI is the only data authority):

- One CLI round-trip per request stage. Batch digest fetches go through a
  single ``index-tree navigate`` call for the whole month range — never a
  per-day ``digest show`` loop.
- CLI payloads are validated additively against the pinned ``schema_version``
  (unknown fields pass through untouched); mismatches fail closed with 502.
- The strict 3-state backlink contract: ``backlinked_by`` is returned
  verbatim (``None`` vs ``[]`` vs ``[...]``) alongside a derived
  ``backlink_state`` — a missing index answer is never coerced into
  "no backlinks". Backlink titles come from the CLI-native
  ``backlinked_by_items`` (``journal get`` / ``digest show`` since CLI
  v2.1.0); the BFF never re-fetches backlinks. Outgoing ``related_entries``
  are still bare paths, so those are titled in one ``journal batch-get``.
"""

from __future__ import annotations

import re
from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict
from typing_extensions import TypeAliasType

from backend.core.cli_runner import CLIRunner
from backend.core.commands.reader import (
    BATCH_GET_MAX_ITEMS,
    digest_link_args,
    digest_list_args,
    digest_show_args,
    journal_batch_get_args,
    journal_get_args,
    journal_list_deleted_args,
    journal_list_recent_args,
)
from backend.core.commands.search import index_tree_navigate_args
from backend.core.contracts import (
    SCHEMA_DIGEST,
    SCHEMA_INDEX_TREE,
    SCHEMA_JOURNAL,
    BacklinkState,
    classify_backlinks,
    require_schema_version,
)
from backend.core.errors import CLIError, MappedError, map_cli_error
from backend.core.host_paths import redact_entry_payload, scrub_host_paths
from backend.core.security import RoutePosture, apply_router_posture
from backend.core.presentation import (
    best_entry_title,
    canonical_archive_key,
    extract_date_from_path,
    is_raw_journal_filename,
    non_empty_str,
)
from backend.models.response import APIResponse, verbatim_success

router = APIRouter(prefix="/v1/reader", tags=["reader"])

_runner: CLIRunner = CLIRunner()


def get_cli_runner() -> CLIRunner:
    """Return the package-level CLI runner (overridable via dependency_overrides)."""
    return _runner


_MONTH_PATTERN = re.compile(r"^\d{4}-(?:0[1-9]|1[0-2])$")

#: Prefix of an item ``date`` (``YYYY-MM-…``) that carries its month.
_ITEM_MONTH_PATTERN = re.compile(r"^(\d{4}-\d{2})")

#: Relative path suffix identifying a day digest (excluded from ``journal batch-get``).
_DIGEST_PATH_PATTERN = re.compile(r"(?:^|/)digest_\d{4}-\d{2}-\d{2}(?:\.rev\d+)?\.md$")


def _is_digest_rel_path(rel_path: str) -> bool:
    return bool(_DIGEST_PATH_PATTERN.search(rel_path.replace("\\", "/")))


def _safe_int(value: Any, default: int) -> int:
    if value is None or isinstance(value, bool):
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


class BatchGetRequest(BaseModel):
    """Mixed path/id locators for one ``journal batch-get`` call."""

    rel_paths: list[str] = []
    entry_ids: list[str] = []


class DigestLinkRequest(BaseModel):
    """Optimistic-concurrency digest link mutation request."""

    date: str
    add: list[str] = []
    remove: list[str] = []
    expected_revision: int | None = None
    expected_file_sha256: str | None = None


# ── response models ──────────────────────────────────────────────────────

#: Strict 3-state backlink contract (``classify_backlinks``).
ReaderBacklinkState = TypeAliasType("ReaderBacklinkState", BacklinkState)


class ReaderJournalEntry(BaseModel):
    """CLI journal entry annotated with the derived backlink classification."""

    model_config = ConfigDict(extra="allow")

    backlink_state: ReaderBacklinkState


class ReaderEntriesData(BaseModel):
    """Recent items plus month-scoped digests."""

    items: list[dict[str, Any]]
    digests: list[dict[str, Any]]
    total_matches: int
    has_more: bool
    sort: Any


class ReaderDeletedEntriesData(BaseModel):
    """Recoverable deleted entries in reverse delete order."""

    items: list[dict[str, Any]]
    total_matches: int
    total_found: int
    has_more: bool
    sort: str


class ReaderJournalData(BaseModel):
    """CLI journal dict plus the derived ``backlink_state``."""

    model_config = ConfigDict(extra="allow")

    backlink_state: ReaderBacklinkState


class ReaderBatchGetData(BaseModel):
    """CLI batch payload; every item gains ``backlink_state``."""

    model_config = ConfigDict(extra="allow")

    items: list[ReaderJournalEntry]


class ReaderDigestsData(BaseModel):
    """One page of day digests."""

    items: list[dict[str, Any]]
    total: int
    limit: int
    offset: int
    has_more: bool
    scan: Any


# ── response helpers ──────────────────────────────────────────────────────


def _error_response(
    mapped: MappedError, details: dict[str, Any] | None = None
) -> JSONResponse:
    return JSONResponse(
        status_code=mapped.http_status,
        content=APIResponse.error_response(mapped.code, mapped.message, details).model_dump(),
    )


def _cli_error_response(exc: CLIError) -> JSONResponse:
    details = (
        scrub_host_paths(exc.details, drop_path_keys=True)
        if isinstance(exc.details, dict)
        else None
    )
    return _error_response(
        map_cli_error(exc),
        details if isinstance(details, dict) else None,
    )


def _validation_error(message: str) -> JSONResponse:
    return JSONResponse(
        status_code=400,
        content=APIResponse.error_response("VALIDATION_ERROR", message).model_dump(),
    )


def _invalid_cli_payload(message: str) -> JSONResponse:
    """Fail closed on envelope/schema violations — never guess across schemas."""
    return JSONResponse(
        status_code=502,
        content=APIResponse.error_response("INVALID_CLI_PAYLOAD", message).model_dump(),
    )


def _dict_items(raw: object) -> list[dict[str, Any]]:
    if not isinstance(raw, list):
        return []
    return [item for item in raw if isinstance(item, dict)]


def _path_links(raw: object) -> list[Any]:
    """Link entries that carry a usable path (bare string or object)."""
    if not isinstance(raw, list):
        return []
    return [
        item
        for item in raw
        if non_empty_str(
            item.get("rel_path") or item.get("path") if isinstance(item, dict) else item
        )
    ]


def _derived_month_range(items: list[dict[str, Any]]) -> tuple[str, str] | None:
    """Derive the ``min..max`` month span from item dates (``YYYY-MM`` prefix)."""
    months: list[str] = []
    for item in items:
        date = item.get("date")
        if isinstance(date, str):
            match = _ITEM_MONTH_PATTERN.match(date)
            if match:
                months.append(match.group(1))
    if not months:
        return None
    return (min(months), max(months))


async def _titled_links(
    raw: Any,
    runner: CLIRunner,
    *,
    skip_rel_paths: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Resolve outgoing link paths to ``{rel_path, title, date, entry_kind}``.

    One ``journal batch-get`` for the whole list, order preserved. Fail-open:
    an unresolvable link keeps its path and simply carries no ``title``.
    """
    skipped_keys = {
        canonical_archive_key(path)
        for path in (skip_rel_paths or set())
        if canonical_archive_key(path)
    }
    links: list[dict[str, Any]] = []
    for item in raw if isinstance(raw, list) else []:
        source = item.get("rel_path") or item.get("path") if isinstance(item, dict) else item
        rel_path = non_empty_str(source).replace("\\", "/")
        if rel_path:
            links.append(
                {
                    "rel_path": rel_path,
                    "date": extract_date_from_path(rel_path) or None,
                    "entry_kind": "digest" if _is_digest_rel_path(rel_path) else "journal",
                }
            )
    paths = list(
        dict.fromkeys(
            link["rel_path"]
            for link in links
            if link["entry_kind"] != "digest"
            and canonical_archive_key(link["rel_path"]) not in skipped_keys
        )
    )[:BATCH_GET_MAX_ITEMS]
    if not paths:
        return links
    try:
        payload = await runner.run_json(journal_batch_get_args(rel_paths=paths))
    except Exception:
        return links
    data = payload.get("data")
    entries: dict[str, dict[str, Any]] = {}
    entries_by_key: dict[str, dict[str, Any]] = {}
    for entry in _dict_items(data.get("items") if isinstance(data, dict) else None):
        rel = non_empty_str(entry.get("rel_path")).replace("\\", "/")
        if rel:
            entries[rel] = entry
            key = canonical_archive_key(rel)
            if key:
                entries_by_key[key] = entry
    for link in links:
        entry = entries.get(link["rel_path"]) or entries_by_key.get(
            canonical_archive_key(link["rel_path"])
        )
        if entry is None:
            continue
        title = best_entry_title(entry)
        if title:
            link["title"] = title
        link["entry_kind"] = non_empty_str(entry.get("entry_kind")) or link["entry_kind"]
    return links


# ── endpoints ─────────────────────────────────────────────────────────────


@router.get("/entries", response_model=APIResponse[ReaderEntriesData])
async def list_entries(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    month: str | None = Query(None),
    include_digests: bool = Query(False),
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """List recent entries; optionally merge digests for one month range.

    Digests are fetched in ONE batched ``index-tree navigate`` call: scoped
    to ``month`` when given, otherwise — with ``include_digests`` — to the
    ``min..max`` month span of the returned items.
    """
    if month is not None and not _MONTH_PATTERN.fullmatch(month):
        return _validation_error("month must be a YYYY-MM calendar month")

    try:
        payload = await runner.run_json(
            journal_list_recent_args(limit=limit, offset=offset)
        )
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        require_schema_version(payload, SCHEMA_JOURNAL)
    except ValueError as exc:
        return _invalid_cli_payload(str(exc))
    data = payload.get("data")
    if not isinstance(data, dict):
        return _invalid_cli_payload("journal list payload is missing its data object")
    items = _dict_items(data.get("items"))

    digests: list[dict[str, Any]] = []
    digest_range: tuple[str, str] | None = None
    if month is not None:
        digest_range = (month, month)
    elif include_digests:
        digest_range = _derived_month_range(items)
    if digest_range is not None:
        try:
            tree = await runner.run_json(
                index_tree_navigate_args(
                    date_from=digest_range[0], date_to=digest_range[1]
                )
            )
        except CLIError as exc:
            return _cli_error_response(exc)
        try:
            require_schema_version(tree, SCHEMA_INDEX_TREE)
        except ValueError as exc:
            return _invalid_cli_payload(str(exc))
        tree_data = tree.get("data")
        if isinstance(tree_data, dict) and isinstance(tree_data.get("digests"), list):
            digests = [item for item in tree_data["digests"] if isinstance(item, dict)]

    return verbatim_success(
        {
            "items": [redact_entry_payload(item) for item in items],
            "digests": [redact_entry_payload(item) for item in digests],
            "total_matches": data.get("total_matches", 0),
            "has_more": bool(data.get("has_more", False)),
            "sort": data.get("sort"),
        }
    )


@router.get("/deleted", response_model=APIResponse[ReaderDeletedEntriesData])
async def list_deleted_entries(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """List recoverable deleted entries via ``life-index journal list --deleted``."""
    try:
        payload = await runner.run_json(
            journal_list_deleted_args(limit=limit, offset=offset)
        )
    except ValueError as exc:
        return _validation_error(str(exc))
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        require_schema_version(payload, SCHEMA_JOURNAL)
    except ValueError as exc:
        return _invalid_cli_payload(str(exc))
    data = payload.get("data")
    if not isinstance(data, dict):
        return _invalid_cli_payload("journal deleted list payload is missing its data object")
    items = [redact_entry_payload(item) for item in _dict_items(data.get("items"))]
    return verbatim_success(
        {
            "items": items,
            "total_matches": _safe_int(data.get("total_matches"), len(items)),
            "total_found": _safe_int(data.get("total_found"), len(items)),
            "has_more": bool(data.get("has_more", False)),
            "sort": data.get("sort") or "deleted_at_desc",
        }
    )


@router.get("/journal", response_model=APIResponse[ReaderJournalData])
async def get_journal(
    rel_path: str | None = Query(None),
    entry_id: str | None = Query(None),
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """Read one journal entry with strict 3-state backlink classification."""
    if (rel_path is None) == (entry_id is None):
        return _validation_error("exactly one of rel_path or entry_id is required")
    try:
        payload = await runner.run_json(
            journal_get_args(rel_path=rel_path, entry_id=entry_id)
        )
    except ValueError as exc:
        return _validation_error(str(exc))
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        require_schema_version(payload, SCHEMA_JOURNAL)
    except ValueError as exc:
        return _invalid_cli_payload(str(exc))
    data = payload.get("data")
    if not isinstance(data, dict):
        return _invalid_cli_payload("journal get payload is missing its data object")

    # Backfill legacy CLI 2.0 journals whose title lives in a leading Markdown `# Heading`
    # only when CLI did not already provide a clean `display_label`.
    existing_label = non_empty_str(data.get("display_label"))
    has_clean_label = bool(existing_label) and not is_raw_journal_filename(existing_label)
    if not has_clean_label and (
        not non_empty_str(data.get("title")) or is_raw_journal_filename(non_empty_str(data.get("title")))
    ):
        fallback_title = best_entry_title(data)
        if fallback_title:
            data["title"] = fallback_title

    metadata = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
    deleted_related = {
        non_empty_str(item).replace("\\", "/")
        for item in (
            data.get("deleted_related_entries")
            if isinstance(data.get("deleted_related_entries"), list)
            else []
        )
        if non_empty_str(item)
    }
    data["related_entries_items"] = await _titled_links(
        data.get("related_entries") or metadata.get("related_entries"),
        runner,
        skip_rel_paths=deleted_related,
    )

    # Strict 3-state contract: annotate, never coerce None -> [].
    data["backlink_state"] = classify_backlinks(
        data.get("backlinked_by"), data.get("relation_index_status")
    )
    return APIResponse.success(redact_entry_payload(data))


@router.post("/batch-get", response_model=APIResponse[ReaderBatchGetData])
async def batch_get_entries(
    body: BatchGetRequest,
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """Batch-fetch up to 50 entries; each item gains ``backlink_state``."""
    total = len(body.rel_paths) + len(body.entry_ids)
    if total < 1:
        return _validation_error("batch-get requires at least one locator")
    if total > BATCH_GET_MAX_ITEMS:
        return _validation_error(
            f"batch-get is capped at {BATCH_GET_MAX_ITEMS} items, got {total}"
        )
    try:
        payload = await runner.run_json(
            journal_batch_get_args(
                rel_paths=body.rel_paths, entry_ids=body.entry_ids
            )
        )
    except ValueError as exc:
        return _validation_error(str(exc))
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        require_schema_version(payload, SCHEMA_JOURNAL)
    except ValueError as exc:
        return _invalid_cli_payload(str(exc))
    data = payload.get("data")
    if not isinstance(data, dict):
        return _invalid_cli_payload("journal batch-get payload is missing its data object")

    for item in _dict_items(data.get("items")):
        item["backlink_state"] = classify_backlinks(
            item.get("backlinked_by"), item.get("relation_index_status")
        )
    return verbatim_success(redact_entry_payload(data))


@router.get("/digests", response_model=APIResponse[ReaderDigestsData])
async def list_digests(
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """List day digests via strictly read-only paginated ``life-index digest list``."""
    try:
        args = digest_list_args(
            limit=limit,
            offset=offset,
            date_from=date_from,
            date_to=date_to,
        )
    except ValueError as exc:
        return _validation_error(str(exc))
    try:
        payload = await runner.run_json(args)
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        require_schema_version(payload, SCHEMA_DIGEST)
    except ValueError as exc:
        return _invalid_cli_payload(str(exc))
    raw_items = payload.get("items")
    if not isinstance(raw_items, list):
        return _invalid_cli_payload("digest list payload is missing its items list")
    items = [redact_entry_payload(item) for item in raw_items if isinstance(item, dict)]
    scan_payload = payload.get("scan")
    return APIResponse.success(
        {
            "items": items,
            "total": _safe_int(payload.get("total"), len(items)),
            "limit": _safe_int(payload.get("limit"), limit),
            "offset": _safe_int(payload.get("offset"), offset),
            "has_more": bool(payload.get("has_more", False)),
            "scan": scrub_host_paths(scan_payload, drop_path_keys=False)
            if scan_payload is not None
            else None,
        }
    )


@router.get("/digest", response_model=APIResponse[dict[str, Any]])
async def show_digest(
    date: str | None = Query(None),
    digest_id: str | None = Query(None),
    revision: int | None = Query(None, ge=1),
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """Show one digest revision (exactly one of ``date`` / ``digest_id``).

    Real CLI ``m16.digest.v1`` places the stored digest under top-level
    ``digest`` (with ``backlinked_by``, ``relation_index_status``,
    ``displayed_revision``, ``revisions``, ``stale``, and ``replies`` at
    top level — no ``data`` wrapper).  Host-absolute ``digest.path`` is
    scrubbed before the payload leaves the BFF.
    """
    if (date is None) == (digest_id is None):
        return _validation_error("exactly one of date or digest_id is required")
    try:
        payload = await runner.run_json(
            digest_show_args(date=date, digest_id=digest_id, revision=revision)
        )
    except ValueError as exc:
        return _validation_error(str(exc))
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        require_schema_version(payload, SCHEMA_DIGEST)
    except ValueError as exc:
        return _invalid_cli_payload(str(exc))
    raw_digest = payload.get("digest")
    if not isinstance(raw_digest, dict):
        return _invalid_cli_payload("digest show payload is missing its digest object")

    response_data: dict[str, Any] = redact_entry_payload(
        {
            key: value
            for key, value in payload.items()
            if key not in {"success", "error"}
        }
    )
    redacted_digest = (
        response_data.get("digest")
        if isinstance(response_data.get("digest"), dict)
        else {}
    )

    related = _path_links(redacted_digest.get("related_entries"))
    sources = _path_links(redacted_digest.get("inputs"))
    deleted_related = {
        non_empty_str(item).replace("\\", "/")
        for item in (
            redacted_digest.get("deleted_related_entries")
            if isinstance(redacted_digest.get("deleted_related_entries"), list)
            else []
        )
        if non_empty_str(item)
    }
    titled = await _titled_links(
        [*related, *sources],
        runner,
        skip_rel_paths=deleted_related,
    )
    response_data["related_entries_items"] = titled[: len(related)]
    response_data["source_items"] = titled[len(related) :]
    # Strict 3-state contract: annotate, never coerce None -> [].
    response_data["backlink_state"] = classify_backlinks(
        response_data.get("backlinked_by"),
        response_data.get("relation_index_status"),
    )
    return APIResponse.success(redact_entry_payload(response_data))


@router.post("/digest/link", response_model=APIResponse[dict[str, Any]])
async def link_digest(
    body: DigestLinkRequest,
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """Link/unlink entries into a digest with optimistic-concurrency guards.

    ``E0903`` (lost update) maps to 409 — the caller must re-fetch via
    ``digest show`` and retry with fresh preconditions.
    """
    if not body.add and not body.remove:
        return _validation_error("at least one of add or remove must be non-empty")
    try:
        payload = await runner.run_write_json(
            digest_link_args(
                date=body.date,
                add=body.add,
                remove=body.remove,
                expected_revision=body.expected_revision,
                expected_file_sha256=body.expected_file_sha256,
            )
        )
    except ValueError as exc:
        return _validation_error(str(exc))
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        require_schema_version(payload, SCHEMA_DIGEST)
    except ValueError as exc:
        return _invalid_cli_payload(str(exc))
    result = redact_entry_payload(
        {
            key: value
            for key, value in payload.items()
            if key not in {"success", "error"}
        }
    )
    return APIResponse.success(result)


apply_router_posture(router, RoutePosture.REMOTE_DATA)


__all__ = [
    "BatchGetRequest",
    "DigestLinkRequest",
    "get_cli_runner",
    "router",
]
