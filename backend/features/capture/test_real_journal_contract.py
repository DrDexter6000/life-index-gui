"""Real CLI journal mutation contract tests against sandbox data.

Structured journal writes now run exclusively through the v1 capture router
(``/api/v1/journals``); journal reads go through the v1 reader router
(``/api/v1/reader/journal``). The legacy journals router (``GET/POST/PUT
/api/journals``) is retired and must stay unreachable.
"""

import shutil

import pytest
from fastapi.testclient import TestClient

from backend import config
from backend.main import app

client = TestClient(app)


def _journal_id_from_response(data: dict) -> str:
    """Extract the archive journal ID (``YYYY/MM/life-index_...``) from a v1 response.

    The v1 CLI ``id`` field is an opaque CLI record id; the archive path id
    lives in ``journal_path`` (``Journals/YYYY/MM/life-index_...md``).
    """
    for key in ("journal_path", "rel_path"):
        raw = data.get(key)
        if isinstance(raw, str) and raw:
            normalized = raw.replace("\\", "/").removeprefix("./")
            if normalized.startswith("Journals/"):
                normalized = normalized.removeprefix("Journals/")
            return normalized.removesuffix(".md")
    journal_id = data.get("id")
    if isinstance(journal_id, str) and journal_id:
        return journal_id.removeprefix("Journals/").removesuffix(".md")
    raise AssertionError(f"no journal id in response: {data}")


def _journal_file(tmp_path, data: dict, journal_id: str):
    """Locate the created journal file in the sandbox data directory."""
    direct = tmp_path / "Journals" / f"{journal_id}.md"
    if direct.exists():
        return direct
    for key in ("journal_path", "rel_path"):
        raw = data.get(key)
        if isinstance(raw, str) and raw:
            candidate = tmp_path / raw.replace("\\", "/").lstrip("/")
            if candidate.exists():
                return candidate
            prefixed = tmp_path / "Journals" / raw.replace("\\", "/").removeprefix("Journals/")
            if prefixed.exists():
                return prefixed
    return direct


def _reader_title(data: dict) -> str:
    """Extract the human title from a v1 reader journal response envelope."""
    metadata = data.get("metadata") if isinstance(data.get("metadata"), dict) else {}
    for candidate in (data.get("display_label"), data.get("title"), metadata.get("title")):
        if isinstance(candidate, str) and candidate.strip():
            return candidate.strip()
    return ""


def test_retired_journal_endpoints_return_404_without_writing(tmp_path, monkeypatch):
    """Legacy GET/POST/PUT /api/journals are gone: 404 and zero filesystem writes."""
    monkeypatch.setenv("LIFE_INDEX_DATA_DIR", str(tmp_path))

    list_response = client.get("/api/journals")
    create_response = client.post(
        "/api/journals",
        data={
            "title": "Retired Entry",
            "content": "must never be written",
            "date": "2026-05-28",
        },
    )
    edit_response = client.put(
        "/api/journals/2026/04/x",
        json={"contentAppend": "must never be appended"},
    )

    assert list_response.status_code == 404
    assert create_response.status_code == 404
    assert edit_response.status_code == 404
    assert not (tmp_path / "Journals").exists()


@pytest.mark.skipif(
    shutil.which(config.CLI_COMMAND) is None,
    reason="life-index CLI is not installed on PATH",
)
def test_real_cli_create_and_edit_journal_against_sandbox(tmp_path, monkeypatch):
    """API v1 create/edit flows call the real CLI while confined to temp data."""
    monkeypatch.setenv("LIFE_INDEX_DATA_DIR", str(tmp_path))

    create_response = client.post(
        "/api/v1/journals",
        data={
            "title": "GUI Contract Test",
            "content": "sandbox content",
            "date": "2026-05-28",
            "topic": "life",
            "mood": "calm",
            "tags": "contract",
            "location": "Test Lab",
            "weather": "Clear",
        },
    )

    assert create_response.status_code == 200, create_response.text
    create_payload = create_response.json()
    assert create_payload["ok"] is True, create_payload
    data = create_payload["data"]
    journal_id = _journal_id_from_response(data)
    journal_path = _journal_file(tmp_path, data, journal_id)
    assert journal_path.exists()

    edit_response = client.put(
        f"/api/v1/journals/{journal_id}",
        json={"contentAppend": "appended line"},
    )

    assert edit_response.status_code == 200, edit_response.text
    edit_payload = edit_response.json()
    assert edit_payload["ok"] is True, edit_payload
    assert "appended line" in journal_path.read_text(encoding="utf-8")


@pytest.mark.skipif(
    shutil.which(config.CLI_COMMAND) is None,
    reason="life-index CLI is not installed on PATH",
)
def test_real_cli_write_returns_journal_id_in_sandbox(tmp_path, monkeypatch):
    """S2 gate: real CLI write returns a usable journal ID in sandbox."""
    monkeypatch.setenv("LIFE_INDEX_DATA_DIR", str(tmp_path))

    response = client.post(
        "/api/v1/journals",
        data={
            "title": "S2 Sandbox Entry",
            "content": "Verifying write returns journal ID.",
            "date": "2026-05-28",
        },
    )

    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["ok"] is True, payload
    data = payload["data"]
    journal_id = _journal_id_from_response(data)

    # Journal ID must be present and non-empty
    assert journal_id
    assert "2026/05/" in journal_id

    # The file must actually exist on disk
    journal_path = _journal_file(tmp_path, data, journal_id)
    assert journal_path.exists()


# --- S3 Exit Gate: Reopen and re-edit in sandbox ---


@pytest.mark.skipif(
    shutil.which(config.CLI_COMMAND) is None,
    reason="life-index CLI is not installed on PATH",
)
def test_real_cli_reopen_and_re_edit_in_sandbox(tmp_path, monkeypatch):
    """S3 gate: a saved entry can be reopened (read back) and edited through CLI-mediated paths."""
    monkeypatch.setenv("LIFE_INDEX_DATA_DIR", str(tmp_path))

    # Step 1: Create through the v1 capture write surface
    create_response = client.post(
        "/api/v1/journals",
        data={
            "title": "S3 Reopen Test",
            "content": "Original content for reopen test.",
            "date": "2026-05-28",
            "topic": "testing",
            "mood": "calm",
        },
    )
    assert create_response.status_code == 200, create_response.text
    create_payload = create_response.json()
    assert create_payload["ok"] is True, f"Create failed: {create_payload}"
    journal_id = _journal_id_from_response(create_payload["data"])
    assert journal_id

    # Step 2: Reopen (read back via the v1 reader detail endpoint)
    rel_path = f"Journals/{journal_id}.md"
    detail_response = client.get(
        "/api/v1/reader/journal",
        params={"rel_path": rel_path},
    )
    assert detail_response.status_code == 200
    detail_payload = detail_response.json()
    assert detail_payload["ok"] is True, f"Reopen detail failed: {detail_payload}"
    assert detail_payload["data"]["rel_path"] == rel_path
    assert "Original content" in detail_payload["data"]["content"]
    assert _reader_title(detail_payload["data"]) == "S3 Reopen Test"

    # Step 3: Edit through the v1 capture edit surface
    edit_response = client.put(
        f"/api/v1/journals/{journal_id}",
        json={
            "contentAppend": "\nAppended after reopen.",
        },
    )
    assert edit_response.status_code == 200, edit_response.text
    edit_payload = edit_response.json()
    assert edit_payload["ok"] is True, f"Edit after reopen failed: {edit_payload}"

    # Step 4: Reopen again and verify edit persisted
    re_detail_response = client.get(
        "/api/v1/reader/journal",
        params={"rel_path": rel_path},
    )
    assert re_detail_response.status_code == 200
    re_detail_payload = re_detail_response.json()
    assert re_detail_payload["ok"] is True
    assert "Original content" in re_detail_payload["data"]["content"]
    assert "Appended after reopen" in re_detail_payload["data"]["content"]
