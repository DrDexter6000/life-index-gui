"""Shared validation helpers for CLI v2.0.0 command builders.

Pure functions raising ``ValueError`` on contract violations — builders
fail fast at construction time so invalid argv/payloads never reach the
CLI subprocess.
"""

from __future__ import annotations

import datetime
import re
from collections.abc import Sequence

_ISO_DATE_PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}$")

#: Explicit timezone designator at the end of a timestamp: ``Z``/``z`` or a
#: numeric offset like ``+08:00`` / ``-0530`` / ``+08``.
_TZ_OFFSET_PATTERN = re.compile(
    r"(?:Z|z|[+-]\d{2}:\d{2}|[+-]\d{4}|[+-]\d{2})$"
)


def require_non_empty_str(value: object, field: str) -> str:
    """Return *value* when it is a string with non-whitespace content."""
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{field} must be a non-empty string")
    return value


def require_iso_date(value: object, field: str) -> str:
    """Validate a strict ``YYYY-MM-DD`` calendar date and return it."""
    text = require_non_empty_str(value, field)
    if not _ISO_DATE_PATTERN.fullmatch(text):
        raise ValueError(f"{field} must be a YYYY-MM-DD date, got {value!r}")
    year, month, day = (int(part) for part in text.split("-"))
    _raise_if_not_calendar_day(year, month, day, field)
    return text


def require_iso_datetime_with_tz(value: object, field: str) -> str:
    """Validate a timestamp carrying an explicit timezone designator.

    Accepts ``2026-12-21T10:30:00+08:00``, ``...+0800``, ``...+08`` and
    ``...Z``; rejects naive timestamps — fragments must never be stored with
    an implicit local-timezone assumption.
    """
    text = require_non_empty_str(value, field)
    if not _TZ_OFFSET_PATTERN.search(text):
        raise ValueError(
            f"{field} must carry an explicit timezone offset "
            f"(e.g. +08:00 or Z), got {value!r}"
        )
    return text


def require_str_list(
    value: object,
    field: str,
    *,
    allow_empty_items: bool = False,
) -> list[str]:
    """Coerce a sequence of strings to a list, validating each item."""
    if value is None:
        return []
    if isinstance(value, str):
        raise ValueError(f"{field} must be a list of strings, got a bare string")
    if not isinstance(value, Sequence) or isinstance(value, (bytes, bytearray)):
        raise ValueError(f"{field} must be a list of strings")
    items = list(value)
    out: list[str] = []
    for item in items:
        if not isinstance(item, str):
            raise ValueError(f"{field} items must be strings, got {type(item).__name__}")
        if not allow_empty_items and not item.strip():
            raise ValueError(f"{field} items must be non-empty")
        out.append(item)
    return out


def require_int_in_range(
    value: object,
    field: str,
    *,
    minimum: int,
    maximum: int | None = None,
) -> int:
    """Validate a strict integer (bools rejected) inside an inclusive range."""
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"{field} must be an integer")
    if value < minimum or (maximum is not None and value > maximum):
        bound = f">= {minimum}" if maximum is None else f"in [{minimum}, {maximum}]"
        raise ValueError(f"{field} must be {bound}, got {value}")
    return value


def append_flag(args: list[str], flag: str, value: object) -> None:
    """Append ``flag str(value)`` when *value* is not None (in place)."""
    if value is not None:
        args.extend([flag, str(value)])


def text_flag(flag: str, value: str) -> list[str]:
    """``flag value`` argv for free text.

    argparse reads a separate value starting with ``-`` (a Markdown rule, a
    ``-5`` title) as another option, so such text is joined with ``=``.
    """
    return [f"{flag}={value}"] if value.startswith("-") else [flag, value]


def _raise_if_not_calendar_day(year: int, month: int, day: int, field: str) -> None:
    try:
        datetime.date(year, month, day)
    except ValueError as exc:
        raise ValueError(f"{field} must be a real calendar date, got {exc}") from exc


__all__ = [
    "append_flag",
    "text_flag",
    "require_int_in_range",
    "require_iso_date",
    "require_iso_datetime_with_tz",
    "require_non_empty_str",
    "require_str_list",
]
