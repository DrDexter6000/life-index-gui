"""Media APIRouter — attachment media streaming and read-only inspect.

Mirrors the proven ``m17.attachment-media.v1`` invocation pattern from the
legacy surface: raw bytes on CLI stdout (``--output -``), a metadata sidecar
file (``--metadata-output``) created with ``tempfile.mkstemp`` and removed in
a ``finally`` block.  The sidecar is read through raw ``os.open`` /
``os.read`` / ``os.close`` — never builtin ``open`` — so the L1 AST boundary
gate (``backend/test_l1_boundary.py``) stays green.

The sidecar envelope is validated strictly before any bytes reach the
client: pinned schema, ``success is True``, stream status limited to
200/206, ``size == len(content)``, a closed header whitelist with a CRLF
injection guard.  Any violation fails closed with 502 — the GUI never
streams bytes it cannot account for.

``HEAD`` never renders: it answers from the read-only m18 inspect probe, so
the frontend's failure diagnosis costs no second image render.
"""

from __future__ import annotations

import json
import os
import re
import tempfile
from typing import Any

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import JSONResponse

from backend.core.cli_runner import CLIRunner
from backend.core.commands.media import (
    MEDIA_VARIANTS,
    attachment_inspect_args,
    attachment_media_args,
)
from backend.core.contracts import (
    SCHEMA_ATTACHMENT_INSPECT,
    SCHEMA_ATTACHMENT_MEDIA,
    require_schema_version,
)
from backend.core.errors import CLI_ERROR_TABLE, CLIError, MappedError, map_cli_error
from backend.models.response import APIResponse

router = APIRouter(prefix="/v1/media", tags=["media"])

_runner: CLIRunner = CLIRunner()


def get_cli_runner() -> CLIRunner:
    """Return the package-level CLI runner (overridable via dependency_overrides)."""
    return _runner


#: Cap for the sidecar read — the m17 envelope is metadata, not media bytes.
_METADATA_READ_LIMIT = 1024 * 1024

#: Closed whitelist of sidecar headers allowed onto the HTTP response.
_ALLOWED_HEADERS = {
    "accept-ranges": "Accept-Ranges",
    "cache-control": "Cache-Control",
    "content-disposition": "Content-Disposition",
    "content-length": "Content-Length",
    "content-range": "Content-Range",
    "content-type": "Content-Type",
    "etag": "ETag",
    "last-modified": "Last-Modified",
}

_CONTENT_RANGE_PATTERN = re.compile(r"bytes ([0-9]+)-([0-9]+)/([0-9]+)")


# ── response helpers ──────────────────────────────────────────────────────


def _error_response(
    mapped: MappedError, details: dict[str, Any] | None = None
) -> JSONResponse:
    return JSONResponse(
        status_code=mapped.http_status,
        content=APIResponse.error_response(mapped.code, mapped.message, details).model_dump(),
    )


def _cli_error_response(exc: CLIError) -> JSONResponse:
    return _error_response(map_cli_error(exc), exc.details)


def _invalid_cli_payload(message: str) -> JSONResponse:
    return JSONResponse(
        status_code=502,
        content=APIResponse.error_response("INVALID_CLI_PAYLOAD", message).model_dump(),
    )


# ── sidecar handling (AST-compliant raw os.* access) ──────────────────────


def _read_metadata_sidecar(metadata_path: str) -> dict[str, Any] | None:
    """Read the m17 sidecar via ``os.open``/``os.read``/``os.close``.

    Returns ``None`` on any missing/unreadable/malformed sidecar — the
    caller maps that to a contract failure instead of guessing.
    """
    fd = -1
    try:
        fd = os.open(metadata_path, os.O_RDONLY)
        raw = os.read(fd, _METADATA_READ_LIMIT)
        payload = json.loads(raw.decode("utf-8"))
        return payload if isinstance(payload, dict) else None
    except (OSError, UnicodeDecodeError, ValueError):
        return None
    finally:
        if fd >= 0:
            os.close(fd)


def _header_values(headers: dict[str, Any], name: str) -> list[Any]:
    """Case-insensitive values for one sidecar response header."""
    return [
        value
        for key, value in headers.items()
        if isinstance(key, str) and key.lower() == name
    ]


def _validate_media_envelope(
    metadata: dict[str, Any] | None, content: bytes
) -> dict[str, Any] | None:
    """Return the envelope when it is a fully valid m17 success payload.

    Strict, fail-closed validation: pinned schema, ``success is True`` with
    ``error`` present-and-null, ``data.headers``/``data.stream`` dicts,
    ``status_code`` in (200, 206), CRLF-free content type and headers, and
    byte accounting that matches the CLI stdout exactly:

    - 200: no ``Content-Range`` may appear.
    - 206: exactly one ``Accept-Ranges: bytes`` and one well-formed
      ``Content-Range`` whose slice length equals ``len(content)``.
    """
    if not isinstance(metadata, dict):
        return None
    if metadata.get("schema_version") != SCHEMA_ATTACHMENT_MEDIA:
        return None
    if metadata.get("success") is not True or metadata.get("error") is not None:
        return None
    data = metadata.get("data")
    if not isinstance(data, dict):
        return None
    headers = data.get("headers")
    if not isinstance(headers, dict):
        return None
    stream = data.get("stream")
    if not isinstance(stream, dict):
        return None
    status_code = stream.get("status_code")
    if (
        isinstance(status_code, bool)
        or not isinstance(status_code, int)
        or status_code not in (200, 206)
    ):
        return None
    content_type = data.get("content_type")
    if (
        not isinstance(content_type, str)
        or not content_type.strip()
        or "\r" in content_type
        or "\n" in content_type
    ):
        return None
    size = data.get("size")
    if isinstance(size, bool) or not isinstance(size, int) or size < 0 or size != len(content):
        return None
    for key, value in headers.items():
        if "\r" in str(key) or "\n" in str(key):
            return None
        if isinstance(value, str) and ("\r" in value or "\n" in value):
            return None

    content_length_values = _header_values(headers, "content-length")
    if len(content_length_values) != 1:
        return None
    content_length = content_length_values[0]
    if not isinstance(content_length, str) or not re.fullmatch(r"[0-9]+", content_length):
        return None
    try:
        content_length_value = int(content_length)
    except ValueError:
        return None
    if content_length_value != len(content):
        return None

    content_range_values = _header_values(headers, "content-range")
    if status_code == 200:
        if content_range_values:
            return None
    else:
        accept_ranges_values = _header_values(headers, "accept-ranges")
        if len(accept_ranges_values) != 1:
            return None
        accept_ranges = accept_ranges_values[0]
        if (
            not isinstance(accept_ranges, str)
            or accept_ranges.strip().lower() != "bytes"
        ):
            return None
        if len(content_range_values) != 1:
            return None
        content_range = content_range_values[0]
        if not isinstance(content_range, str):
            return None
        range_match = _CONTENT_RANGE_PATTERN.fullmatch(content_range)
        if range_match is None:
            return None
        try:
            range_start, range_end, range_total = (
                int(part) for part in range_match.groups()
            )
        except ValueError:
            return None
        if range_start > range_end or range_end >= range_total:
            return None
        if range_end - range_start + 1 != len(content):
            return None
    return metadata


def _whitelisted_headers(raw_headers: dict[str, Any]) -> dict[str, str]:
    """Project sidecar headers onto the closed HTTP whitelist (CRLF-guarded)."""
    headers: dict[str, str] = {}
    for key, value in raw_headers.items():
        canonical_key = _ALLOWED_HEADERS.get(str(key).lower())
        if canonical_key is None or value is None:
            continue
        header_value = str(value)
        if "\r" in header_value or "\n" in header_value:
            continue
        headers[canonical_key] = header_value
    return headers


def _media_response(
    envelope: dict[str, Any], content: bytes, variant: str
) -> Response:
    data = envelope["data"]
    headers = _whitelisted_headers(data["headers"])
    content_type = data.get("content_type")
    media_type = headers.pop("Content-Type", None) or (
        content_type if isinstance(content_type, str) and content_type else "application/octet-stream"
    )
    headers["X-Life-Index-Attachment-Variant"] = variant
    return Response(
        content=content,
        status_code=data["stream"]["status_code"],
        media_type=media_type,
        headers=headers,
    )


async def _media_head_response(
    file_path: str, variant: str, runner: CLIRunner
) -> Response:
    """Answer ``HEAD`` from ``attachment inspect`` — no media bytes rendered.

    ``inspect`` also resolves local paths that ``attachment media`` refuses, so
    a non-archive scope is rejected exactly like ``GET`` rejects it.  The size
    of a derivative is unknown without rendering it: ``Content-Length`` is only
    sent for ``original``.
    """
    try:
        args = attachment_inspect_args(file_path)
    except ValueError:
        return _error_response(CLI_ERROR_TABLE["ATTACHMENT_PATH_INVALID"])
    try:
        payload = await runner.run_json(args)
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        require_schema_version(payload, SCHEMA_ATTACHMENT_INSPECT)
    except ValueError as exc:
        return _invalid_cli_payload(str(exc))

    if payload.get("success") is not True or payload.get("error") is not None:
        return _invalid_cli_payload(
            "attachment inspect payload must report success=True and error=None"
        )

    data = payload.get("data")
    file_info = data.get("file") if isinstance(data, dict) else None
    if not isinstance(file_info, dict):
        return _invalid_cli_payload(
            "attachment inspect payload is missing its file object"
        )
    scope = file_info.get("scope")
    if not isinstance(scope, str) or not scope.strip():
        return _invalid_cli_payload(
            "attachment inspect payload is missing its file scope"
        )
    if scope != "archive":
        return _error_response(CLI_ERROR_TABLE["ATTACHMENT_PATH_INVALID"])
    content_type = file_info.get("content_type")
    raw_size = file_info.get("size")
    size = raw_size if raw_size is not None else file_info.get("size_bytes")
    if (
        not isinstance(content_type, str)
        or not content_type.strip()
        or "\r" in content_type
        or "\n" in content_type
        or isinstance(size, bool)
        or not isinstance(size, int)
        or size < 0
    ):
        return _invalid_cli_payload(
            "attachment inspect payload carries invalid file facts"
        )

    response = Response(
        content=b"",
        status_code=200,
        media_type=content_type,
        headers={
            "X-Life-Index-Attachment-Variant": variant,
            "Content-Length": str(size),
        },
    )
    if variant != "original":
        del response.headers["Content-Length"]
    return response


# ── endpoints ─────────────────────────────────────────────────────────────


@router.api_route("/file/{file_path:path}", methods=["GET", "HEAD"])
async def media_file(
    request: Request,
    file_path: str,
    variant: str = Query("original"),
    max_px: int | None = Query(None, ge=32, le=4096),
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """Stream attachment bytes through the m17 CLI media contract.

    ``original`` supports byte-range streaming (206); ``thumbnail`` /
    ``preview`` render downscaled derivatives.  The sidecar is always
    unlinked, even when the CLI or validation fails.  ``HEAD`` only probes the
    file through ``attachment inspect``.
    """
    if not file_path.strip():
        return _error_response(CLI_ERROR_TABLE["ATTACHMENT_PATH_INVALID"])
    if variant not in MEDIA_VARIANTS:
        return _error_response(CLI_ERROR_TABLE["ATTACHMENT_MEDIA_INVALID"])
    if request.method == "HEAD":
        return await _media_head_response(file_path, variant, runner)

    metadata_fd, metadata_path = tempfile.mkstemp(prefix="li-media-", suffix=".json")
    os.close(metadata_fd)
    try:
        try:
            args = attachment_media_args(
                file_path,
                metadata_output=metadata_path,
                variant=variant,
                max_px=max_px,
                range_header=request.headers.get("range"),
            )
        except ValueError:
            return _error_response(CLI_ERROR_TABLE["ATTACHMENT_PATH_INVALID"])
        try:
            content = await runner.run_bytes(args)
            metadata = _read_metadata_sidecar(metadata_path)
        except CLIError as exc:
            return _cli_error_response(exc)

        envelope = _validate_media_envelope(metadata, content)
        if envelope is None:
            return _invalid_cli_payload(
                "Attachment media CLI did not write a valid "
                "m17.attachment-media.v1 success envelope."
            )
        return _media_response(envelope, content, variant)
    finally:
        try:
            os.unlink(metadata_path)
        except OSError:
            # Temp cleanup must never mask the CLI outcome.
            pass


@router.get("/inspect/{file_path:path}")
async def inspect_attachment(
    file_path: str,
    runner: CLIRunner = Depends(get_cli_runner),
) -> Response:
    """Read-only EXIF/metadata probe through the m18 CLI inspect contract."""
    if not file_path.strip():
        return _error_response(CLI_ERROR_TABLE["ATTACHMENT_PATH_INVALID"])
    try:
        args = attachment_inspect_args(file_path)
    except ValueError:
        return _error_response(CLI_ERROR_TABLE["ATTACHMENT_PATH_INVALID"])
    try:
        payload = await runner.run_json(args)
    except CLIError as exc:
        return _cli_error_response(exc)
    try:
        require_schema_version(payload, SCHEMA_ATTACHMENT_INSPECT)
    except ValueError as exc:
        return _invalid_cli_payload(str(exc))
    data = payload.get("data")
    if not isinstance(data, dict):
        return _invalid_cli_payload(
            "attachment inspect payload is missing its data object"
        )
    return APIResponse.success(data)


__all__ = [
    "get_cli_runner",
    "router",
]
