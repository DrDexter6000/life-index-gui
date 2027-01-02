"""Capture BFF router — dual-track write endpoints over the CLI v2.0.0 contract.

Thin presentation layer (north-star): every endpoint translates one GUI form
submission into exactly one CLI write command via :mod:`backend.core`
builders + :class:`CLIRunner`, and maps failures through the closed error
table.  No orchestration intelligence, no direct filesystem access —
uploads are staged losslessly by :mod:`backend.features.capture.staging`
and deleted only after the CLI positively confirmed each attachment.

Endpoints (the router mounts under ``/api`` upstream, hence ``/api/v1/…``):

- ``POST /v1/fragments``                        — quick fragment capture
- ``POST /v1/journals``                         — structured journal write (Save-First)
- ``PUT /v1/journals/{journal_id:path}``        — structured journal edit
- ``POST /v1/journals/{journal_id:path}/edit``           — the same edit with new attachments
- ``POST /v1/journals/{journal_id:path}/confirm``        — Save-First confirmation edits
- ``POST /v1/journals/{journal_id:path}/delete/preview`` — read-only delete impact preview
- ``POST /v1/journals/{journal_id:path}/delete``         — recoverable entry delete (requires sha256)
- ``POST /v1/journals/{journal_id:path}/restore``        — restore one deleted entry

Remote-channel guard: structured journal writes never accept local host
filesystem paths (the CLI would auto-archive them server-side); on remote
listeners they are rejected before any staging or CLI invocation.
"""

from __future__ import annotations

import json
import re
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from backend.core import (
    CLIRunner,
    CLIError,
    RoutePosture,
    SCHEMA_JOURNAL,
    apply_router_posture,
    build_fragment_payload,
    contains_local_host_path,
    fragment_add_base_args,
    is_host_absolute_path,
    is_remote_listener_mode,
    journal_delete_args,
    journal_edit_args,
    journal_restore_args,
    journal_write_base_args,
    map_cli_error,
    normalize_journal_rel_path,
    require_schema_version,
    scrub_host_paths,
)
from backend.core.commands.reader import journal_get_args
from backend.features.capture.staging import (
    StagedFile,
    cleanup_staged_files,
    select_cleanable_fragment_paths,
    select_cleanable_journal_paths,
    stage_upload_bytes,
)
from backend.models.errors import VALIDATION_ERROR
from backend.models.response import APIResponse, verbatim_success

router = APIRouter(prefix="/v1", tags=["capture"])

#: The stored body changed after the editor loaded it (another tab / the CLI).
EDIT_CONFLICT = "EDIT_CONFLICT"

#: Remote-channel guard code for structured writes carrying local host paths.
REMOTE_LOCAL_PATH_BLOCKED = "REMOTE_LOCAL_PATH_BLOCKED"


def get_cli_runner() -> CLIRunner:
    """FastAPI dependency producing the process CLI runner (overridable in tests)."""
    return CLIRunner()


CliRunnerDep = Annotated[CLIRunner, Depends(get_cli_runner)]


# ── response models (capture) ─────────────────────────────────────────────
#
# Both capture payloads are the CLI's own fields verbatim: the keys below are
# always sent (``null`` when the CLI omits one) and any additive CLI field rides
# along, so a new CLI release never needs a GUI release to surface it.


class FragmentCaptureData(BaseModel):
    """``POST /v1/fragments`` payload."""

    model_config = ConfigDict(extra="allow")

    id: str | int | None
    rel_path: str | None
    date: str | None
    expressed_at: str | None
    ingested_at: str | None
    deduplicated: bool
    deleted: bool
    write_outcome: str | None
    index_status: str | None
    stored_text: str | None
    attachments: list[Any]
    attachment_exif: list[Any]
    dedupe_check: str
    dedupe_unreadable_count: int
    unapplied_attachments_count: int
    unapplied_attachments: list[str]
    dedupe_warning: str | None
    retained_attachment_count: int
    warnings: list[Any] | str


class JournalCaptureData(BaseModel):
    """``POST /v1/journals`` payload (Save-First)."""

    model_config = ConfigDict(extra="allow")

    id: str | int | None
    journal_path: str | None
    rel_path: str | None
    write_outcome: str | None
    index_status: str | None
    needs_confirmation: bool | str | None
    confirmation: Any
    confirmation_message: str | None
    related_candidates: list[Any] | dict[str, Any] | None
    attachments_processed: list[Any]
    attachments_failed_count: int
    retained_attachment_count: int
    location_auto_filled: bool | None
    weather_auto_filled: bool | None


# ── response models (CLI §4.6 delete / restore) ───────────────────────────


class JournalDeleteAttachmentKept(BaseModel):
    """An attachment that stays because something else still uses it."""

    model_config = ConfigDict(extra="allow")

    rel_path: str
    reason: str
    used_by: list[str] = Field(default_factory=list)


class JournalDeleteReference(BaseModel):
    """An entry that links to the one being deleted."""

    model_config = ConfigDict(extra="allow")

    rel_path: str
    entry_kind: str


class JournalDeleteAttachments(BaseModel):
    """Attachment impact of a delete."""

    model_config = ConfigDict(extra="allow")

    moves: list[str] = Field(default_factory=list)
    kept: list[JournalDeleteAttachmentKept] = Field(default_factory=list)


class JournalDeleteData(BaseModel):
    """CLI delete preview / apply payload."""

    model_config = ConfigDict(extra="allow")

    rel_path: str
    id: str | None = None
    title: str | None = None
    display_label: str | None = None
    date: str | None = None
    entry_kind: str = Field(default_factory=str)
    file_sha256: str | None = None
    attachments: JournalDeleteAttachments = Field(default_factory=JournalDeleteAttachments)
    referenced_by: list[JournalDeleteReference] = Field(default_factory=list)
    unreadable_paths: list[str] = Field(default_factory=list)
    recoverable: bool = Field(default_factory=bool)
    restore_command: str | None = None
    dry_run: bool = Field(default_factory=bool)
    applied: bool = Field(default_factory=bool)
    deleted_at: str | None = None
    write_outcome: str | None = None
    index_status: str | None = None
    side_effects_status: str | None = None
    side_effects: list[dict[str, Any]] = Field(default_factory=list)


class JournalRestoreData(BaseModel):
    """CLI restore payload."""

    model_config = ConfigDict(extra="allow")

    rel_path: str
    id: str | None = None
    title: str | None = None
    display_label: str | None = None
    date: str | None = None
    entry_kind: str = Field(default_factory=str)
    attachments: list[str] = Field(default_factory=list)
    missing_attachments: list[str] = Field(default_factory=list)
    dry_run: bool = Field(default_factory=bool)
    applied: bool = Field(default_factory=bool)
    write_outcome: str | None = None
    index_status: str | None = None
    side_effects_status: str | None = None
    side_effects: list[dict[str, Any]] = Field(default_factory=list)


# ── small pure helpers ────────────────────────────────────────────────────


def _error_json(
    status_code: int,
    code: str,
    message: str,
    details: dict[str, Any] | None = None,
) -> JSONResponse:
    """Render one :class:`APIResponse` error envelope with an HTTP status."""
    envelope = APIResponse.error_response(code, message, details=details)
    return JSONResponse(status_code=status_code, content=envelope.model_dump())


def _non_empty(value: str | None) -> bool:
    return bool(value and value.strip())


def _split_comma_list(raw: str | None) -> list[str]:
    """Split one comma-separated form field into clean, non-empty items."""
    if not raw:
        return []
    return [item.strip() for item in raw.split(",") if item.strip()]


def _int_or_zero(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


_JOURNALS_SEGMENT_RE = re.compile(r"(?:^|/)journals/(.+)$", re.IGNORECASE)
_YEAR_MONTH_SEGMENT_RE = re.compile(r"(?:^|/)(\d{4}/\d{2}/[^/].*)$")


def _normalize_archive_rel_path(raw: str | None) -> str:
    """Normalize a journal path to a clean archive-relative POSIX path (pure, no I/O).

    Host prefixes before ``Journals/`` (or before ``YYYY/MM/``) are stripped so
    neither Windows nor POSIX host absolute paths leak into GUI state or CLI args.
    Already-relative paths such as ``2026/12/...`` or ``Journals/2026/12/...md``
    keep their relative shape.
    """
    if not isinstance(raw, str):
        return ""
    cleaned = raw.strip().strip("\"'").replace("\\", "/")
    if not cleaned:
        return ""
    cleaned = re.sub(r"/+", "/", cleaned)
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]

    journals_match = _JOURNALS_SEGMENT_RE.search(cleaned)
    if journals_match:
        tail = journals_match.group(1)
        while tail.startswith("./"):
            tail = tail[2:]
        return f"Journals/{tail}" if tail else ""

    ym_match = _YEAR_MONTH_SEGMENT_RE.search(cleaned)
    if ym_match:
        return ym_match.group(1)

    return cleaned.lstrip("/")


def _normalize_related_candidates(candidates: Any) -> Any:
    """Normalize ``related_candidates`` paths and scrub host absolute ``path`` fields."""
    if not isinstance(candidates, list):
        return candidates

    normalized_list: list[Any] = []
    for item in candidates:
        if isinstance(item, str):
            norm_path = _normalize_archive_rel_path(item)
            normalized_list.append(norm_path or item.strip())
            continue
        if not isinstance(item, dict):
            normalized_list.append(item)
            continue

        entry = dict(item)
        raw_rel = entry.get("rel_path")
        raw_path = entry.get("path")
        source = raw_rel if isinstance(raw_rel, str) and raw_rel.strip() else raw_path
        rel = _normalize_archive_rel_path(source if isinstance(source, str) else None)
        if rel:
            entry["rel_path"] = rel
            if "path" in entry:
                entry["path"] = rel
            item_id = entry.get("id")
            if isinstance(item_id, str) and is_host_absolute_path(item_id):
                entry["id"] = rel
        elif isinstance(raw_path, str) and is_host_absolute_path(raw_path):
            entry.pop("path", None)
        normalized_list.append(entry)
    return normalized_list


def _parse_json_form_field(raw: str | None, field: str) -> tuple[Any, str | None]:
    """Parse one optional JSON-encoded form field: ``(value, error)``."""
    if raw is None or not raw.strip():
        return None, None
    try:
        return json.loads(raw), None
    except ValueError:
        return None, f"{field} must be valid JSON"


def _description_for(
    descriptions: Any,
    index: int,
    original_name: str,
) -> str | None:
    """Resolve one attachment description from a list (by index) or dict (by name)."""
    if isinstance(descriptions, list) and index < len(descriptions):
        value = descriptions[index]
    elif isinstance(descriptions, dict):
        value = descriptions.get(original_name)
    else:
        value = None
    return value if isinstance(value, str) and value.strip() else None


async def _stage_uploads(
    files: list[UploadFile] | None,
    descriptions: Any = None,
) -> list[StagedFile]:
    """Read each upload's bytes and stage them losslessly via ``stage_upload_bytes``."""
    staged: list[StagedFile] = []
    try:
        for index, upload in enumerate(files or []):
            raw = await upload.read()
            staged.append(
                stage_upload_bytes(
                    raw,
                    upload.filename,
                    description=_description_for(descriptions, index, upload.filename or ""),
                )
            )
    except Exception:
        cleanup_staged_files([sf.staged_path for sf in staged])
        raise
    return staged


def _retention_details(exc: CLIError, staged: list[StagedFile]) -> dict[str, Any]:
    """CLI recovery facts + retained-attachment count/names (never host paths)."""
    scrubbed = _scrub_error_details(exc.details)
    details: dict[str, Any] = dict(scrubbed or {})
    details["retained_attachment_count"] = len(staged)
    details["retained_staged_paths"] = [sf.original_name for sf in staged]
    return details


def _with_additive_cli_fields(
    cli_response: dict[str, Any], canonical: dict[str, Any]
) -> dict[str, Any]:
    """Keep the CLI fields the route does not assemble itself, host paths scrubbed.

    ``canonical`` wins on every shared key, so those values go out exactly as the
    route built them (user text such as ``stored_text`` is never rewritten).
    """
    additive = {key: value for key, value in cli_response.items() if key not in canonical}
    return {**scrub_host_paths(additive), **canonical}


# ── POST /v1/fragments — quick fragment capture ───────────────────────────


@router.post("/fragments", response_model=APIResponse[FragmentCaptureData])
async def create_fragment(
    runner: CliRunnerDep,
    text: str | None = Form(default=None),
    expressed_at: str | None = Form(default=None),
    date: str | None = Form(default=None),
    source_channel: str | None = Form(default=None),
    source_message_id: str | None = Form(default=None),
    place_json: str | None = Form(default=None),
    reply_to_json: str | None = Form(default=None),
    location: str | None = Form(default=None),
    weather: str | None = Form(default=None),
    occurred: str | None = Form(default=None),
    attachment_descriptions_json: str | None = Form(default=None),
    files: list[UploadFile] | None = File(default=None),
) -> JSONResponse:
    """Capture one quick fragment (dual-track track 1) with lossless attachments."""
    place, place_err = _parse_json_form_field(place_json, "place_json")
    if place_err:
        return _error_json(400, VALIDATION_ERROR, place_err)
    reply_to, reply_err = _parse_json_form_field(reply_to_json, "reply_to_json")
    if reply_err:
        return _error_json(400, VALIDATION_ERROR, reply_err)
    descriptions, desc_err = _parse_json_form_field(
        attachment_descriptions_json, "attachment_descriptions_json"
    )
    if desc_err:
        return _error_json(400, VALIDATION_ERROR, desc_err)
    if descriptions is not None and not isinstance(descriptions, (list, dict)):
        return _error_json(
            400, VALIDATION_ERROR,
            "attachment_descriptions_json must be a JSON list aligned with files",
        )

    staged = await _stage_uploads(files, descriptions)

    try:
        payload = build_fragment_payload(
            text=text or "",
            expressed_at=expressed_at or "",
            date=date or "",
            source_channel=source_channel or "",
            source_message_id=source_message_id or "",
            place=place,
            reply_to=reply_to,
            location=location,
            weather=weather,
            occurred=occurred,
            attachments=(
                [{"source_path": sf.staged_path, "description": sf.description} for sf in staged]
                or None
            ),
        )
    except ValueError as exc:
        # Nothing reached the CLI: remove the files we staged for this request.
        cleanup_staged_files([sf.staged_path for sf in staged])
        return _error_json(400, VALIDATION_ERROR, str(exc))

    try:
        cli_response = await runner.run_write_with_data_file(
            fragment_add_base_args(), payload
        )
    except CLIError as exc:
        mapped = map_cli_error(exc)
        return _error_json(
            mapped.http_status, mapped.code, mapped.message, _retention_details(exc, staged)
        )

    cleanable, retained = select_cleanable_fragment_paths(staged, cli_response)
    cleanup_staged_files(cleanable)

    return verbatim_success(
        _with_additive_cli_fields(
            cli_response,
            {
                "id": cli_response.get("id"),
                "rel_path": cli_response.get("rel_path"),
                "date": cli_response.get("date"),
                "expressed_at": cli_response.get("expressed_at"),
                "ingested_at": cli_response.get("ingested_at"),
                "deduplicated": bool(cli_response.get("deduplicated")),
                "deleted": bool(cli_response.get("deleted")),
                "write_outcome": cli_response.get("write_outcome"),
                "index_status": cli_response.get("index_status"),
                # Verbatim CLI value — the GUI never fabricates placeholder text.
                "stored_text": cli_response.get("stored_text"),
                "attachments": cli_response.get("attachments") or [],
                "attachment_exif": cli_response.get("attachment_exif") or [],
                # Healthy compact responses may omit it; complete is the implied default.
                "dedupe_check": cli_response.get("dedupe_check") or "complete",
                "dedupe_unreadable_count": _int_or_zero(
                    cli_response.get("dedupe_unreadable_count")
                ),
                "unapplied_attachments_count": _int_or_zero(
                    cli_response.get("unapplied_attachments_count")
                ),
                "unapplied_attachments": cli_response.get("unapplied_attachments") or [],
                "dedupe_warning": cli_response.get("dedupe_warning"),
                "retained_attachment_count": len(retained),
                "warnings": cli_response.get("warnings") or [],
            },
        )
    )


# ── POST /v1/journals — structured journal write (Save-First) ─────────────


def _build_journal_write_payload(
    *,
    title: str,
    content: str,
    date: str | None,
    location: str | None,
    weather: str | None,
    topic: str | None,
    mood: str | None,
    people: str | None,
    project: str | None,
    abstract: str | None,
    tags: str | None,
    links: str | None,
    staged: list[StagedFile],
) -> dict[str, Any]:
    payload: dict[str, Any] = {"title": title, "content": content}
    for key, value in (
        ("date", date),
        ("location", location),
        ("weather", weather),
        ("project", project),
        ("abstract", abstract),
    ):
        if _non_empty(value):
            payload[key] = value
    for key, raw in (
        ("topic", topic),
        ("mood", mood),
        ("people", people),
        ("tags", tags),
        ("links", links),
    ):
        items = _split_comma_list(raw)
        if items:
            payload[key] = items
    if staged:
        payload["attachments"] = [{"source_path": sf.staged_path} for sf in staged]
    return payload


@router.post("/journals", response_model=APIResponse[JournalCaptureData])
async def create_journal(
    runner: CliRunnerDep,
    title: str | None = Form(default=None),
    content: str | None = Form(default=None),
    date: str | None = Form(default=None),
    location: str | None = Form(default=None),
    weather: str | None = Form(default=None),
    topic: str | None = Form(default=None),
    mood: str | None = Form(default=None),
    people: str | None = Form(default=None),
    project: str | None = Form(default=None),
    abstract: str | None = Form(default=None),
    tags: str | None = Form(default=None),
    links: str | None = Form(default=None),
    files: list[UploadFile] | None = File(default=None),
) -> JSONResponse:
    """Create one structured journal entry (Save-First) with lossless attachments."""
    if not _non_empty(content):
        return _error_json(400, VALIDATION_ERROR, "content must be a non-empty string")
    if not _non_empty(title):
        return _error_json(400, VALIDATION_ERROR, "title must be a non-empty string")

    # CRITICAL remote guard: the CLI auto-archives local paths found in journal
    # text, so a tunneled (remote) writer must never smuggle host paths in here.
    if is_remote_listener_mode():
        flagged = [
            name
            for name, value in (
                ("content", content),
                ("title", title),
                ("abstract", abstract),
            )
            if _non_empty(value) and contains_local_host_path(value or "")
        ]
        if flagged:
            return _error_json(
                400,
                REMOTE_LOCAL_PATH_BLOCKED,
                "Remote structured writes cannot contain local host filesystem "
                "paths; use fragment capture instead.",
                {"fields": flagged},
            )

    staged = await _stage_uploads(files)
    payload = _build_journal_write_payload(
        title=title or "",
        content=content or "",
        date=date,
        location=location,
        weather=weather,
        topic=topic,
        mood=mood,
        people=people,
        project=project,
        abstract=abstract,
        tags=tags,
        links=links,
        staged=staged,
    )

    try:
        cli_response = await runner.run_write_with_data_file(
            journal_write_base_args(), payload, extra_env={"LIFE_INDEX_NO_NET": "1"}
        )
    except CLIError as exc:
        mapped = map_cli_error(exc)
        return _error_json(
            mapped.http_status, mapped.code, mapped.message, _retention_details(exc, staged)
        )

    cleanable, retained = select_cleanable_journal_paths(staged, cli_response)
    cleanup_staged_files(cleanable)

    confirmation = cli_response.get("confirmation")
    if isinstance(confirmation, dict) and "related_candidates" in confirmation:
        confirmation = {
            **confirmation,
            "related_candidates": _normalize_related_candidates(
                confirmation.get("related_candidates")
            ),
        }

    return verbatim_success(
        _with_additive_cli_fields(
            cli_response,
            {
                "id": cli_response.get("id"),
                "journal_path": scrub_host_paths(cli_response.get("journal_path")),
                "rel_path": cli_response.get("rel_path"),
                "write_outcome": cli_response.get("write_outcome"),
                "index_status": cli_response.get("index_status"),
                # Save-First fields preserved verbatim from the CLI contract.
                "needs_confirmation": cli_response.get("needs_confirmation"),
                "confirmation": scrub_host_paths(confirmation),
                "confirmation_message": scrub_host_paths(
                    cli_response.get("confirmation_message")
                ),
                "related_candidates": _normalize_related_candidates(
                    cli_response.get("related_candidates")
                ),
                "attachments_processed": scrub_host_paths(
                    cli_response.get("attachments_processed") or []
                ),
                "attachments_failed_count": _int_or_zero(
                    cli_response.get("attachments_failed_count")
                ),
                "retained_attachment_count": len(retained),
                "location_auto_filled": cli_response.get("location_auto_filled"),
                "weather_auto_filled": cli_response.get("weather_auto_filled"),
            },
        )
    )


# ── PUT /v1/journals/{id} — structured journal edit ───────────────────────


class JournalEditPayload(BaseModel):
    """One structured journal edit patch (absent fields are left untouched)."""

    model_config = {"populate_by_name": True}

    title: str | None = None
    date: str | None = None
    location: str | None = None
    weather: str | None = None
    topic: str | None = None
    mood: str | None = None
    people: str | None = None
    project: str | None = None
    abstract: str | None = None
    tags: str | None = None
    links: str | None = None
    content_append: str | None = Field(default=None, alias="contentAppend")
    content_replace: str | None = Field(default=None, alias="contentReplace")
    add_attachments: list[str] | None = Field(default=None, alias="addAttachments")
    remove_attachments: list[str] | None = Field(default=None, alias="removeAttachments")
    add_related_entries: list[str] | None = Field(default=None, alias="addRelatedEntries")
    remove_related_entries: list[str] | None = Field(
        default=None, alias="removeRelatedEntries"
    )
    #: Body the editor started from; a content replace is refused if it changed.
    expected_content: str | None = Field(default=None, alias="expectedContent")


class _EditConflict(Exception):
    """The stored body no longer matches the editor's starting point."""


class _PrecheckCLIError(Exception):
    """A CLI error occurred during read-only precheck before any write started."""

    def __init__(self, exc: CLIError) -> None:
        super().__init__(str(exc))
        self.exc = exc


@router.put("/journals/{journal_id:path}", response_model=APIResponse[dict[str, Any]])
async def edit_journal(
    journal_id: str,
    body: JournalEditPayload,
    runner: CliRunnerDep,
) -> APIResponse[dict[str, Any]] | JSONResponse:
    """Apply one metadata/content edit patch to an existing journal entry."""
    return await _apply_journal_edit(journal_id, body, runner, [])


@router.post("/journals/{journal_id:path}/edit", response_model=APIResponse[dict[str, Any]])
async def edit_journal_with_files(
    journal_id: str,
    runner: CliRunnerDep,
    patch: str = Form(default="{}"),
    files: list[UploadFile] | None = File(default=None),
) -> APIResponse[dict[str, Any]] | JSONResponse:
    """Apply one edit patch and its new attachments in a single CLI write."""
    try:
        body = JournalEditPayload.model_validate_json(patch)
    except ValidationError:
        return _error_json(400, VALIDATION_ERROR, "patch must be a valid edit payload")
    return await _apply_journal_edit(journal_id, body, runner, await _stage_uploads(files))


async def _apply_journal_edit(
    journal_id: str,
    body: JournalEditPayload,
    runner: CLIRunner,
    staged: list[StagedFile],
) -> APIResponse[dict[str, Any]] | JSONResponse:
    staged_paths = [sf.staged_path for sf in staged]

    def refuse(status: int, code: str, message: str) -> JSONResponse:
        cleanup_staged_files(staged_paths)
        return _error_json(status, code, message)

    if body.add_attachments and is_remote_listener_mode():
        return refuse(
            403,
            REMOTE_LOCAL_PATH_BLOCKED,
            "Local file paths are not accepted on remote channels.",
        )

    add_attachments = [*(body.add_attachments or []), *staged_paths]
    provided = [
        value
        for value in (
            body.title,
            body.date,
            body.location,
            body.weather,
            body.topic,
            body.mood,
            body.people,
            body.project,
            body.abstract,
            body.tags,
            body.links,
            body.content_append,
            body.content_replace,
            add_attachments or None,
            body.remove_attachments or None,
            body.add_related_entries or None,
            body.remove_related_entries or None,
        )
        if value is not None
    ]
    if not provided:
        return refuse(
            400, VALIDATION_ERROR, "At least one field must be provided for update"
        )

    try:
        rel_path = normalize_journal_rel_path(journal_id)
        args = journal_edit_args(
            rel_path,
            title=body.title,
            date=body.date,
            location=body.location,
            weather=body.weather,
            topic=body.topic,
            mood=body.mood,
            people=body.people,
            project=body.project,
            abstract=body.abstract,
            tags=body.tags,
            links=body.links,
            content_append=body.content_append,
            content_replace=body.content_replace,
            add_attachments=add_attachments,
            remove_attachments=body.remove_attachments,
            add_related_entries=[
                _normalize_archive_rel_path(entry) for entry in body.add_related_entries or []
            ],
            remove_related_entries=body.remove_related_entries,
        )
    except ValueError as exc:
        return refuse(400, VALIDATION_ERROR, str(exc))

    write_options: dict[str, Any] = {}
    if body.content_replace is not None and body.expected_content is not None:

        async def _body_unchanged() -> None:
            try:
                current = await runner.run_json(journal_get_args(rel_path=rel_path))
            except CLIError as exc:
                raise _PrecheckCLIError(exc) from exc
            data = current.get("data")
            if not isinstance(data, dict) or data.get("content") != body.expected_content:
                raise _EditConflict

        write_options["precheck"] = _body_unchanged

    try:
        cli_response = await runner.run_write_json(args, **write_options)
    except _EditConflict:
        return refuse(
            409, EDIT_CONFLICT, "这篇日志已在别处被修改，本次保存没有覆盖它"
        )
    except _PrecheckCLIError as wrapped:
        cleanup_staged_files(staged_paths)
        mapped = map_cli_error(wrapped.exc)
        return _error_json(
            mapped.http_status,
            mapped.code,
            mapped.message,
            _scrub_error_details(wrapped.exc.details),
        )
    except CLIError as exc:
        mapped = map_cli_error(exc)
        return _error_json(
            mapped.http_status,
            mapped.code,
            mapped.message,
            _retention_details(exc, staged) if staged else _scrub_error_details(exc.details),
        )

    cleanup_staged_files(staged_paths)
    return APIResponse.success(scrub_host_paths(cli_response))


# ── POST /v1/journals/{id}/confirm — Save-First confirmation edits ─────────


class JournalConfirmPayload(BaseModel):
    """Explicit opt-in Save-First confirmation edits for a created journal."""

    related_entries: list[str] | None = None
    location: str | None = None
    weather: str | None = None


@router.post("/journals/{journal_id:path}/confirm", response_model=APIResponse[dict[str, Any]])
async def confirm_journal(
    journal_id: str,
    body: JournalConfirmPayload,
    runner: CliRunnerDep,
) -> APIResponse[dict[str, Any]] | JSONResponse:
    """Apply the user-confirmed related entries / location / weather to a journal."""
    related: list[str] = []
    for entry in body.related_entries or []:
        if not isinstance(entry, str) or not entry.strip():
            continue
        norm = _normalize_archive_rel_path(entry)
        if norm and norm not in related:
            related.append(norm)
    if not related and not _non_empty(body.location) and not _non_empty(body.weather):
        return _error_json(
            400,
            VALIDATION_ERROR,
            "Nothing to confirm: provide related_entries, location, or weather",
        )

    try:
        rel_path = normalize_journal_rel_path(journal_id)
        args = journal_edit_args(
            rel_path,
            location=body.location,
            weather=body.weather,
        )
        if related:
            args.extend(["--set-related-entries", ",".join(related)])
    except ValueError as exc:
        return _error_json(400, VALIDATION_ERROR, str(exc))

    try:
        cli_response = await runner.run_write_json(args)
    except CLIError as exc:
        mapped = map_cli_error(exc)
        return _error_json(mapped.http_status, mapped.code, mapped.message)

    return APIResponse.success(scrub_host_paths(cli_response))


# ── Delete / Restore journal or fragment (CLI §4.6) ───────────────────────


class JournalDeleteApplyPayload(BaseModel):
    """Confirmed delete payload carrying the exact ``file_sha256`` from preview."""

    expected_sha256: str


class JournalRestorePayload(BaseModel):
    """Restore payload; defaults to ``apply`` (``dry_run=False``)."""

    dry_run: bool = False


def _journal_rel_path(journal_id: str) -> str:
    """Resolve a GUI route id or archive rel_path into a clean ``Journals/…`` rel_path."""
    return normalize_journal_rel_path(journal_id)


def _validate_journal_lifecycle_payload(
    cli_response: Any,
    operation: str,
) -> dict[str, Any] | JSONResponse:
    try:
        validated = require_schema_version(cli_response, SCHEMA_JOURNAL)
    except ValueError as exc:
        return _error_json(502, "INVALID_CLI_PAYLOAD", str(exc))
    data = validated.get("data")
    if not isinstance(data, dict):
        return _error_json(
            502,
            "INVALID_CLI_PAYLOAD",
            f"journal {operation} payload is missing its data object",
        )
    scrubbed = scrub_host_paths(data, drop_path_keys=True)
    return scrubbed if isinstance(scrubbed, dict) else {}


def _scrub_error_details(details: dict[str, Any] | None) -> dict[str, Any] | None:
    if not isinstance(details, dict):
        return None
    scrubbed = scrub_host_paths(details, drop_path_keys=True)
    return scrubbed if isinstance(scrubbed, dict) else None


@router.post(
    "/journals/{journal_id:path}/delete/preview",
    response_model=APIResponse[JournalDeleteData],
)
async def preview_delete_journal(
    journal_id: str,
    runner: CliRunnerDep,
) -> JSONResponse:
    """Run strictly read-only ``journal delete --dry-run`` to inspect impact and sha256."""
    try:
        rel_path = _journal_rel_path(journal_id)
        args = journal_delete_args(rel_path, dry_run=True)
    except ValueError as exc:
        return _error_json(400, VALIDATION_ERROR, str(exc))

    try:
        cli_response = await runner.run_json(args)
    except CLIError as exc:
        mapped = map_cli_error(exc)
        return _error_json(
            mapped.http_status,
            mapped.code,
            mapped.message,
            _scrub_error_details(exc.details),
        )

    validated = _validate_journal_lifecycle_payload(cli_response, "delete")
    if isinstance(validated, JSONResponse):
        return validated
    return verbatim_success(validated)


@router.post(
    "/journals/{journal_id:path}/delete",
    response_model=APIResponse[JournalDeleteData],
)
async def delete_journal(
    journal_id: str,
    body: JournalDeleteApplyPayload,
    runner: CliRunnerDep,
) -> JSONResponse:
    """Move one journal or fragment (and exclusive attachments) into recoverable deleted storage."""
    try:
        rel_path = _journal_rel_path(journal_id)
        args = journal_delete_args(
            rel_path,
            apply=True,
            expected_sha256=body.expected_sha256,
        )
    except ValueError as exc:
        return _error_json(400, VALIDATION_ERROR, str(exc))

    try:
        cli_response = await runner.run_write_json(args)
    except CLIError as exc:
        mapped = map_cli_error(exc)
        return _error_json(
            mapped.http_status,
            mapped.code,
            mapped.message,
            _scrub_error_details(exc.details),
        )

    validated = _validate_journal_lifecycle_payload(cli_response, "delete")
    if isinstance(validated, JSONResponse):
        return validated
    return verbatim_success(validated)


@router.post(
    "/journals/{journal_id:path}/restore",
    response_model=APIResponse[JournalRestoreData],
)
async def restore_journal(
    journal_id: str,
    runner: CliRunnerDep,
    body: JournalRestorePayload | None = None,
) -> JSONResponse:
    """Restore one deleted journal or fragment (and its attachments) byte-for-byte."""
    dry_run = bool(body.dry_run) if body is not None else False
    try:
        rel_path = _journal_rel_path(journal_id)
        args = journal_restore_args(rel_path, dry_run=dry_run, apply=not dry_run)
    except ValueError as exc:
        return _error_json(400, VALIDATION_ERROR, str(exc))

    try:
        cli_response = (
            await runner.run_json(args)
            if dry_run
            else await runner.run_write_json(args)
        )
    except CLIError as exc:
        mapped = map_cli_error(exc)
        return _error_json(
            mapped.http_status,
            mapped.code,
            mapped.message,
            _scrub_error_details(exc.details),
        )

    validated = _validate_journal_lifecycle_payload(cli_response, "restore")
    if isinstance(validated, JSONResponse):
        return validated
    return verbatim_success(validated)


apply_router_posture(router, RoutePosture.REMOTE_DATA)


__all__ = [
    "JournalConfirmPayload",
    "JournalDeleteApplyPayload",
    "JournalEditPayload",
    "JournalRestorePayload",
    "REMOTE_LOCAL_PATH_BLOCKED",
    "_normalize_archive_rel_path",
    "get_cli_runner",
    "router",
]
