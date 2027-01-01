"""Contract tests for the media feature router (mocked CLIRunner).

The stub doubles the CLI's m17 behaviour: it writes the metadata envelope to
the ``--metadata-output`` sidecar path it finds in argv and returns the raw
stdout bytes.  Tests then directly falsify the router's promises: strict
envelope validation (size accounting, 200/206 stream rules, header
whitelist, CRLF guard), the closed ATTACHMENT_* error mapping, read-only
m18 inspect, and unconditional temp sidecar cleanup.
"""

from __future__ import annotations

import json
import os
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.core.cli_runner import CLIRunner
from backend.core.commands.media import attachment_inspect_args
from backend.core.contracts import SCHEMA_ATTACHMENT_INSPECT
from backend.core.errors import CLIError
from backend.features.media import get_cli_runner, router

app = FastAPI()
app.include_router(router, prefix="/api")
client = TestClient(app)


class StubRunner:
    """Deterministic CLIRunner double emulating the m17/m18 CLI contract."""

    def __init__(
        self,
        content: bytes = b"",
        metadata: dict[str, Any] | None = None,
        error: CLIError | None = None,
        write_sidecar: bool = True,
        json_results: list[Any] | None = None,
    ) -> None:
        self.bytes_calls: list[list[str]] = []
        self.json_calls: list[list[str]] = []
        self.sidecar_paths: list[str] = []
        self._content = content
        self._metadata = metadata
        self._error = error
        self._write_sidecar = write_sidecar
        self._json_results = list(json_results or [])

    async def run_bytes(self, args: list[str], **kwargs: Any) -> bytes:
        self.bytes_calls.append(list(args))
        sidecar = args[args.index("--metadata-output") + 1]
        self.sidecar_paths.append(sidecar)
        if self._error is not None:
            raise self._error
        if self._write_sidecar:
            with open(sidecar, "w", encoding="utf-8") as fh:
                fh.write(json.dumps(self._metadata))
        return self._content

    async def run_json(self, args: list[str], **kwargs: Any) -> dict[str, Any]:
        self.json_calls.append(list(args))
        if not self._json_results:
            raise AssertionError(f"unexpected CLI call: {args}")
        result = self._json_results.pop(0)
        if isinstance(result, Exception):
            raise result
        return result


def _install(stub: StubRunner) -> StubRunner:
    app.dependency_overrides[get_cli_runner] = lambda: stub
    return stub


@pytest.fixture(autouse=True)
def _runner_override():
    yield
    app.dependency_overrides.clear()


def _cli_error(code: str, details: dict[str, Any] | None = None) -> CLIError:
    envelope = {
        "success": False,
        "schema_version": "m17.attachment-media.v1",
        "data": None,
        "error": {"code": code, "message": "boom", "details": details or {}},
    }
    return CLIError(1, json.dumps(envelope), "", code=code, details=details)


def m17_envelope(
    *,
    status_code: int = 200,
    size: int,
    content_type: str = "image/png",
    headers: dict[str, Any] | None = None,
) -> dict[str, Any]:
    base_headers: dict[str, Any] = {"Content-Length": str(size)}
    if status_code == 206:
        base_headers["Accept-Ranges"] = "bytes"
    if headers:
        base_headers.update(headers)
    return {
        "success": True,
        "schema_version": "m17.attachment-media.v1",
        "error": None,
        "data": {
            "headers": base_headers,
            "stream": {"status_code": status_code},
            "content_type": content_type,
            "size": size,
        },
    }


FILE_URL = "/api/v1/media/file/Journals/2026/04/Attachments/img.png"


# ── GET/HEAD /api/v1/media/file/... — success paths ───────────────────────


def test_original_variant_streams_200_with_sidecar_metadata():
    content = b"PNG!"
    stub = _install(StubRunner(content=content, metadata=m17_envelope(size=4)))

    response = client.get(FILE_URL)

    assert response.status_code == 200
    assert response.content == content
    assert response.headers["x-life-index-attachment-variant"] == "original"
    assert response.headers["content-type"].startswith("image/png")
    assert response.headers["content-length"] == "4"
    assert "content-range" not in response.headers
    # argv: bytes on stdout, sidecar path injected, no --range without a Range header
    args = stub.bytes_calls[0]
    assert args[:3] == ["attachment", "media", "Journals/2026/04/Attachments/img.png"]
    assert "--output" in args and "-" in args
    assert "--metadata-output" in args
    assert "--range" not in args


def test_original_variant_streams_206_for_range_request():
    content = b"PN"
    stub = _install(
        StubRunner(
            content=content,
            metadata=m17_envelope(
                status_code=206,
                size=2,
                headers={"Content-Range": "bytes 0-1/4"},
            ),
        )
    )

    response = client.get(FILE_URL, headers={"Range": "bytes=0-1"})

    assert response.status_code == 206
    assert response.content == content
    assert response.headers["content-range"] == "bytes 0-1/4"
    assert response.headers["accept-ranges"] == "bytes"
    args = stub.bytes_calls[0]
    assert args[args.index("--range") + 1] == "bytes=0-1"


def _inspect_payload(**file_overrides: Any) -> dict[str, Any]:
    """The ``data.file`` shape the real CLI emits (``size``, not ``size_bytes``)."""
    return {
        "success": True,
        "schema_version": SCHEMA_ATTACHMENT_INSPECT,
        "data": {
            "file": {
                "scope": "archive",
                "rel_path": "Journals/2026/04/Attachments/img.png",
                "content_type": "image/png",
                "size": 4,
                **file_overrides,
            },
            "image": {"width": 2, "height": 2, "format": "PNG"},
        },
    }


def test_head_request_returns_same_status_and_headers():
    stub = _install(StubRunner(json_results=[_inspect_payload()]))

    response = client.head(FILE_URL)

    assert response.status_code == 200
    assert response.content == b""
    assert response.headers["x-life-index-attachment-variant"] == "original"
    assert response.headers["content-type"].startswith("image/png")
    assert response.headers["content-length"] == "4"
    # A probe, never a second render.
    assert stub.json_calls == [
        attachment_inspect_args("Journals/2026/04/Attachments/img.png")
    ]
    assert stub.bytes_calls == []


def test_head_on_a_derivative_does_not_claim_the_original_size():
    stub = _install(StubRunner(json_results=[_inspect_payload()]))

    response = client.head(FILE_URL, params={"variant": "preview", "max_px": 1400})

    assert response.status_code == 200
    assert response.headers["x-life-index-attachment-variant"] == "preview"
    assert "content-length" not in response.headers
    assert stub.bytes_calls == []


def test_head_accepts_size_bytes_as_the_size_field():
    payload = _inspect_payload(size_bytes=9)
    del payload["data"]["file"]["size"]
    _install(StubRunner(json_results=[payload]))

    assert client.head(FILE_URL).headers["content-length"] == "9"


def test_head_falls_back_to_size_bytes_when_size_is_none():
    payload = _inspect_payload(size=None, size_bytes=12)
    _install(StubRunner(json_results=[payload]))

    assert client.head(FILE_URL).headers["content-length"] == "12"


def test_head_maps_cli_errors_like_get():
    stub = _install(StubRunner(json_results=[_cli_error("ATTACHMENT_NOT_FOUND")]))

    response = client.head(FILE_URL)

    assert response.status_code == 404
    assert response.headers["content-type"].startswith("application/json")
    assert stub.bytes_calls == []


@pytest.mark.parametrize(
    "payload",
    [
        pytest.param(
            {**_inspect_payload(), "schema_version": "m18.attachment-inspect-batch.v1"},
            id="schema",
        ),
        pytest.param({**_inspect_payload(), "success": False}, id="success-false"),
        pytest.param({**_inspect_payload(), "error": "boom"}, id="error-present"),
        pytest.param(_inspect_payload(scope=None), id="missing-scope"),
        pytest.param({**_inspect_payload(), "data": None}, id="no-data"),
        pytest.param({**_inspect_payload(), "data": {}}, id="no-file"),
        pytest.param(_inspect_payload(content_type="image/png\r\nX-Evil: 1"), id="crlf"),
        pytest.param(_inspect_payload(content_type=None), id="no-content-type"),
        pytest.param(_inspect_payload(size=True), id="bool-size"),
        pytest.param(_inspect_payload(size=-1), id="negative-size"),
    ],
)
def test_head_invalid_inspect_payload_fails_closed(payload: dict[str, Any]):
    stub = _install(StubRunner(json_results=[payload]))

    response = client.head(FILE_URL)

    assert response.status_code == 502
    assert "x-life-index-attachment-variant" not in response.headers
    assert stub.bytes_calls == []


def test_head_never_confirms_a_file_outside_the_archive():
    """``inspect`` resolves local paths; ``media`` (GET) refuses them."""
    _install(StubRunner(json_results=[_inspect_payload(scope="local", rel_path=None)]))

    assert client.head(FILE_URL).status_code == 400


def test_head_rejects_unknown_variant_without_cli_call():
    stub = _install(StubRunner())

    assert client.head(FILE_URL, params={"variant": "hologram"}).status_code == 400
    assert stub.json_calls == []


@pytest.mark.parametrize(
    ("variant", "expected_max_px"),
    [("thumbnail", "64"), ("preview", "1400")],
)
def test_thumbnail_and_preview_forward_max_px(variant: str, expected_max_px: str):
    stub = _install(StubRunner(content=b"jpg", metadata=m17_envelope(size=3)))

    response = client.get(
        FILE_URL,
        params={"variant": variant, "max_px": 64} if variant == "thumbnail" else {"variant": variant},
    )

    assert response.status_code == 200
    args = stub.bytes_calls[0]
    assert args[args.index("--variant") + 1] == variant
    assert args[args.index("--max-px") + 1] == expected_max_px


def test_rejects_unknown_variant_without_cli_call():
    stub = _install(StubRunner())

    response = client.get(FILE_URL, params={"variant": "hologram"})

    assert response.status_code == 400
    body = response.json()
    assert body["error"]["code"] == "ATTACHMENT_MEDIA_INVALID"
    assert stub.bytes_calls == []


def test_rejects_out_of_bounds_max_px():
    stub = _install(StubRunner())

    response = client.get(FILE_URL, params={"variant": "thumbnail", "max_px": 10})

    assert response.status_code == 422  # FastAPI Query(ge=32) validation
    assert stub.bytes_calls == []


# ── strict m17 envelope validation → 502 ──────────────────────────────────


def test_sidecar_size_mismatch_fails_closed():
    stub = _install(
        StubRunner(content=b"PNG!", metadata=m17_envelope(size=5))  # 5 != len(b"PNG!")
    )

    response = client.get(FILE_URL)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


def test_content_length_header_mismatch_fails_closed():
    stub = _install(
        StubRunner(
            content=b"PNG!",
            metadata=m17_envelope(size=4, headers={"Content-Length": "9"}),
        )
    )

    response = client.get(FILE_URL)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


def test_missing_sidecar_fails_closed():
    stub = _install(StubRunner(content=b"PNG!", metadata=m17_envelope(size=4), write_sidecar=False))

    response = client.get(FILE_URL)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


def test_wrong_schema_version_fails_closed():
    envelope = m17_envelope(size=4)
    envelope["schema_version"] = "m17.attachment-media.v2"
    stub = _install(StubRunner(content=b"PNG!", metadata=envelope))

    response = client.get(FILE_URL)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


def test_crlf_injection_in_header_fails_closed():
    stub = _install(
        StubRunner(
            content=b"PNG!",
            metadata=m17_envelope(size=4, headers={"Content-Type": "image/png\r\nX-Evil: 1"}),
        )
    )

    response = client.get(FILE_URL)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


def test_private_sidecar_headers_never_reach_response():
    stub = _install(
        StubRunner(
            content=b"PNG!",
            metadata=m17_envelope(
                size=4,
                headers={"X-Host-Path": "/home/owner/secret.png", "Cache-Control": "max-age=3600"},
            ),
        )
    )

    response = client.get(FILE_URL)

    assert response.status_code == 200
    assert "x-host-path" not in response.headers
    assert response.headers["cache-control"] == "max-age=3600"


def test_malformed_content_range_on_206_fails_closed():
    stub = _install(
        StubRunner(
            content=b"PN",
            metadata=m17_envelope(
                status_code=206, size=2, headers={"Content-Range": "bytes 0-9/4"}
            ),
        )
    )

    response = client.get(FILE_URL)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


# ── closed ATTACHMENT_* error mapping ─────────────────────────────────────


@pytest.mark.parametrize(
    ("code", "expected_status"),
    [
        pytest.param("ATTACHMENT_PATH_INVALID", 400, id="path-invalid"),
        pytest.param("ATTACHMENT_NOT_FILE", 400, id="not-file"),
        pytest.param("ATTACHMENT_MEDIA_INVALID", 400, id="media-invalid"),
        pytest.param("ATTACHMENT_NOT_FOUND", 404, id="not-found"),
        pytest.param("ATTACHMENT_RANGE_INVALID", 416, id="range-invalid"),
        pytest.param("ATTACHMENT_UNSUPPORTED_MEDIA", 415, id="unsupported"),
        pytest.param("ATTACHMENT_DECODE_FAILED", 422, id="decode-failed"),
    ],
)
def test_attachment_error_codes_map_to_http_statuses(code: str, expected_status: int):
    stub = _install(StubRunner(error=_cli_error(code)))

    response = client.get(FILE_URL, headers={"Range": "bytes=0-1"})

    assert response.status_code == expected_status
    assert response.json()["error"]["code"] == code
    # Sidecar is cleaned up even on CLI failure.
    for path in stub.sidecar_paths:
        assert not os.path.exists(path)


def test_unknown_cli_error_falls_back_to_502():
    stub = _install(StubRunner(error=_cli_error("E9999")))

    response = client.get(FILE_URL)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "CLI_ERROR"


def test_temp_sidecar_is_unlinked_after_success():
    stub = _install(StubRunner(content=b"PNG!", metadata=m17_envelope(size=4)))

    response = client.get(FILE_URL)

    assert response.status_code == 200
    assert stub.sidecar_paths  # the sidecar was really created
    for path in stub.sidecar_paths:
        assert not os.path.exists(path)
        assert os.path.basename(path).startswith("li-media-")


# ── GET /api/v1/media/inspect/... — m18 read-only probe ───────────────────


INSPECT_URL = "/api/v1/media/inspect/Journals/2026/04/Attachments/img.png"


def test_inspect_happy_path_returns_additive_data_fields():
    payload = {
        "success": True,
        "schema_version": SCHEMA_ATTACHMENT_INSPECT,
        "data": {
            "file": {"rel_path": "Journals/2026/04/Attachments/img.png", "size_bytes": 4},
            "image": {"width": 2, "height": 2, "format": "PNG"},
            "exif": {"ISO": 100},
            "conflicts": [],
            "warnings": [],
        },
    }
    stub = _install(StubRunner(json_results=[payload]))

    response = client.get(INSPECT_URL)

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["data"] == payload["data"]  # file/image/exif/conflicts/warnings verbatim
    assert stub.json_calls == [attachment_inspect_args("Journals/2026/04/Attachments/img.png")]


def test_inspect_schema_mismatch_fails_closed():
    payload = {
        "success": True,
        "schema_version": "m17.attachment-media.v1",
        "data": {},
    }
    stub = _install(StubRunner(json_results=[payload]))

    response = client.get(INSPECT_URL)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


def test_inspect_maps_not_found_to_404():
    stub = _install(
        StubRunner(json_results=[_cli_error("ATTACHMENT_NOT_FOUND")])
    )

    response = client.get(INSPECT_URL)

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "ATTACHMENT_NOT_FOUND"


def test_empty_file_path_returns_400_instead_of_500():
    _install(StubRunner())

    file_resp = client.get("/api/v1/media/file/")
    assert file_resp.status_code == 400
    assert file_resp.json()["error"]["code"] == "ATTACHMENT_PATH_INVALID"

    inspect_resp = client.get("/api/v1/media/inspect/")
    assert inspect_resp.status_code == 400
    assert inspect_resp.json()["error"]["code"] == "ATTACHMENT_PATH_INVALID"
