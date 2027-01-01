"""CLI v2.0.0 brief & aggregate command builders (pure functions)."""

from __future__ import annotations

from backend.core.commands._validation import (
    append_flag,
    require_iso_date,
)

#: Valid ``brief --view`` values.
BRIEF_VIEWS = ("session", "day")


def brief_args(
    *,
    view: str = "day",
    date: str | None = None,
) -> list[str]:
    """Build ``brief --view <view> --json`` argv with optional ``--date``."""
    if view not in BRIEF_VIEWS:
        raise ValueError(f"view must be one of {BRIEF_VIEWS}, got {view!r}")
    args = ["brief", "--view", view]
    if date is not None:
        args.extend(["--date", require_iso_date(date, "date")])
    args.append("--json")
    return args


def aggregate_daily_counts_args(
    *,
    since: str,
    until: str,
) -> list[str]:
    """Build ``aggregate --range since..until --unit day`` argv.

    Fixed to the journal-count-per-day metric the GUI dashboard charts
    consume; other predicates/units remain host-agent surface, not GUI.
    """
    since_date = require_iso_date(since, "since")
    until_date = require_iso_date(until, "until")
    if since_date > until_date:
        raise ValueError(f"since ({since_date}) must not be after until ({until_date})")
    args = ["aggregate", "--range", f"{since_date}..{until_date}", "--unit", "day"]
    append_flag(args, "--predicate", "journal_count")
    args.append("--json")
    return args


__all__ = [
    "BRIEF_VIEWS",
    "aggregate_daily_counts_args",
    "brief_args",
]
