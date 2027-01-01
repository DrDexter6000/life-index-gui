"""Two-stage GUI-owned lossless attachment staging for the capture BFF.

Stage 1 (this module): uploaded bytes are written **verbatim** to private
OS-temp files via ``tempfile.mkstemp`` + raw ``os.write`` — never builtin
``open``, never Pillow re-encoding, never recompression.  The original
basename's extension is sanitized and preserved as the temp-file suffix so
the CLI's format detection still sees ``.jpg`` / ``.heic`` / ``.pdf`` …

Stage 2 (cleanup policy): the CLI copies staged files into its archive and
reports per-attachment outcomes.  A staged temp file may be deleted **only**
when the CLI positively confirmed that attachment landed; anything else is
retained fail-closed (``select_cleanable_*`` helpers) — zero dropped photos.
"""

from __future__ import annotations

import os
import re
import tempfile
from dataclasses import dataclass
from typing import Any, Iterable

#: Hard cap on a preserved extension so a hostile ``original_name`` cannot
#: smuggle a giant suffix into the staged filename.
_MAX_EXTENSION_LENGTH = 16
#: Cap on sanitized filename stem so staged paths stay well below OS limits.
_MAX_STEM_LENGTH = 120
#: Characters disallowed in portable/Windows filenames + ASCII control chars.
_UNSAFE_FILENAME_CHARS_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
#: Windows reserved device basenames (case-insensitive).
_WINDOWS_RESERVED_NAMES = frozenset(
    {
        "CON", "PRN", "AUX", "NUL",
        *(f"COM{i}" for i in range(1, 10)),
        *(f"LPT{i}" for i in range(1, 10)),
    }
)


@dataclass
class StagedFile:
    """One uploaded attachment staged to a private lossless temp file."""

    #: Absolute path of the staged temp file (passed to the CLI as source_path).
    staged_path: str
    #: Client-supplied basename (never a directory component, never a host path).
    original_name: str
    description: str | None = None
    size_bytes: int = 0


def _safe_basename(original_name: str | None) -> str:
    """Reduce a client-supplied filename to one safe basename."""
    name = str(original_name or "").replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not name or name in {".", ".."} or "\x00" in name:
        return "attachment"
    return name


def _safe_suffix(original_name: str | None) -> str:
    """Sanitized extension (with leading dot) for the staged temp filename.

    Keeps only alphanumeric characters of the original basename's extension
    so CLI format detection still sees ``.jpg``/``.heic``/``.pdf``, while
    traversal junk (``..\\..\\x.jpg``, ``.jpg/../../etc``) and control
    characters are stripped.  Returns ``""`` when no usable extension exists.
    """
    basename = _safe_basename(original_name)
    if "." not in basename[1:]:
        return ""
    raw_ext = basename.rsplit(".", 1)[-1]
    cleaned = "".join(ch for ch in raw_ext if ch.isalnum())
    if not cleaned or len(cleaned) > _MAX_EXTENSION_LENGTH:
        return ""
    return "." + cleaned


def _safe_staged_filename(original_name: str | None) -> str:
    """Build a portable, collision-isolated filename preserving the user's original name.

    Strips directory components, control/forbidden characters, and absurdly long
    extensions while preserving CJK/Unicode/camera filenames such as
    ``IMG_20230623_141800.jpg``.
    """
    basename = _safe_basename(original_name)
    suffix = _safe_suffix(original_name)

    if "." in basename[1:]:
        raw_stem = basename.rsplit(".", 1)[0]
    else:
        raw_stem = basename

    cleaned_stem = _UNSAFE_FILENAME_CHARS_RE.sub("_", raw_stem).strip(" .")
    if len(cleaned_stem) > _MAX_STEM_LENGTH:
        cleaned_stem = cleaned_stem[:_MAX_STEM_LENGTH].rstrip(" .")
    if not cleaned_stem or cleaned_stem.upper() in _WINDOWS_RESERVED_NAMES:
        cleaned_stem = f"_{cleaned_stem}" if cleaned_stem else "attachment"

    return f"{cleaned_stem}{suffix}"


def stage_upload_bytes(
    raw_bytes: bytes,
    original_name: str | None,
    *,
    description: str | None = None,
    staging_dir: str | None = None,
) -> StagedFile:
    """Write *raw_bytes* verbatim into a private per-upload temp subdir preserving filename.

    Uses ``tempfile.mkdtemp(prefix="li-upload-")`` + ``os.open(O_CREAT|O_EXCL)`` +
    ``os.write`` + ``os.close`` (never builtin ``open``) so:
    - bytes on disk are byte-exact (zero recompression / re-encoding),
    - concurrent uploads with identical basenames never collide, and
    - the CLI archives the file under its real sanitized original filename instead
      of a random ``li-upload-xxxx`` token.
    """
    safe_name = _safe_basename(original_name)
    staged_filename = _safe_staged_filename(original_name)
    if staging_dir:
        os.makedirs(staging_dir, exist_ok=True)
    upload_subdir = tempfile.mkdtemp(prefix="li-upload-", dir=staging_dir)
    staged_path = os.path.join(upload_subdir, staged_filename)
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_BINARY"):
        flags |= os.O_BINARY
    fd = os.open(staged_path, flags, 0o600)
    try:
        view = memoryview(raw_bytes)
        while view:
            written = os.write(fd, view)
            view = view[written:]
    finally:
        os.close(fd)
    return StagedFile(
        staged_path=staged_path,
        original_name=safe_name,
        description=description,
        size_bytes=len(raw_bytes),
    )


def cleanup_staged_files(paths: Iterable[str]) -> list[str]:
    """Best-effort ``os.unlink`` for each staged file and its empty ``li-upload-*`` dir.

    Missing files are silently skipped; any other per-path ``OSError`` (e.g. a
    Windows lock) leaves that path on disk without failing the request — the
    caller reports retention instead of raising.
    """
    cleaned: list[str] = []
    for path in paths:
        try:
            os.unlink(path)
        except FileNotFoundError:
            continue
        except OSError:
            continue
        cleaned.append(path)
        parent = os.path.dirname(path)
        if os.path.basename(parent).startswith("li-upload-"):
            try:
                os.rmdir(parent)
            except OSError:
                pass
    return cleaned


def _int_or_zero(value: Any) -> int:
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _partition(
    staged_files: list[StagedFile],
    cleanable_flags: list[bool],
) -> tuple[list[str], list[str]]:
    cleanable = [sf.staged_path for sf, ok in zip(staged_files, cleanable_flags) if ok]
    retained = [sf.staged_path for sf, ok in zip(staged_files, cleanable_flags) if not ok]
    return cleanable, retained


def select_cleanable_fragment_paths(
    staged_files: list[StagedFile],
    cli_response: dict[str, Any],
) -> tuple[list[str], list[str]]:
    """Return ``(cleanable_paths, retained_paths)`` for a ``fragment add`` result.

    Zero-dropped-photos rule: cleanup happens only on ``success is True``.
    When the CLI reports unapplied attachments (``unapplied_attachments_count
    > 0``) every staged path named in ``unapplied_attachments`` is retained —
    and if the count says attachments failed but the list is empty, ALL
    staged files are retained fail-closed.
    """
    paths = [sf.staged_path for sf in staged_files]
    if cli_response.get("success") is not True:
        return [], paths

    unapplied_raw = cli_response.get("unapplied_attachments") or []
    unapplied = {str(item) for item in unapplied_raw} if isinstance(unapplied_raw, list) else set()
    unapplied_count = _int_or_zero(cli_response.get("unapplied_attachments_count"))

    if unapplied_count > 0:
        if not unapplied:
            # Count says something failed but the CLI named nothing: keep everything.
            return [], paths
        return _partition(staged_files, [sf.staged_path not in unapplied for sf in staged_files])

    return paths, []


def select_cleanable_journal_paths(
    staged_files: list[StagedFile],
    cli_response: dict[str, Any],
) -> tuple[list[str], list[str]]:
    """Return ``(cleanable_paths, retained_paths)`` for a ``write`` result.

    Per the CLI v2.0.0 ``write`` contract: cleanup only on ``success is True``
    with ``attachments_failed_count == 0`` and no per-entry ``error``.  On any
    partial failure the per-entry outcome decides — an attachment is cleanable
    only when its (order-matched) ``attachments_processed`` entry has no
    ``error`` and a ``rel_path``; unmatched or failed entries are retained.
    """
    paths = [sf.staged_path for sf in staged_files]
    if cli_response.get("success") is not True:
        return [], paths

    processed_raw = cli_response.get("attachments_processed")
    processed: list[Any] = processed_raw if isinstance(processed_raw, list) else []
    failed_count = _int_or_zero(cli_response.get("attachments_failed_count"))
    any_entry_error = any(
        not isinstance(item, dict) or item.get("error") for item in processed
    )

    if failed_count == 0 and not any_entry_error:
        return paths, []

    flags: list[bool] = []
    for index in range(len(staged_files)):
        if index >= len(processed) or not isinstance(processed[index], dict):
            flags.append(False)  # unmatched staged file — retain fail-closed
            continue
        item = processed[index]
        flags.append(bool(item.get("rel_path")) and not item.get("error"))
    return _partition(staged_files, flags)


__all__ = [
    "StagedFile",
    "cleanup_staged_files",
    "select_cleanable_fragment_paths",
    "select_cleanable_journal_paths",
    "stage_upload_bytes",
]
