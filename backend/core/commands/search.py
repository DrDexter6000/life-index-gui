"""CLI v2.0.0 search & index-tree navigation command builders (pure).

Search uses ``--compact`` so the CLI returns compact, entry-pointer-first
payloads; the host agent (not the GUI) does multi-hop reasoning over them.
Index-tree builders follow the ``selection_contract``: the CLI executes only
— value selection happens in the host agent / user.
"""

from __future__ import annotations

from collections.abc import Sequence

from backend.core.commands._validation import (
    require_int_in_range,
    require_non_empty_str,
    require_str_list,
    text_flag,
)

#: Valid search levels (1 = titles only … 3 = full-text + metadata).
SEARCH_LEVELS = (1, 2, 3)

#: Constitutional search kinds (digests never enter search / FTS5).
SEARCH_ENTRY_KINDS = frozenset({"journal", "fragment"})


def search_compact_args(
    *,
    query: str = "",
    topics: Sequence[str] | None = None,
    moods: Sequence[str] | None = None,
    people: Sequence[str] | None = None,
    tags: Sequence[str] | None = None,
    entry_kinds: Sequence[str] | None = None,
    has_attachments: bool = False,
    date_from: str | None = None,
    date_to: str | None = None,
    level: int = 3,
    limit: int = 20,
    offset: int = 0,
) -> list[str]:
    """Build ``search --compact --json`` argv with optional facet filters.

    An empty/whitespace ``query`` omits ``--query`` entirely: the CLI then
    runs as a pure facet browse (filtered listing) rather than keyword
    search.  ``offset`` is pagination into the result list and is emitted
    only when non-zero.
    """
    require_int_in_range(level, "level", minimum=1, maximum=3)
    require_int_in_range(limit, "limit", minimum=1)
    require_int_in_range(offset, "offset", minimum=0)
    args = ["search", "--compact", "--json", "--level", str(level), "--limit", str(limit)]
    if offset > 0:
        args.extend(["--offset", str(offset)])
    cleaned_query = query.strip() if isinstance(query, str) else ""
    if cleaned_query:
        args.extend(text_flag("--query", cleaned_query))
    for topic in require_str_list(topics, "topics"):
        args.extend(text_flag("--topic", topic))
    moods_list = require_str_list(moods, "moods")
    if moods_list:
        args.extend(text_flag("--mood", ",".join(moods_list)))
    people_list = require_str_list(people, "people")
    if people_list:
        args.extend(text_flag("--people", ",".join(people_list)))
    tags_list = require_str_list(tags, "tags")
    if tags_list:
        args.extend(text_flag("--tags", ",".join(tags_list)))
    kinds_list = require_str_list(entry_kinds, "entry_kinds")
    for kind in kinds_list:
        normalized_kind = kind.lower()
        if normalized_kind not in SEARCH_ENTRY_KINDS:
            raise ValueError(
                f"entry_kinds accepts only journal or fragment, got {kind!r}"
            )
        args.extend(["--entry-kind", normalized_kind])
    if not isinstance(has_attachments, bool):
        raise ValueError("has_attachments must be a boolean")
    if has_attachments:
        args.append("--has-attachments")
    if date_from is not None:
        args.extend(["--date-from", require_non_empty_str(date_from, "date_from")])
    if date_to is not None:
        args.extend(["--date-to", require_non_empty_str(date_to, "date_to")])
    return args


def index_tree_discover_args(
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    facets: Sequence[str] | None = None,
) -> list[str]:
    """Build ``index-tree discover`` argv for canonical facet menus.

    ``discover`` internally ensures freshness — the GUI must never issue a
    second ``index-tree ensure`` call alongside it.
    """
    args = ["index-tree", "discover"]
    _append_date_range(args, date_from, date_to)
    for facet in require_str_list(facets, "facets"):
        args.extend(["--facet", facet])
    args.append("--json")
    return args


def index_tree_navigate_args(
    *,
    date_from: str | None = None,
    date_to: str | None = None,
    filters: Sequence[tuple[str, Sequence[str]]] | None = None,
) -> list[str]:
    """Build ``index-tree navigate`` argv with ``facet=value1||value2`` filters."""
    args = ["index-tree", "navigate"]
    _append_date_range(args, date_from, date_to)
    if filters is not None:
        if isinstance(filters, dict) or not isinstance(filters, Sequence):
            raise ValueError("filters must be a list of (facet, values) tuples")
        for facet, values in filters:
            facet_values = require_str_list(values, f"filters[{facet!r}] values")
            if not facet_values:
                raise ValueError(f"filters[{facet!r}] must carry at least one value")
            require_non_empty_str(facet, "filter facet")
            args.extend(["--filter", f"{facet}={'||'.join(facet_values)}"])
    args.append("--json")
    return args


def _append_date_range(
    args: list[str],
    date_from: str | None,
    date_to: str | None,
) -> None:
    if date_from is not None:
        args.extend(["--from", require_non_empty_str(date_from, "date_from")])
    if date_to is not None:
        args.extend(["--to", require_non_empty_str(date_to, "date_to")])


__all__ = [
    "SEARCH_ENTRY_KINDS",
    "SEARCH_LEVELS",
    "index_tree_discover_args",
    "index_tree_navigate_args",
    "search_compact_args",
]
