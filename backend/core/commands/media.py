"""CLI v2.0.0 attachment media/inspect command builders (pure functions).

Mirrors the ``m17.attachment-media.v1`` invocation pattern already proven in
``backend/main.py``: raw bytes on stdout (``--output -``), an m17 metadata
envelope sidecar file (``--metadata-output``) the caller must clean up.
"""

from __future__ import annotations

from backend.core.commands._validation import (
    append_flag,
    require_int_in_range,
    require_non_empty_str,
)

#: Valid ``--variant`` values for ``attachment media``.
MEDIA_VARIANTS = ("thumbnail", "preview", "original")

#: Default long-edge pixel caps when the caller does not pin one.
_DEFAULT_MAX_PX = {"preview": 1400, "thumbnail": 160}

#: Bounds enforced by the GUI API layer (FastAPI Query ge/le) — mirrored here
#: so builders stay the single validation point.
_MIN_MAX_PX = 32
_MAX_MAX_PX = 4096


def attachment_media_args(
    rel_path: str,
    *,
    metadata_output: str,
    variant: str = "original",
    max_px: int | None = None,
    range_header: str | None = None,
) -> list[str]:
    """Build ``attachment media`` argv for one media request.

    ``metadata_output`` is the caller-owned sidecar path for the
    ``m17.attachment-media.v1`` envelope; the caller creates and unlinks it
    (``tempfile.mkstemp`` + ``os.unlink``).  ``range_header`` is only valid
    for the ``original`` variant (byte-range streaming of full files).
    """
    require_non_empty_str(rel_path, "rel_path")
    require_non_empty_str(metadata_output, "metadata_output")
    if variant not in MEDIA_VARIANTS:
        raise ValueError(
            f"variant must be one of {MEDIA_VARIANTS}, got {variant!r}"
        )
    args = [
        "attachment",
        "media",
        rel_path,
        "--variant",
        variant,
        "--output",
        "-",
        "--metadata-output",
        metadata_output,
    ]
    if variant in ("thumbnail", "preview"):
        effective_max_px = max_px if max_px is not None else _DEFAULT_MAX_PX[variant]
        require_int_in_range(
            effective_max_px, "max_px", minimum=_MIN_MAX_PX, maximum=_MAX_MAX_PX
        )
        append_flag(args, "--max-px", effective_max_px)
    if variant == "original" and range_header:
        args.extend(["--range", require_non_empty_str(range_header, "range_header")])
    return args


def attachment_inspect_args(path: str) -> list[str]:
    """Build ``attachment inspect <path> --json`` argv (m18 inspect)."""
    return [
        "attachment",
        "inspect",
        require_non_empty_str(path, "path"),
        "--json",
    ]


__all__ = [
    "MEDIA_VARIANTS",
    "attachment_inspect_args",
    "attachment_media_args",
]
