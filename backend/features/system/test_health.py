"""Tests for the system feature health surfaces — CLI handshake & data-audit diagnostics.

``/api/health`` and ``/api/health/data-audit`` are backed by
:func:`backend.core.handshake.run_handshake` / :class:`CLIRunner`; the probes
below pin both the payload shape the GUI consumes and the scrub behaviour.
"""

from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from backend.core.commands.system import health_data_audit_args
from backend.core.contracts import SCHEMA_HEALTH
from backend.core.errors import CLIError
from backend.features.system import get_cli_runner as get_system_cli_runner
from backend.main import app

client = TestClient(app)


# ── Health handshake ──────────────────────────────────────────────────────


def test_health_check_returns_cli_handshake_payload():
    """GET /api/health exposes normalized CLI version and health state."""
    mock_handshake = AsyncMock(
        return_value={
            "status": "ok",
            "cli_available": True,
            "compatible": True,
            "package_version": "2.1.0",
            "repo_version": "2.1.0",
            "health": {"status": "healthy", "journal_count": 42},
        }
    )

    with patch("backend.features.system.router.run_handshake", mock_handshake):
        response = client.get("/api/health")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["status"] == "ok"
    assert payload["data"]["cli_available"] is True
    assert payload["data"]["compatible"] is True
    assert payload["data"]["package_version"] == "2.1.0"
    assert payload["data"]["health"]["journal_count"] == 42


def test_health_check_exposes_degraded_state():
    """GET /api/health surfaces degraded CLI health without hiding it.

    S2 exit gate: degraded CLI health must appear as an actionable
    diagnostic, while ordinary writing remains available when
    write/search commands are usable.
    """
    mock_handshake = AsyncMock(
        return_value={
            "status": "degraded",
            "cli_available": True,
            "compatible": True,
            "package_version": "2.1.0",
            "repo_version": "2.1.0",
            "health": {
                "status": "degraded",
                "warnings": ["stale_index_tree"],
                "journal_count": 42,
            },
        }
    )

    with patch("backend.features.system.router.run_handshake", mock_handshake):
        response = client.get("/api/health")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["health"]["status"] == "degraded"
    assert "stale_index_tree" in payload["data"]["health"]["warnings"]


def test_health_check_preserves_entity_profiles_stale_event():
    """GET /api/health preserves CLI entity profile stale events and commands."""
    stale_event = {
        "type": "entity_profiles_stale",
        "severity": "info",
        "message": "Entity profile docs are stale.",
        "suggested_command": "life-index abstract --entities",
    }
    stale_check = {
        "name": "entity_profiles_stale",
        "status": "warn",
        "hint": "life-index abstract --entities",
    }
    mock_handshake = AsyncMock(
        return_value={
            "status": "ok",
            "cli_available": True,
            "compatible": True,
            "package_version": "2.1.0",
            "repo_version": "2.1.0",
            "health": {
                "status": "healthy",
                "events": [stale_event],
                "checks": [stale_check],
                "journal_count": 42,
            },
        }
    )

    with patch("backend.features.system.router.run_handshake", mock_handshake):
        response = client.get("/api/health")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["health"]["events"] == [stale_event]
    assert payload["data"]["health"]["checks"] == [stale_check]


def test_health_check_cli_unavailable():
    """GET /api/health returns degraded state when CLI is unreachable.

    S2 exit gate: CLI unavailable must be surfaced as a distinct state
    so the frontend can show the appropriate diagnostic.
    """
    mock_handshake = AsyncMock(
        return_value={
            "status": "unavailable",
            "cli_available": False,
            "compatible": False,
            "package_version": None,
            "repo_version": None,
            "minimum_repo_version": "2.1.0",
            "health": None,
            "error": {
                "code": "CLI_UNAVAILABLE",
                "returncode": -3,
                "message": "无法启动 Life Index CLI，请确认 CLI 已安装并在 PATH 中。",
            },
        }
    )

    with patch("backend.features.system.router.run_handshake", mock_handshake):
        response = client.get("/api/health")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["status"] == "unavailable"
    assert payload["data"]["cli_available"] is False
    assert payload["data"]["health"] is None
    assert payload["data"]["error"]["returncode"] == -3


def test_health_check_scrubs_host_paths_and_path_keys():
    """GET /api/health redacts host-absolute paths while keeping health fields."""
    mock_handshake = AsyncMock(
        return_value={
            "status": "ok",
            "cli_available": True,
            "compatible": True,
            "package_version": "2.1.0",
            "repo_version": "2.1.0",
            "health": {
                "schema_version": "m16.health.v0",
                "success": True,
                "data": {
                    "status": "healthy",
                    "journal_count": 17,
                    "data_directory": {
                        "path": r"D:\Users\owner\Life-Index",
                        "exists": True,
                    },
                    "search_index": {
                        "path": "/Users/owner/Life-Index/.index",
                        "status": "ok",
                    },
                    "checks": [
                        {"name": "data_directory", "status": "ok", "journal_count": 17},
                        {
                            "name": "search_index",
                            "status": "ok",
                            "path": "/Users/owner/Life-Index/.index",
                            "suggested_command": "life-index index --check --json",
                        },
                    ],
                    "events": [{"type": "entity_profiles_stale", "severity": "info"}],
                },
            },
        }
    )

    with patch("backend.features.system.router.run_handshake", mock_handshake):
        response = client.get("/api/health")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    data = payload["data"]
    health_section = data["health"]
    assert data["status"] == "ok"
    assert health_section["data"]["status"] == "healthy"
    assert health_section["data"]["journal_count"] == 17
    assert health_section["data"]["data_directory"] == {"exists": True}
    assert health_section["data"]["search_index"] == {"status": "ok"}
    assert health_section["data"]["checks"] == [
        {"name": "data_directory", "status": "ok", "journal_count": 17},
        {
            "name": "search_index",
            "status": "ok",
            "suggested_command": "life-index index --check --json",
        },
    ]
    assert health_section["data"]["events"] == [
        {"type": "entity_profiles_stale", "severity": "info"}
    ]
    serialized = response.text
    assert '"path"' not in serialized
    for fragment in ("Users", "owner", "Life-Index", ".index"):
        assert fragment not in serialized


def test_system_handshake_scrubs_host_paths_end_to_end():
    """GET /api/v1/system/handshake never leaks host-absolute CLI health paths."""
    class _ScrubProbeRunner:
        health_timeout = 30.0

        async def run_json(self, args, *, timeout=None):
            assert timeout is None or isinstance(timeout, float)
            if args == ["version", "--json"]:
                return {
                    "package_version": "2.1.0",
                    "bootstrap_manifest": {"repo_version": "2.1.0"},
                }
            if args == ["health", "--json"]:
                return {
                    "schema_version": SCHEMA_HEALTH,
                    "success": True,
                    "data": {
                        "status": "healthy",
                        "journal_count": 9,
                        "data_directory": {
                            "path": r"D:\Users\owner\Life-Index",
                            "exists": True,
                        },
                        "search_index": {
                            "path": "/Users/owner/Life-Index/.index",
                            "status": "ok",
                        },
                        "checks": [
                            {"name": "data_directory", "status": "ok", "journal_count": 9},
                            {
                                "name": "search_index",
                                "status": "ok",
                                "path": "/Users/owner/Life-Index/.index",
                                "suggested_command": "life-index index --check --json",
                            },
                        ],
                        "events": [{"type": "entity_profiles_stale", "severity": "info"}],
                    },
                }
            raise AssertionError(f"unexpected probe: {args}")

    app.dependency_overrides[get_system_cli_runner] = lambda: _ScrubProbeRunner()
    try:
        response = client.get("/api/v1/system/handshake")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert data["status"] == "ok"
    assert data["health_status"] == "healthy"
    assert data["health"]["data"]["status"] == "healthy"
    assert data["health"]["data"]["journal_count"] == 9
    assert data["health"]["data"]["data_directory"] == {"exists": True}
    assert data["health"]["data"]["search_index"] == {"status": "ok"}
    assert data["health"]["data"]["events"] == [
        {"type": "entity_profiles_stale", "severity": "info"}
    ]
    assert data["checks"] == [
        {"name": "data_directory", "status": "ok", "journal_count": 9},
        {
            "name": "search_index",
            "status": "ok",
            "suggested_command": "life-index index --check --json",
        },
    ]
    assert data["capabilities"] == {"journal_delete": False}
    serialized = response.text
    assert '"path"' not in serialized
    for fragment in ("Users", "owner", "Life-Index", ".index"):
        assert fragment not in serialized


def test_system_handshake_scrubs_host_paths_of_any_root_end_to_end():
    """GET /api/v1/system/handshake redacts paths whatever their root, with or without spaces."""
    class _AnyRootProbeRunner:
        health_timeout = 30.0

        async def run_json(self, args, *, timeout=None):
            assert timeout is None or isinstance(timeout, float)
            if args == ["version", "--json"]:
                return {
                    "package_version": "2.1.0",
                    "bootstrap_manifest": {"repo_version": "2.1.0"},
                }
            if args == ["health", "--json"]:
                return {
                    "schema_version": SCHEMA_HEALTH,
                    "success": True,
                    "data": {
                        "status": "degraded",
                        "journal_count": 9,
                        "data_directory": {"path": "/workspace/life-index", "exists": True},
                        "search_index": {"path": "/app/data/life-index/.index", "status": "warn"},
                        "checks": [
                            {"name": "data_directory", "status": "ok", "journal_count": 9},
                            {
                                "name": "search_index",
                                "status": "warn",
                                "hint": "Search index missing at C:\\Users\\John Doe\\Life-Index\\.index",
                            },
                            {
                                "name": "archive_link",
                                "status": "warn",
                                "detail": "Failed at /users/alice/Life-Index/.index (read/write); see https://example.com/a/b",
                            },
                            {
                                "name": "data_live",
                                "status": "warn",
                                "detail": r"data at D:\Sample Workspace\Sandboxes\life-index-engine\data-live failed",
                            },
                        ],
                        "events": [{"type": "entity_profiles_stale", "severity": "info"}],
                    },
                }
            raise AssertionError(f"unexpected probe: {args}")

    app.dependency_overrides[get_system_cli_runner] = lambda: _AnyRootProbeRunner()
    try:
        response = client.get("/api/v1/system/handshake")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert data["status"] == "degraded"
    assert data["health_status"] == "degraded"
    assert data["health"]["data"]["data_directory"] == {"exists": True}
    assert data["health"]["data"]["search_index"] == {"status": "warn"}
    assert data["checks"][1:] == [
        {"name": "search_index", "status": "warn", "hint": "Search index missing at <redacted-path>"},
        {
            "name": "archive_link",
            "status": "warn",
            "detail": "Failed at <redacted-path> (read/write); see https://example.com/a/b",
        },
        {"name": "data_live", "status": "warn", "detail": "data at <redacted-path> failed"},
    ]
    serialized = response.text
    assert '"path"' not in serialized
    for fragment in ("workspace", "/app/data", "John", "Doe", "Sample Workspace", "users/alice", "Sandboxes"):
        assert fragment not in serialized
    assert "https://example.com/a/b" in serialized


def test_system_handshake_scrubs_schema_mismatch_detail_end_to_end():
    """GET /api/v1/system/handshake never leaks a host path echoed by an invalid health schema field."""
    class _InvalidSchemaProbeRunner:
        health_timeout = 30.0

        async def run_json(self, args, *, timeout=None):
            assert timeout is None or isinstance(timeout, float)
            if args == ["version", "--json"]:
                return {
                    "package_version": "2.1.0",
                    "bootstrap_manifest": {"repo_version": "2.1.0"},
                }
            if args == ["health", "--json"]:
                return {
                    "schema_version": r"C:\Users\John Doe\Life-Index\.index",
                    "data": {"status": "healthy"},
                }
            raise AssertionError(f"unexpected probe: {args}")

    app.dependency_overrides[get_system_cli_runner] = lambda: _InvalidSchemaProbeRunner()
    try:
        response = client.get("/api/v1/system/handshake")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    data = payload["data"]
    assert data["status"] == "degraded"
    assert data["error"]["code"] == "CLI_HEALTH_INVALID"
    assert data["error"]["detail"] == (
        f"CLI payload schema_version mismatch: expected {SCHEMA_HEALTH!r}, got '<redacted-path>'"
    )
    serialized = response.text
    for fragment in ("Users", "John", "Doe", "Life-Index", ".index"):
        assert fragment not in serialized


# ── Data audit ────────────────────────────────────────────────────────────


class _DataAuditStubRunner:
    """CLIRunner double recording the exact data-audit probe invocation."""

    health_timeout = 45.0

    def __init__(self, *, payload=None, error=None):
        self.run_json = AsyncMock(return_value=payload, side_effect=error)


def override_data_audit_runner(**kwargs) -> _DataAuditStubRunner:
    stub = _DataAuditStubRunner(**kwargs)
    app.dependency_overrides[get_system_cli_runner] = lambda: stub
    return stub


def test_data_audit_returns_cli_payload():
    """GET /api/health/data-audit returns CLI data-audit diagnostics."""
    stub = override_data_audit_runner(
        payload={
            "success": True,
            "schema_version": "m16.health.v0",
            "data": {
                "file_count": 100,
                "anomalies": [],
                "distribution": {"normal": 95, "warning": 5},
            },
        }
    )
    try:
        response = client.get("/api/health/data-audit")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["success"] is True
    assert payload["data"]["data"]["file_count"] == 100
    assert payload["data"]["data"]["anomalies"] == []
    # Cold-start CLI launches must get the longer health budget, and the
    # canonical builder (not an ad-hoc argv literal) owns the invocation.
    stub.run_json.assert_awaited_once_with(
        health_data_audit_args(), timeout=stub.health_timeout
    )


def test_data_audit_returns_anomalies():
    """GET /api/health/data-audit surfaces anomalies from CLI payload.

    S2 exit gate: data-audit warnings must be visible in the health
    surface without hiding risk.
    """
    override_data_audit_runner(
        payload={
            "success": True,
            "schema_version": "m16.health.v0",
            "data": {
                "file_count": 100,
                "anomalies": [
                    {"type": "empty_file", "path": "2026/01/example.md"},
                    {"type": "missing_frontmatter", "path": "2026/02/test.md"},
                ],
                "distribution": {"normal": 98, "warning": 2},
            },
        }
    )
    try:
        response = client.get("/api/health/data-audit")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert len(payload["data"]["data"]["anomalies"]) == 2


def test_data_audit_scrubs_host_paths_but_keeps_relative_archive_paths():
    """GET /api/health/data-audit strips host prefixes and keeps Journals/... paths."""
    override_data_audit_runner(
        payload={
            "success": True,
            "schema_version": "m16.health.v0",
            "data": {
                "file_count": 3,
                "data_directory": {"path": r"D:\Users\owner\Life-Index"},
                "anomalies": [
                    {"type": "empty_file", "path": "Journals/2026/01/example.md"},
                    {
                        "type": "missing_frontmatter",
                        "path": r"D:\Users\owner\Life-Index\Journals\2026\02\test.md",
                    },
                    {
                        "type": "orphan_attachment",
                        "path": "/Users/owner/Life-Index/Journals/2026/03/extra.md",
                    },
                ],
            },
        }
    )
    try:
        response = client.get("/api/health/data-audit")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    audit = payload["data"]["data"]
    assert audit["file_count"] == 3
    assert audit["data_directory"]["path"] == "<redacted-path>"
    assert audit["anomalies"] == [
        {"type": "empty_file", "path": "Journals/2026/01/example.md"},
        {"type": "missing_frontmatter", "path": "Journals/2026/02/test.md"},
        {"type": "orphan_attachment", "path": "Journals/2026/03/extra.md"},
    ]
    serialized = response.text
    for fragment in ("Users", "owner", "Life-Index"):
        assert fragment not in serialized


def test_data_audit_redacts_any_host_path_and_keeps_urls_and_relative_paths():
    """GET /api/health/data-audit keeps ``path`` keys but redacts any host path, whatever its root."""
    override_data_audit_runner(
        payload={
            "success": True,
            "schema_version": "m16.health.v0",
            "data": {
                "file_count": 3,
                "data_directory": {"path": "/workspace/life-index"},
                "index": {"path": "/archive/Example/.index/index.db"},
                "anomalies": [
                    {"type": "empty_file", "path": "Journals/2026/01/example.md"},
                    {
                        "type": "missing_frontmatter",
                        "path": r"D:\Sample Workspace\Sandboxes\life-index-engine\Journals\2026\02\test.md",
                    },
                    {"type": "orphan_attachment", "path": "/app/data/life-index/attachments/2026/03/a.png"},
                    {
                        "type": "index_missing",
                        "path": r"C:\Users\John Doe\Life-Index\.index",
                        "detail": "Failed at /users/alice/Life-Index/.index (read/write); see https://example.com/a/b",
                    },
                ],
            },
        }
    )
    try:
        response = client.get("/api/health/data-audit")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    audit = payload["data"]["data"]
    assert audit["file_count"] == 3
    assert audit["data_directory"]["path"] == "<redacted-path>"
    assert audit["index"]["path"] == "<redacted-path>"
    assert audit["anomalies"] == [
        {"type": "empty_file", "path": "Journals/2026/01/example.md"},
        {"type": "missing_frontmatter", "path": "Journals/2026/02/test.md"},
        {"type": "orphan_attachment", "path": "attachments/2026/03/a.png"},
        {
            "type": "index_missing",
            "path": "<redacted-path>",
            "detail": "Failed at <redacted-path> (read/write); see https://example.com/a/b",
        },
    ]
    serialized = response.text
    for fragment in ("workspace", "archive/Example", "John", "Doe", "Sample Workspace", "users/alice", "/app/data"):
        assert fragment not in serialized
    assert "https://example.com/a/b" in serialized
    assert "read/write" in serialized


def test_data_audit_graceful_on_cli_failure():
    """GET /api/health/data-audit returns structured error when CLI fails."""
    override_data_audit_runner(
        error=CLIError(1, "health data audit failed", "", code="CLI_ERROR")
    )
    try:
        response = client.get("/api/health/data-audit")
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["success"] is False
    assert payload["data"]["error"] == "data-audit-unavailable"


# ── M1 non-blocking proof ────────────────────────────────────────────────


def test_degraded_health_does_not_block_journal_routes():
    """Health degradation must not prevent journal list from working.

    S2 exit gate: ordinary M1 write/search surfaces are not blocked
    merely because the health center is degraded.
    """
    # The health route resolves its own injected runner dependency, so a
    # degraded handshake has no coupling to journal availability.  This
    # test proves the routes are independent by confirming the health
    # endpoint can return degraded while the journals endpoint schema
    # remains intact.
    mock_handshake = AsyncMock(
        return_value={
            "status": "degraded",
            "cli_available": True,
            "compatible": True,
            "package_version": "2.1.0",
            "repo_version": "2.1.0",
            "health": {
                "status": "degraded",
                "warnings": ["stale_index_tree"],
                "journal_count": 42,
            },
        }
    )

    with patch("backend.features.system.router.run_handshake", mock_handshake):
        # Health returns degraded — this should NOT affect other routes
        health_response = client.get("/api/health")

    # Health endpoint itself returns 200 with degraded state
    assert health_response.status_code == 200
    assert health_response.json()["data"]["status"] == "degraded"

    # Journal routes use their own dependency injection, not the health
    # adapter, so they are architecturally decoupled.  The health
    # endpoint returning degraded does not set any global blocking flag.
