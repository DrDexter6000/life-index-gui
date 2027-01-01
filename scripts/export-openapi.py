"""Offline OpenAPI schema export for the Life Index GUI backend.

Imports ``backend.main:app`` directly (never starts uvicorn) and serializes
``app.openapi()`` deterministically: sorted keys, 2-space indent, UTF-8,
trailing newline, LF line endings. The committed ``openapi.json`` at the repo
root is the SSOT consumed by ``scripts/generate-api-client.mjs``.

Usage:
    python scripts/export-openapi.py            # (re)write openapi.json
    python scripts/export-openapi.py --check    # exit 0 iff committed file matches

``--check`` normalizes CRLF to LF on both sides, so the comparison is stable
across Windows and Linux checkouts.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import warnings
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = REPO_ROOT / "openapi.json"


def stabilize_multi_method_operation_ids(schema: dict, app: object) -> None:
    """Rewrite operation IDs that FastAPI makes process-dependent.

    A handler registered as ``api_route(methods=["GET", "HEAD"])`` is ONE
    route carrying both methods, so FastAPI stamps every operation of that
    route with the same ``route.unique_id`` — and which suffix (``_get`` vs
    ``_head``) it computes depends on per-process string-hash order, making
    two consecutive exports differ. For those routes only, emit one
    deterministic id per method (``<name>_<path>_<method>``, the exact shape
    FastAPI uses for single-method routes). Single-method routes are left
    byte-for-byte untouched.
    """
    from fastapi.routing import APIRoute  # noqa: PLC0415  (lazy, next to app import)

    for route in app.routes:  # type: ignore[attr-defined]
        if not isinstance(route, APIRoute) or route.operation_id is not None:
            continue
        if len(route.methods) <= 1:
            continue
        operations = schema.get("paths", {}).get(route.path_format, {})
        for method in sorted(route.methods):
            operation = operations.get(method.lower())
            if not isinstance(operation, dict):
                continue
            base = re.sub(r"\W", "_", f"{route.name}{route.path_format}")
            operation["operationId"] = f"{base}_{method.lower()}"


def build_openapi_text() -> str:
    """Return the canonical serialized OpenAPI schema (LF, trailing newline)."""
    # scripts/ is sys.path[0] when invoked as `python scripts/export-openapi.py`;
    # `backend` lives at the repo root, so it must be added explicitly.
    if str(REPO_ROOT) not in sys.path:
        sys.path.insert(0, str(REPO_ROOT))

    with warnings.catch_warnings():
        # GET+HEAD pairs share one route handler, so FastAPI's default
        # operation-ID generator emits known-benign "Duplicate Operation ID"
        # UserWarnings (e.g. for /api/v1/media/file/{file_path}). The export
        # does not rely on operation IDs, so they are suppressed cleanly.
        warnings.filterwarnings(
            "ignore", message="Duplicate Operation ID", category=UserWarning
        )
        from backend.main import app  # noqa: PLC0415  (lazy: keeps --help fast)

        schema = app.openapi()
        stabilize_multi_method_operation_ids(schema, app)

    return json.dumps(schema, sort_keys=True, indent=2, ensure_ascii=False) + "\n"


def normalize_lf(text: str) -> str:
    """Normalize CRLF / CR line endings to LF (Windows <-> Linux stable)."""
    return text.replace("\r\n", "\n").replace("\r", "\n")


def first_diff_line(expected: str, actual: str) -> str | None:
    """Return the 1-based line number + content of the first divergence."""
    expected_lines = expected.split("\n")
    actual_lines = actual.split("\n")
    for index, (expected_line, actual_line) in enumerate(
        zip(expected_lines, actual_lines, strict=False), start=1
    ):
        if expected_line != actual_line:
            return f"line {index}: committed={expected_line!r} generated={actual_line!r}"
    if len(expected_lines) != len(actual_lines):
        return (
            f"line count differs: committed={len(expected_lines)} "
            f"generated={len(actual_lines)}"
        )
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--check",
        action="store_true",
        help="compare the generated schema against the committed openapi.json "
        "and exit 1 on drift instead of writing",
    )
    args = parser.parse_args()

    generated = normalize_lf(build_openapi_text())

    if not args.check:
        DEFAULT_OUTPUT.write_text(generated, encoding="utf-8", newline="\n")
        print(f"wrote {DEFAULT_OUTPUT.relative_to(REPO_ROOT)} ({len(generated)} bytes)")
        return 0

    if not DEFAULT_OUTPUT.exists():
        print(f"FAIL: {DEFAULT_OUTPUT.relative_to(REPO_ROOT)} does not exist")
        print("run: python scripts/export-openapi.py")
        return 1

    committed = normalize_lf(DEFAULT_OUTPUT.read_text(encoding="utf-8"))
    if committed == generated:
        print("openapi.json is up to date")
        return 0

    print("FAIL: openapi.json is out of date with backend.main:app")
    diff = first_diff_line(committed, generated)
    if diff is not None:
        print(f"first difference -> {diff}")
    print("run: python scripts/export-openapi.py")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
