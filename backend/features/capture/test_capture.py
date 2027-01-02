"""Tests for the capture feature package (staging + BFF router).

Every externally visible claim of the package is pinned here:

- lossless staging: uploaded bytes land on disk **exactly** (PNG/HEIC header
  bytes included) with a sanitized original extension preserved;
- cleanup policy: staged files are deleted only on CLI-confirmed success;
  unapplied / failed / unmatched attachments are retained fail-closed, and
  ALL files are retained on any CLI error;
- ``POST /api/v1/fragments``: compact contract fields, dedupe defaults,
  E0206 → 409, local validation → 400 with staged-file cleanup;
- ``POST /api/v1/journals``: ``LIFE_INDEX_NO_NET=1`` injection, Save-First
  fields verbatim, partial attachment failure retention, and the
  remote-listener local-host-path guard (``REMOTE_LOCAL_PATH_BLOCKED``);
- ``PUT /api/v1/journals/{id}``: E0505 → 409, empty patch → 400, remote
  ``add_attachments`` → 403;
- ``POST /api/v1/journals/{id}/confirm``: explicit opt-in edit flags.

The router is exercised through a standalone FastAPI app mounting
``capture.router`` at ``/api`` with a recorded fake ``CLIRunner``.
"""

from __future__ import annotations

import importlib
import json
import os
import tempfile
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.core.errors import CLIError
from backend.core.host_paths import is_host_absolute_path
from backend.features.capture import router as capture_router
from backend.features.capture.router import (
    _normalize_archive_rel_path,
    get_cli_runner,
)
from backend.features.capture.staging import (
    StagedFile,
    cleanup_staged_files,
    select_cleanable_fragment_paths,
    select_cleanable_journal_paths,
    stage_upload_bytes,
)

PNG_BYTES = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) + b"png-trailer"
HEIC_BYTES = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00heicmif1hevc1"

FRAGMENT_BASE = ["fragment", "add", "--compact", "--json"]
JOURNAL_BASE = ["write", "--compact", "--json"]


# ── fakes / helpers ───────────────────────────────────────────────────────


class RecordingRunner:
    """Test double for ``CLIRunner``: records write calls, replays outcomes.

    Each outcome is either a dict (CLI JSON response), an exception (raised),
    or a callable receiving the recorded call and returning one of the former
    (for responses that depend on the staged source paths).
    """

    def __init__(self, outcomes: list[Any]):
        self.calls: list[dict[str, Any]] = []
        self._outcomes = list(outcomes)

    def _next(self, call: dict[str, Any]) -> Any:
        assert self._outcomes, f"unexpected CLI call: {call}"
        outcome = self._outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        return outcome(call) if callable(outcome) else outcome

    async def run_write_with_data_file(
        self,
        base_args: list[str],
        payload: dict[str, Any],
        *,
        extra_env: dict[str, str] | None = None,
        soft_timeout: float | None = None,
    ) -> dict[str, Any]:
        call = {
            "kind": "data_file",
            "base_args": base_args,
            "payload": payload,
            "extra_env": extra_env,
        }
        self.calls.append(call)
        return self._next(call)

    async def run_write_json(
        self,
        args: list[str],
        *,
        extra_env: dict[str, str] | None = None,
        soft_timeout: float | None = None,
        precheck: Any = None,
    ) -> dict[str, Any]:
        if precheck is not None:
            await precheck()
        call = {"kind": "json", "args": args, "extra_env": extra_env}
        self.calls.append(call)
        return self._next(call)


    async def run_json(self, args: list[str], **_: Any) -> dict[str, Any]:
        call = {"kind": "read", "args": args}
        self.calls.append(call)
        return self._next(call)


def _client(runner: RecordingRunner) -> TestClient:
    """Standalone app mounting capture.router at /api with the fake runner."""
    app = FastAPI()
    app.include_router(capture_router, prefix="/api")
    app.dependency_overrides[get_cli_runner] = lambda: runner
    return TestClient(app)


def _cli_envelope(code: str, message: str = "cli refused") -> str:
    return json.dumps({"success": False, "error": {"code": code, "message": message}})


def _unlink_quiet(path: str) -> None:
    try:
        os.unlink(path)
    except OSError:
        pass


# ── staging: lossless bytes + sanitization ────────────────────────────────


def test_stage_upload_bytes_preserves_exact_png_bytes(tmp_path: Path) -> None:
    staged = stage_upload_bytes(PNG_BYTES, "photo.png", staging_dir=str(tmp_path))
    on_disk = Path(staged.staged_path).read_bytes()
    assert on_disk == PNG_BYTES  # lossless: byte-exact, no recompression
    assert Path(staged.staged_path).name == "photo.png"
    assert Path(staged.staged_path).parent.name.startswith("li-upload-")
    assert staged.original_name == "photo.png"
    assert staged.size_bytes == len(PNG_BYTES)
    assert staged.description is None
    cleanup_staged_files([staged.staged_path])
    assert not Path(staged.staged_path).parent.exists()


def test_stage_upload_bytes_preserves_heic_header_and_uppercase_suffix(
    tmp_path: Path,
) -> None:
    staged = stage_upload_bytes(HEIC_BYTES, "IMG_0001.HEIC", staging_dir=str(tmp_path))
    assert Path(staged.staged_path).read_bytes() == HEIC_BYTES
    assert staged.staged_path.endswith(".HEIC")
    cleanup_staged_files([staged.staged_path])


def test_stage_upload_bytes_creates_staging_dir_and_keeps_description(
    tmp_path: Path,
) -> None:
    nested = tmp_path / "a" / "b"
    staged = stage_upload_bytes(
        b"pdf-bytes", "scan.pdf", description="signed form", staging_dir=str(nested)
    )
    assert Path(nested).is_dir()
    assert Path(staged.staged_path).read_bytes() == b"pdf-bytes"
    assert staged.staged_path.endswith(".pdf")
    assert staged.description == "signed form"
    cleanup_staged_files([staged.staged_path])


@pytest.mark.parametrize(
    ("original_name", "expected_staged_name", "expected_basename"),
    [
        ("../../etc/passwd.jpg", "passwd.jpg", "passwd.jpg"),
        ("archive.tar.gz", "archive.tar.gz", "archive.tar.gz"),
        ("no-extension", "no-extension", "no-extension"),
        (".dotfile", "dotfile", ".dotfile"),
        ("...", "attachment", "..."),
        ("photo.JPEG", "photo.JPEG", "photo.JPEG"),
        ("a." + "x" * 40, "a", "a." + "x" * 40),  # absurd extension → dropped
        ("traversal.png/../../evil.heic", "evil.heic", "evil.heic"),
        ("IMG_20230623_141800.jpg", "IMG_20230623_141800.jpg", "IMG_20230623_141800.jpg"),
    ],
)
def test_stage_upload_bytes_sanitizes_names(
    tmp_path: Path,
    original_name: str,
    expected_staged_name: str,
    expected_basename: str,
) -> None:
    staged = stage_upload_bytes(b"x", original_name, staging_dir=str(tmp_path))
    staged_path = Path(staged.staged_path)
    assert staged_path.parent.name.startswith("li-upload-")
    assert staged_path.name == expected_staged_name
    assert staged.original_name == expected_basename
    cleanup_staged_files([staged.staged_path])
    assert not staged_path.parent.exists()


def test_cleanup_staged_files_removes_and_reports(tmp_path: Path) -> None:
    first = stage_upload_bytes(b"1", "a.png", staging_dir=str(tmp_path)).staged_path
    second = stage_upload_bytes(b"2", "b.png", staging_dir=str(tmp_path)).staged_path
    cleaned = cleanup_staged_files([first, second, str(tmp_path / "missing.png")])
    assert cleaned == [first, second]
    assert not Path(first).exists()
    assert not Path(second).exists()


# ── cleanup policy: fragments ─────────────────────────────────────────────


def _staged_pair(tmp_path: Path) -> list[StagedFile]:
    return [
        stage_upload_bytes(b"a", "a.png", staging_dir=str(tmp_path)),
        stage_upload_bytes(b"b", "b.jpg", staging_dir=str(tmp_path)),
    ]


def test_fragment_cleanup_full_success_cleans_all(tmp_path: Path) -> None:
    staged = _staged_pair(tmp_path)
    cleanable, retained = select_cleanable_fragment_paths(
        staged, {"success": True, "unapplied_attachments_count": 0}
    )
    assert cleanable == [sf.staged_path for sf in staged]
    assert retained == []


def test_fragment_cleanup_retains_only_unapplied(tmp_path: Path) -> None:
    staged = _staged_pair(tmp_path)
    cleanable, retained = select_cleanable_fragment_paths(
        staged,
        {
            "success": True,
            "unapplied_attachments_count": 1,
            "unapplied_attachments": [staged[1].staged_path],
        },
    )
    assert cleanable == [staged[0].staged_path]
    assert retained == [staged[1].staged_path]


def test_fragment_cleanup_fail_closed_when_count_positive_but_list_empty(
    tmp_path: Path,
) -> None:
    staged = _staged_pair(tmp_path)
    cleanable, retained = select_cleanable_fragment_paths(
        staged, {"success": True, "unapplied_attachments_count": 2}
    )
    assert cleanable == []
    assert retained == [sf.staged_path for sf in staged]


def test_fragment_cleanup_retains_all_on_failure(tmp_path: Path) -> None:
    staged = _staged_pair(tmp_path)
    for response in ({}, {"success": False}, {"success": "true"}):
        cleanable, retained = select_cleanable_fragment_paths(staged, response)
        assert cleanable == []
        assert retained == [sf.staged_path for sf in staged]


# ── cleanup policy: journals ──────────────────────────────────────────────


def test_journal_cleanup_full_success_cleans_all(tmp_path: Path) -> None:
    staged = _staged_pair(tmp_path)
    cleanable, retained = select_cleanable_journal_paths(
        staged,
        {
            "success": True,
            "attachments_failed_count": 0,
            "attachments_processed": [
                {"rel_path": "attachments/a.png", "error": None},
                {"rel_path": "attachments/b.jpg", "error": ""},
            ],
        },
    )
    assert cleanable == [sf.staged_path for sf in staged]
    assert retained == []


def test_journal_cleanup_partial_failure_per_entry(tmp_path: Path) -> None:
    staged = _staged_pair(tmp_path)
    cleanable, retained = select_cleanable_journal_paths(
        staged,
        {
            "success": True,
            "attachments_failed_count": 1,
            "attachments_processed": [
                {"rel_path": "attachments/a.png", "error": None},
                {"rel_path": None, "error": "E0205 boom"},
            ],
        },
    )
    assert cleanable == [staged[0].staged_path]
    assert retained == [staged[1].staged_path]


def test_journal_cleanup_entry_error_counts_even_with_zero_failed_count(
    tmp_path: Path,
) -> None:
    staged = _staged_pair(tmp_path)
    cleanable, retained = select_cleanable_journal_paths(
        staged,
        {
            "success": True,
            "attachments_failed_count": 0,
            "attachments_processed": [{"rel_path": "attachments/a.png", "error": "oops"}],
        },
    )
    assert cleanable == []
    assert retained == [sf.staged_path for sf in staged]


def test_journal_cleanup_partial_branch_unmatched_staged_file_is_retained(
    tmp_path: Path,
) -> None:
    staged = _staged_pair(tmp_path)
    # Partial branch (failed_count > 0): the CLI named only one processed
    # attachment, so the unmatched second staged file is retained fail-closed.
    cleanable, retained = select_cleanable_journal_paths(
        staged,
        {
            "success": True,
            "attachments_failed_count": 1,
            "attachments_processed": [{"rel_path": "attachments/a.png", "error": None}],
        },
    )
    assert cleanable == [staged[0].staged_path]
    assert retained == [staged[1].staged_path]


def test_journal_cleanup_full_success_short_report_still_cleans_all(
    tmp_path: Path,
) -> None:
    staged = _staged_pair(tmp_path)
    # Full-success branch (failed_count == 0, no entry errors): everything is
    # cleanable even when the processed report lists fewer entries.
    cleanable, retained = select_cleanable_journal_paths(
        staged,
        {
            "success": True,
            "attachments_failed_count": 0,
            "attachments_processed": [{"rel_path": "attachments/a.png", "error": None}],
        },
    )
    assert cleanable == [sf.staged_path for sf in staged]
    assert retained == []


def test_journal_cleanup_retains_all_on_failure(tmp_path: Path) -> None:
    staged = _staged_pair(tmp_path)
    cleanable, retained = select_cleanable_journal_paths(staged, {"success": False})
    assert cleanable == []
    assert retained == [sf.staged_path for sf in staged]


# ── POST /api/v1/fragments ────────────────────────────────────────────────

FRAGMENT_OK = {
    "success": True,
    "id": "frag-1",
    "rel_path": "Fragments/2026/12/21/frag-1.md",
    "date": "2026-12-21",
    "expressed_at": "2026-12-21T10:00:00+08:00",
    "ingested_at": "2026-12-21T10:00:05+08:00",
    "deduplicated": False,
    "write_outcome": "created",
    "index_status": "indexed",
    "stored_text": "hello world",
    "attachments": [{"rel_path": "attachments/a.png"}],
    "attachment_exif": [{"rel_path": "attachments/a.png", "exif": {"Make": "Canon"}}],
    "dedupe_unreadable_count": 0,
    "unapplied_attachments_count": 0,
    "warnings": [],
}


def test_fragment_happy_path_compact_response_defaults_and_cleanup() -> None:
    runner = RecordingRunner([FRAGMENT_OK])
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "hello world",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-1",
        },
        files=[("files", ("photo.png", PNG_BYTES, "image/png"))],
    )
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    data = payload["data"]
    # compact contract fields preserved
    assert data["id"] == "frag-1"
    assert data["rel_path"] == FRAGMENT_OK["rel_path"]
    assert data["stored_text"] == "hello world"  # never fabricated
    assert data["deduplicated"] is False
    assert data["attachments"] == FRAGMENT_OK["attachments"]
    assert data["attachment_exif"] == FRAGMENT_OK["attachment_exif"]
    # omitted dedupe_check on a healthy compact response defaults to complete
    assert data["dedupe_check"] == "complete"
    assert data["dedupe_unreadable_count"] == 0
    assert data["unapplied_attachments_count"] == 0
    assert data["unapplied_attachments"] == []
    assert data["retained_attachment_count"] == 0
    assert data["warnings"] == []

    call = runner.calls[0]
    assert call["base_args"] == FRAGMENT_BASE
    staged_path = call["payload"]["attachments"][0]["source_path"]
    payload_fields = call["payload"]
    assert payload_fields["text"] == "hello world"
    assert payload_fields["source"] == {"channel": "gui", "message_id": "msg-1"}
    # full success → staged file cleaned from disk
    assert not os.path.exists(staged_path)
    _unlink_quiet(staged_path)


def test_fragment_dedupe_check_passthrough_when_present() -> None:
    runner = RecordingRunner([{**FRAGMENT_OK, "dedupe_check": "sampled"}])
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "hi",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-2",
        },
    )
    assert response.status_code == 200
    assert response.json()["data"]["dedupe_check"] == "sampled"


def test_fragment_deduplicated_replay() -> None:
    runner = RecordingRunner(
        [{**FRAGMENT_OK, "deduplicated": True, "write_outcome": "deduplicated"}]
    )
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "hello world",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-1",
        },
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["deduplicated"] is True
    assert data["write_outcome"] == "deduplicated"


def test_fragment_unapplied_attachment_is_retained_not_dropped() -> None:
    def outcome(call: dict[str, Any]) -> dict[str, Any]:
        staged_path = call["payload"]["attachments"][0]["source_path"]
        return {
            **FRAGMENT_OK,
            "unapplied_attachments_count": 1,
            "unapplied_attachments": [staged_path],
        }

    runner = RecordingRunner([outcome])
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "with photo",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-3",
        },
        files=[("files", ("photo.png", PNG_BYTES, "image/png"))],
    )
    assert response.status_code == 200
    data = response.json()["data"]
    staged_path = runner.calls[0]["payload"]["attachments"][0]["source_path"]
    assert data["unapplied_attachments_count"] == 1
    assert data["retained_attachment_count"] == 1
    assert os.path.exists(staged_path)  # zero dropped photos
    _unlink_quiet(staged_path)


def test_fragment_e0206_maps_to_409_and_retains_files() -> None:
    runner = RecordingRunner(
        [CLIError(1, "", _cli_envelope("E0206"), code="E0206")]
    )
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "changed replay",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-1",
        },
        files=[("files", ("photo.png", PNG_BYTES, "image/png"))],
    )
    assert response.status_code == 409
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "E0206"
    staged_path = runner.calls[0]["payload"]["attachments"][0]["source_path"]
    assert os.path.exists(staged_path)  # retained on CLI error
    details = payload["error"]["details"]
    assert details["retained_attachment_count"] == 1
    assert details["retained_staged_paths"] == ["photo.png"]  # names, never host paths
    assert staged_path not in response.text
    _unlink_quiet(staged_path)


def test_fragment_envelopeless_cli_error_maps_to_fallback_and_leaks_no_paths() -> None:
    runner = RecordingRunner([CLIError(1, "raw traceback boom")])
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "hi",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-4",
        },
        files=[("files", ("photo.png", PNG_BYTES, "image/png"))],
    )
    assert response.status_code == 502
    payload = response.json()
    assert payload["error"]["code"] == "CLI_ERROR"
    staged_path = runner.calls[0]["payload"]["attachments"][0]["source_path"]
    assert os.path.exists(staged_path)
    assert staged_path not in response.text  # raw host temp path never leaks
    _unlink_quiet(staged_path)


def test_fragment_naive_expressed_at_is_rejected_and_staged_files_cleaned(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    staged_dirs_seen: list[str] = []
    original_mkdtemp = tempfile.mkdtemp

    def recording_mkdtemp(*args: Any, **kwargs: Any) -> str:
        dir_path = original_mkdtemp(*args, **kwargs)
        staged_dirs_seen.append(dir_path)
        return dir_path

    monkeypatch.setattr(tempfile, "mkdtemp", recording_mkdtemp)
    runner = RecordingRunner([])
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "naive time",
            "expressed_at": "2026-12-21T10:00:00",  # no explicit timezone
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-5",
        },
        files=[("files", ("photo.png", PNG_BYTES, "image/png"))],
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []  # never reached the CLI
    assert staged_dirs_seen
    assert all(not os.path.exists(path) for path in staged_dirs_seen)  # cleaned up


def test_fragment_missing_source_message_id_returns_400() -> None:
    runner = RecordingRunner([])
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "hi",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            # source_message_id missing
        },
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


@pytest.mark.parametrize(
    "field",
    ["place_json", "reply_to_json", "attachment_descriptions_json"],
)
def test_fragment_invalid_json_form_field_returns_400(field: str) -> None:
    runner = RecordingRunner([])
    data = {
        "text": "hi",
        "expressed_at": "2026-12-21T10:00:00+08:00",
        "date": "2026-12-21",
        "source_channel": "gui",
        "source_message_id": "msg-6",
        field: "{not json",
    }
    response = _client(runner).post("/api/v1/fragments", data=data)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


def test_fragment_place_and_reply_to_forward_cleanly() -> None:
    runner = RecordingRunner([FRAGMENT_OK])
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "at the office",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-7",
            "place_json": json.dumps(
                {
                    "lat": 31.23,
                    "lon": 121.47,
                    "from": "device",
                    "observed_at": "2026-12-21T09:59:00+08:00",
                }
            ),
            "reply_to_json": json.dumps([{"id": "msg-42"}]),
            "location": "Home",
            "weather": "Sunny",
            "occurred": "morning",
        },
    )
    assert response.status_code == 200
    payload = runner.calls[0]["payload"]
    assert payload["place"] == {
        "lat": 31.23,
        "lon": 121.47,
        "from": "device",
        "observed_at": "2026-12-21T09:59:00+08:00",
    }
    assert payload["reply_to"] == [{"id": "msg-42"}]
    assert payload["location"] == "Home"
    assert payload["weather"] == "Sunny"
    assert payload["occurred"] == "morning"


def test_fragment_attachment_descriptions_forward_by_index_and_by_name() -> None:
    runner = RecordingRunner([FRAGMENT_OK, FRAGMENT_OK])
    client = _client(runner)
    base_data = {
        "text": "two photos",
        "expressed_at": "2026-12-21T10:00:00+08:00",
        "date": "2026-12-21",
        "source_channel": "gui",
        "source_message_id": "msg-8",
    }
    uploads = [
        ("files", ("a.png", b"aaa", "image/png")),
        ("files", ("b.jpg", b"bbb", "image/jpeg")),
    ]

    by_index = client.post(
        "/api/v1/fragments",
        data={**base_data, "attachment_descriptions_json": '["first photo", "second"]'},
        files=uploads,
    )
    assert by_index.status_code == 200
    assert runner.calls[0]["payload"]["attachments"][0]["description"] == "first photo"
    assert runner.calls[0]["payload"]["attachments"][1]["description"] == "second"

    by_name = client.post(
        "/api/v1/fragments",
        data={
            **base_data,
            "attachment_descriptions_json": json.dumps({"b.jpg": "the receipt"}),
        },
        files=uploads,
    )
    assert by_name.status_code == 200
    assert runner.calls[1]["payload"]["attachments"][1]["description"] == "the receipt"
    assert runner.calls[1]["payload"]["attachments"][0].get("description") is None
    for call in runner.calls:
        for attachment in call["payload"]["attachments"]:
            _unlink_quiet(attachment["source_path"])


def test_fragment_description_list_shorter_than_files_is_tolerated() -> None:
    runner = RecordingRunner([FRAGMENT_OK])
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "one described",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-9",
            "attachment_descriptions_json": '["only first"]',
        },
        files=[
            ("files", ("a.png", b"a", "image/png")),
            ("files", ("b.jpg", b"b", "image/jpeg")),
        ],
    )
    assert response.status_code == 200
    attachments = runner.calls[0]["payload"]["attachments"]
    assert attachments[0]["description"] == "only first"
    assert attachments[1].get("description") is None
    for attachment in attachments:
        _unlink_quiet(attachment["source_path"])


def _post_fragment(cli_response: dict[str, Any]) -> dict[str, Any]:
    response = _client(RecordingRunner([cli_response])).post(
        "/api/v1/fragments",
        data={
            "text": "hello world",
            "expressed_at": "2026-12-21T10:00:00+08:00",
            "date": "2026-12-21",
            "source_channel": "gui",
            "source_message_id": "msg-1",
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def test_fragment_keeps_additive_cli_fields_without_host_paths() -> None:
    user_text = r"备份脚本放在 D:\tools\backup.ps1"
    data = _post_fragment(
        {
            **FRAGMENT_OK,
            "stored_text": user_text,
            "additive_field": {"kept": [1, None]},
            "additive_path": r"D:\li\Fragments\2026\x.md",
            "additive_log": [{"path": r"D:\li\Journals\2026\12\a.md"}],
        }
    )
    assert data["additive_field"] == {"kept": [1, None]}
    assert data["additive_path"] == "<redacted-path>"
    assert data["additive_log"] == [{"path": "Journals/2026/12/a.md"}]
    # The user's own words are never rewritten by the additive-field scrub.
    assert data["stored_text"] == user_text


def test_fragment_off_contract_cli_values_never_turn_a_committed_write_into_500() -> None:
    data = _post_fragment({**FRAGMENT_OK, "id": 7, "warnings": "disk nearly full"})
    assert data["id"] == 7
    assert data["warnings"] == "disk nearly full"


# ── POST /api/v1/journals ─────────────────────────────────────────────────

JOURNAL_OK = {
    "success": True,
    "id": "2026/12/life-index_2026-12-21_001",
    "journal_path": "Journals/2026/12/life-index_2026-12-21_001.md",
    "rel_path": "2026/12/life-index_2026-12-21_001.md",
    "write_outcome": "created",
    "index_status": "indexed",
    "needs_confirmation": False,
    "confirmation": None,
    "confirmation_message": None,
    "related_candidates": [],
    "attachments_processed": [{"rel_path": "attachments/a.png", "error": None}],
    "attachments_failed_count": 0,
    "location_auto_filled": True,
    "weather_auto_filled": False,
}


def _journal_form() -> dict[str, str]:
    return {
        "title": "A day out",
        "content": "We walked along the river.",
        "date": "2026-12-21",
        "location": "Riverside",
        "weather": "Cloudy",
        "topic": "work, life ,, music",
        "mood": "calm, tired",
        "people": "Ada, Grace",
        "project": "weekend",
        "abstract": "A walk.",
        "tags": "walk, river",
        "links": "https://example.com/a, https://example.com/b",
    }


def test_journal_happy_path_splits_lists_and_injects_no_net() -> None:
    runner = RecordingRunner([JOURNAL_OK])
    response = _client(runner).post(
        "/api/v1/journals",
        data=_journal_form(),
        files=[("files", ("a.png", PNG_BYTES, "image/png"))],
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["id"] == JOURNAL_OK["id"]
    assert data["journal_path"] == JOURNAL_OK["journal_path"]
    assert data["write_outcome"] == "created"
    assert data["index_status"] == "indexed"
    assert data["needs_confirmation"] is False
    assert data["attachments_failed_count"] == 0
    assert data["location_auto_filled"] is True
    assert data["weather_auto_filled"] is False
    assert data["retained_attachment_count"] == 0

    call = runner.calls[0]
    assert call["base_args"] == JOURNAL_BASE
    # journals writes are always offline-guarded at the CLI boundary
    assert call["extra_env"] == {"LIFE_INDEX_NO_NET": "1"}
    payload = call["payload"]
    assert payload["title"] == "A day out"
    assert payload["content"] == "We walked along the river."
    assert payload["date"] == "2026-12-21"
    assert payload["topic"] == ["work", "life", "music"]
    assert payload["mood"] == ["calm", "tired"]
    assert payload["people"] == ["Ada", "Grace"]
    assert payload["tags"] == ["walk", "river"]
    assert payload["links"] == ["https://example.com/a", "https://example.com/b"]
    assert payload["location"] == "Riverside"
    assert payload["project"] == "weekend"
    staged_path = payload["attachments"][0]["source_path"]
    assert not os.path.exists(staged_path)  # full success → cleaned
    _unlink_quiet(staged_path)


def test_journal_save_first_fields_preserved_verbatim() -> None:
    confirmation_payload = {
        **JOURNAL_OK,
        "needs_confirmation": True,
        "confirmation": {"kind": "related_entries"},
        "confirmation_message": "Pick related entries to link",
        "related_candidates": [
            {"id": "2026/12/life-index_2026-12-20_001", "reason": "same day"},
        ],
    }
    runner = RecordingRunner([confirmation_payload])
    response = _client(runner).post("/api/v1/journals", data=_journal_form())
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["needs_confirmation"] is True
    assert data["confirmation"] == {"kind": "related_entries"}
    assert data["confirmation_message"] == "Pick related entries to link"
    assert data["related_candidates"] == confirmation_payload["related_candidates"]


def test_journal_keeps_additive_cli_fields_without_host_paths() -> None:
    runner = RecordingRunner(
        [
            {
                **JOURNAL_OK,
                "additive_field": {"kept": [1, None]},
                "updated_indices": [r"D:\li\Journals\2026\12\index_2026-12.md"],
                # A route-owned key always wins over the raw CLI value.
                "retained_attachment_count": 99,
            }
        ]
    )
    response = _client(runner).post("/api/v1/journals", data=_journal_form())
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["additive_field"] == {"kept": [1, None]}
    assert data["updated_indices"] == ["Journals/2026/12/index_2026-12.md"]
    assert data["retained_attachment_count"] == 0


def test_journal_off_contract_cli_values_never_turn_a_committed_write_into_500() -> None:
    runner = RecordingRunner(
        [{**JOURNAL_OK, "needs_confirmation": "maybe", "related_candidates": {}}]
    )
    response = _client(runner).post("/api/v1/journals", data=_journal_form())
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["needs_confirmation"] == "maybe"
    assert data["related_candidates"] == {}


def test_journal_malformed_file_uri_in_additive_warnings_never_turns_write_into_500() -> None:
    runner = RecordingRunner(
        [{**JOURNAL_OK, "warnings": ["Unknown topic 'file://[' ignored"]}]
    )
    response = _client(runner).post("/api/v1/journals", data=_journal_form())
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["warnings"] == ["Unknown topic '<redacted-path>' ignored"]


def test_journal_partial_attachment_failure_cleans_only_succeeded() -> None:
    runner = RecordingRunner(
        [
            {
                **JOURNAL_OK,
                "attachments_processed": [
                    {"rel_path": "attachments/keep.png", "error": None},
                    {"rel_path": None, "error": "E0205 unreadable"},
                ],
                "attachments_failed_count": 1,
            }
        ]
    )
    response = _client(runner).post(
        "/api/v1/journals",
        data=_journal_form(),
        files=[
            ("files", ("keep.png", b"ok", "image/png")),
            ("files", ("broken.jpg", b"bad", "image/jpeg")),
        ],
    )
    assert response.status_code == 200
    data = response.json()["data"]
    source_paths = [a["source_path"] for a in runner.calls[0]["payload"]["attachments"]]
    assert data["attachments_failed_count"] == 1
    assert data["retained_attachment_count"] == 1
    assert not os.path.exists(source_paths[0])  # succeeded → cleaned
    assert os.path.exists(source_paths[1])  # failed → retained (zero dropped)
    _unlink_quiet(source_paths[1])


def test_journal_cli_error_retains_all_files_with_names_only() -> None:
    runner = RecordingRunner(
        [CLIError(1, "", _cli_envelope("E0001"), code="E0001")]
    )
    response = _client(runner).post(
        "/api/v1/journals",
        data=_journal_form(),
        files=[
            ("files", ("a.png", b"a", "image/png")),
            ("files", ("b.jpg", b"b", "image/jpeg")),
        ],
    )
    assert response.status_code == 400
    payload = response.json()
    assert payload["error"]["code"] == "E0001"
    source_paths = [a["source_path"] for a in runner.calls[0]["payload"]["attachments"]]
    for path in source_paths:
        assert os.path.exists(path)
    details = payload["error"]["details"]
    assert details["retained_attachment_count"] == 2
    assert details["retained_staged_paths"] == ["a.png", "b.jpg"]
    for path in source_paths:
        assert path not in response.text
        _unlink_quiet(path)


def test_journal_empty_content_returns_400() -> None:
    runner = RecordingRunner([])
    response = _client(runner).post(
        "/api/v1/journals",
        data={"title": "T", "content": "   "},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


def test_journal_remote_listener_blocks_windows_host_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "session-token")
    runner = RecordingRunner([])
    response = _client(runner).post(
        "/api/v1/journals",
        data={
            "title": "T",
            "content": "please import C:\\Users\\secret.txt into my journal",
        },
    )
    assert response.status_code == 400
    payload = response.json()
    assert payload["error"]["code"] == "REMOTE_LOCAL_PATH_BLOCKED"
    assert payload["error"]["details"] == {"fields": ["content"]}
    assert runner.calls == []  # blocked before any CLI invocation


def test_journal_remote_listener_blocks_unix_host_path_in_abstract(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "session-token")
    runner = RecordingRunner([])
    response = _client(runner).post(
        "/api/v1/journals",
        data={
            "title": "Reading notes",
            "content": "normal words",
            "abstract": "see /etc/passwd for context",
        },
    )
    assert response.status_code == 400
    payload = response.json()
    assert payload["error"]["code"] == "REMOTE_LOCAL_PATH_BLOCKED"
    assert payload["error"]["details"] == {"fields": ["abstract"]}
    assert runner.calls == []


def test_journal_remote_listener_allows_normal_text_and_https_urls(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "session-token")
    runner = RecordingRunner([JOURNAL_OK])
    response = _client(runner).post(
        "/api/v1/journals",
        data={
            "title": "Web finds",
            "content": (
                "Read https://example.com/photos/2026/09/06 today — "
                "not a local path, and 2026/09/06 is a date."
            ),
            "links": "https://example.com/related",
        },
    )
    assert response.status_code == 200
    assert runner.calls[0]["payload"]["content"].startswith("Read https://")
    staged = runner.calls[0]["payload"].get("attachments")
    assert staged is None


def test_journal_desktop_mode_does_not_invoke_remote_guard() -> None:
    # No public-link auth env in this test → desktop channel: local-looking
    # text is allowed (the CLI may legitimately archive local files).
    runner = RecordingRunner([JOURNAL_OK])
    response = _client(runner).post(
        "/api/v1/journals",
        data={"title": "T", "content": "copied from C:\\Users\\me\\note.txt"},
    )
    assert response.status_code == 200
    assert runner.calls


# ── PUT /api/v1/journals/{journal_id:path} ────────────────────────────────

JOURNAL_ID = "2026/12/life-index_2026-12-21_001"
EDIT_URI = f"/api/v1/journals/{JOURNAL_ID}"
EDIT_TARGET = f"Journals/{JOURNAL_ID}.md"


def test_journal_edit_happy_path_builds_set_flags() -> None:
    runner = RecordingRunner([{"success": True, "write_outcome": "edited"}])
    response = _client(runner).put(
        EDIT_URI,
        json={"title": "Renamed", "location": "Home", "tags": "a, b"},
    )
    assert response.status_code == 200
    assert response.json()["data"] == {"success": True, "write_outcome": "edited"}
    args = runner.calls[0]["args"]
    assert args[:3] == ["edit", "--journal", EDIT_TARGET]
    assert args[3:] == ["--set-title", "Renamed", "--set-location", "Home", "--set-tags", "a, b"]


def test_journal_edit_maps_e0505_to_409() -> None:
    runner = RecordingRunner(
        [CLIError(1, "", _cli_envelope("E0505"), code="E0505")]
    )
    response = _client(runner).put(EDIT_URI, json={"content_replace": "rewrite"})
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E0505"


def test_journal_edit_refuses_to_overwrite_a_body_changed_elsewhere() -> None:
    runner = RecordingRunner([{"data": {"content": "# T\n\n另一处刚写的新段落"}}])
    response = _client(runner).put(
        EDIT_URI,
        json={
            "title": "新标题",
            "contentReplace": "# 新标题\n\n旧正文",
            "expectedContent": "# T\n\n旧正文",
        },
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "EDIT_CONFLICT"
    assert [call["kind"] for call in runner.calls] == ["read"]  # nothing written


def test_journal_edit_writes_when_the_body_is_unchanged() -> None:
    runner = RecordingRunner([{"data": {"content": "旧正文"}}, {"success": True}])
    response = _client(runner).put(
        EDIT_URI, json={"contentReplace": "新正文", "expectedContent": "旧正文"}
    )
    assert response.status_code == 200
    assert [call["kind"] for call in runner.calls] == ["read", "json"]
    assert runner.calls[1]["args"][3:] == ["--replace-content", "新正文"]


def test_journal_edit_clears_optional_metadata_but_never_the_title() -> None:
    runner = RecordingRunner([{"success": True}])
    client = _client(runner)
    assert client.put(EDIT_URI, json={"abstract": "", "tags": ""}).status_code == 200
    assert runner.calls[0]["args"][3:] == ["--set-abstract", "", "--set-tags", ""]
    assert client.put(EDIT_URI, json={"title": " "}).status_code == 400
    assert len(runner.calls) == 1


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (r"D:\My Data\li\Journals\2026\12\a.md", "Journals/2026/12/a.md"),
        (r"已保存到：D:\li\Journals\2026\12\a.md", "已保存到：Journals/2026/12/a.md"),
        ("/home/u/li/attachments/2026/a b.jpg", "attachments/2026/a b.jpg"),
        ("Journals/2026/12/a.md", "Journals/2026/12/a.md"),
        ("https://example.com/Journals/z", "https://example.com/Journals/z"),
    ],
)
def test_write_responses_never_carry_host_paths(raw: str, expected: str) -> None:
    runner = RecordingRunner([{"journal_path": raw, "nested": [{"path": raw}]}])
    data = _client(runner).put(EDIT_URI, json={"title": "T"}).json()["data"]
    assert data == {"journal_path": expected, "nested": [{"path": expected}]}


def test_journal_edit_rejects_empty_patch() -> None:
    runner = RecordingRunner([])
    response = _client(runner).put(EDIT_URI, json={})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


def test_journal_edit_rejects_append_and_replace_together() -> None:
    runner = RecordingRunner([])
    response = _client(runner).put(
        EDIT_URI, json={"content_append": "more", "content_replace": "swap"}
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


def test_journal_edit_rejects_add_attachments_on_remote_listener(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "session-token")
    runner = RecordingRunner([])
    response = _client(runner).put(
        EDIT_URI,
        json={"title": "T", "add_attachments": ["C:\\Users\\me\\photo.png"]},
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "REMOTE_LOCAL_PATH_BLOCKED"
    assert runner.calls == []


def test_journal_edit_accepts_camel_case_aliases() -> None:
    runner = RecordingRunner([{"success": True}])
    response = _client(runner).put(
        EDIT_URI,
        json={"contentAppend": "appended", "addAttachments": ["/tmp/x.png"]},
    )
    assert response.status_code == 200
    args = runner.calls[0]["args"]
    assert args[3:] == [
        "--append-content",
        "appended",
        "--add-attachment",
        "/tmp/x.png",
    ]


def test_journal_edit_removes_attachments_by_reference() -> None:
    runner = RecordingRunner([{"success": True}])
    response = _client(runner).put(
        EDIT_URI, json={"removeAttachments": ["attachments/2026/12/a.jpg"]}
    )
    assert response.status_code == 200
    assert runner.calls[0]["args"][3:] == [
        "--remove-attachment",
        "attachments/2026/12/a.jpg",
    ]


def test_journal_edit_adds_and_removes_related_entries() -> None:
    runner = RecordingRunner([{"success": True}])
    added = "Journals/2026/12/life-index_2026-12-11_001.md"
    removed = "Journals/2026/12/life-index_2026-12-12_001.md"
    response = _client(runner).put(
        EDIT_URI,
        json={"addRelatedEntries": [added], "removeRelatedEntries": [removed]},
    )
    assert response.status_code == 200
    assert runner.calls[0]["args"][3:] == [
        "--add-related-entry",
        added,
        "--remove-related-entry",
        removed,
    ]


@pytest.mark.parametrize("bad", ["2026-13-40", "12/20", " "])
def test_journal_edit_refuses_an_impossible_date(bad: str) -> None:
    runner = RecordingRunner([])
    response = _client(runner).put(EDIT_URI, json={"date": bad})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


def test_journal_edit_with_files_is_one_write_and_cleans_up() -> None:
    seen: dict[str, bytes] = {}

    def outcome(call: dict[str, Any]) -> dict[str, Any]:
        for path in call["args"]:
            if "li-upload-" in path:
                seen[path] = Path(path).read_bytes()
        return {"success": True}

    runner = RecordingRunner([outcome])
    response = _client(runner).post(
        f"{EDIT_URI}/edit",
        data={"patch": json.dumps({"date": "2026-12-20", "removeAttachments": ["a.jpg"]})},
        files=[("files", ("海边.png", PNG_BYTES, "image/png"))],
    )
    assert response.status_code == 200
    assert len(runner.calls) == 1
    (staged,) = seen
    assert Path(staged).name == "海边.png"
    assert seen[staged] == PNG_BYTES
    assert runner.calls[0]["args"][3:] == [
        "--set-date",
        "2026-12-20",
        "--add-attachment",
        staged,
        "--remove-attachment",
        "a.jpg",
    ]
    assert not Path(staged).exists()


def test_journal_edit_with_files_keeps_them_when_the_cli_fails() -> None:
    runner = RecordingRunner([CLIError(1, "", _cli_envelope("E0100"), code="E0100")])
    response = _client(runner).post(
        f"{EDIT_URI}/edit", files=[("files", ("a.png", PNG_BYTES, "image/png"))]
    )
    staged = next(arg for arg in runner.calls[0]["args"] if "li-upload-" in arg)
    try:
        assert response.status_code >= 400
        assert response.json()["error"]["details"]["retained_attachment_count"] == 1
        assert Path(staged).exists()
        assert "li-upload-" not in response.text
    finally:
        cleanup_staged_files([staged])


def test_journal_edit_with_files_leaves_nothing_behind_when_refused(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    staged: list[StagedFile] = []

    def record(*args: Any, **kwargs: Any) -> StagedFile:
        staged.append(stage_upload_bytes(*args, **kwargs))
        return staged[-1]

    # The package re-exports ``router``, so a dotted string finds the APIRouter.
    module = importlib.import_module("backend.features.capture.router")
    monkeypatch.setattr(module, "stage_upload_bytes", record)
    client = _client(RecordingRunner([]))
    files = [("files", ("a.png", PNG_BYTES, "image/png"))]
    bad_date = client.post(
        f"{EDIT_URI}/edit", data={"patch": '{"date": "2026-13-40"}'}, files=files
    )
    assert bad_date.status_code == 400
    assert staged and not Path(staged[0].staged_path).exists()
    assert client.post(f"{EDIT_URI}/edit", data={"patch": "nope"}, files=files).status_code == 400
    assert len(staged) == 1


def test_journal_edit_accepts_uploads_from_a_remote_listener(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "session-token")
    runner = RecordingRunner([{"success": True}])
    response = _client(runner).post(
        f"{EDIT_URI}/edit", files=[("files", ("a.png", PNG_BYTES, "image/png"))]
    )
    assert response.status_code == 200


# ── POST /api/v1/journals/{journal_id:path}/confirm ───────────────────────


def test_journal_confirm_applies_opt_in_edit_flags() -> None:
    runner = RecordingRunner([{"success": True, "write_outcome": "edited"}])
    response = _client(runner).post(
        f"{EDIT_URI}/confirm",
        json={
            "location": "Home",
            "weather": "Sunny",
            "related_entries": [f"2026/12/20/{JOURNAL_ID}", "  2026/12/19/other  "],
        },
    )
    assert response.status_code == 200
    args = runner.calls[0]["args"]
    assert args[:3] == ["edit", "--journal", EDIT_TARGET]
    assert args[3:] == [
        "--set-location",
        "Home",
        "--set-weather",
        "Sunny",
        "--set-related-entries",
        f"2026/12/20/{JOURNAL_ID},2026/12/19/other",
    ]


def test_journal_confirm_with_location_only() -> None:
    runner = RecordingRunner([{"success": True}])
    response = _client(runner).post(f"{EDIT_URI}/confirm", json={"location": "Office"})
    assert response.status_code == 200
    assert runner.calls[0]["args"][3:] == ["--set-location", "Office"]


def test_journal_confirm_rejects_empty_payload() -> None:
    runner = RecordingRunner([])
    response = _client(runner).post(f"{EDIT_URI}/confirm", json={})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


def test_journal_confirm_maps_cli_error() -> None:
    runner = RecordingRunner(
        [CLIError(1, "", _cli_envelope("JOURNAL_PATH_INVALID"), code="JOURNAL_PATH_INVALID")]
    )
    response = _client(runner).post(f"{EDIT_URI}/confirm", json={"location": "Home"})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "JOURNAL_PATH_INVALID"



# ── related_candidates path normalization & host-path scrubbing ───────────


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (
            r"D:\ExampleUser\Life-Index\Journals\2026\11\life-index_2026-11-21_001.md",
            "Journals/2026/11/life-index_2026-11-21_001.md",
        ),
        (
            r"\\nas\share\Life-Index\Journals\2026\11\life-index_2026-11-21_001.md",
            "Journals/2026/11/life-index_2026-11-21_001.md",
        ),
        (
            "/Users/alice/Life-Index/Journals/2026/11/life-index_2026-11-21_001.md",
            "Journals/2026/11/life-index_2026-11-21_001.md",
        ),
        (
            "/home/alice/archive/2026/11/life-index_2026-11-21_001.md",
            "2026/11/life-index_2026-11-21_001.md",
        ),
        (
            "Journals/2026/11/life-index_2026-11-21_001.md",
            "Journals/2026/11/life-index_2026-11-21_001.md",
        ),
        (
            "./2026/11/life-index_2026-11-21_001.md",
            "2026/11/life-index_2026-11-21_001.md",
        ),
        (
            "2026/11/life-index_2026-11-21_001.md",
            "2026/11/life-index_2026-11-21_001.md",
        ),
    ],
)
def test_normalize_archive_rel_path_handles_host_and_relative(raw: str, expected: str) -> None:
    assert _normalize_archive_rel_path(raw) == expected
    assert "ExampleUser" not in expected


def test_create_journal_normalizes_related_candidates_and_scrubs_host_paths() -> None:
    payload = {
        **JOURNAL_OK,
        "needs_confirmation": True,
        "related_candidates": [
            {
                "rel_path": r"D:\ExampleUser\Life-Index\Journals\2026\11\life-index_2026-11-21_001.md",
                "path": r"D:\ExampleUser\Life-Index\Journals\2026\11\life-index_2026-11-21_001.md",
                "title": "Abs path candidate",
            },
            {
                "path": "/Users/alice/Life-Index/Journals/2026/11/life-index_2026-11-22_001.md",
                "title": "Path-only candidate",
            },
            {
                "rel_path": "2026/11/life-index_2026-11-23_001.md",
                "path": r"D:\ExampleUser\Life-Index\Journals\2026\11\life-index_2026-11-23_001.md",
                "title": "Relative rel_path with host path",
            },
        ],
    }
    runner = RecordingRunner([payload])
    response = _client(runner).post("/api/v1/journals", data=_journal_form())
    assert response.status_code == 200
    candidates = response.json()["data"]["related_candidates"]
    assert candidates[0]["rel_path"] == "Journals/2026/11/life-index_2026-11-21_001.md"
    assert candidates[1]["rel_path"] == "Journals/2026/11/life-index_2026-11-22_001.md"
    assert candidates[2]["rel_path"] == "2026/11/life-index_2026-11-23_001.md"
    serialized = json.dumps(candidates, ensure_ascii=False)
    assert "ExampleUser" not in serialized
    assert "D:\\" not in serialized
    assert "/Users/alice" not in serialized
    for cand in candidates:
        if "path" in cand:
            assert not cand["path"].startswith("/")
            assert not is_host_absolute_path(cand["path"])


def test_confirm_journal_normalizes_host_related_entries_before_cli() -> None:
    runner = RecordingRunner([{"success": True, "write_outcome": "edited"}])
    response = _client(runner).post(
        f"{EDIT_URI}/confirm",
        json={
            "related_entries": [
                r"D:\ExampleUser\Life-Index\Journals\2026\11\life-index_2026-11-21_001.md",
                "/Users/alice/Life-Index/Journals/2026/11/life-index_2026-11-22_001.md",
                " 2026/11/life-index_2026-11-23_001.md ",
            ]
        },
    )
    assert response.status_code == 200
    args = runner.calls[0]["args"]
    related_arg = args[args.index("--set-related-entries") + 1]
    assert related_arg == (
        "Journals/2026/11/life-index_2026-11-21_001.md,"
        "Journals/2026/11/life-index_2026-11-22_001.md,"
        "2026/11/life-index_2026-11-23_001.md"
    )
    assert "ExampleUser" not in related_arg
    assert "/Users/alice" not in related_arg


# ── Delete / Restore / Late-retry deleted guard (CLI §4.6) ────────────────


def test_fragment_capture_forwards_deleted_flag_on_late_retry() -> None:
    runner = RecordingRunner(
        [
            {
                "success": True,
                "id": "frag-1",
                "rel_path": "Journals/2026/12/life-index_2026-12-24_001.md",
                "date": "2026-12-24",
                "deduplicated": True,
                "deleted": True,
                "write_outcome": "skipped",
                "index_status": "skipped",
            }
        ]
    )
    response = _client(runner).post(
        "/api/v1/fragments",
        data={
            "text": "late retry",
            "expressed_at": "2026-12-24T10:00:00+08:00",
            "date": "2026-12-24",
            "source_channel": "gui",
            "source_message_id": "msg-1",
        },
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["deduplicated"] is True
    assert data["deleted"] is True


def test_journal_delete_preview_uses_read_path_and_scrubs_host_path() -> None:
    runner = RecordingRunner(
        [
            {
                "success": True,
                "schema_version": "m16.journal.v1",
                "data": {
                    "rel_path": "Journals/2026/12/life-index_2026-12-24_001.md",
                    "path": r"D:\ExampleUser\Life-Index\Journals\2026\12\life-index_2026-12-24_001.md",
                    "title": "Walk",
                    "file_sha256": "abc123",
                    "attachments": {"moves": ["attachments/2026/12/a.png"], "kept": []},
                    "referenced_by": [],
                    "recoverable": True,
                    "dry_run": True,
                    "applied": False,
                },
            }
        ]
    )
    response = _client(runner).post("/api/v1/journals/2026/12/life-index_2026-12-24_001/delete/preview")
    assert response.status_code == 200
    assert runner.calls[0]["kind"] == "read"
    assert runner.calls[0]["args"] == [
        "journal",
        "delete",
        "--path",
        "Journals/2026/12/life-index_2026-12-24_001.md",
        "--dry-run",
        "--json",
    ]
    data = response.json()["data"]
    assert "path" not in data
    assert data["file_sha256"] == "abc123"


def test_journal_delete_apply_and_content_changed_mapping() -> None:
    runner = RecordingRunner(
        [
            CLIError(
                1,
                "",
                _cli_envelope("JOURNAL_CONTENT_CHANGED", "changed"),
                code="JOURNAL_CONTENT_CHANGED",
            )
        ]
    )
    response = _client(runner).post(
        "/api/v1/journals/2026/12/life-index_2026-12-24_001/delete",
        json={"expected_sha256": "stale-sha"},
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "JOURNAL_CONTENT_CHANGED"
    assert runner.calls[0]["kind"] == "json"
    assert runner.calls[0]["args"] == [
        "journal",
        "delete",
        "--path",
        "Journals/2026/12/life-index_2026-12-24_001.md",
        "--apply",
        "--expected-sha256",
        "stale-sha",
        "--json",
    ]


def test_journal_restore_preserves_target_exists_attachment_detail() -> None:
    runner = RecordingRunner(
        [
            CLIError(
                1,
                "",
                json.dumps(
                    {
                        "success": False,
                        "error": {
                            "code": "JOURNAL_RESTORE_TARGET_EXISTS",
                            "message": "exists",
                            "details": {"attachment": "attachments/2026/12/photo.jpg"},
                        },
                    }
                ),
                code="JOURNAL_RESTORE_TARGET_EXISTS",
                details={"attachment": "attachments/2026/12/photo.jpg"},
            )
        ]
    )
    response = _client(runner).post(
        "/api/v1/journals/2026/12/life-index_2026-12-24_001/restore",
        json={"dry_run": False},
    )
    assert response.status_code == 409
    err = response.json()["error"]
    assert err["code"] == "JOURNAL_RESTORE_TARGET_EXISTS"
    assert err["details"] == {"attachment": "attachments/2026/12/photo.jpg"}


def test_journal_delete_rejects_path_traversal() -> None:
    runner = RecordingRunner([])
    response = _client(runner).post("/api/v1/journals/2026/%2e%2e/secret/delete/preview")
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


@pytest.mark.parametrize(
    ("method", "uri", "payload"),
    [
        ("PUT", "/api/v1/journals/2026/%2e%2e/secret", {"title": "T"}),
        ("PUT", "/api/v1/journals/C:secret", {"title": "T"}),
        ("POST", "/api/v1/journals/2026/%2e%2e/secret/confirm", {"location": "Home"}),
        ("POST", "/api/v1/journals/C:secret/delete/preview", None),
    ],
)
def test_journal_routes_reject_traversal_and_drive_relative_paths(
    method: str, uri: str, payload: dict[str, Any] | None
) -> None:
    runner = RecordingRunner([])
    response = _client(runner).request(method, uri, json=payload)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


def test_journal_delete_scrubs_nested_host_paths_in_payload_and_error_details() -> None:
    runner = RecordingRunner(
        [
            CLIError(
                1,
                "",
                json.dumps(
                    {
                        "success": False,
                        "error": {
                            "code": "JOURNAL_DELETE_FAILED",
                            "message": "failed",
                            "details": {
                                "path": r"D:\SecretUser\Life-Index\.trash\manifest.json",
                                "nested": {
                                    "path": "/Users/alice/private/a.md",
                                    "location": r"D:\SecretUser\Temp\lockfile.tmp",
                                },
                            },
                        },
                    }
                ),
                code="JOURNAL_DELETE_FAILED",
                details={
                    "path": r"D:\SecretUser\Life-Index\.trash\manifest.json",
                    "nested": {
                        "path": "/Users/alice/private/a.md",
                        "location": r"D:\SecretUser\Temp\lockfile.tmp",
                    },
                },
            )
        ]
    )
    response = _client(runner).post(
        "/api/v1/journals/2026/12/life-index_2026-12-24_001/delete",
        json={"expected_sha256": "abc"},
    )
    assert response.status_code == 500
    assert "SecretUser" not in response.text
    assert "/Users/alice" not in response.text
    details = response.json()["error"]["details"]
    assert "path" not in details
    assert "path" not in details["nested"]
    assert details["nested"]["location"] == "<redacted-path>"


def test_journal_edit_with_files_cleans_staged_files_when_precheck_cli_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    staged: list[StagedFile] = []

    def record(*args: Any, **kwargs: Any) -> StagedFile:
        staged.append(stage_upload_bytes(*args, **kwargs))
        return staged[-1]

    module = importlib.import_module("backend.features.capture.router")
    monkeypatch.setattr(module, "stage_upload_bytes", record)
    runner = RecordingRunner(
        [
            CLIError(
                1,
                "",
                _cli_envelope("JOURNAL_NOT_FOUND", "missing"),
                code="JOURNAL_NOT_FOUND",
            )
        ]
    )
    response = _client(runner).post(
        f"{EDIT_URI}/edit",
        data={
            "patch": json.dumps(
                {"contentReplace": "new body", "expectedContent": "old body"}
            )
        },
        files=[("files", ("a.png", PNG_BYTES, "image/png"))],
    )
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "JOURNAL_NOT_FOUND"
    assert [call["kind"] for call in runner.calls] == ["read"]
    assert staged and not Path(staged[0].staged_path).exists()
