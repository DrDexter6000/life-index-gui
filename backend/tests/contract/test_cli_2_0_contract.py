"""Real-CLI v2.1.0 end-to-end sandbox contract suite for the GUI 1.0 backend.

Every test drives the real FastAPI app (:data:`backend.main.app`) through
``TestClient`` while the REAL ``life-index`` CLI (repo version >= 2.1.0)
executes underneath, confined to an isolated per-test sandbox:
``backend/conftest.py``'s autouse fixture pins
``LIFE_INDEX_VALIDATION_MODE=1`` / ``LIFE_INDEX_NO_NET=1`` and a fresh
temporary ``LIFE_INDEX_DATA_DIR`` per test, and this module additionally
removes every public-link auth variable so the backend is in desktop mode.

Gating: the module runs ONLY when ``LIFE_INDEX_CLI`` is set (or
``LIFE_INDEX_RUN_REAL_CLI_TESTS=1``) — e.g. via ``.dev/test-backend.ps1`` —
so the default ``python -m pytest backend -q`` skips it cleanly with 0
failures.  ``backend/conftest.py``'s collection guard adds the same skip for
``backend/tests/contract/`` items as a second safety layer.

Contract references (``D:\\…\\life-index\\docs\\GUI_2_0_CONTRACT.md``):
fragment dedupe replay §3, zero-dropped-photos §3.2, fragment immutability
(E0505), attachment media variants/range §5.1, attachment inspect §5.2,
strict 3-state backlinks §4.2, write hot-path index refresh §4.5.
"""

from __future__ import annotations

import json
import os
import struct
import uuid
import zlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.core.contracts import MIN_CLI_REPO_VERSION, is_version_at_least
from backend.main import app

client = TestClient(app)

_BACKLINK_STATES = {"index_missing", "empty", "linked"}

_FRAGMENT_TEXT = "今天在西湖边散步，阳光很好"
_CAPTURED_AT = "2026-12-21T15:30:00+08:00"
_ARCHIVE_DATE = "2026-12-21"
_SOURCE_CHANNEL = "gui-contract-test"

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _real_cli_enabled() -> bool:
    """True when the real-CLI contract gate is explicitly enabled."""
    return bool(
        os.environ.get("LIFE_INDEX_CLI")
        or os.environ.get("LIFE_INDEX_RUN_REAL_CLI_TESTS") == "1"
    )


pytestmark = pytest.mark.skipif(
    not _real_cli_enabled(),
    reason=(
        "Set LIFE_INDEX_CLI or LIFE_INDEX_RUN_REAL_CLI_TESTS=1 to run "
        "real CLI v2.1.0 contract tests"
    ),
)


@pytest.fixture(autouse=True)
def _desktop_mode_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """Force the desktop (local) channel posture for every request.

    ``backend/conftest.py`` already pins the data sandbox; the backend flips
    into remote-listener mode when ANY public-link auth variable is set, so
    they are removed here to keep the suite in desktop mode fail-closed.
    """
    for key in (
        "LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED",
        "LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN",
        "LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE",
        "LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT",
    ):
        monkeypatch.delenv(key, raising=False)


# ── stdlib-only minimal valid PNG (no Pillow) ─────────────────────────────


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def _png_bytes(width: int = 1, height: int = 1) -> bytes:
    """Build a minimal valid 8-bit truecolor PNG from stdlib only."""
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    raw = b"".join(b"\x00" + b"\x30\x58\xa8" * width for _ in range(height))
    return (
        _PNG_SIGNATURE
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(raw))
        + _png_chunk(b"IEND", b"")
    )


# ── capture helpers (each test seeds its own sandbox) ─────────────────────


def _fragment_form(**overrides: str) -> dict[str, str]:
    form = {
        "text": _FRAGMENT_TEXT,
        "expressed_at": _CAPTURED_AT,
        "date": _ARCHIVE_DATE,
        "source_channel": _SOURCE_CHANNEL,
        "source_message_id": uuid.uuid4().hex,
        "place_json": json.dumps(
            {
                "lat": 30.25,
                "lon": 120.15,
                "from": "device",
                "observed_at": _CAPTURED_AT,
            }
        ),
    }
    form.update(overrides)
    return form


def _capture_fragment(
    files: list[tuple[str, tuple[str, bytes, str]]] | None = None,
    **overrides: str,
) -> dict:
    """POST one fragment and return its ``data`` payload (asserts 200/ok)."""
    res = client.post("/api/v1/fragments", data=_fragment_form(**overrides), files=files)
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True, payload
    return payload["data"]


def _write_journal(
    files: list[tuple[str, tuple[str, bytes, str]]] | None = None,
    **overrides: str,
) -> dict:
    """POST one structured journal (Save-First) and return its ``data``."""
    form = {
        "title": "西湖漫步",
        "content": "西湖边的梧桐叶落了一地，天色微凉，湖水在阳光下泛着光。",
        "date": _ARCHIVE_DATE,
        "tags": "散步,杭州",
        "location": "Hangzhou",
        "weather": "晴",
    }
    form.update(overrides)
    res = client.post("/api/v1/journals", data=form, files=files)
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True, payload
    return payload["data"]


def _seed_fragment_and_journal() -> tuple[dict, dict]:
    """Write one photo fragment + one structured journal into the sandbox."""
    photo = _png_bytes(1, 1)
    fragment = _capture_fragment(files=[("files", ("photo.png", photo, "image/png"))])
    journal = _write_journal(
        files=[("files", ("journal-photo.png", photo, "image/png"))]
    )
    return fragment, journal


def _assert_backlink_state_consistent(data: dict) -> None:
    """Strict 3-state contract: annotate, never coerce ``None`` into ``[]``.

    Reproduces ``backend.core.contracts.classify_backlinks`` semantics from
    the raw CLI facts so a backend-side coercion cannot slip through: a
    ``backlinked_by`` of ``None`` (or a missing relation index) must surface
    as ``index_missing``, an empty list as ``empty``, a non-empty list as
    ``linked``.
    """
    state = data.get("backlink_state")
    assert state in _BACKLINK_STATES
    backlinked_by = data.get("backlinked_by")
    if backlinked_by is None:
        # The sharpest anti-coercion check: [] would classify as "empty",
        # so "index_missing" is only reachable with a truthful None.
        assert state == "index_missing"
    elif isinstance(backlinked_by, list):
        assert state == ("empty" if not backlinked_by else "linked")


def _journal_store_subpath(rel_path: str) -> str:
    """Convert a CLI ``rel_path`` into the edit route's ``{journal_id:path}``.

    ``PUT /api/v1/journals/{journal_id}`` targets ``Journals/{journal_id}.md``
    in the archive (see ``journal_edit_args``), so the segment must be the
    journal-store subpath — the bare 32-hex entry id alone does NOT address
    the file (files are ``Journals/YYYY/MM/life-index_<date>_<seq>.md``).
    """
    parts = rel_path.split("/")
    if parts and parts[0] == "Journals":
        parts = parts[1:]
    assert parts and parts[-1].endswith(".md"), rel_path
    parts[-1] = parts[-1][: -len(".md")]
    return "/".join(parts)


def _archive_relative_path(rel_path: str) -> str:
    """Strip the CLI's leading ``../`` segments from an attachment rel_path.

    The CLI reports archived attachments relative to the entry directory
    (e.g. ``../../../attachments/2026/12/x.png``).  Passing dot segments in a
    URL lets httpx normalize them away, which silently reroutes the request
    off the ``/api/v1/media/*`` feature routes — media URLs must use the
    archive-relative form, which the CLI media/inspect contract accepts too.
    """
    parts = rel_path.split("/")
    while parts and parts[0] in ("..", "."):
        parts.pop(0)
    return "/".join(parts)


# ── 1. startup handshake ──────────────────────────────────────────────────


def test_system_handshake_ok_with_real_cli_v2() -> None:
    """GET /api/v1/system/handshake: compatible CLI v2+ with structured health.

    On an isolated fresh sandbox the real CLI's ``health`` always reports
    ``data.status == "degraded"`` (``entity_graph`` "not found" chronic-debt
    warning plus ``virtual_env``), so the handshake's closed set here is
    ``ok``/``degraded`` — never ``incompatible``/``unavailable``.
    """
    res = client.get("/api/v1/system/handshake")
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert data["status"] in {"ok", "degraded"}
    assert data["compatible"] is True
    assert data["upgrade_required"] is False
    assert data["health_status"] in {"healthy", "degraded"}
    assert isinstance(data["checks"], list) and data["checks"]
    if data["status"] == "degraded":
        # Degraded comes from the health payload itself, not a broken probe.
        assert data["error"] is None
    # The GUI floor is the repo-version SSOT (2.1.0): a live CLI below it must
    # never pass this suite.
    assert is_version_at_least(data.get("repo_version"), MIN_CLI_REPO_VERSION)
    assert data.get("minimum_repo_version") == MIN_CLI_REPO_VERSION == "2.1.0"
    # onboarding_schema_version is display metadata, separated from the
    # product version comparison (handshake contract §1.2).
    assert "onboarding_schema_version" in data


# ── 2. fragment capture, idempotent replay, unapplied, E0206, reply-to ────


def test_fragment_capture_dedupe_conflict_and_reply_to() -> None:
    """POST /api/v1/fragments: idempotency key + zero-dropped-photos + E0206."""
    photo_1x1 = _png_bytes(1, 1)
    photo_2x2 = _png_bytes(2, 2)
    mutation_id = uuid.uuid4().hex

    first = _capture_fragment(
        files=[("files", ("photo.png", photo_1x1, "image/png"))],
        source_message_id=mutation_id,
    )
    assert first["deduplicated"] is False
    assert first["unapplied_attachments_count"] == 0
    assert first["stored_text"] == _FRAGMENT_TEXT
    assert first["attachments"], "archived photo must be reported"
    fragment_id = first["id"]
    assert fragment_id

    # The stored fragment is immediately readable via the reader surface.
    res = client.get("/api/v1/reader/journal", params={"rel_path": first["rel_path"]})
    assert res.status_code == 200, res.text
    read_payload = res.json()
    assert read_payload["ok"] is True
    entry = read_payload["data"]
    assert entry.get("entry_kind") == "fragment"
    assert _FRAGMENT_TEXT in (entry.get("content") or "")
    _assert_backlink_state_consistent(entry)

    # Exact idempotent replay: same channel + message_id + text, no new photo.
    replay = _capture_fragment(source_message_id=mutation_id)
    assert replay["deduplicated"] is True
    assert replay["id"] == fragment_id

    # Same key + same text but DIFFERENT photo bytes: the stored fragment is
    # never rewritten (deduplicated=True) and the incoming photo is never
    # silently dropped — the CLI names its staged source path and the staged
    # file stays on disk (contract §3.2).  The test owns the temp file and
    # removes it in the finally block below.
    unapplied_paths: list[str] = []
    try:
        res = client.post(
            "/api/v1/fragments",
            data=_fragment_form(source_message_id=mutation_id),
            files=[("files", ("photo-2x2.png", photo_2x2, "image/png"))],
        )
        assert res.status_code == 200, res.text
        payload = res.json()
        assert payload["ok"] is True
        replay_with_photo = payload["data"]
        assert replay_with_photo["deduplicated"] is True
        assert replay_with_photo["unapplied_attachments_count"] > 0
        assert replay_with_photo.get("dedupe_warning")
        raw_unapplied = replay_with_photo.get("unapplied_attachments") or []
        unapplied_paths = [
            path
            for path in raw_unapplied
            if isinstance(path, str)
            and Path(path).parent.name.startswith("li-upload-")
        ]
        assert len(unapplied_paths) == replay_with_photo["unapplied_attachments_count"]
        for staged in unapplied_paths:
            assert Path(staged).is_file(), f"staged upload was dropped: {staged}"
        assert replay_with_photo["retained_attachment_count"] == len(unapplied_paths)
    finally:
        for staged in unapplied_paths:
            try:
                os.unlink(staged)
                Path(staged).parent.rmdir()
            except OSError:
                pass

    # Same key, different body: hard conflict, never overwritten.
    res = client.post(
        "/api/v1/fragments",
        data=_fragment_form(
            source_message_id=mutation_id, text="今天在断桥看到人山人海"
        ),
    )
    assert res.status_code == 409, res.text
    conflict = res.json()
    assert conflict["ok"] is False
    assert conflict["error"]["code"] == "E0206"

    # Follow-up fragment replying to the stored fragment.
    follow_up = _capture_fragment(
        source_message_id=uuid.uuid4().hex,
        text="收到，我也想去",
        reply_to_json=json.dumps([{"id": fragment_id}]),
    )
    assert follow_up["id"]


# ── 3. save-first journal write & edit boundaries ─────────────────────────


def test_journal_save_first_write_and_edit_boundaries() -> None:
    """POST /v1/journals archives cleanly; PUT boundary: fragment body frozen."""
    photo = _png_bytes(1, 1)
    journal = _write_journal(files=[("files", ("photo.png", photo, "image/png"))])
    journal_id = journal["id"]
    assert journal_id
    assert journal["attachments_failed_count"] == 0
    processed = journal.get("attachments_processed") or []
    assert processed, "the journal photo must be archived, not dropped"
    assert not processed[0].get("error")
    assert processed[0].get("rel_path")

    # A new-form fragment's body is immutable: content edits conflict 409.
    # The edit route addresses files by journal-store subpath, so the
    # fragment's own rel_path is the locator (its bare 32-hex id is not).
    fragment = _capture_fragment()
    res = client.put(
        f"/api/v1/journals/{_journal_store_subpath(fragment['rel_path'])}",
        json={"contentReplace": "试图改写碎片正文"},
    )
    assert res.status_code == 409, res.text
    body = res.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "E0505"

    # Structured journal metadata edits succeed. The journal write response
    # carries no entry-level rel_path, so the locator comes from the reader
    # surface (items carry rel_path); the CLI refuses a location change
    # without its paired weather (E0504), so both travel together.
    res = client.get("/api/v1/reader/entries")
    assert res.status_code == 200, res.text
    entries_items = res.json()["data"].get("items") or []
    journal_item = next(
        (
            item
            for item in entries_items
            if isinstance(item, dict) and item.get("id") == journal_id
        ),
        None,
    )
    assert journal_item is not None and journal_item.get("rel_path")
    res = client.put(
        f"/api/v1/journals/{_journal_store_subpath(journal_item['rel_path'])}",
        json={
            "title": "西湖漫步（改）",
            "tags": "散步,西湖",
            "location": "杭州·西湖",
            "weather": "晴",
        },
    )
    assert res.status_code == 200, res.text
    edited = res.json()
    assert edited["ok"] is True


# ── 4. reader surfaces ────────────────────────────────────────────────────


def test_reader_entries_journal_and_batch_get() -> None:
    """Reader surfaces return both entry kinds with strict backlink states."""
    fragment, journal = _seed_fragment_and_journal()
    expected_ids = {fragment["id"], journal["id"]}

    res = client.get("/api/v1/reader/entries", params={"include_digests": "true"})
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    data = payload["data"]
    items = data.get("items") or []
    assert isinstance(data.get("digests"), list)

    def _find(entry_id: str, rel_path: str | None) -> dict | None:
        for item in items:
            if not isinstance(item, dict):
                continue
            if item.get("id") == entry_id or (
                rel_path and item.get("rel_path") == rel_path
            ):
                return item
        return None

    fragment_item = _find(fragment["id"], fragment["rel_path"])
    journal_item = _find(journal["id"], journal.get("rel_path"))
    assert fragment_item is not None, "fragment must appear in reader/entries"
    assert journal_item is not None, "journal must appear in reader/entries"
    assert fragment_item.get("entry_kind") == "fragment"
    assert journal_item.get("entry_kind") == "journal"

    # The journal write response carries no entry-level rel_path, so this
    # lookup goes through the entry_id locator (journal get --id contract).
    res = client.get("/api/v1/reader/journal", params={"entry_id": journal["id"]})
    assert res.status_code == 200, res.text
    read_payload = res.json()
    assert read_payload["ok"] is True
    journal_entry = read_payload["data"]
    _assert_backlink_state_consistent(journal_entry)

    res = client.post(
        "/api/v1/reader/batch-get",
        json={"entry_ids": [fragment["id"], journal["id"]]},
    )
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    batch_items = payload["data"].get("items") or []
    assert expected_ids <= {item.get("id") for item in batch_items if isinstance(item, dict)}
    for item in batch_items:
        if isinstance(item, dict):
            _assert_backlink_state_consistent(item)


# ── 5. media streaming & inspect ──────────────────────────────────────────


def test_media_streaming_and_inspect() -> None:
    """Attachment bytes stream losslessly with variants, range, and m18 facts."""
    photo = _png_bytes(1, 1)
    journal = _write_journal(files=[("files", ("photo.png", photo, "image/png"))])
    processed = journal.get("attachments_processed") or []
    assert processed and processed[0].get("rel_path")
    rel_path = _archive_relative_path(processed[0]["rel_path"])
    assert rel_path.startswith("attachments/")

    # original: exact lossless bytes
    res = client.get(f"/api/v1/media/file/{rel_path}")
    assert res.status_code == 200, res.text
    assert res.content == photo
    assert res.headers["x-life-index-attachment-variant"] == "original"
    assert res.headers.get("content-type", "").startswith("image/")

    # original + byte range: 206 with the first 16 bytes (PNG header slice)
    res = client.get(
        f"/api/v1/media/file/{rel_path}", headers={"Range": "bytes=0-15"}
    )
    assert res.status_code == 206, res.text
    assert len(res.content) == 16
    assert res.content == photo[:16]
    assert res.content.startswith(_PNG_SIGNATURE)
    assert res.headers.get("content-range")

    # thumbnail / preview derivatives render on real image bytes
    res = client.get(
        f"/api/v1/media/file/{rel_path}",
        params={"variant": "thumbnail", "max_px": 160},
    )
    assert res.status_code == 200, res.text
    assert len(res.content) > 0
    assert res.headers["x-life-index-attachment-variant"] == "thumbnail"

    res = client.get(
        f"/api/v1/media/file/{rel_path}",
        params={"variant": "preview", "max_px": 1400},
    )
    assert res.status_code == 200, res.text
    assert len(res.content) > 0
    assert res.headers["x-life-index-attachment-variant"] == "preview"

    # missing attachment: closed error envelope, not a bare 500
    res = client.get("/api/v1/media/file/Journals/2026/12/Attachments/does-not-exist.png")
    assert res.status_code == 404, res.text
    assert res.json()["error"]["code"] == "ATTACHMENT_NOT_FOUND"

    # inspect: real m18.attachment-inspect.v1 file/image facts
    res = client.get(f"/api/v1/media/inspect/{rel_path}")
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert "file" in data
    assert "image" in data


# ── 6. search & index tree ────────────────────────────────────────────────


def test_search_and_index_tree_navigation() -> None:
    """Writes are immediately searchable; index-tree schemas are m31."""
    fragment, journal = _seed_fragment_and_journal()

    # The journal write response carries no entry-level rel_path; take the
    # authoritative one from the reader surface.
    res = client.get("/api/v1/reader/entries")
    assert res.status_code == 200, res.text
    entries_items = res.json()["data"].get("items") or []
    journal_rel_path = next(
        (
            item.get("rel_path")
            for item in entries_items
            if isinstance(item, dict) and item.get("id") == journal["id"]
        ),
        None,
    )
    assert journal_rel_path, "reader/entries must expose the journal rel_path"

    res = client.post("/api/v1/search/query", json={"query": "西湖"})
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert data["compact"] is True
    results = data.get("results") or []
    assert results, "search must find the freshly written entries"
    assert data.get("total", 0) >= 1
    # Compact result items are entry pointers keyed by rel_path (no id).
    matched_paths = {item.get("rel_path") for item in results if isinstance(item, dict)}
    assert {fragment["rel_path"], journal_rel_path} <= matched_paths

    res = client.get(
        "/api/v1/search/index-tree/discover",
        params={"date_from": "2026-12", "date_to": "2026-12"},
    )
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    assert payload["data"]["schema_version"] == "m31.index_tree.v1"

    res = client.post(
        "/api/v1/search/index-tree/navigate",
        json={"date_from": "2026-12", "date_to": "2026-12"},
    )
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    tree = payload["data"]
    assert tree["schema_version"] == "m31.index_tree.v1"
    tree_data = tree["data"]
    assert isinstance(tree_data.get("entries"), list)
    assert isinstance(tree_data.get("digests"), list)
    entries_dump = json.dumps(tree_data["entries"], ensure_ascii=False)
    assert fragment["id"] in entries_dump or fragment["rel_path"] in entries_dump
    assert journal["id"] in entries_dump or journal_rel_path in entries_dump


# ── 7. brief & heatmap ────────────────────────────────────────────────────


def test_brief_views_and_heatmap() -> None:
    """brief.v1 day/session views and the monthly heatmap reflect activity."""
    _seed_fragment_and_journal()

    res = client.get("/api/v1/brief", params={"view": "day", "date": _ARCHIVE_DATE})
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    assert payload["data"]["schema_version"] == "brief.v1"
    assert "incomplete_sections" in payload["data"]

    res = client.get("/api/v1/brief", params={"view": "session"})
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    assert payload["data"]["schema_version"] == "brief.v1"

    res = client.get("/api/v1/brief/heatmap", params={"month": "2026-12"})
    assert res.status_code == 200, res.text
    payload = res.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert data["month"] == "2026-12"
    day = next(
        (item for item in data.get("days", []) if item.get("date") == _ARCHIVE_DATE),
        None,
    )
    assert day is not None, "heatmap must reflect activity on 2026-12-21"
    assert day["count"] >= 1
    assert data["active_days"] >= 1


# ── 8. Handoffs 007 & 008 (attachment search + fragment incremental edit) ─


def test_search_has_attachments_and_attachment_count_contract() -> None:
    """007: filter-only search --has-attachments returns attached entries with accurate count."""
    fragment_res = client.post("/api/v1/fragments", data=_fragment_form(text="纯文字无附件碎片"))
    assert fragment_res.status_code == 200, fragment_res.text
    fragment_rel_path = fragment_res.json()["data"]["rel_path"]

    journal_res = client.post(
        "/api/v1/journals",
        data={
            "title": "带图游记契约测试",
            "content": "西湖边拍了一张照片。",
            "date": _ARCHIVE_DATE,
            "topic": "life",
        },
        files=[("files", ("lake.png", _png_bytes(4, 4), "image/png"))],
    )
    assert journal_res.status_code == 200, journal_res.text
    journal_id = journal_res.json()["data"]["id"]

    entries_res = client.get("/api/v1/reader/entries")
    assert entries_res.status_code == 200, entries_res.text
    journal_rel_path = next(
        (
            item.get("rel_path")
            for item in (entries_res.json()["data"].get("items") or [])
            if isinstance(item, dict) and item.get("id") == journal_id
        ),
        None,
    )
    assert journal_rel_path

    search_res = client.post(
        "/api/v1/search/query",
        json={"has_attachments": True, "limit": 20},
    )
    assert search_res.status_code == 200, search_res.text
    results = search_res.json()["data"]["results"]
    by_path = {item["rel_path"]: item for item in results}
    assert journal_rel_path in by_path
    assert by_path[journal_rel_path]["attachment_count"] == 1
    assert fragment_rel_path not in by_path


def test_fragment_incremental_attachment_add_and_remove_contract() -> None:
    """008: fragments allow incremental attachment add/remove without touching body or deleting disk files."""
    fragment_res = client.post("/api/v1/fragments", data=_fragment_form(text="碎片原话不可被改写"))
    assert fragment_res.status_code == 200, fragment_res.text
    fragment_rel_path = fragment_res.json()["data"]["rel_path"]
    assert isinstance(fragment_rel_path, str) and fragment_rel_path.startswith("Journals/")
    subpath = fragment_rel_path[len("Journals/") : -len(".md")]

    before_res = client.get("/api/v1/reader/journal", params={"rel_path": fragment_rel_path})
    assert before_res.status_code == 200, before_res.text
    before_body = before_res.json()["data"]["content"]
    assert len(before_res.json()["data"].get("attachments") or []) == 0

    add_res = client.post(
        f"/api/v1/journals/{subpath}/edit",
        data={"patch": "{}"},
        files=[("files", ("fragment_note.png", _png_bytes(6, 6), "image/png"))],
    )
    assert add_res.status_code == 200, add_res.text

    after_add = client.get("/api/v1/reader/journal", params={"rel_path": fragment_rel_path})
    assert after_add.status_code == 200, after_add.text
    after_add_data = after_add.json()["data"]
    assert after_add_data["content"] == before_body
    attachments = after_add_data.get("attachments") or []
    assert len(attachments) == 1
    first_attachment = attachments[0]
    att_rel_path = (
        first_attachment.get("rel_path") or first_attachment.get("path")
        if isinstance(first_attachment, dict)
        else str(first_attachment)
    )
    assert isinstance(att_rel_path, str) and att_rel_path

    search_after_add = client.post(
        "/api/v1/search/query",
        json={"has_attachments": True, "entry_kinds": ["fragment"]},
    )
    assert search_after_add.status_code == 200, search_after_add.text
    add_matches = {
        item["rel_path"]: item for item in search_after_add.json()["data"]["results"]
    }
    assert fragment_rel_path in add_matches
    assert add_matches[fragment_rel_path]["attachment_count"] == 1

    remove_res = client.put(
        f"/api/v1/journals/{subpath}",
        json={"removeAttachments": [att_rel_path]},
    )
    assert remove_res.status_code == 200, remove_res.text

    after_remove = client.get("/api/v1/reader/journal", params={"rel_path": fragment_rel_path})
    assert after_remove.status_code == 200, after_remove.text
    after_remove_data = after_remove.json()["data"]
    assert after_remove_data["content"] == before_body
    assert len(after_remove_data.get("attachments") or []) == 0

    search_after_remove = client.post(
        "/api/v1/search/query",
        json={"has_attachments": True, "entry_kinds": ["fragment"]},
    )
    assert search_after_remove.status_code == 200, search_after_remove.text
    remove_paths = {
        item["rel_path"] for item in search_after_remove.json()["data"]["results"]
    }
    assert fragment_rel_path not in remove_paths

    # Non-destructive removal: the underlying file stays readable via CLI media streaming.
    normalized_media_path = _archive_relative_path(att_rel_path)
    media_res = client.get(f"/api/v1/media/file/{normalized_media_path}")
    assert media_res.status_code == 200
    assert media_res.content.startswith(_PNG_SIGNATURE)
