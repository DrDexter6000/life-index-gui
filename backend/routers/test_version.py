"""Tests for GUI/backend version compatibility surface."""

import json
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi.testclient import TestClient

from backend.adapter.cli_adapter import CLIAdapter
from backend.core.contracts import MIN_CLI_REPO_VERSION
from backend.main import app
from backend.routers import health

client = TestClient(app)


def test_version_endpoint_exposes_single_compatibility_source():
    mock_adapter = MagicMock()
    mock_adapter.handshake = AsyncMock(
        return_value={
            "status": "ok",
            "cli_available": True,
            "compatible": True,
            "package_version": "2.1.0",
            "repo_version": "cli-main-abc123",
            # A different floor claimed by the payload must never leak through.
            "minimum_supported_version": "1.2.1",
            "cli_minimum_version": "1.2.1",
            "health": {"status": "healthy"},
        }
    )

    app.dependency_overrides[health.get_cli] = lambda: mock_adapter
    try:
        response = client.get("/api/version")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["gui_version"]
    assert payload["data"]["cli_minimum_version"] == "2.1.0" == MIN_CLI_REPO_VERSION
    assert payload["data"]["repo_version"] == "cli-main-abc123"
    assert payload["data"]["compatible"] is True


def test_health_endpoint_carries_version_aliases_for_agents():
    mock_adapter = MagicMock()
    mock_adapter.handshake = AsyncMock(
        return_value={
            "status": "degraded",
            "cli_available": False,
            "compatible": False,
            "package_version": None,
            "repo_version": None,
            "minimum_supported_version": "1.2.1",
            "cli_minimum_version": "1.2.1",
            "health": None,
        }
    )

    app.dependency_overrides[health.get_cli] = lambda: mock_adapter
    try:
        response = client.get("/api/health")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["data"]["gui_version"]
    assert payload["data"]["cli_minimum_version"] == "2.1.0"
    assert payload["data"]["minimum_supported_version"] == "2.1.0"


def test_legacy_version_surfaces_reject_cli_2_0_0_through_the_real_adapter():
    """B1 regression: a CLI ``2.0.0`` is ``compatible: false`` on both legacy surfaces.

    Only the ``version --json`` subprocess is scripted; the real adapter probe,
    ``backend.version_info`` and the routers all run, so the three must agree on
    the ``MIN_CLI_REPO_VERSION`` floor (a parallel ``"1.4.5"`` floor in the adapter
    used to report this CLI as compatible after its people filter had changed).
    """
    executed: list[list[str]] = []

    async def fake_run(self, args, timeout=None):
        executed.append(list(args))
        assert args == ["version"], f"no data/health command may run on CLI 2.0.0: {args}"
        return json.dumps(
            {"package_version": "2.0.0", "bootstrap_manifest": {"repo_version": "2.0.0"}}
        )

    real_adapter = CLIAdapter(command="life-index", timeout=5.0)
    app.dependency_overrides[health.get_cli] = lambda: real_adapter
    try:
        with patch.object(CLIAdapter, "run", fake_run):
            version_response = client.get("/api/version")
            health_response = client.get("/api/health")
    finally:
        app.dependency_overrides.clear()

    assert executed == [["version"], ["version"]]
    assert version_response.status_code == 200
    assert health_response.status_code == 200
    version = version_response.json()["data"]
    health_data = health_response.json()["data"]
    for data in (version, health_data):
        assert data["compatible"] is False
        assert data["status"] == "degraded"
        assert data["cli_minimum_version"] == "2.1.0" == MIN_CLI_REPO_VERSION
    # Each surface keeps its own field name for the detected CLI version.
    assert version["cli_package_version"] == "2.0.0"
    assert health_data["package_version"] == "2.0.0"
    assert health_data["minimum_supported_version"] == "2.1.0"
    assert health_data["error"]["code"] == "CLI_VERSION_UNSUPPORTED"
    assert "2.0.0" in health_data["error"]["message"]
    assert "2.1.0" in health_data["error"]["message"]
