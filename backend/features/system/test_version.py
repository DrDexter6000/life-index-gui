"""Tests for the GUI/backend version compatibility surface (``/api/version``)."""

import json
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from backend.core.commands.system import version_args
from backend.core.contracts import MIN_CLI_REPO_VERSION
from backend.core.errors import CLIError
from backend.features.system import get_cli_runner as get_system_cli_runner
from backend.main import app

client = TestClient(app)


def test_version_endpoint_exposes_single_compatibility_source():
    mock_handshake = AsyncMock(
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

    with patch("backend.features.system.router.run_handshake", mock_handshake):
        response = client.get("/api/version")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["gui_version"]
    assert payload["data"]["cli_minimum_version"] == "2.1.0" == MIN_CLI_REPO_VERSION
    assert payload["data"]["repo_version"] == "cli-main-abc123"
    assert payload["data"]["compatible"] is True


def test_health_endpoint_carries_version_aliases_for_agents():
    mock_handshake = AsyncMock(
        return_value={
            "status": "unavailable",
            "cli_available": False,
            "compatible": False,
            "package_version": None,
            "repo_version": None,
            "minimum_repo_version": "2.1.0",
            "health": None,
        }
    )

    with patch("backend.features.system.router.run_handshake", mock_handshake):
        response = client.get("/api/health")

    assert response.status_code == 200
    payload = response.json()
    assert payload["data"]["gui_version"]
    assert payload["data"]["cli_minimum_version"] == "2.1.0"
    assert payload["data"]["minimum_supported_version"] == "2.1.0"


class _VersionOnlyStubRunner:
    """CLIRunner double that answers only the version probe.

    Any further command (health, capabilities, data endpoints) raises, proving
    a below-floor CLI never earns a data or health call (reader-first
    handshake, fail closed).
    """

    health_timeout = 30.0

    def __init__(self, version_payload: dict) -> None:
        self.version_payload = version_payload
        self.commands: list[list[str]] = []

    async def run_json(self, args, *, timeout=None):
        self.commands.append(list(args))
        if args == version_args():
            return dict(self.version_payload)
        raise AssertionError(f"no data/health command may run on CLI 2.0.0: {args}")


def test_legacy_version_surfaces_reject_cli_2_0_0_through_the_real_handshake():
    """B1 regression: a CLI ``2.0.0`` is ``compatible: false`` on both legacy surfaces.

    Only the ``version --json`` subprocess is scripted; the real
    ``run_handshake``, ``backend.version_info`` and the routers all run, so the
    three must agree on the ``MIN_CLI_REPO_VERSION`` floor (a parallel
    ``"1.4.5"`` floor once reported this CLI as compatible after its people
    filter had changed).
    """
    stub = _VersionOnlyStubRunner(
        {"package_version": "2.0.0", "bootstrap_manifest": {"repo_version": "2.0.0"}}
    )
    app.dependency_overrides[get_system_cli_runner] = lambda: stub
    try:
        version_response = client.get("/api/version")
        health_response = client.get("/api/health")
    finally:
        app.dependency_overrides.clear()

    assert stub.commands == [version_args(), version_args()]
    assert version_response.status_code == 200
    assert health_response.status_code == 200
    version = version_response.json()["data"]
    health_data = health_response.json()["data"]
    for data in (version, health_data):
        assert data["compatible"] is False
        assert data["cli_available"] is True
        assert data["cli_minimum_version"] == "2.1.0" == MIN_CLI_REPO_VERSION
    # The handshake fails closed before any health probe: no health payload.
    assert health_data["health"] is None
    assert health_data["error"]["code"] == "CLI_VERSION_UNSUPPORTED"
    assert "2.0.0" in health_data["error"]["message"]
    assert "2.1.0" in health_data["error"]["message"]
    # Each surface keeps its own field name for the detected CLI version.
    assert version["cli_package_version"] == "2.0.0"
    assert version["status"] == "incompatible"
    assert health_data["package_version"] == "2.0.0"
    assert health_data["minimum_supported_version"] == "2.1.0"


def test_version_surface_does_not_call_health_when_cli_unavailable():
    """An unspawnable CLI degrades both surfaces without ever reaching health."""
    stub = _VersionOnlyStubRunner(
        {"package_version": "2.1.0", "bootstrap_manifest": {"repo_version": "2.1.0"}}
    )

    async def spawn_failure(_args, *, timeout=None):
        raise CLIError(-3, "CLI executable not found: life-index", code="CLI_UNAVAILABLE")

    stub.run_json = spawn_failure
    app.dependency_overrides[get_system_cli_runner] = lambda: stub
    try:
        version_response = client.get("/api/version")
        health_response = client.get("/api/health")
    finally:
        app.dependency_overrides.clear()

    assert version_response.status_code == 200
    assert health_response.status_code == 200
    version = version_response.json()["data"]
    health_data = health_response.json()["data"]
    for data in (version, health_data):
        assert data["cli_available"] is False
        assert data["compatible"] is False
    assert version["status"] == "unavailable"
    assert health_data["status"] == "unavailable"
    assert health_data["error"]["code"] == "CLI_UNAVAILABLE"
    assert health_data["health"] is None
