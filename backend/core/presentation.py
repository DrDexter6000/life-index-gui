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
_WINDOWS_DRIVE_PREFIX_RE = re.compile(r"^[A-Za-z]:")
_INVALID_REL_PATH_CHARS_RE = re.compile(r"[\x00-\x1f\x7f*?<>|\"]")
_YEAR_MONTH_PATH_RE = re.compile(r"^\d{4}/\d{2}/")
#: Host-absolute path into the archive, alone or inside a longer CLI message
#: (the host prefix may contain spaces, but never crosses URLs or another path).
_HOST_ARCHIVE_PATH_RE = re.compile(
    r"(?:(?<![A-Za-z])[A-Za-z]:[\\/]|(?<![\w.:/\\])/)"
    r"(?:(?:(?!\s+[\\/]|\s+[A-Za-z]:[\\/])[^\r\n\"'<>|:])*?[\\/])?"
    r"((?:Journals|attachments)[\\/](?:(?!\s+https?://|\s+[\\/]|\s+[A-Za-z]:[\\/])[^\r\n\"'<>|])+)",
    re.IGNORECASE,
)
#: One run of path characters: anything but whitespace, a separator, quotes,
#: brackets or a colon, so a URL (``https://``), the next drive path (``D:\``)
#: and ``path: message`` all end the path being matched.
_PATH_ATOM = r"[^\s\\/:\"'<>|]+"
#: Tail after ``_PATH_NAME_START`` may be empty so single-character spaced
#: segments (``C:\Users\A B\Life-Index\.index``) are consumed cleanly.
_PATH_ATOM_TAIL = r"[^\s\\/:\"'<>|]*"
#: The first character of a segment continued after a space is a name
#: character, never a bracket: ``(read/write)`` after a path is prose.
_PATH_NAME_START = r"[^\s\\/:\"'<>|()\[\]{}]"
#: A separator, doubled when the text is a Python ``repr`` of a Windows path.
_PATH_SEPARATOR = r"[\\/]+"
#: Whitespace inside one segment (``John Doe``, ``A B``), taken only while a separator
#: still follows it: prose after a path (``...John Doe then it failed``) is left alone.
_PATH_SEGMENT_GAP = rf"\s+(?=(?:{_PATH_NAME_START}{_PATH_ATOM_TAIL}\s+)*{_PATH_NAME_START}{_PATH_ATOM_TAIL}[\\/])"
#: A path segment: atoms joined by such whitespace.
_PATH_SEGMENT = rf"{_PATH_ATOM}(?:{_PATH_SEGMENT_GAP}{_PATH_NAME_START}{_PATH_ATOM_TAIL})*"
#: Single-line whole-string host-absolute path (never matches multiline prose,
#: ``Q: ...`` / ``A: ...`` prefixes, or single-segment ``/home 体验复盘`` titles).
_WHOLE_HOST_PATH_RE = re.compile(
    r"^(?:[A-Za-z]:[\\/][^\r\n]*"
    r"|(?:\\\\|//)[^\s\\/]+[/\\][^\r\n]*"
    r"|/[^\s/\r\n]+(?:/[^\s/\r\n]*)*"
    r"|/[^\r\n/]+/[^\r\n]+)$",
    re.IGNORECASE,
)
#: Inline host paths embedded in messages or error details: a Windows drive
#: path, a UNC path, or a POSIX absolute path of two or more segments. Nothing
#: lists root names — any such path is a host detail. A URL keeps its ``//``
#: and its path (both sit right after ``:`` or a host), and ``read/write`` is
#: not a path (its ``/`` follows a word character).
_INLINE_HOST_PATH_RE = re.compile(
    rf"(?<![A-Za-z0-9])[A-Za-z]:{_PATH_SEPARATOR}{_PATH_SEGMENT}(?:{_PATH_SEPARATOR}{_PATH_SEGMENT})*"
    rf"|(?<![\w:])(?://|\\\\)(?:{_PATH_SEPARATOR})?{_PATH_SEGMENT}(?:{_PATH_SEPARATOR}{_PATH_SEGMENT})*"
    rf"|(?<![\w.:/\-])/{_PATH_SEGMENT}/{_PATH_SEGMENT}(?:/{_PATH_SEGMENT})*",
    re.IGNORECASE,
)
_REDACTED_HOST_PATH = "<redacted-path>"


def non_empty_str(value: object) -> str:
    return value.strip() if isinstance(value, str) and value.strip() else ""


def is_host_absolute_path(raw: str) -> bool:
    """True for POSIX absolute paths, UNC paths, and Windows drive / drive-relative paths."""
    normalized = raw.strip().replace("\\", "/")
    return normalized.startswith("/") or bool(_WINDOWS_DRIVE_PREFIX_RE.match(normalized))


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


def _scrub_host_path_str(value: str) -> str:
    def _replace_archive_match(match: re.Match[str]) -> str:
        rel = match.group(1).replace("\\", "/")
        if rel.lower().startswith("journals/"):
            return f"Journals/{rel[len('journals/'):]}"
        if rel.lower().startswith("attachments/"):
            return f"attachments/{rel[len('attachments/'):]}"
        return rel

    scrubbed = _HOST_ARCHIVE_PATH_RE.sub(_replace_archive_match, value)
    # Single-line whole-string host paths are redacted regardless of root name,
    # while multiline prose, ``Q: ...`` / ``A: ...`` titles, and ``/home ...``
    # headings are never treated as whole filesystem paths.
    stripped = scrubbed.strip()
    if "\n" not in stripped and "\r" not in stripped and _WHOLE_HOST_PATH_RE.match(stripped):
        return _REDACTED_HOST_PATH
    return _INLINE_HOST_PATH_RE.sub(_REDACTED_HOST_PATH, scrubbed)


def scrub_host_paths(value: Any, *, drop_path_keys: bool = False) -> Any:
    """Recursively reduce archive host paths to relative ones and redact other host paths.

    When *drop_path_keys* is True, any ``"path"`` key inside nested mappings is removed
    (used for reader/lifecycle/error surfaces where ``rel_path`` is the sole public locator).
    """
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        for key, item in value.items():
            if drop_path_keys and key == "path":
                continue
            result[key] = scrub_host_paths(item, drop_path_keys=drop_path_keys)
        return result
    if isinstance(value, list):
        return [scrub_host_paths(item, drop_path_keys=drop_path_keys) for item in value]
    if isinstance(value, str):
        return _scrub_host_path_str(value)
    return value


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
