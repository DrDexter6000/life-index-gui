"""HTTP route tests for the v1 index-tree reads on the real application.

The GUI's only ``discover`` / ``navigate`` consumer path: date ranges travel as
``date_from`` / ``date_to`` on both, and the ``navigate`` body refuses unknown
field names instead of dropping them and returning unfiltered entries.
"""

from __future__ import annotations

from typing import Any
from unittest.mock import AsyncMock, MagicMock

from fastapi.testclient import TestClient
import pytest

from backend.core.contracts import SCHEMA_INDEX_TREE
from backend.features.search.router import get_cli_runner
from backend.main import app

_PAYLOAD = {
    "schema_version": SCHEMA_INDEX_TREE,
    "data": {"entries": [], "freshness": {"fresh": True}},
}


@pytest.fixture
def runner() -> Any:
    stub = MagicMock()
    stub.run_json = AsyncMock(return_value=_PAYLOAD)
    app.dependency_overrides[get_cli_runner] = lambda: stub
    yield stub
    app.dependency_overrides.clear()


def test_discover_forwards_date_from_and_date_to(runner):
    response = TestClient(app).get(
        "/api/v1/search/index-tree/discover",
        params={"date_from": "2026-03", "date_to": "2026-04", "facet": ["topic", "project"]},
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"]["schema_version"] == SCHEMA_INDEX_TREE
    runner.run_json.assert_awaited_once_with(
        [
            "index-tree",
            "discover",
            "--from",
            "2026-03",
            "--to",
            "2026-04",
            "--facet",
            "topic",
            "--facet",
            "project",
            "--json",
        ]
    )


def test_navigate_forwards_date_from_and_date_to(runner):
    response = TestClient(app).post(
        "/api/v1/search/index-tree/navigate",
        json={
            "date_from": "2026-03",
            "date_to": "2026-04",
            "filters": [{"facet": "topic", "values": ["work", "life"]}],
        },
    )

    assert response.status_code == 200, response.text
    assert response.json()["data"]["schema_version"] == SCHEMA_INDEX_TREE
    runner.run_json.assert_awaited_once_with(
        [
            "index-tree",
            "navigate",
            "--from",
            "2026-03",
            "--to",
            "2026-04",
            "--filter",
            "topic=work||life",
            "--json",
        ]
    )


@pytest.mark.parametrize(
    "unknown",
    [
        {"dateFrom": "2026-03", "dateTo": "2026-04"},
        {"date_form": "2026-03"},
        {"entityNeighbors": ["entity-life-index"]},
    ],
    ids=["legacy-camel-case", "misspelled", "retired-entity-option"],
)
def test_navigate_rejects_unknown_field_names_with_422(unknown, runner):
    response = TestClient(app).post("/api/v1/search/index-tree/navigate", json=unknown)

    assert response.status_code == 422, response.text
    assert {error["loc"][-1] for error in response.json()["detail"]} == set(unknown)
    runner.run_json.assert_not_awaited()
