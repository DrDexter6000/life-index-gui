"""Single source of truth for host-absolute filesystem paths.

One path grammar, four uses:

- :func:`is_host_absolute_path` — is this one locator host-absolute?
- :func:`find_local_host_paths` — which local locators does free text name?
  (screens remote-channel writes before the CLI auto-archives local files)
- :func:`scrub_host_paths` — reduce archive paths to relative ones and redact
  every other host path, for payloads whose strings are system-generated
  (CLI errors, diagnostics, handshake, capture status).
- :func:`redact_entry_payload` — the same redaction for diary / digest / item
  payloads, applied by field meaning: only locator and system-diagnostic
  fields are rewritten, so user-authored text is never matched against a path.

Pure string projection (zero L1 filesystem access).
"""

from __future__ import annotations

import re
from typing import Any
from urllib.parse import unquote, urlsplit

# ── path grammar ──────────────────────────────────────────────────────────

#: Roots: a Windows drive (``C:``) and a UNC share (``//`` or ``\\``).
_DRIVE = r"[A-Za-z]:"
_UNC_ROOT = r"(?://|\\\\)"
#: One separator in either style, and a run of them (a Python ``repr`` of a
#: Windows path doubles its backslashes).
_SLASH = r"[\\/]"
_SEPARATOR = r"[\\/]+"
_DRIVE_ROOT = rf"{_DRIVE}{_SLASH}"
#: What may not precede a root: ``https://`` is not drive ``s:/``, a URL keeps
#: its ``//`` and its path, ``2026/09/06`` and ``read/write`` are not paths.
_BEFORE_DRIVE = r"(?<![A-Za-z0-9])"
_BEFORE_UNC = r"(?<![\w:])"
_BEFORE_POSIX = r"(?<![\w.:/\-])"

# ── detection: locators named in free text ────────────────────────────────

#: A detected locator runs up to whitespace, a quote or a redirect/pipe mark.
_LOCATOR_TAIL = r"[^\s\"'<>|]*"
#: POSIX roots that count as a host locator even with nothing below them.
_SYSTEM_ROOTS = r"(?:etc|home|Users|tmp|var|mnt|opt|root|srv|data|Volumes|private)"
#: Windows drive paths, UNC shares, then multi-segment POSIX paths and roots.
_LOCATOR_RES = (
    re.compile(rf"{_BEFORE_DRIVE}{_DRIVE_ROOT}{_LOCATOR_TAIL}"),
    re.compile(rf"{_BEFORE_UNC}{_UNC_ROOT}[\w.-]+{_SLASH}{_LOCATOR_TAIL}"),
    re.compile(
        rf"{_BEFORE_POSIX}(?:/[A-Za-z0-9._-]+/{_LOCATOR_TAIL}|/{_SYSTEM_ROOTS}\b)"
    ),
)
_TRAILING_PUNCTUATION = ".,;:!?)}]»"

# ── redaction ─────────────────────────────────────────────────────────────

_DRIVE_PREFIX_RE = re.compile(rf"^{_DRIVE}(?!\s)")
_FILE_URI_RE = re.compile(r"\bfile:[^\s\"'<>|]+", re.IGNORECASE)
_ARCHIVE_SUBPATH_RE = re.compile(r"(?:^|/)(Journals|attachments)/(.+)$", re.IGNORECASE)
#: Host-absolute path into the archive, alone or inside a longer CLI message
#: (the host prefix may contain spaces, but never crosses URLs or another path).
_HOST_ARCHIVE_PATH_RE = re.compile(
    rf"(?:(?<![A-Za-z]){_DRIVE_ROOT}|(?<![\w.:/\\])/)"
    rf"(?:(?:(?!\s+{_SLASH}|\s+{_DRIVE_ROOT})[^\r\n\"'<>|:])*?{_SLASH})?"
    rf"((?:Journals|attachments){_SLASH}"
    rf"(?:(?!\s+https?://|\s+{_SLASH}|\s+{_DRIVE_ROOT})[^\r\n\"'<>|])+)",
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
#: Whitespace inside one segment (``John Doe``, ``A B``), taken only while a separator
#: still follows it: prose after a path (``...John Doe then it failed``) is left alone.
_PATH_SEGMENT_GAP = rf"\s+(?=(?:{_PATH_NAME_START}{_PATH_ATOM_TAIL}\s+)*{_PATH_NAME_START}{_PATH_ATOM_TAIL}{_SLASH})"
#: A path segment: atoms joined by such whitespace.
_PATH_SEGMENT = rf"{_PATH_ATOM}(?:{_PATH_SEGMENT_GAP}{_PATH_NAME_START}{_PATH_ATOM_TAIL})*"
#: Single-line whole-string host-absolute path (never matches multiline prose,
#: ``Q: ...`` / ``A: ...`` prefixes, or single-segment ``/home 体验复盘`` titles).
_WHOLE_HOST_PATH_RE = re.compile(
    rf"^(?:{_DRIVE_ROOT}[^\r\n]*"
    rf"|{_UNC_ROOT}[^\s\\/]+{_SLASH}[^\r\n]*"
    r"|/[^\s/\r\n]+(?:/[^\s/\r\n]*)*"
    r"|/[^\r\n/]+/[^\r\n]+)$",
    re.IGNORECASE,
)
#: Inline host paths embedded in messages or error details: a Windows drive
#: path, a UNC path, or a POSIX absolute path of two or more segments. Nothing
#: lists root names — any such path is a host detail.
_INLINE_HOST_PATH_RE = re.compile(
    rf"{_BEFORE_DRIVE}{_DRIVE}{_SEPARATOR}{_PATH_SEGMENT}(?:{_SEPARATOR}{_PATH_SEGMENT})*"
    rf"|{_BEFORE_UNC}{_UNC_ROOT}(?:{_SEPARATOR})?{_PATH_SEGMENT}(?:{_SEPARATOR}{_PATH_SEGMENT})*"
    rf"|{_BEFORE_POSIX}/{_PATH_SEGMENT}/{_PATH_SEGMENT}(?:/{_PATH_SEGMENT})*",
    re.IGNORECASE,
)
_REDACTED_HOST_PATH = "<redacted-path>"

# ── field meaning inside entry payloads ───────────────────────────────────

#: System-generated records and diagnostics: every string below them is scrubbed.
_SYSTEM_FIELDS = frozenset(
    {
        "detail",
        "details",
        "diagnostic_note",
        "error",
        "errors",
        "message",
        "moves",
        "problems",
        "side_effects",
        "warnings",
    }
)
#: Diagnostic subtrees that carry relative ``path`` entries (e.g. ``scan.skipped[].path``,
#: ``stale_reasons[].path``) which must be reduced/redacted in place rather than dropped.
_PRESERVE_RELATIVE_PATH_SYSTEM_FIELDS = frozenset({"scan", "stale_reasons"})
#: Fields that name files. Their strings are locators; records nested in them
#: keep their own field rules (an attachment ``description`` is the user's text).
_LOCATOR_FIELDS = frozenset(
    {
        "added",
        "attachments",
        "attachments_processed",
        "backlinked_by",
        "deleted_related_entries",
        "inputs",
        "kept",
        "missing_attachments",
        "origin",
        "referenced_by",
        "related_entries",
        "removed",
        "source_fragments",
        "sources",
        "used_by",
    }
)
#: Locator lists where a ``path`` key may be the only frontend-consumable
#: archive-relative locator on CLI payloads (legacy attachments, digest inputs/replies):
#: reduce archive host paths to ``Journals/...`` / ``attachments/...`` and drop
#: only non-archive host paths.
_ARCHIVE_PATH_CONTAINER_FIELDS = frozenset({"attachments", "attachments_processed", "inputs", "replies"})
#: Also locators: ``rel_path``, ``raw_path``, ``unreadable_paths``, ``trash_file``,
#: ``restore_command`` and the like.
_LOCATOR_SUFFIXES = (
    "_path",
    "_paths",
    "_file",
    "_files",
    "_command",
    "_url",
    "_uri",
)


def is_host_absolute_path(raw: str) -> bool:
    """True for POSIX absolute paths, UNC paths, ``file:`` URIs, and Windows drive / drive-relative paths."""
    normalized = raw.strip().replace("\\", "/")
    return (
        normalized.startswith("/")
        or bool(_DRIVE_PREFIX_RE.match(normalized))
        or normalized.lower().startswith("file:")
    )


def _is_windows_drive_relative(raw: str) -> bool:
    stripped = raw.strip()
    return bool(_DRIVE_PREFIX_RE.match(stripped)) and (len(stripped) < 3 or stripped[2] not in "/\\")


def _scrub_file_uri(raw: str) -> str:
    """Classify a whole ``file:`` URI: keep only a clean local archive subpath, else redact."""
    try:
        parsed = urlsplit(raw.strip())
    except ValueError:
        return _REDACTED_HOST_PATH
    if parsed.scheme.lower() != "file":
        return _REDACTED_HOST_PATH
    netloc = (parsed.netloc or "").strip().lower()
    if netloc and netloc != "localhost":
        return _REDACTED_HOST_PATH
    decoded = unquote(parsed.path or "").replace("\\", "/")
    if ".." in decoded.split("/"):
        return _REDACTED_HOST_PATH
    match = _ARCHIVE_SUBPATH_RE.search(decoded)
    if not match:
        return _REDACTED_HOST_PATH
    canon = "Journals" if match.group(1).lower() == "journals" else "attachments"
    return f"{canon}/{match.group(2)}"


def _scrub_locator_string(value: str) -> str:
    """Classify and scrub a single locator value (never free-text prose)."""
    stripped = value.strip()
    if not stripped:
        return value
    if stripped.lower().startswith("file:"):
        return _scrub_file_uri(stripped)
    if _is_windows_drive_relative(stripped):
        return _REDACTED_HOST_PATH
    if is_host_absolute_path(stripped):
        reduced = _scrub_text(value)
        if reduced == _REDACTED_HOST_PATH or is_host_absolute_path(reduced):
            return _REDACTED_HOST_PATH
        return reduced
    return _scrub_text(value)


def find_local_host_paths(text: str) -> list[str]:
    """Return local filesystem locators found inside *text* (deduplicated)."""
    if not text:
        return []
    found: list[str] = []
    seen: set[str] = set()
    for pattern in _LOCATOR_RES:
        for match in pattern.finditer(text):
            candidate = _trim_trailing_punctuation(match.group(0))
            if candidate and candidate not in seen:
                seen.add(candidate)
                found.append(candidate)
    return found


def _trim_trailing_punctuation(candidate: str) -> str:
    while len(candidate) > 1 and candidate[-1] in _TRAILING_PUNCTUATION:
        candidate = candidate[:-1]
    return candidate


def _scrub_text(value: str) -> str:
    def _replace_archive_match(match: re.Match[str]) -> str:
        rel = match.group(1).replace("\\", "/")
        if rel.lower().startswith("journals/"):
            return f"Journals/{rel[len('journals/'):]}"
        if rel.lower().startswith("attachments/"):
            return f"attachments/{rel[len('attachments/'):]}"
        return rel

    scrubbed = _FILE_URI_RE.sub(lambda match: _scrub_file_uri(match.group(0)), value)
    scrubbed = _HOST_ARCHIVE_PATH_RE.sub(_replace_archive_match, scrubbed)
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
            if not drop_path_keys and key == "path" and isinstance(item, str):
                result[key] = _scrub_locator_string(item)
            else:
                result[key] = scrub_host_paths(item, drop_path_keys=drop_path_keys)
        return result
    if isinstance(value, list):
        return [scrub_host_paths(item, drop_path_keys=drop_path_keys) for item in value]
    if isinstance(value, str):
        return _scrub_text(value)
    return value


def redact_entry_payload(
    value: Any,
    *,
    _preserve_archive_path_key: bool = False,
    _in_user_metadata: bool = False,
) -> Any:
    """Redact one diary / digest / item payload according to what each field means.

    Every entry-level ``path`` key is dropped.  Inside archive locator containers
    (attachments, digest inputs/replies), a ``path`` key that reduces cleanly to
    an archive-relative path is kept while non-archive host paths are dropped.
    Locator and system-diagnostic fields are scrubbed; user frontmatter inside
    ``metadata`` is not treated as CLI diagnostic output, so custom prose keys
    like ``metadata.message`` stay untouched.
    """
    if isinstance(value, list):
        return [
            redact_entry_payload(
                item,
                _preserve_archive_path_key=_preserve_archive_path_key,
                _in_user_metadata=_in_user_metadata,
            )
            for item in value
        ]
    if not isinstance(value, dict):
        return value
    result: dict[str, Any] = {}
    for key, item in value.items():
        if key == "path":
            if _preserve_archive_path_key and isinstance(item, str):
                reduced = _scrub_locator_string(item)
                if reduced != _REDACTED_HOST_PATH and not is_host_absolute_path(reduced):
                    result[key] = reduced
            continue
        if key == "metadata":
            result[key] = redact_entry_payload(item, _in_user_metadata=True)
        elif not _in_user_metadata and key in _PRESERVE_RELATIVE_PATH_SYSTEM_FIELDS:
            result[key] = scrub_host_paths(item, drop_path_keys=False)
        elif not _in_user_metadata and key in _SYSTEM_FIELDS:
            result[key] = scrub_host_paths(item, drop_path_keys=True)
        elif key in _ARCHIVE_PATH_CONTAINER_FIELDS:
            result[key] = _redact_locators(
                item,
                preserve_archive_path_key=True,
                in_user_metadata=_in_user_metadata,
            )
        elif key in _LOCATOR_FIELDS or key.endswith(_LOCATOR_SUFFIXES):
            result[key] = _redact_locators(
                item,
                preserve_archive_path_key=False,
                in_user_metadata=_in_user_metadata,
            )
        else:
            result[key] = redact_entry_payload(item, _in_user_metadata=_in_user_metadata)
    return result


def _redact_locators(
    value: Any,
    *,
    preserve_archive_path_key: bool = False,
    in_user_metadata: bool = False,
) -> Any:
    """Scrub the strings a locator field holds; nested records follow their own keys."""
    if isinstance(value, str):
        return _scrub_locator_string(value)
    if isinstance(value, list):
        return [
            _redact_locators(
                item,
                preserve_archive_path_key=preserve_archive_path_key,
                in_user_metadata=in_user_metadata,
            )
            for item in value
        ]
    return redact_entry_payload(
        value,
        _preserve_archive_path_key=preserve_archive_path_key,
        _in_user_metadata=in_user_metadata,
    )


__all__ = [
    "find_local_host_paths",
    "is_host_absolute_path",
    "redact_entry_payload",
    "scrub_host_paths",
]
