"""Tests for journals router — CLI-backed read-only list and detail.

The legacy ``POST /api/journals`` and ``PUT /api/journals/{id}`` write
endpoints were retired in v1.0.0; structured writes live exclusively in the
v1 capture router. These tests pin the reads and prove the retired write
backdoors return 405 in both desktop and remote modes.
"""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from backend.main import app

client = TestClient(app)

AUTH_ENV_KEYS = (
    "LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN",
    "LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE",
    "LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT",
)


@pytest.mark.asyncio
async def test_list_journals_success():
    """GET /api/journals returns a list of journal summaries via journal list --recent."""
    mock_data = {
        "success": True,
        "schema_version": "m16.journal.v0",
        "data": {
            "items": [
                {
                    "id": "2026/04/life-index_2026-04-19_001",
                    "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                    "journal_route_path": "2026/04/life-index_2026-04-19_001.md",
                    "title": "Test Entry",
                    "date": "2026-04-19",
                    "metadata": {
                        "topic": "Work",
                        "mood": "Calm",
                        "location": "Shanghai",
                    },
                    "attachments": [],
                    "word_count": 3,
                }
            ],
            "total_matches": 1,
            "total_found": 1,
            "limit": 20,
            "offset": 0,
            "has_more": False,
            "sort": "date_desc",
        },
        "error": None,
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.journals.CLIAdapter", return_value=mock_adapter):
        response = client.get("/api/journals?limit=5")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert len(data) == 1
    assert data[0]["title"] == "Test Entry"
    assert data[0]["topics"] == ["Work"]
    assert data[0]["moods"] == ["Calm"]
    assert mock_adapter.run_json.call_args[0][0] == [
        "journal",
        "list",
        "--recent",
        "--limit",
        "5",
        "--json",
    ]


@pytest.mark.asyncio
async def test_list_journals_enforces_gui_limit_when_cli_returns_more():
    """GET /api/journals caps output even if CLI returns extra rows."""
    mock_data = {
        "success": True,
        "schema_version": "m16.journal.v0",
        "data": {
            "items": [
                {
                    "id": f"2026/04/life-index_2026-04-{day:02d}_001",
                    "rel_path": f"Journals/2026/04/life-index_2026-04-{day:02d}_001.md",
                    "journal_route_path": f"2026/04/life-index_2026-04-{day:02d}_001.md",
                    "title": f"Entry {day}",
                    "date": f"2026-04-{day:02d}",
                    "metadata": {},
                    "attachments": [],
                    "word_count": 10,
                }
                for day in range(1, 4)
            ],
            "total_matches": 3,
            "total_found": 3,
            "limit": 1,
            "offset": 0,
            "has_more": True,
            "sort": "date_desc",
        },
        "error": None,
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.journals.CLIAdapter", return_value=mock_adapter):
        response = client.get("/api/journals?limit=1")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert len(payload["data"]) == 1
    assert payload["data"][0]["title"] == "Entry 1"


@pytest.mark.asyncio
async def test_list_journals_filters_generated_index_documents():
    """GET /api/journals defensively filters non-journal items from a mixed payload."""
    mock_data = {
        "success": True,
        "schema_version": "m16.journal.v0",
        "data": {
            "items": [
                {
                    "id": "2026/04/index_2026-04",
                    "rel_path": "Journals/2026/04/index_2026-04.md",
                    "journal_route_path": "2026/04/index_2026-04.md",
                    "title": "",
                    "date": "",
                    "metadata": {},
                    "attachments": [],
                    "word_count": 0,
                },
                {
                    "id": "2026/04/monthly_report_2026-04",
                    "rel_path": "Journals/2026/04/monthly_report_2026-04.md",
                    "journal_route_path": "2026/04/monthly_report_2026-04.md",
                    "title": "",
                    "date": "",
                    "metadata": {},
                    "attachments": [],
                    "word_count": 0,
                },
                {
                    "id": "2026/04/life-index_2026-04-19_001",
                    "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                    "journal_route_path": "2026/04/life-index_2026-04-19_001.md",
                    "title": "Real Journal",
                    "date": "2026-04-19",
                    "metadata": {},
                    "attachments": [],
                    "word_count": 5,
                },
            ],
            "total_matches": 3,
            "total_found": 3,
            "limit": 20,
            "offset": 0,
            "has_more": False,
            "sort": "date_desc",
        },
        "error": None,
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.journals.CLIAdapter", return_value=mock_adapter):
        response = client.get("/api/journals?limit=10")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert [item["title"] for item in payload["data"]] == ["Real Journal"]


@pytest.mark.asyncio
async def test_list_journals_cli_error():
    """GET /api/journals returns error envelope when CLI fails."""
    from backend.adapter.cli_adapter import CLIError

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(
        side_effect=CLIError(1, "search command failed")
    )

    with patch("backend.routers.journals.CLIAdapter", return_value=mock_adapter):
        response = client.get("/api/journals")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "CLI_ERROR"


@pytest.mark.asyncio
async def test_get_journal_success():
    """GET /api/journals/{id} resolves detail via stable CLI journal get."""
    journal_id = "2026/04/life-index_2026-04-19_001"
    mock_data = {
        "success": True,
        "schema_version": "m16.journal.v0",
        "data": {
            "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
            "journal_route_path": "2026/04/life-index_2026-04-19_001.md",
            "date": "2026-04-19",
            "content": "This is the content.",
            "word_count": 120,
            "metadata": {
                "title": "Test Entry",
                "location": "Shanghai",
                "mood": ["Calm"],
                "weather": "Sunny",
                "topic": ["Work", "Life"],
                "people": ["Alice"],
                "links": [],
            },
        },
        "error": None,
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.journals.CLIAdapter", return_value=mock_adapter):
        response = client.get(f"/api/journals/{journal_id}")

    assert response.status_code == 200
    called_args = mock_adapter.run_json.call_args[0][0]
    assert called_args == [
        "journal",
        "get",
        "--path",
        "Journals/2026/04/life-index_2026-04-19_001.md",
        "--json",
    ]
    assert mock_adapter.run_json.call_args.kwargs["timeout"] == 30.0

    payload = response.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert data["id"] == journal_id
    assert data["title"] == "Test Entry"
    assert data["content"] == "This is the content."
    assert data["topics"] == ["Work", "Life"]
    assert data["moods"] == ["Calm"]
    assert data["people"] == ["Alice"]
    assert data["wordCount"] == 120


@pytest.mark.asyncio
async def test_get_journal_does_not_whitespace_count_cjk_when_cli_omits_word_count():
    """ISS-012: GUI must not invent a CJK-breaking whitespace word count."""
    journal_id = "2026/04/life-index_2026-04-19_001"
    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(
        return_value={
            "success": True,
            "schema_version": "m16.journal.v0",
            "data": {
                "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                "date": "2026-04-19",
                "content": "今天去了杭州西湖然后写了很多中文内容",
                "metadata": {"title": "中文日志"},
            },
            "error": None,
        }
    )

    with patch("backend.routers.journals.CLIAdapter", return_value=mock_adapter):
        response = client.get(f"/api/journals/{journal_id}")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["wordCount"] == 0


@pytest.mark.asyncio
async def test_get_journal_maps_cli_attachments_to_detail_contract():
    """ISS-016: journal detail should expose CLI attachment references for GUI rendering."""
    journal_id = "2026/04/life-index_2026-04-19_001"
    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(
        return_value={
            "success": True,
            "schema_version": "m16.journal.v0",
            "data": {
                "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                "date": "2026-04-19",
                "content": "Attachment test.",
                "word_count": 2,
                "metadata": {"title": "Attachment Entry"},
                "attachments": [
                    {
                        "rel_path": "attachments/2026/04/photo.jpg",
                        "filename": "photo.jpg",
                        "content_type": "image/jpeg",
                        "size_bytes": 12345,
                    },
                    {
                        "target_rel_path": "attachments/2026/04/movie.mp4",
                        "name": "movie.mp4",
                        "media_type": "video/mp4",
                    },
                ],
            },
            "error": None,
        }
    )

    with patch("backend.routers.journals.CLIAdapter", return_value=mock_adapter):
        response = client.get(f"/api/journals/{journal_id}")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    attachments = payload["data"]["attachments"]
    assert attachments == [
        {
            "relPath": "attachments/2026/04/photo.jpg",
            "filename": "photo.jpg",
            "contentType": "image/jpeg",
            "sizeBytes": 12345,
        },
        {
            "relPath": "attachments/2026/04/movie.mp4",
            "filename": "movie.mp4",
            "contentType": "video/mp4",
            "sizeBytes": None,
        },
    ]


@pytest.mark.asyncio
async def test_get_journal_not_found():
    """GET /api/journals/{id} returns CLI error envelope when the journal is missing."""
    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(
        return_value={
            "success": False,
            "schema_version": "m16.journal.v0",
            "data": None,
            "error": {
                "code": "JOURNAL_NOT_FOUND",
                "message": "Journal not found",
            },
        }
    )

    with patch("backend.routers.journals.CLIAdapter", return_value=mock_adapter):
        response = client.get("/api/journals/2026/04/missing")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "JOURNAL_NOT_FOUND"


@pytest.mark.asyncio
async def test_get_journal_rejects_malformed_cli_payload():
    """S3 gate: GET /api/journals/{id} rejects malformed CLI journal envelopes."""
    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value={"success": True, "data": None})

    with patch("backend.routers.journals.CLIAdapter", return_value=mock_adapter):
        response = client.get("/api/journals/2026/04/life-index_2026-04-19_001")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "NOT_FOUND"


# ── Retired legacy write endpoints: 405 backdoor gate ──────────────────────

LEGACY_WRITE_REQUESTS = [
    ("POST", "/api/journals", {"data": {"title": "x", "content": "y"}}),
    ("PUT", "/api/journals/2026/04/x", {"json": {"contentAppend": "x"}}),
]


def _send_write(method: str, path: str, **kwargs):
    if method == "POST":
        return client.post(path, **kwargs)
    return client.put(path, **kwargs)


def _clear_auth_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for key in AUTH_ENV_KEYS:
        monkeypatch.delenv(key, raising=False)


def _enable_remote_mode(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "remote-session-token")
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", "remote-one-time-code")
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT", "4102444800")


@pytest.mark.parametrize(("method", "path", "body"), LEGACY_WRITE_REQUESTS)
def test_legacy_journal_writes_return_405_in_desktop_mode(
    monkeypatch: pytest.MonkeyPatch, method, path, body
):
    """Desktop callers get 405 for the retired POST/PUT /api/journals backdoor."""
    _clear_auth_env(monkeypatch)

    response = _send_write(method, path, **body)

    assert response.status_code == 405


@pytest.mark.parametrize(("method", "path", "body"), LEGACY_WRITE_REQUESTS)
def test_legacy_journal_writes_return_405_for_authenticated_remote_sessions(
    monkeypatch: pytest.MonkeyPatch, method, path, body
):
    """Even an authenticated remote session cannot reach the retired writes: 405."""
    _enable_remote_mode(monkeypatch)

    response = _send_write(
        method,
        path,
        headers={"Cookie": "life_index_public_link_session=remote-session-token"},
        **body,
    )

    assert response.status_code == 405


@pytest.mark.parametrize(("method", "path", "body"), LEGACY_WRITE_REQUESTS)
def test_legacy_journal_writes_stay_behind_remote_auth_gate(
    monkeypatch: pytest.MonkeyPatch, method, path, body
):
    """Unauthenticated remote requests are rejected before routing (401, never a write)."""
    _enable_remote_mode(monkeypatch)

    response = _send_write(method, path, **body)

    assert response.status_code == 401


def test_openapi_has_no_legacy_journal_write_operations():
    """The exported API surface exposes only GET for the legacy journals paths."""
    paths = app.openapi()["paths"]

    assert set(paths["/api/journals"]) == {"get"}
    assert set(paths["/api/journals/{journal_id}"]) == {"get"}


def test_openapi_keeps_v1_journal_write_surface():
    """Structured journal writes remain available only under the v1 capture surface."""
    paths = app.openapi()["paths"]

    assert "post" in paths["/api/v1/journals"]
    assert "put" in paths["/api/v1/journals/{journal_id}"]
