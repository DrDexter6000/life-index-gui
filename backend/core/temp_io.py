"""Low-level I/O for non-archive temp, sidecar and shim files.

Besides ``backend/config.py``, this is the only production module allowed to
use raw ``os.open`` (enforced by ``backend/test_l1_boundary.py``).  Each helper
serves one narrow purpose on a file owned by this backend or the host
installation — never Life Index user data, which is reachable only via the CLI.
"""

from __future__ import annotations

import json
import os
from typing import Any


def _read_bounded(fd: int, limit: int) -> bytes:
    """Loop ``os.read`` until EOF or *limit* bytes have been read."""
    chunks: list[bytes] = []
    remaining = limit
    while remaining > 0:
        chunk = os.read(fd, remaining)
        if not chunk:
            break
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def read_json_sidecar(metadata_path: str, *, max_bytes: int) -> dict[str, Any] | None:
    """Read a temporary CLI JSON sidecar in binary mode, failing closed over *max_bytes*.

    Returns ``None`` on any missing/unreadable/truncated/malformed/non-object
    sidecar — the caller maps that to a contract failure instead of guessing.
    """
    fd = -1
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0)
    try:
        fd = os.open(metadata_path, flags)
        raw = _read_bounded(fd, max_bytes + 1)
        if len(raw) > max_bytes:
            return None
        payload = json.loads(raw.decode("utf-8"))
        return payload if isinstance(payload, dict) else None
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    finally:
        if fd >= 0:
            os.close(fd)


def write_private_temp_file(directory: str, filename: str, raw_bytes: bytes) -> str:
    """Write *raw_bytes* verbatim to a new private file and return its path.

    ``O_EXCL`` refuses to overwrite, mode ``0o600`` keeps the file private and
    ``O_BINARY`` (Windows) keeps the bytes exact.  The caller owns *directory*,
    supplies an already-sanitized *filename* and removes the file afterwards.
    """
    path = os.path.join(directory, filename)
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
    fd = os.open(path, flags, 0o600)
    try:
        view = memoryview(raw_bytes)
        while view:
            written = os.write(fd, view)
            view = view[written:]
    finally:
        os.close(fd)
    return path


def read_executable_shim_bytes(executable: str, *, max_bytes: int = 4096) -> bytes | None:
    """Read at most *max_bytes* of a Windows ``.cmd``/``.bat`` CLI shim in binary mode.

    Returns ``None`` when the file cannot be opened or read.
    """
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0)
    try:
        fd = os.open(executable, flags)
        try:
            return _read_bounded(fd, max_bytes)
        finally:
            os.close(fd)
    except OSError:
        return None


__all__ = [
    "read_executable_shim_bytes",
    "read_json_sidecar",
    "write_private_temp_file",
]
