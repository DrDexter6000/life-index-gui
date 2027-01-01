"""Tests for search router — CLI-backed full-text search."""

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from backend.main import app

client = TestClient(app)


@pytest.mark.asyncio
async def test_search_journals_success():
    """POST /api/search returns matched journals."""
    mock_data = {
        "l2_results": [
            {
                "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                "date": "2026-04-19",
                "title": "Search Result",
                "metadata": {
                    "title": "Search Result",
                    "topic": "Travel",
                    "mood": "Excited",
                },
            }
        ],
        "total_found": 1,
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={"query": "travel", "level": 2, "limit": 10},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert data["total"] == 1
    assert len(data["results"]) == 1
    assert data["results"][0]["title"] == "Search Result"


@pytest.mark.asyncio
async def test_search_journals_uses_first_non_empty_cli_results_list():
    """POST /api/search ignores empty result buckets when later buckets have data."""
    mock_data = {
        "merged_results": [],
        "l2_results": [
            {
                "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                "date": "2026-04-19",
                "metadata": {"title": "L2 Result"},
            }
        ],
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={"query": "travel", "level": 2, "limit": 10},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert len(payload["data"]["results"]) == 1
    assert payload["data"]["results"][0]["title"] == "L2 Result"


@pytest.mark.asyncio
async def test_search_journals_enforces_limit_and_total_matches():
    """POST /api/search caps GUI results and reads current CLI total fields."""
    mock_data = {
        "merged_results": [
            {
                "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                "date": "2026-04-19",
                "metadata": {"title": "First"},
            },
            {
                "rel_path": "Journals/2026/04/life-index_2026-04-20_001.md",
                "date": "2026-04-20",
                "metadata": {"title": "Second"},
            },
        ],
        "total_matches": 9,
        "total_available": 12,
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={"query": "travel", "level": 3, "limit": 1},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert data["total"] == 9
    assert len(data["results"]) == 1
    assert data["results"][0]["title"] == "First"


@pytest.mark.asyncio
async def test_search_journals_preserves_people_project_tags_metadata():
    """POST /api/search preserves v1 journal metadata fields from CLI results."""
    mock_data = {
        "merged_results": [
            {
                "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                "date": "2026-04-19",
                "metadata": {
                    "title": "Metadata Rich Result",
                    "topic": "work",
                    "mood": ["focused"],
                    "people": ["Alice", "Bob"],
                    "project": "Life Index",
                    "tags": ["search", "v1"],
                },
            },
        ],
        "total_matches": 1,
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={"query": "metadata", "level": 3, "limit": 10},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    result = payload["data"]["results"][0]
    assert result["people"] == ["Alice", "Bob"]
    assert result["project"] == "Life Index"
    assert result["tags"] == ["search", "v1"]


@pytest.mark.asyncio
async def test_search_journals_with_filters():
    """POST /api/search passes topic/mood/people/date filters to CLI."""
    mock_data = {"l1_results": [], "total_found": 0}

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={
                "query": "",
                "topics": ["Work", "Life"],
                "moods": ["Calm"],
                "people": ["Alice"],
                "dateStart": "2026-01-01",
                "dateEnd": "2026-12-31",
                "limit": 5,
                "level": 1,
            },
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    # Verify CLI was called with the right args
    call_args = mock_adapter.run_json.call_args[0][0]
    assert "--topic" in call_args
    assert "Work" in call_args
    assert "--mood" in call_args
    assert "--people" in call_args
    assert "--date-from" in call_args
    assert "--date-to" in call_args


@pytest.mark.asyncio
async def test_search_journals_uses_keyword_args_without_retired_semantic_flags():
    """POST /api/search no longer sends retired semantic/vector flags."""
    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value={"l2_results": []})

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={"query": "test", "level": 2, "limit": 10},
        )

    assert response.status_code == 200
    call_args = mock_adapter.run_json.call_args[0][0]
    assert call_args[0] == "search"
    assert call_args[call_args.index("--level") + 1] == "2"
    assert call_args[call_args.index("--limit") + 1] == "10"
    assert "test" in call_args
    assert "--no-semantic" not in call_args
    assert not any(arg.startswith("--semantic") for arg in call_args)
    assert "--fts-weight" not in call_args


@pytest.mark.asyncio
async def test_search_journals_ignores_retired_semantic_request_fields():
    """Retired semantic request fields are ignored and never reach the CLI."""
    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value={"l2_results": []})

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={
                "query": "sleep patterns",
                "semanticPolicy": "hybrid",
                "semanticWeight": 0.7,
                "ftsWeight": 1.3,
            },
        )

    assert response.status_code == 200
    call_args = mock_adapter.run_json.call_args[0][0]
    assert call_args[call_args.index("--level") + 1] == "3"
    assert not any(arg.startswith("--semantic") for arg in call_args)
    assert "--fts-weight" not in call_args


@pytest.mark.asyncio
async def test_search_journals_does_not_retry_retired_semantic_fallback():
    """POST /api/search treats semantic/vector errors as ordinary CLI errors."""
    from backend.adapter.cli_adapter import CLIError

    semantic_error = CLIError(
        1,
        "vector index missing: semantic search unavailable; rebuild index",
    )
    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(side_effect=semantic_error)

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={"query": "投资", "level": 2, "limit": 10},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "CLI_ERROR"
    assert mock_adapter.run_json.call_count == 1
    call_args = mock_adapter.run_json.call_args_list[0][0][0]
    assert not any(arg.startswith("--semantic") for arg in call_args)
    assert "--no-semantic" not in call_args


@pytest.mark.asyncio
async def test_search_journals_cli_error():
    """POST /api/search returns error envelope when CLI fails."""
    from backend.adapter.cli_adapter import CLIError

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(
        side_effect=CLIError(1, "search index corrupted")
    )

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={"query": "test", "level": 2, "limit": 10},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "CLI_ERROR"


@pytest.mark.asyncio
async def test_keyword_search_preserves_cli_totals_and_schema():
    """POST /api/search preserves CLI totals, schema_version, and events."""
    mock_data = {
        "merged_results": [
            {
                "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                "date": "2026-04-19",
                "metadata": {"title": "Result"},
            },
        ],
        "total_matches": 5,
        "total_available": 10,
        "schema_version": "1.3",
        "events": [{"type": "keyword_scan"}],
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={"query": "travel", "level": 3, "limit": 20},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["total"] == 5
    assert payload["meta"]["schemaVersion"] == "1.3"
    assert payload["meta"]["events"] == [{"type": "keyword_scan"}]
    assert payload["data"]["meta"]["schemaVersion"] == "1.3"
    assert payload["data"]["meta"]["events"] == [{"type": "keyword_scan"}]
    assert "entityExpansion" not in payload["meta"]
    assert "entityExpansion" not in payload["data"]["meta"]


@pytest.mark.asyncio
async def test_keyword_search_preserves_entity_expansion_attribution():
    """POST /api/search exposes CLI 1.4 entity_expansion attribution in meta."""
    entity_expansion = {
        "applied": True,
        "expansions": [
            {
                "from": "Ally",
                "to": ["Alice"],
                "via": "alias",
                "entity_id": "actor-alice",
                "primary_name": "Alice",
            },
            {
                "from": "女儿",
                "to": ["Alice", "Ally"],
                "via": "relation",
                "entity_id": "actor-alice",
                "primary_name": "Alice",
            },
        ],
    }
    mock_data = {
        "merged_results": [
            {
                "rel_path": "Journals/2026/04/life-index_2026-04-19_001.md",
                "date": "2026-04-19",
                "metadata": {"title": "Entity Result"},
            },
        ],
        "total_matches": 1,
        "entity_expansion": entity_expansion,
    }

    mock_adapter = MagicMock()
    mock_adapter.run_json = AsyncMock(return_value=mock_data)

    with patch("backend.routers.search.CLIAdapter", return_value=mock_adapter):
        response = client.post(
            "/api/search",
            json={"query": "Ally", "level": 3, "limit": 20},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["meta"]["entityExpansion"] == entity_expansion
    assert payload["data"]["meta"]["entityExpansion"] == entity_expansion
