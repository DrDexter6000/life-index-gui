"""Single-source-of-truth entry presentation normalization for reader & search.

Pure string projection over CLI-returned entry payloads (zero L1 filesystem access):
- Title chain: frontmatter ``title`` (ignoring raw filenames) -> leading Markdown
  ``# H1`` -> ``display_label`` -> clean first body line.
- Clean body lines: strip leading Markdown heading/decoration syntax without
  mutating stored content.
"""

from __future__ import annotations

import re
from typing import Any

# Host-path rules live in ``host_paths``; re-exported here for existing callers.
from backend.core.host_paths import (
    is_host_absolute_path,
    redact_entry_payload,
    scrub_host_paths,
)

_MD_HEADING_RE = re.compile(r"^\s{0,3}#{1,6}\s+")
_MD_H1_LINE_RE = re.compile(r"^\s*#\s+(.+?)\s*$")
#: Emphasis, code marks and leading quote marks; ``C#``, ``a_b`` and ``a > b`` stay.
_MD_DECORATION_RE = re.compile(r"[*`]+|^(?:>\s*)+|(?<!\w)_+|_+(?!\w)")
_WHITESPACE_RE = re.compile(r"\s+")
_ISO_DATE_IN_PATH_RE = re.compile(r"(\d{4}-\d{2}-\d{2})")
_RAW_JOURNAL_FILENAME_RE = re.compile(
    r"^(?:Journals/\d{4}/\d{2}/)?life-index_\d{4}-\d{2}-\d{2}_\d+(?:\.md)?$",
    re.I,
)
_INVALID_REL_PATH_CHARS_RE = re.compile(r"[\x00-\x1f\x7f*?<>|\"]")
_YEAR_MONTH_PATH_RE = re.compile(r"^\d{4}/\d{2}/")


def non_empty_str(value: object) -> str:
    return value.strip() if isinstance(value, str) and value.strip() else ""


def normalize_journal_rel_path(raw: str) -> str:
    """Validate and canonicalize a GUI journal route id or rel_path into ``Journals/...md``.

    Rejects empty strings, control/glob/shell metacharacters, colons (drive-relative
    ``C:foo`` and NTFS streams), leading slashes, and ``.``/``..`` traversal segments.
    """
    if not isinstance(raw, str):
        raise ValueError("journal_id must be a relative archive path")
    cleaned = raw.strip().replace("\\", "/")
    if not cleaned or _INVALID_REL_PATH_CHARS_RE.search(cleaned):
        raise ValueError("journal_id contains invalid path characters")
    if is_host_absolute_path(cleaned) or ":" in cleaned:
        raise ValueError("journal_id must be a relative archive path")
    parts = [part for part in cleaned.split("/") if part]
    if not parts or any(part in {".", ".."} for part in parts):
        raise ValueError("journal_id must not contain path traversal segments")
    if parts[0].lower() == "journals":
        parts = ["Journals", *parts[1:]]
        if len(parts) < 2:
            raise ValueError("journal_id must identify a journal entry")
    else:
        parts = ["Journals", *parts]
    joined = "/".join(parts)
    if joined.lower().endswith(".md"):
        joined = f"{joined[:-3]}.md"
    else:
        joined = f"{joined}.md"
    return joined


def canonical_archive_key(raw: str) -> str:
    """Return a case-insensitive canonical key for comparing archive journal rel_paths."""
    cleaned = non_empty_str(raw).replace("\\", "/")
    if not cleaned:
        return ""
    cleaned = re.sub(r"/+", "/", cleaned)
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    cleaned = cleaned.lstrip("/")
    lower = cleaned.lower()
    if lower.startswith("journals/"):
        key = lower
    elif _YEAR_MONTH_PATH_RE.match(lower):
        key = f"journals/{lower}"
    else:
        key = lower
    if not key.startswith("attachments/") and not key.endswith(".md"):
        key = f"{key}.md"
    return key


def is_raw_journal_filename(value: str) -> bool:
    return bool(value and _RAW_JOURNAL_FILENAME_RE.match(value.strip()))


def extract_date_from_path(path: str) -> str:
    match = _ISO_DATE_IN_PATH_RE.search(path or "")
    return match.group(1) if match else ""


def extract_heading_title(content: object) -> str:
    """Return the leading Markdown ``# Heading`` if it is the first non-empty line."""
    if not isinstance(content, str):
        return ""
    for raw_line in content.splitlines():
        stripped = raw_line.strip()
        if not stripped:
            continue
        match = _MD_H1_LINE_RE.match(stripped)
        if match:
            return match.group(1).strip()
        break
    return ""


def clean_body_lines(content: str, title: str = "") -> list[str]:
    """Extract clean plain-text body lines, skipping any leading title repetition."""
    lines: list[str] = []
    normalized_title = title.strip()
    in_fence = False
    for raw_line in content.splitlines():
        stripped = raw_line.strip()
        if stripped.startswith("```"):
            in_fence = not in_fence
            continue
        if in_fence or stripped.startswith("!["):
            continue
        line = _MD_HEADING_RE.sub("", raw_line).strip()
        line = _MD_DECORATION_RE.sub("", line).strip()
        line = _WHITESPACE_RE.sub(" ", line)
        if not line:
            continue
        if not lines and normalized_title and line == normalized_title:
            continue
        lines.append(line)
    return lines


def best_entry_title(entry: dict[str, Any]) -> str:
    """Resolve the best human-readable title for a CLI journal/fragment entry."""
    metadata = entry.get("metadata") if isinstance(entry.get("metadata"), dict) else {}
    for candidate in (
        non_empty_str(entry.get("title")),
        non_empty_str(metadata.get("title")),
        extract_heading_title(entry.get("content")),
        non_empty_str(entry.get("display_label")),
    ):
        if candidate and not is_raw_journal_filename(candidate):
            return candidate
    return non_empty_str(entry.get("title")) or non_empty_str(metadata.get("title"))
