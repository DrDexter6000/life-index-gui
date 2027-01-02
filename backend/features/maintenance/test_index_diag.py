"""Tests for read-only index diagnostics router.

S3 exit gate:
- Index diagnostics are rendered from CLI-mediated verify --json,
  index --check --json, or index --cache-dry-run payloads.
- Boundary tests (test_l1_boundary.py) prove no direct SQLite/index
  import, directory scan, file read, or filesystem existence probe
  is used in production code.
"""

import asyncio
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient

from backend.core import cli_runner
from backend.core.commands import index_check_args, verify_args
from backend.core.errors import CLIError
from backend.features.maintenance import index_diag
from backend.main import app

client = TestClient(app)

CHECK_ARGS = index_check_args()
VERIFY_ARGS = verify_args()
CACHE_DRY_RUN_ARGS = ["index", "--cache-dry-run"]


def _runner(return_value=None, side_effect=None) -> MagicMock:
    stub = MagicMock()
    stub.run_json = AsyncMock(return_value=return_value, side_effect=side_effect)
    return stub


def override_runner(stub) -> None:
    app.dependency_overrides[index_diag.get_cli_runner] = lambda: stub


# ── Index check ────────────────────────────────────────────────────────────


def test_index_check_returns_cli_payload():
    """GET /api/index/check returns CLI index --check --json diagnostics.

    S3 exit gate: index diagnostics rendered from CLI-mediated payloads.
    """
    stub = _runner(
        {
            "healthy": True,
            "fts_count": 12,
            "vector_count": 10,
            "file_count": 14,
            "manifest": {"exists": True},
            "freshness": {"stale": False},
            "issues": [],
        }
    )

    override_runner(stub)
    try:
        response = client.get("/api/index/check")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["healthy"] is True
    assert payload["data"]["fts_count"] == 12
    assert payload["data"]["vector_count"] == 10
    assert payload["data"]["issues"] == []
    stub.run_json.assert_awaited_once_with(CHECK_ARGS, timeout=None)


def test_index_check_surfaces_unhealthy_state():
    """GET /api/index/check surfaces unhealthy index from CLI payload.

    The CLI exits non-zero when unhealthy — the diagnostic parser treats
    the structured stdout envelope as a payload, not a fatal error.
    """
    stub = _runner(
        side_effect=CLIError(
            1,
            "index unhealthy",
            '{"healthy": false, "issues": ["manifest missing", "vector index stale"]}',
        )
    )

    override_runner(stub)
    try:
        response = client.get("/api/index/check")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["healthy"] is False
    assert len(payload["data"]["issues"]) == 2
    assert "manifest missing" in payload["data"]["issues"]


def test_index_check_graceful_on_cli_failure():
    """GET /api/index/check returns structured error when CLI fails."""
    stub = _runner(side_effect=CLIError(-1, "Command timed out after 10s"))

    override_runner(stub)
    try:
        response = client.get("/api/index/check")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"] == {"healthy": False, "error": "index-check-unavailable"}


def test_index_check_never_returns_an_empty_dict_on_non_object_stdout():
    """A crashed CLI (no usable stdout JSON) degrades to the explicit failure envelope."""
    stub = _runner(side_effect=CLIError(1, "Traceback ... crash", ""))

    override_runner(stub)
    try:
        response = client.get("/api/index/check")
    finally:
        app.dependency_overrides.clear()

    payload = response.json()
    assert payload["data"] == {"healthy": False, "error": "index-check-unavailable"}


# ── Verify integrity ───────────────────────────────────────────────────────


def test_index_verify_returns_cli_payload():
    """GET /api/index/verify returns CLI verify --json integrity diagnostics.

    S3 exit gate: verify diagnostics rendered from CLI-mediated payloads.
    """
    stub = _runner(
        {
            "success": True,
            "total_journals": 14,
            "checks": [{"name": "journal_integrity", "status": "ok"}],
            "issues_count": 0,
        }
    )

    override_runner(stub)
    try:
        response = client.get("/api/index/verify")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["success"] is True
    assert payload["data"]["total_journals"] == 14
    assert payload["data"]["issues_count"] == 0
    stub.run_json.assert_awaited_once_with(VERIFY_ARGS, timeout=None)


def test_index_verify_surfaces_issues():
    """GET /api/index/verify surfaces integrity issues from CLI payload.

    CLI may exit non-zero when issues found — the diagnostic parser captures
    the stdout envelope as diagnostic, not fatal error.
    """
    stub = _runner(
        side_effect=CLIError(
            1,
            "verification failed",
            '{"success": false, "total_journals": 14, "issues_count": 1, '
            '"suggestion": "Run diagnostics before repair."}',
        )
    )

    override_runner(stub)
    try:
        response = client.get("/api/index/verify")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["issues_count"] == 1
    assert payload["data"]["suggestion"] == "Run diagnostics before repair."


def test_index_verify_graceful_on_cli_failure():
    """GET /api/index/verify returns structured error when CLI fails."""
    stub = _runner(side_effect=CLIError(1, "crash", ""))

    override_runner(stub)
    try:
        response = client.get("/api/index/verify")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"] == {
        "success": False,
        "error": "verify-unavailable",
        "issues_count": 0,
    }


# ── Cache dry-run ──────────────────────────────────────────────────────────


def test_index_cache_dry_run_returns_cli_payload():
    """GET /api/index/cache-dry-run returns cache-only dry-run diagnostics.

    S3 exit gate: cache dry-run rendered from CLI-mediated payloads.
    """
    stub = _runner(
        {
            "success": True,
            "dry_run": True,
            "cache_version": {
                "would_rebuild": True,
                "reasons": ["no_existing_version"],
            },
        }
    )

    override_runner(stub)
    try:
        response = client.get("/api/index/cache-dry-run")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["dry_run"] is True
    assert payload["data"]["cache_version"]["would_rebuild"] is True
    assert "no_existing_version" in payload["data"]["cache_version"]["reasons"]
    stub.run_json.assert_awaited_once_with(CACHE_DRY_RUN_ARGS, timeout=None)


def test_index_cache_dry_run_no_rebuild():
    """GET /api/index/cache-dry-run returns clean state when no rebuild needed."""
    stub = _runner(
        {
            "success": True,
            "dry_run": True,
            "cache_version": {
                "would_rebuild": False,
                "reasons": [],
            },
        }
    )

    override_runner(stub)
    try:
        response = client.get("/api/index/cache-dry-run")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["cache_version"]["would_rebuild"] is False


def test_index_cache_dry_run_graceful_on_cli_failure():
    """GET /api/index/cache-dry-run returns structured error when CLI fails."""
    stub = _runner(side_effect=CLIError(1, "crash", ""))

    override_runner(stub)
    try:
        response = client.get("/api/index/cache-dry-run")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"] == {"success": False, "error": "cache-dry-run-unavailable"}


# ── Desktop-only serialized index rebuild ──────────────────────────────────


def test_index_rebuild_uses_write_channel_and_surfaces_structured_result():
    from backend.core import index_rebuild_args

    class _WriteStubRunner:
        def __init__(self) -> None:
            self.write_calls: list[list[str]] = []

        async def run_write_json(self, args: list[str], **_kwargs):
            self.write_calls.append(list(args))
            return {
                "success": True,
                "fts": {"success": True, "total": 42, "added": 42, "error": None},
                "index_b": {"success": True, "fresh": True, "artifact": "index-b"},
                "warnings": [],
                "duration_seconds": 0.57,
            }

    stub = _WriteStubRunner()
    app.dependency_overrides[index_diag.get_cli_runner] = lambda: stub
    try:
        response = client.post("/api/index/rebuild", json={"rebuild": True})
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["success"] is True
    assert data["fts"]["total"] == 42
    assert data["index_b"]["fresh"] is True
    assert data["warnings"] == []
    assert stub.write_calls == [index_rebuild_args(rebuild=True)]


def test_index_rebuild_maps_lock_timeout_to_503():
    class _BusyRunner:
        async def run_write_json(self, args: list[str], **_kwargs):
            raise CLIError(1, "lock busy", "", code="LOCK_TIMEOUT")

    app.dependency_overrides[index_diag.get_cli_runner] = lambda: _BusyRunner()
    try:
        response = client.post("/api/index/rebuild", json={"rebuild": True})
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "LOCK_TIMEOUT"


def test_index_rebuild_error_details_are_host_path_scrubbed():
    """Structured rebuild failure details keep relative locators, drop host paths."""
    class _LeakyRunner:
        async def run_write_json(self, args: list[str], **_kwargs):
            raise CLIError(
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

    app.dependency_overrides[index_diag.get_cli_runner] = lambda: _LeakyRunner()
    try:
        response = client.post("/api/index/rebuild", json={"rebuild": True})
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 409
    body = response.json()
    assert body["error"]["code"] == "E0207"
    assert body["error"]["details"] == {
        "leftover_attachments": ["attachments/2026/01/a.jpg", "attachments/2026/01/b.jpg"],
    }


# ── Diagnostics during a rebuild ───────────────────────────────────────────


@pytest.mark.asyncio
async def test_index_check_waits_for_an_in_flight_rebuild():
    """A mid-rebuild check would report every entry as missing from the index."""
    order: list[str] = []
    stub = MagicMock()

    async def _check(args, timeout=None):
        order.append("check")
        return {"healthy": True}

    stub.run_json = _check
    async with cli_runner._current_write_lock():
        task = asyncio.create_task(index_diag.index_check(runner=stub))
        await asyncio.sleep(0.01)
        order.append("rebuild finished")
    await task
    assert order == ["rebuild finished", "check"]
