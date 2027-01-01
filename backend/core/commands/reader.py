"""CLI v2.0.0 reader (read-path) command builders (pure, no subprocess)."""

from __future__ import annotations

import re

from backend.core.commands._validation import (
    append_flag,
    require_int_in_range,
    require_iso_date,
    require_non_empty_str,
    require_str_list,
)

#: Hard cap on entries per ``journal batch-get`` — mirrors the CLI contract
#: so oversized GUI requests fail here with a clear message instead of a
#: CLI round-trip.
BATCH_GET_MAX_ITEMS = 50


def journal_list_recent_args(limit: int = 20, offset: int = 0) -> list[str]:
    """``journal list --recent`` argv for the recent-entries reader.

    ``--recent`` is mandatory on ``life-index journal list`` — omitting it
    is an argparse error on the real CLI.
    """
    require_int_in_range(limit, "limit", minimum=1)
    require_int_in_range(offset, "offset", minimum=0)
    args = ["journal", "list", "--recent"]
    append_flag(args, "--limit", limit)
    append_flag(args, "--offset", offset)
    args.append("--json")
    return args


def journal_list_deleted_args(limit: int = 20, offset: int = 0) -> list[str]:
    """``journal list --deleted`` argv for recoverable deleted entries."""
    require_int_in_range(limit, "limit", minimum=1)
    require_int_in_range(offset, "offset", minimum=0)
    args = ["journal", "list", "--deleted"]
    append_flag(args, "--limit", limit)
    append_flag(args, "--offset", offset)
    args.append("--json")
    return args


def journal_help_args() -> list[str]:
    """``journal --help`` argv for contract-sanctioned subcommand capability probing."""
    return ["journal", "--help"]


def help_supports_subcommand(help_text: str, subcommand: str) -> bool:
    """Return True iff argparse ``--help`` output advertises *subcommand* in a choice set."""
    if not help_text or not subcommand:
        return False
    for choices in re.findall(r"\{([^}]+)\}", help_text):
        tokens = [tok.strip() for tok in choices.split(",")]
        if subcommand in tokens:
            return True
    return False


def journal_get_args(
    *,
    rel_path: str | None = None,
    entry_id: str | None = None,
) -> list[str]:
    """``journal get`` argv — exactly one locator: ``--path`` or ``--id``."""
    provided = [value for value in (rel_path, entry_id) if value is not None]
    if len(provided) != 1:
        raise ValueError(
            "journal get requires exactly one of rel_path or entry_id"
        )
    args = ["journal", "get", "--json"]
    if rel_path is not None:
        args.extend(["--path", require_non_empty_str(rel_path, "rel_path")])
    else:
        args.extend(["--id", require_non_empty_str(entry_id, "entry_id")])
    return args


def journal_batch_get_args(
    *,
    rel_paths: list[str] | None = None,
    entry_ids: list[str] | None = None,
) -> list[str]:
    """``journal batch-get`` argv for 1..50 mixed path/id locators."""
    paths = require_str_list(rel_paths, "rel_paths")
    ids = require_str_list(entry_ids, "entry_ids")
    total = len(paths) + len(ids)
    if total < 1:
        raise ValueError("journal batch-get requires at least one locator")
    if total > BATCH_GET_MAX_ITEMS:
        raise ValueError(
            f"journal batch-get is capped at {BATCH_GET_MAX_ITEMS} items, "
            f"got {total}"
        )
    args = ["journal", "batch-get", "--json"]
    for path in paths:
        args.extend(["--path", path])
    for entry_id in ids:
        args.extend(["--id", entry_id])
    return args


def digest_list_args(
    *,
    limit: int = 20,
    offset: int = 0,
    date_from: str | None = None,
    date_to: str | None = None,
) -> list[str]:
    """``digest list`` argv — strictly read-only paginated digest listing."""
    require_int_in_range(limit, "limit", minimum=1)
    require_int_in_range(offset, "offset", minimum=0)
    args = ["digest", "list"]
    append_flag(args, "--limit", limit)
    append_flag(args, "--offset", offset)
    if date_from is not None:
        args.extend(["--date-from", require_iso_date(date_from, "date_from")])
    if date_to is not None:
        args.extend(["--date-to", require_iso_date(date_to, "date_to")])
    args.append("--json")
    return args


def digest_show_args(
    *,
    date: str | None = None,
    digest_id: str | None = None,
    revision: int | None = None,
) -> list[str]:
    """``digest show`` argv — exactly one of ``--date`` / ``--id``."""
    provided = [value for value in (date, digest_id) if value is not None]
    if len(provided) != 1:
        raise ValueError("digest show requires exactly one of date or digest_id")
    args = ["digest", "show", "--json"]
    if date is not None:
        args.extend(["--date", require_iso_date(date, "date")])
    else:
        args.extend(["--id", require_non_empty_str(digest_id, "digest_id")])
    if revision is not None:
        require_int_in_range(revision, "revision", minimum=1)
        append_flag(args, "--revision", revision)
    return args


def digest_link_args(
    *,
    date: str,
    add: list[str] | None = None,
    remove: list[str] | None = None,
    expected_revision: int | None = None,
    expected_file_sha256: str | None = None,
) -> list[str]:
    """``digest link`` argv with optimistic-concurrency preconditions.

    ``--expected-revision`` / ``--expected-file-sha256`` let the CLI detect
    a lost update (E0903) instead of silently overwriting a concurrent
    digest edit; on E0903 the caller must re-fetch via ``digest show``.
    """
    args = ["digest", "link", "--date", require_iso_date(date, "date")]
    for rel_path in require_str_list(add, "add"):
        args.extend(["--add", rel_path])
    for rel_path in require_str_list(remove, "remove"):
        args.extend(["--remove", rel_path])
    if expected_revision is not None:
        require_int_in_range(expected_revision, "expected_revision", minimum=1)
        append_flag(args, "--expected-revision", expected_revision)
    if expected_file_sha256 is not None:
        args.extend(
            [
                "--expected-file-sha256",
                require_non_empty_str(expected_file_sha256, "expected_file_sha256"),
            ]
        )
    args.append("--json")
    return args


__all__ = [
    "BATCH_GET_MAX_ITEMS",
    "digest_link_args",
    "digest_list_args",
    "digest_show_args",
    "help_supports_subcommand",
    "journal_batch_get_args",
    "journal_get_args",
    "journal_help_args",
    "journal_list_deleted_args",
    "journal_list_recent_args",
]
