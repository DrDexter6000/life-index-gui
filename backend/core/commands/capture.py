"""CLI v2.0.0 capture (write-path) command and payload builders.

Pure functions only — no subprocess calls.  Payloads returned here are
meant to be handed to :meth:`CLIRunner.run_write_with_data_file` together
with the matching ``*_base_args()`` argv prefix.

Payloads carry ONLY user-data fields: ``schema_version`` / ``kind`` are set
by the CLI on storage — ``fragment add`` rejects unexpected client-declared
keys, so the GUI never declares them.
"""

from __future__ import annotations

from typing import Any

from backend.core.commands._validation import (
    require_iso_date,
    require_iso_datetime_with_tz,
    require_non_empty_str,
    require_str_list,
    text_flag,
)

#: Provenance of a ``place`` coordinate observation (closed CLI enum).
_PLACE_SOURCES = frozenset({"device", "stated", "carried"})

#: Exact key set of the ``place`` coordinate object.
_PLACE_KEYS = frozenset({"lat", "lon", "from", "observed_at"})


def fragment_add_base_args() -> list[str]:
    """``fragment add --compact --json`` argv prefix.

    The fragment text/payload itself rides in a ``--data-file`` temp file
    (see ``CLIRunner.run_write_with_data_file``), never on the argv line.
    """
    return ["fragment", "add", "--compact", "--json"]


def build_fragment_payload(
    *,
    text: str,
    expressed_at: str,
    date: str,
    source_channel: str,
    source_message_id: str,
    place: dict[str, Any] | None = None,
    attachments: list[dict[str, Any]] | list[str] | None = None,
    reply_to: list[dict[str, Any]] | None = None,
    location: str | None = None,
    weather: str | None = None,
    occurred: str | None = None,
) -> dict[str, Any]:
    """Build the ``fragment add`` ``--data-file`` payload.

    Contract enforced here (fail fast, before any subprocess starts):

    - ``text`` must be non-empty (the CLI rejects empty fragments E0203).
    - ``expressed_at`` must carry an explicit timezone offset — a fragment
      is never stored with an implicit local-timezone assumption.
    - ``date`` must be a strict ``YYYY-MM-DD`` calendar date (E0204 guard).
    - ``source.channel`` / ``source.message_id`` must be non-empty so
      idempotency (E0206) has a stable key.
    - ``place`` is a coordinate object
      ``{"lat", "lon", "from", "observed_at"}`` with numeric lat/lon inside
      ``[-90, 90]`` / ``[-180, 180]`` (booleans rejected), a closed
      provenance enum, and a tz-explicit ``observed_at``.
    - ``reply_to`` is a non-empty list of ``{"id": …}`` objects (non-empty
      string ids), not a bare message-id string.
    - ``location`` / ``weather`` are plain non-empty strings.
    - ``attachments`` entries may carry ONLY ``source_path`` (plus an
      optional ``description``).  ``source_url`` is rejected outright:
      capture imports local files via the CLI's archival path; remote URLs
      are never fetched by the GUI.
    - No ``schema_version`` / ``kind`` keys are emitted — the CLI sets them
      on storage and rejects unexpected client-declared keys.
    """
    payload: dict[str, Any] = {
        "text": require_non_empty_str(text, "text"),
        "expressed_at": require_iso_datetime_with_tz(expressed_at, "expressed_at"),
        "date": require_iso_date(date, "date"),
        "source": {
            "channel": require_non_empty_str(source_channel, "source_channel"),
            "message_id": require_non_empty_str(source_message_id, "source_message_id"),
        },
    }
    if place is not None:
        payload["place"] = _normalize_place(place)
    if reply_to is not None:
        payload["reply_to"] = _normalize_reply_to(reply_to)
    if location is not None:
        payload["location"] = require_non_empty_str(location, "location")
    if weather is not None:
        payload["weather"] = require_non_empty_str(weather, "weather")
    if occurred is not None:
        payload["occurred"] = require_non_empty_str(occurred, "occurred")
    if attachments is not None:
        payload["attachments"] = _normalize_attachments(attachments)
    return payload


def _normalize_place(place: dict[str, Any]) -> dict[str, Any]:
    """Validate one ``place`` coordinate object into its exact wire shape."""
    if not isinstance(place, dict):
        raise ValueError(
            "place must be an object with lat/lon/from/observed_at"
        )
    unknown = set(place) - _PLACE_KEYS
    if unknown:
        raise ValueError(f"place carries unsupported fields: {sorted(unknown)}")
    lat = place.get("lat")
    lon = place.get("lon")
    for name, value, bound in (("lat", lat, 90), ("lon", lon, 180)):
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"place.{name} must be a number, got {value!r}")
        if not -bound <= value <= bound:
            raise ValueError(f"place.{name} must be in [-{bound}, {bound}], got {value!r}")
    source = place.get("from")
    if not isinstance(source, str) or source not in _PLACE_SOURCES:
        raise ValueError(
            f"place.from must be one of {sorted(_PLACE_SOURCES)}, got {source!r}"
        )
    observed_at = require_iso_datetime_with_tz(
        place.get("observed_at"), "place.observed_at"
    )
    return {"lat": lat, "lon": lon, "from": source, "observed_at": observed_at}


def _normalize_reply_to(
    reply_to: list[dict[str, Any]],
) -> list[dict[str, str]]:
    """Validate the ``reply_to`` list into ``[{"id": …}, …]`` shape."""
    if not isinstance(reply_to, list) or not reply_to:
        raise ValueError("reply_to must be a non-empty list of {'id': …} objects")
    out: list[dict[str, str]] = []
    for index, item in enumerate(reply_to):
        if not isinstance(item, dict):
            raise ValueError(f"reply_to[{index}] must be an object with 'id'")
        unknown = set(item) - {"id"}
        if unknown:
            raise ValueError(
                f"reply_to[{index}] carries unsupported fields: {sorted(unknown)}"
            )
        out.append({"id": require_non_empty_str(item.get("id"), f"reply_to[{index}].id")})
    return out


def _normalize_attachments(
    attachments: list[dict[str, Any]] | list[str],
) -> list[dict[str, Any]]:
    if not isinstance(attachments, list):
        raise ValueError("attachments must be a list")
    out: list[dict[str, Any]] = []
    for index, entry in enumerate(attachments):
        if isinstance(entry, str):
            out.append({"source_path": require_non_empty_str(entry, f"attachments[{index}]")})
            continue
        if not isinstance(entry, dict):
            raise ValueError(
                f"attachments[{index}] must be an object with 'source_path'"
            )
        unknown = set(entry) - {"source_path", "description"}
        if "source_url" in entry or "sourceUrl" in entry:
            raise ValueError(
                f"attachments[{index}] must not carry source_url: the GUI never "
                "fetches remote URLs; attachments import local files only"
            )
        if unknown:
            raise ValueError(
                f"attachments[{index}] carries unsupported fields: {sorted(unknown)}"
            )
        out.append(
            {
                "source_path": require_non_empty_str(
                    entry.get("source_path"), f"attachments[{index}].source_path"
                ),
                **(
                    {
                        "description": require_non_empty_str(
                            entry.get("description"),
                            f"attachments[{index}].description",
                        )
                    }
                    if entry.get("description") is not None
                    else {}
                ),
            }
        )
    return out


def journal_write_base_args() -> list[str]:
    """``write --compact --json`` argv prefix (journal write family)."""
    return ["write", "--compact", "--json"]


def journal_edit_args(
    journal_path: str,
    *,
    title: str | None = None,
    date: str | None = None,
    location: str | None = None,
    weather: str | None = None,
    topic: str | None = None,
    mood: str | None = None,
    people: str | None = None,
    project: str | None = None,
    abstract: str | None = None,
    tags: str | None = None,
    links: str | None = None,
    content_append: str | None = None,
    content_replace: str | None = None,
    add_attachments: list[str] | None = None,
    remove_attachments: list[str] | None = None,
    add_related_entries: list[str] | None = None,
    remove_related_entries: list[str] | None = None,
) -> list[str]:
    """Build ``edit --journal <path> …`` argv with only the provided fields.

    Metadata fields ride as ``--set-*`` flags; content deltas as
    ``--append-content`` / ``--replace-content`` (mutually exclusive — the
    CLI would reject both at once, and sending both is a caller bug we
    refuse here); attachments as repeated ``--add-attachment`` /
    ``--remove-attachment`` (drops the reference, never the file).  The target
    path rides via ``--journal`` (a locator flag, redacted in logs).  No
    ``--json`` flag: real ``life-index edit`` always outputs JSON and fails
    with argparse exit code 2 if ``--json`` is passed.
    """
    require_non_empty_str(journal_path, "journal_path")
    if content_append is not None and content_replace is not None:
        raise ValueError("content_append and content_replace are mutually exclusive")

    if date is not None:
        # The CLI crashes on an impossible date instead of refusing it.
        require_iso_date(date[:10], "date")

    args = ["edit", "--journal", journal_path]
    for field, value in (
        ("--set-title", title),
        ("--set-date", date),
        ("--set-location", location),
        ("--set-weather", weather),
        ("--set-topic", topic),
        ("--set-mood", mood),
        ("--set-people", people),
        ("--set-project", project),
        ("--set-abstract", abstract),
        ("--set-tags", tags),
        ("--set-links", links),
    ):
        if value is not None:
            # An empty value clears optional metadata; title and date are the
            # entry's identity and can never be blanked.
            if field in {"--set-title", "--set-date"}:
                require_non_empty_str(value, field)
            args.extend(text_flag(field, value))
    if content_append is not None:
        require_non_empty_str(content_append, "content_append")
        args.extend(text_flag("--append-content", content_append))
    if content_replace is not None:
        require_non_empty_str(content_replace, "content_replace")
        args.extend(text_flag("--replace-content", content_replace))
    for path in require_str_list(add_attachments, "add_attachments"):
        args.extend(["--add-attachment", path])
    for path in require_str_list(remove_attachments, "remove_attachments"):
        args.extend(["--remove-attachment", path])
    for path in require_str_list(add_related_entries, "add_related_entries"):
        args.extend(["--add-related-entry", path])
    for path in require_str_list(remove_related_entries, "remove_related_entries"):
        args.extend(["--remove-related-entry", path])
    return args


def journal_delete_args(
    rel_path: str,
    *,
    dry_run: bool = False,
    apply: bool = False,
    expected_sha256: str | None = None,
) -> list[str]:
    """Build ``journal delete --path <rel_path> (--dry-run | --apply --expected-sha256 …) --json``."""
    cleaned = require_non_empty_str(rel_path, "rel_path")
    if dry_run == apply:
        raise ValueError("journal delete requires exactly one of dry_run or apply")
    args = ["journal", "delete", "--path", cleaned]
    if dry_run:
        args.append("--dry-run")
    else:
        sha = require_non_empty_str(expected_sha256 or "", "expected_sha256")
        args.extend(["--apply", "--expected-sha256", sha])
    args.append("--json")
    return args


def journal_restore_args(
    rel_path: str,
    *,
    dry_run: bool = False,
    apply: bool = False,
) -> list[str]:
    """Build ``journal restore --path <rel_path> (--dry-run | --apply) --json``."""
    cleaned = require_non_empty_str(rel_path, "rel_path")
    if dry_run == apply:
        raise ValueError("journal restore requires exactly one of dry_run or apply")
    args = ["journal", "restore", "--path", cleaned]
    args.append("--dry-run" if dry_run else "--apply")
    args.append("--json")
    return args


__all__ = [
    "build_fragment_payload",
    "fragment_add_base_args",
    "journal_delete_args",
    "journal_edit_args",
    "journal_restore_args",
    "journal_write_base_args",
]
