"""Contract tests for the diagnostic index-tree routes (``ensure`` / ``shadow``)."""

from unittest.mock import AsyncMock, MagicMock

from fastapi.testclient import TestClient
import pytest

from backend.core.errors import CLIError
from backend.features.maintenance import index_tree
from backend.main import app

client = TestClient(app)


def _runner(return_value=None, side_effect=None) -> MagicMock:
    stub = MagicMock()
    stub.run_json = AsyncMock(return_value=return_value, side_effect=side_effect)
    return stub


def _envelope(command: str, data: dict) -> dict:
    return {
        "success": True,
        "schema_version": "m31.index_tree.v1",
        "command": command,
        "generated_at": "2026-05-31T00:00:00Z",
        "data": data,
        "errors": [],
    }


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/index-tree/discover"),
        ("POST", "/api/index-tree/navigate"),
    ],
)
def test_retired_legacy_routes_answer_404_without_running_the_cli(method, path):
    """Canonical reads moved to ``/api/v1/search/index-tree``; no second track."""
    stub = _runner()
    app.dependency_overrides[index_tree.get_cli_runner] = lambda: stub
    try:
        response = client.request(method, path)
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 404
    stub.run_json.assert_not_awaited()


def test_ensure_stale_index_returns_journal_fallback_without_500():
    payload = _envelope(
        "index-tree.ensure",
        {
            "truth_source": "journals",
            "source": "journal-fallback",
            "freshness": {"fresh": False, "issues": ["index-b stale"]},
            "fallback": {
                "used": True,
                "reason": "index_b_stale",
                "journal_fallback_pointers": [
                    "Journals/2026/05/life-index_2026-05-01_001.md"
                ],
            },
        },
    )

    stub = _runner(payload)
    app.dependency_overrides[index_tree.get_cli_runner] = lambda: stub
    try:
        response = client.get("/api/index-tree/ensure", params={"from": "2026-05"})
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["data"]["command"] == "index-tree.ensure"
    assert body["data"]["data"]["freshness"]["fresh"] is False
    assert body["data"]["data"]["fallback"]["used"] is True
    stub.run_json.assert_awaited_once_with(
        ["index-tree", "ensure", "--from", "2026-05", "--json"]
    )


def test_shadow_query_returns_diagnostic_only_envelope():
    payload = _envelope(
        "index-tree.shadow",
        {
            "query": "memories",
            "enabled": True,
            "diagnostic_only": True,
            "baseline_paths": [
                "Journals/2026/05/life-index_2026-05-01_001.md"
            ],
            "shadow_candidate_paths": [
                "Journals/2026/05/life-index_2026-05-01_001.md"
            ],
            "recall_preserved": True,
            "dropped_paths": [],
            "default_search_mutated": False,
            "default_smart_search_mutated": False,
        },
    )

    stub = _runner(payload)
    app.dependency_overrides[index_tree.get_cli_runner] = lambda: stub
    try:
        response = client.get("/api/index-tree/shadow", params={"query": "memories"})
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["data"]["schema_version"] == "m31.index_tree.v1"
    assert body["data"]["command"] == "index-tree.shadow"
    assert body["data"]["data"]["diagnostic_only"] is True
    assert body["data"]["data"]["default_search_mutated"] is False
    assert body["data"]["data"]["default_smart_search_mutated"] is False
    stub.run_json.assert_awaited_once_with(
        ["index-tree", "shadow", "--query", "memories", "--json"]
    )


def test_canonical_cli_failure_maps_through_the_closed_error_table():
    """CLI failures surface the mapped verdict — never raw CLI stderr."""
    stub = _runner(side_effect=CLIError(1, "index-tree command failed"))
    app.dependency_overrides[index_tree.get_cli_runner] = lambda: stub
    try:
        response = client.get("/api/index-tree/ensure")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 502
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "CLI_ERROR"
    assert body["error"]["message"] == "命令执行失败，请稍后重试"
    assert "index-tree command failed" not in body["error"]["message"]


def test_canonical_cli_failure_without_stderr_uses_fallback_message():
    """An envelope-less CLI failure still gets the closed-table fallback copy."""
    stub = _runner(side_effect=CLIError(1, "", ""))
    app.dependency_overrides[index_tree.get_cli_runner] = lambda: stub
    try:
        response = client.get("/api/index-tree/ensure")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 502
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "CLI_ERROR"
    assert body["error"]["message"] == "命令执行失败，请稍后重试"


def test_canonical_cli_timeout_maps_to_504():
    """A CLI timeout maps to its closed-table row instead of a bare 502."""
    stub = _runner(side_effect=CLIError(-1, "Command timed out after 10s", code="CLI_TIMEOUT"))
    app.dependency_overrides[index_tree.get_cli_runner] = lambda: stub
    try:
        response = client.get("/api/index-tree/ensure")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 504
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "CLI_TIMEOUT"
    assert body["error"]["message"] == "命令执行超时，请稍后重试"


def test_canonical_cli_failure_details_are_host_path_scrubbed():
    """Structured recovery details keep relative locators and drop host paths."""
    stub = _runner(
        side_effect=CLIError(
            1,
            "boom",
            "",
            code="E0207",
            details={
                "leftover_attachments": [
                    r"D:\Archive\Life-Index\attachments\2026\01\a.jpg",
                    "attachments/2026/01/b.jpg",
                ]
            },
        )
    )
    app.dependency_overrides[index_tree.get_cli_runner] = lambda: stub
    try:
        response = client.get("/api/index-tree/ensure")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 409
    body = response.json()
    assert body["error"]["code"] == "E0207"
    assert body["error"]["details"] == {
        "leftover_attachments": ["attachments/2026/01/a.jpg", "attachments/2026/01/b.jpg"],
    }
