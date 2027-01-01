"""Tests for CLIAdapter — subprocess wrapper and error handling."""

import asyncio
import json
import shlex
import subprocess
import sys
from unittest.mock import ANY, AsyncMock, MagicMock, patch

import pytest

from backend.adapter.cli_adapter import (
    CLIAdapter,
    CLIError,
    MIN_SUPPORTED_CLI_VERSION,
    _normalize_version_payload,
    _safe_json_stdout,
)
from backend.core.contracts import MIN_CLI_REPO_VERSION


@pytest.fixture
def adapter():
    return CLIAdapter(command="life-index", timeout=5.0)


def _completed(returncode: int = 0, stdout: bytes = b"", stderr: bytes = b""):
    """Build a subprocess.CompletedProcess-like mock."""
    return MagicMock(returncode=returncode, stdout=stdout, stderr=stderr)


def test_adapter_floor_is_the_single_contracts_floor():
    """B1 regression: the legacy adapter owns no second floor.

    A parallel ``"1.4.5"`` literal here once let a CLI ``2.0.0`` pass
    ``/api/version`` as compatible after the GUI had dropped its 2.0.0 shims.
    The adapter's floor must *be* the ``MIN_CLI_REPO_VERSION`` object.
    """
    assert MIN_SUPPORTED_CLI_VERSION is MIN_CLI_REPO_VERSION == "2.1.0"


@pytest.mark.parametrize("version", ["2.0.0", "2.0.9", "1.9.9", "1.4.5", "1.4.4"])
def test_normalize_version_rejects_every_pre_floor_cli(version):
    """Every CLI below 2.1.0 — above and below the retired 1.4.5 floor alike — fails closed."""
    result = _normalize_version_payload({"package_version": version})

    assert result["compatible"] is False
    assert result["status"] == "degraded"
    assert result["package_version"] == version
    assert result["minimum_supported_version"] == "2.1.0"
    assert result["error"]["code"] == "CLI_VERSION_UNSUPPORTED"
    assert version in result["error"]["message"]
    assert "2.1.0" in result["error"]["message"]


@pytest.mark.parametrize("version", ["2.1.0", "2.1.7", "2.2.0", "3.0.0"])
def test_normalize_version_accepts_floor_and_newer_cli(version):
    """The floor itself and anything newer are compatible (strict ``X.Y.Z`` only)."""
    result = _normalize_version_payload({"package_version": version})

    assert result["compatible"] is True
    assert result["status"] == "ok"
    assert "error" not in result


@pytest.mark.asyncio
async def test_run_success(adapter):
    """CLIAdapter.run returns stdout on success."""
    with patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(0, b"hello stdout", b""),
    ) as mock_run:
        result = await adapter.run(["search", "--query", "test"])

    assert result == "hello stdout"
    expected_kwargs = {"capture_output": True, "env": ANY, "timeout": 5.0}
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        expected_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    mock_run.assert_called_once_with(
        ["life-index", "search", "--query", "test"],
        **expected_kwargs,
    )


@pytest.mark.asyncio
async def test_run_sets_pythonutf8_default_without_clobbering_inherited(adapter, monkeypatch):
    """CLIAdapter shares the UTF-8 subprocess env builder with CLIRunner.

    When PYTHONUTF8 is absent from the host environment, legacy adapter paths
    (such as ``/api/index-tree/discover``) still pass ``PYTHONUTF8=1`` so CJK
    names are never encoded through a legacy Windows ANSI code page; an
    explicitly inherited ``PYTHONUTF8`` is preserved.
    """
    monkeypatch.delenv("PYTHONUTF8", raising=False)
    with patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(0, b"ok", b""),
    ) as mock_run:
        await adapter.run(["entity", "list"])
    assert mock_run.call_args.kwargs["env"]["PYTHONUTF8"] == "1"

    monkeypatch.setenv("PYTHONUTF8", "0")
    with patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(0, b"ok", b""),
    ) as mock_run:
        await adapter.run(["entity", "list"])
    assert mock_run.call_args.kwargs["env"]["PYTHONUTF8"] == "0"


@pytest.mark.asyncio
async def test_run_failure(adapter):
    """CLIAdapter.run raises CLIError on non-zero exit."""
    with patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(1, b"", b"something went wrong"),
    ):
        with pytest.raises(CLIError) as exc_info:
            await adapter.run(["write"])

    assert exc_info.value.returncode == 1
    assert "something went wrong" in exc_info.value.stderr


@pytest.mark.asyncio
async def test_run_timeout(adapter):
    """CLIAdapter.run raises CLIError when the subprocess times out."""
    with patch(
        "backend.adapter.cli_adapter.subprocess.run",
        side_effect=subprocess.TimeoutExpired(cmd="life-index", timeout=0.001),
    ):
        with pytest.raises(CLIError) as exc_info:
            await adapter.run(["search"], timeout=0.001)

    assert exc_info.value.returncode == -1
    assert "timed out" in exc_info.value.stderr


@pytest.mark.asyncio
async def test_run_json_success(adapter):
    """CLIAdapter.run_json parses JSON output."""
    with patch.object(adapter, "_probe_cli_version", AsyncMock(return_value={"compatible": True})), patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(0, b'{"key": "value"}', b""),
    ):
        result = await adapter.run_json(["stats"])

    assert result == {"key": "value"}


@pytest.mark.asyncio
async def test_run_json_empty(adapter):
    """CLIAdapter.run_json returns {} for empty stdout."""
    with patch.object(adapter, "_probe_cli_version", AsyncMock(return_value={"compatible": True})), patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(0, b"   ", b""),
    ):
        result = await adapter.run_json(["stats"])

    assert result == {}


def test_real_subprocess_runs_on_selector_event_loop():
    """Root-cause-A regression guard.

    The adapter must run a real subprocess even on a ``SelectorEventLoop`` —
    the loop uvicorn configures on Windows, where the previous
    ``asyncio.create_subprocess_exec`` implementation raised
    ``NotImplementedError`` and broke every CLI-backed endpoint. Uses the
    Python executable as an always-present command and drives an explicit
    ``SelectorEventLoop`` so the regression is caught on any platform/CI,
    not only on Windows.
    """
    real_adapter = CLIAdapter(command=shlex.join([sys.executable]), timeout=30.0)
    loop = asyncio.SelectorEventLoop()
    try:
        result = loop.run_until_complete(
            real_adapter.run(["-c", "import sys; sys.stdout.write('smoke-ok')"])
        )
    finally:
        loop.close()

    assert result.strip() == "smoke-ok"


@pytest.mark.asyncio
async def test_handshake_runs_version_and_health(adapter):
    """CLIAdapter.handshake returns normalized version and health state."""
    calls = []

    async def fake_run_json(args, timeout=None):
        calls.append(args)
        if args == ["version"]:
            return {
                "package_version": "2.1.0",
                "bootstrap_manifest": {"repo_version": "2.1.0"},
            }
        if args == ["health"]:
            return {"status": "healthy", "journal_count": 3}
        raise AssertionError(f"unexpected command: {args}")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        result = await adapter.handshake()

    assert calls == [["version"], ["health"]]
    assert result["cli_available"] is True
    assert result["compatible"] is True
    assert result["status"] == "ok"
    assert result["package_version"] == "2.1.0"
    assert result["repo_version"] == "2.1.0"
    assert result["minimum_supported_version"] == "2.1.0"
    assert result["health"]["journal_count"] == 3


@pytest.mark.asyncio
@pytest.mark.parametrize("version", ["2.0.0", "2.0.9", "1.4.5"])
async def test_handshake_marks_pre_2_1_0_cli_incompatible(adapter, version):
    """B1 regression: a CLI below 2.1.0 (2.0.0 included) is rejected before any data call.

    The retired parallel ``1.4.5`` floor used to wave these versions through.
    """
    calls = []

    async def fake_run_json(args, timeout=None):
        calls.append(args)
        if args == ["version"]:
            return {
                "package_version": version,
                "bootstrap_manifest": {"repo_version": version},
            }
        raise AssertionError("health must not run before an unsupported CLI feature call")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        result = await adapter.handshake()

    assert result["cli_available"] is True
    assert result["compatible"] is False
    assert result["minimum_supported_version"] == "2.1.0"
    assert calls == [["version"]]
    assert result["error"]["code"] == "CLI_VERSION_UNSUPPORTED"
    assert version in result["error"]["message"]
    assert "2.1.0" in result["error"]["message"]
    assert "upgrade" in result["error"]["message"].lower()


@pytest.mark.asyncio
@pytest.mark.parametrize("version", ["not-a-version", "2.1", "2.1.0-rc.1"])
async def test_handshake_rejects_unparseable_cli_version_before_health_probe(adapter, version):
    """Malformed CLI versions fail closed with an actionable diagnostic."""
    calls = []

    async def fake_run_json(args, timeout=None):
        calls.append(args)
        if args == ["version"]:
            return {"package_version": version}
        raise AssertionError("health must not run after an unparseable version")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        result = await adapter.handshake()

    assert calls == [["version"]]
    assert result["cli_available"] is True
    assert result["compatible"] is False
    assert result["status"] == "degraded"
    assert result["minimum_supported_version"] == "2.1.0"
    assert result["error"]["code"] == "CLI_VERSION_INVALID"
    assert "2.1.0" in result["error"]["message"]


@pytest.mark.asyncio
@pytest.mark.parametrize("version_payload", [None, [], "2.1.0"])
async def test_handshake_rejects_non_object_version_json_before_health_probe(
    adapter,
    version_payload,
):
    """Non-object version JSON fails closed before probing health."""
    calls = []

    async def fake_run_json(args, timeout=None):
        calls.append(args)
        if args == ["version"]:
            return version_payload
        raise AssertionError("health must not run after an invalid version payload")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        result = await adapter.handshake()

    assert calls == [["version"]]
    assert result["status"] == "degraded"
    assert result["compatible"] is False
    assert result["error"]["code"] == "CLI_VERSION_INVALID"


@pytest.mark.asyncio
async def test_handshake_rejects_malformed_version_json_before_health_probe(adapter):
    """Malformed version JSON becomes a structured compatibility error."""
    calls = []

    async def fake_run_json(args, timeout=None):
        calls.append(args)
        if args == ["version"]:
            raise json.JSONDecodeError("invalid JSON", "{", 0)
        raise AssertionError("health must not run after malformed version JSON")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        result = await adapter.handshake()

    assert calls == [["version"]]
    assert result["status"] == "degraded"
    assert result["cli_available"] is True
    assert result["compatible"] is False
    assert result["error"]["code"] == "CLI_VERSION_INVALID"


@pytest.mark.asyncio
@pytest.mark.parametrize("health_payload", [None, [], "healthy"])
async def test_handshake_rejects_non_object_health_json(adapter, health_payload):
    """Non-object health JSON becomes a structured degraded result."""
    calls = []

    async def fake_run_json(args, timeout=None):
        calls.append(args)
        if args == ["version"]:
            return {"package_version": "2.1.0"}
        if args == ["health"]:
            return health_payload
        raise AssertionError(f"unexpected command: {args}")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        result = await adapter.handshake()

    assert calls == [["version"], ["health"]]
    assert result["status"] == "degraded"
    assert result["cli_available"] is True
    assert result["compatible"] is True
    assert result["health"] is None
    assert result["error"]["code"] == "CLI_HEALTH_INVALID"


@pytest.mark.asyncio
async def test_handshake_rejects_malformed_health_json(adapter):
    """Malformed health JSON becomes a structured degraded result."""
    async def fake_run_json(args, timeout=None):
        if args == ["version"]:
            return {"package_version": "2.1.0"}
        if args == ["health"]:
            raise json.JSONDecodeError("invalid JSON", "{", 0)
        raise AssertionError(f"unexpected command: {args}")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        result = await adapter.handshake()

    assert result["status"] == "degraded"
    assert result["compatible"] is True
    assert result["health"] is None
    assert result["error"]["code"] == "CLI_HEALTH_INVALID"


@pytest.mark.asyncio
async def test_feature_compatibility_probe_reads_version_without_health(adapter):
    """Feature gating performs a version-only probe instead of full handshake."""
    calls = []

    async def fake_run_json(args, timeout=None):
        calls.append(args)
        if args == ["version"]:
            return {"package_version": "2.1.0"}
        raise AssertionError(f"unexpected compatibility probe command: {args}")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        await adapter._ensure_cli_compatible()

    assert calls == [["version"]]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method_name", "args"),
    [
        ("run_json", ["search", "--query", "blocked"]),
        ("run_bytes", ["attachment", "media", "blocked.bin"]),
    ],
)
async def test_protected_cli_calls_fail_before_subprocess_on_incompatible_cli(
    adapter,
    method_name,
    args,
):
    """Every feature call is blocked before subprocess execution below the CLI floor."""
    with patch.object(
        adapter,
        "_probe_cli_version",
        AsyncMock(
            return_value={
                "status": "degraded",
                "cli_available": True,
                "compatible": False,
                "package_version": "2.0.0",
                "minimum_supported_version": "2.1.0",
            }
        ),
    ), patch("backend.adapter.cli_adapter.subprocess.run") as subprocess_run:
        with pytest.raises(CLIError) as exc_info:
            await getattr(adapter, method_name)(args)

    payload = json.loads(exc_info.value.stderr)
    assert payload["error"]["code"] == "CLI_VERSION_UNSUPPORTED"
    assert "2.1.0" in payload["error"]["message"]
    subprocess_run.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("version", ["2.0.0", "2.0.9"])
async def test_real_probe_blocks_pre_floor_cli_before_any_feature_command(adapter, version):
    """B1 regression end-to-end through the real probe (no mocked version probe).

    A CLI ``2.0.0`` was reported compatible by ``/api/version`` while the GUI
    had already dropped its 2.0.0 people-filter shim. The real
    ``version`` probe must now fail closed and no feature command may run.
    """
    executed: list[list[str]] = []

    async def fake_run(self, args, timeout=None):
        executed.append(list(args))
        if args == ["version"]:
            return json.dumps({"package_version": version})
        raise AssertionError(f"feature command must not run on CLI {version}: {args}")

    with patch.object(CLIAdapter, "run", fake_run):
        with pytest.raises(CLIError) as exc_info:
            await CLIAdapter().run_json(["search", "--query", "people-filter-breaks-on-2.0.0"])

    assert executed == [["version"]]
    payload = json.loads(exc_info.value.stderr)
    assert payload["error"]["code"] == "CLI_VERSION_UNSUPPORTED"
    assert version in payload["error"]["message"]
    assert "2.1.0" in payload["error"]["message"]


@pytest.mark.asyncio
async def test_handshake_uses_nested_health_status(adapter):
    """CLI health envelope data.status controls degraded handshake state."""

    async def fake_run_json(args, timeout=None):
        if args == ["version"]:
            return {"package_version": "2.1.0"}
        if args == ["health"]:
            return {"success": True, "data": {"status": "degraded"}}
        raise AssertionError(f"unexpected command: {args}")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        result = await adapter.handshake()

    assert result["cli_available"] is True
    assert result["compatible"] is True
    assert result["status"] == "degraded"


# --- S1 Exit Gate: Focused adapter boundary tests ---
import ast
from pathlib import Path as _Path

_S1_PROJECT_ROOT = _Path(__file__).resolve().parents[2]
_S1_BACKEND_ROOT = _S1_PROJECT_ROOT / "backend"


def _s1_production_files() -> list[_Path]:
    """Production backend Python files for S1 boundary scanning."""
    files: list[_Path] = []
    for p in _S1_BACKEND_ROOT.rglob("*.py"):
        if p.name.startswith("test_") or "__pycache__" in p.parts:
            continue
        files.append(p)
    return files


def test_adapter_does_not_construct_unsupported_stats_command():
    """S1 gate: production backend never calls a 'stats' CLI subcommand.

    There is no locked 'life-index stats' command. Dashboard statistics
    must be composed from supported read-only CLI surfaces (health, search).
    Excludes keyword-arg lists like APIRouter(tags=["stats"]).
    """
    violations: list[str] = []
    for path in _s1_production_files():
        rel = path.relative_to(_S1_PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))

        # Collect line numbers of list literals used as keyword argument values
        # (e.g. tags=["stats"]) so we can exclude them from CLI-command detection.
        keyword_list_lines: set[int] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.keyword) and isinstance(node.value, ast.List):
                keyword_list_lines.add(node.value.lineno)

        for node in ast.walk(tree):
            if not (isinstance(node, ast.List) and node.elts):
                continue
            if node.lineno in keyword_list_lines:
                continue
            first = node.elts[0]
            if (
                isinstance(first, ast.Constant)
                and isinstance(first.value, str)
                and first.value == "stats"
            ):
                violations.append(
                    f"{rel}:{node.lineno}: unsupported CLI subcommand 'stats'"
                )
    assert not violations, (
        "Unsupported 'stats' CLI subcommand found:\n" + "\n".join(violations)
    )


def test_adapter_does_not_construct_unsupported_get_command():
    """S1 gate: production backend never calls a 'get' CLI subcommand.

    There is no locked 'life-index get' command. Journal detail resolution
    uses validated search --read-top instead.
    """
    violations: list[str] = []
    for path in _s1_production_files():
        rel = path.relative_to(_S1_PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not (isinstance(node, ast.List) and node.elts):
                continue
            first = node.elts[0]
            if (
                isinstance(first, ast.Constant)
                and isinstance(first.value, str)
                and first.value == "get"
            ):
                violations.append(
                    f"{rel}:{node.lineno}: unsupported CLI subcommand 'get'"
                )
    assert not violations, (
        "Unsupported 'get' CLI subcommand found:\n" + "\n".join(violations)
    )


def test_adapter_does_not_perform_directory_scans():
    """S1 gate: production backend never scans user-data directories.

    os.scandir, os.listdir, os.walk, and Path.iterdir bypass CLI-mediated
    reads and are R3 forbidden direct structural reads.
    """
    FORBIDDEN = {
        "scandir": "os.scandir is a direct directory scan.",
        "listdir": "os.listdir is a direct directory scan.",
        "walk": "os.walk is a direct directory scan.",
        "iterdir": "Path.iterdir is a direct directory scan.",
    }
    violations: list[str] = []
    for path in _s1_production_files():
        rel = path.relative_to(_S1_PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                msg = FORBIDDEN.get(node.func.attr)
                if msg:
                    violations.append(
                        f"{rel}:{node.lineno}: .{node.func.attr}(...) - {msg}"
                    )
    assert not violations, (
        "Directory scan calls in production code:\n" + "\n".join(violations)
    )


@pytest.mark.asyncio
async def test_verify_uses_cli_json_and_preserves_nonzero_payload(adapter):
    """S3 gate: verify diagnostics use CLI stdout even on diagnostic exit."""

    async def fake_run_json(args):
        raise CLIError(
            1,
            "verification failed",
            '{"success": false, "issues_count": 2}',
        )

    with patch.object(adapter, "run_json", side_effect=fake_run_json) as run_json:
        result = await adapter.verify()

    run_json.assert_called_once_with(["verify", "--json"])
    assert result["success"] is False
    assert result["issues_count"] == 2


@pytest.mark.asyncio
async def test_index_check_uses_cli_json_and_preserves_nonzero_payload(adapter):
    """S3 gate: index check uses CLI stdout even when unhealthy."""

    async def fake_run_json(args):
        raise CLIError(
            1,
            "index unhealthy",
            '{"healthy": false, "issues": ["manifest missing"]}',
        )

    with patch.object(adapter, "run_json", side_effect=fake_run_json) as run_json:
        result = await adapter.index_check()

    run_json.assert_called_once_with(["index", "--check", "--json"])
    assert result["healthy"] is False
    assert result["issues"] == ["manifest missing"]


@pytest.mark.asyncio
async def test_index_cache_dry_run_uses_read_only_cli_surface(adapter):
    """S3 gate: cache dry-run calls the read-only cache metadata surface."""
    with patch.object(
        adapter,
        "run_json",
        AsyncMock(
            return_value={
                "success": True,
                "dry_run": True,
                "cache_version": {"would_rebuild": True},
            }
        ),
    ) as run_json:
        result = await adapter.index_cache_dry_run()

    run_json.assert_called_once_with(["index", "--cache-dry-run"])
    assert result["dry_run"] is True
    assert result["cache_version"]["would_rebuild"] is True


# --- M33 Maintenance Data Doctor adapter tests ---


@pytest.mark.asyncio
async def test_maintenance_audit_calls_cli(adapter):
    """maintenance_audit() calls ["maintenance", "audit", "--json"]."""
    with patch.object(
        adapter,
        "run_json",
        AsyncMock(return_value={"schema_version": "m33.maintenance_audit.v0", "issues": []}),
    ) as run_json:
        result = await adapter.maintenance_audit()

    run_json.assert_called_once_with(["maintenance", "audit", "--json"])
    assert result["schema_version"] == "m33.maintenance_audit.v0"
    assert result["issues"] == []


@pytest.mark.asyncio
async def test_maintenance_audit_with_domain(adapter):
    """maintenance_audit("layout,search_index") passes --domain flag."""
    with patch.object(
        adapter,
        "run_json",
        AsyncMock(
            return_value={
                "schema_version": "m33.maintenance_audit.v0",
                "domain": ["layout", "search_index"],
                "issues": [],
            }
        ),
    ) as run_json:
        result = await adapter.maintenance_audit("layout,search_index")

    run_json.assert_called_once_with(
        ["maintenance", "audit", "--domain", "layout,search_index", "--json"]
    )
    assert result["domain"] == ["layout", "search_index"]


@pytest.mark.asyncio
async def test_maintenance_plan_calls_cli(adapter):
    """maintenance_plan(issue_id) calls ["maintenance", "plan", "--issue-id", issue_id, "--json"]."""
    issue_id = "layout.missing_generated_index:INDEX.md"
    with patch.object(
        adapter,
        "run_json",
        AsyncMock(
            return_value={
                "schema_version": "m33.maintenance_plan.v0",
                "issue_id": issue_id,
                "actions": [],
            }
        ),
    ) as run_json:
        result = await adapter.maintenance_plan(issue_id)

    run_json.assert_called_once_with(
        ["maintenance", "plan", "--issue-id", issue_id, "--json"]
    )
    assert result["schema_version"] == "m33.maintenance_plan.v0"
    assert result["issue_id"] == issue_id


@pytest.mark.asyncio
async def test_maintenance_repair_dry_run_calls_cli(adapter):
    """maintenance_repair_dry_run(issue_id) calls repair --dry-run --json."""
    issue_id = "layout.missing_generated_index:INDEX.md"
    with patch.object(
        adapter,
        "run_json",
        AsyncMock(
            return_value={
                "schema_version": "m33.maintenance_repair.v0",
                "issue_id": issue_id,
                "dry_run": True,
                "changes": [],
            }
        ),
    ) as run_json:
        result = await adapter.maintenance_repair_dry_run(issue_id)

    run_json.assert_called_once_with(
        ["maintenance", "repair", "--issue-id", issue_id, "--dry-run", "--json"]
    )
    assert result["dry_run"] is True
    assert result["issue_id"] == issue_id


@pytest.mark.asyncio
async def test_maintenance_repair_apply_uses_cli_runner_write_channel(adapter):
    """maintenance_repair_apply(issue_id) executes through CLIRunner.run_write_json."""
    issue_id = "layout.missing_generated_index:INDEX.md"
    envelope = {
        "schema_version": "m33.maintenance_repair.v0",
        "issue_id": issue_id,
        "success": True,
        "dry_run": False,
        "applied": True,
        "error": None,
    }
    mock_runner = MagicMock()
    mock_runner.run_write_json = AsyncMock(return_value=envelope)
    with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
        "backend.core.cli_runner.CLIRunner",
        return_value=mock_runner,
    ) as runner_cls:
        result = await adapter.maintenance_repair_apply(issue_id)

    runner_cls.assert_called_once_with(command="life-index")
    mock_runner.run_write_json.assert_awaited_once_with(
        ["maintenance", "repair", "--issue-id", issue_id, "--apply", "--json"]
    )
    assert result == envelope


@pytest.mark.asyncio
async def test_maintenance_repair_apply_uses_write_subprocess_without_kill_timeout(adapter):
    """The apply spawn goes through CLIRunner's write path with timeout=None (never killed)."""
    issue_id = "layout.missing_generated_index:INDEX.md"
    envelope = {
        "schema_version": "m33.maintenance_repair.v0",
        "issue_id": issue_id,
        "success": True,
        "dry_run": False,
        "applied": True,
        "error": None,
    }
    completed = _completed(0, json.dumps(envelope).encode("utf-8"), b"")
    with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=completed,
    ) as runner_spawn, patch.object(
        adapter,
        "run",
        AsyncMock(side_effect=AssertionError("legacy adapter.run must not execute apply")),
    ):
        result = await adapter.maintenance_repair_apply(issue_id)

    runner_spawn.assert_called_once()
    called_cmd = runner_spawn.call_args.args[0]
    assert called_cmd == [
        "life-index",
        "maintenance",
        "repair",
        "--issue-id",
        issue_id,
        "--apply",
        "--json",
    ]
    assert runner_spawn.call_args.kwargs["timeout"] is None
    assert runner_spawn.call_args.kwargs["capture_output"] is True
    assert result == envelope


@pytest.mark.asyncio
async def test_maintenance_repair_apply_waits_for_global_cli_runner_write_lock(adapter):
    """Apply shares CLIRunner's process-wide write lock instead of a per-instance lock."""
    from backend.core.cli_runner import _current_write_lock

    issue_id = "layout.missing_generated_index:INDEX.md"
    envelope = {
        "schema_version": "m33.maintenance_repair.v0",
        "issue_id": issue_id,
        "success": True,
        "dry_run": False,
        "applied": True,
        "error": None,
    }
    writes: list[list[str]] = []

    def fake_subprocess_run(cmd, **kwargs):
        writes.append(list(cmd))
        return _completed(0, json.dumps(envelope).encode("utf-8"), b"")

    lock = _current_write_lock()
    await lock.acquire()
    try:
        with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
            "backend.core.cli_runner.subprocess.run", side_effect=fake_subprocess_run
        ):
            task = asyncio.create_task(adapter.maintenance_repair_apply(issue_id))
            await asyncio.sleep(0.05)
            assert writes == [], "apply must wait while the shared write lock is held"
            lock.release()
            result = await task
    finally:
        if lock.locked():
            lock.release()

    assert writes == [
        [
            "life-index",
            "maintenance",
            "repair",
            "--issue-id",
            issue_id,
            "--apply",
            "--json",
        ]
    ]
    assert result == envelope


@pytest.mark.asyncio
async def test_maintenance_repair_apply_stops_before_write_when_cli_incompatible(adapter):
    """Version gate still blocks apply before CLIRunner or any subprocess is touched."""
    with patch.object(
        adapter,
        "_probe_cli_version",
        AsyncMock(
            return_value={
                "status": "degraded",
                "cli_available": True,
                "compatible": False,
                "package_version": "2.0.0",
                "minimum_supported_version": "2.1.0",
            }
        ),
    ), patch("backend.core.cli_runner.CLIRunner") as runner_cls, patch(
        "backend.core.cli_runner.subprocess.run"
    ) as runner_spawn, patch.object(
        adapter,
        "run",
        AsyncMock(side_effect=AssertionError("legacy adapter.run must not execute apply")),
    ):
        result = await adapter.maintenance_repair_apply(
            "layout.missing_generated_index:INDEX.md"
        )

    assert result == {
        "success": False,
        "error": "maintenance-repair-apply-unavailable",
    }
    runner_cls.assert_not_called()
    runner_spawn.assert_not_called()


@pytest.mark.asyncio
async def test_maintenance_repair_apply_returns_error_envelope_on_nonzero(adapter):
    """If apply CLI exits non-zero but stdout has a JSON object, return it."""
    issue_id = "layout.broken"
    envelope = {"success": False, "error": {"code": "REPAIR_FAILED", "message": "cannot fix"}}
    with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(
            1, json.dumps(envelope).encode("utf-8"), b"repair failed"
        ),
    ), patch.object(
        adapter,
        "run",
        AsyncMock(side_effect=AssertionError("legacy adapter.run must not execute apply")),
    ):
        result = await adapter.maintenance_repair_apply(issue_id)

    assert result == envelope


# ── Maintenance: fail-closed stdout safety (Issue #10 audit fix) ───────────

APPLY_UNAVAILABLE = {"success": False, "error": "maintenance-repair-apply-unavailable"}
ISSUE_ID = "layout.missing_generated_index:INDEX.md"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "stdout",
    [
        "",  # timeout / crash: nothing on stdout
        "   \n\t ",  # whitespace only
        "[]",  # non-dict JSON
        "null",
        "42",
        '"text"',
        "{}",  # an empty object carries no envelope at all
        "not json at all",  # unparseable output must not raise
    ],
)
async def test_maintenance_repair_apply_never_returns_empty_dict(adapter, stdout):
    """A non-envelope stdout from apply degrades to the explicit failure envelope."""
    with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(0, stdout.encode("utf-8"), b""),
    ):
        result = await adapter.maintenance_repair_apply(ISSUE_ID)

    assert result == APPLY_UNAVAILABLE


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("returncode", "stdout", "stderr"),
    [
        (1, "", "Traceback ... crash"),  # crash: stderr only
        (1, "   ", "repair failed"),  # stderr + whitespace stdout
        (1, "[]", "repair failed"),  # non-dict JSON on stdout
        (1, "null", "repair failed"),
        (1, "{}", "repair failed"),
        (1, "{not json", "repair failed"),
    ],
)
async def test_maintenance_repair_apply_cli_error_without_envelope_returns_fallback(
    adapter, returncode, stdout, stderr
):
    """A failed apply whose stdout carries no JSON object reports the fallback code."""
    with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(
            returncode, stdout.encode("utf-8"), stderr.encode("utf-8")
        ),
    ):
        result = await adapter.maintenance_repair_apply(ISSUE_ID)

    assert result == APPLY_UNAVAILABLE


@pytest.mark.asyncio
async def test_maintenance_repair_apply_runner_error_without_stdout_returns_fallback(adapter):
    """A runner-level failure with no stdout payload still degrades to the fallback."""
    from backend.core.errors import CLIError as RunnerCLIError

    with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
        "backend.core.cli_runner.CLIRunner.run_write_json",
        AsyncMock(side_effect=RunnerCLIError(-1, "Command timed out after 5.0s")),
    ):
        result = await adapter.maintenance_repair_apply(ISSUE_ID)

    assert result == APPLY_UNAVAILABLE


@pytest.mark.asyncio
async def test_maintenance_repair_apply_spawn_failure_returns_fallback(adapter):
    """When the CLI executable cannot be spawned/resolved, return the fallback."""
    with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
        "backend.core.cli_runner.subprocess.run",
        side_effect=FileNotFoundError("life-index"),
    ), patch("backend.core.cli_runner.shutil.which", return_value=None):
        result = await adapter.maintenance_repair_apply(ISSUE_ID)

    assert result == APPLY_UNAVAILABLE


@pytest.mark.asyncio
async def test_maintenance_repair_apply_cli_error_with_envelope_keeps_it(adapter):
    """A real JSON error envelope on a failed apply is still surfaced verbatim."""
    envelope = {"success": False, "error": {"code": "E0701", "message": "target busy"}}
    with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(
            1, json.dumps(envelope).encode("utf-8"), b"repair failed"
        ),
    ):
        result = await adapter.maintenance_repair_apply(ISSUE_ID)

    assert result == envelope


@pytest.mark.asyncio
async def test_maintenance_repair_apply_keeps_string_error_envelope_on_nonzero(adapter):
    """A string ``error`` envelope on non-zero stdout survives even without a code object."""
    envelope = {"success": False, "error": "repair-busy"}
    with patch.object(adapter, "_ensure_cli_compatible", AsyncMock(return_value=None)), patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(1, json.dumps(envelope).encode("utf-8"), b"repair busy"),
    ):
        result = await adapter.maintenance_repair_apply(ISSUE_ID)

    assert result == envelope


@pytest.mark.parametrize(
    ("stdout", "expected"),
    [
        ("", "fallback"),
        ("   ", "fallback"),
        ("[]", "fallback"),
        ("null", "fallback"),
        ("42", "fallback"),
        ("{}", "fallback"),
        ("{not json", "fallback"),
        (None, "fallback"),  # a CLIError built without stdout
        ('{"success": false, "error": "x"}', {"success": False, "error": "x"}),
    ],
)
def test_safe_json_stdout_falls_back_unless_stdout_is_a_json_object(stdout, expected):
    """_safe_json_stdout never yields {} — only a real JSON object or the fallback."""
    fallback = {"success": False, "error": "fallback-code"}
    result = _safe_json_stdout(CLIError(1, "stderr", stdout), fallback)

    assert result == (fallback if expected == "fallback" else expected)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("method", "args", "fallback"),
    [
        ("maintenance_audit", (), {"success": False, "error": "maintenance-audit-unavailable"}),
        ("maintenance_plan", (ISSUE_ID,), {"success": False, "error": "maintenance-plan-unavailable"}),
        (
            "maintenance_repair_dry_run",
            (ISSUE_ID,),
            {"success": False, "error": "maintenance-repair-dry-run-unavailable"},
        ),
    ],
)
async def test_read_only_maintenance_commands_fail_closed(adapter, method, args, fallback):
    """Audit / plan / dry-run: timeout, empty or non-object stdout → explicit failure."""
    target = getattr(adapter, method)

    # CLIError path (timeout / crash): never {}.
    with patch.object(
        adapter, "run_json", AsyncMock(side_effect=CLIError(-1, "Command timed out after 5.0s"))
    ):
        assert await target(*args) == fallback

    # Exit 0 but nothing usable on stdout (run_json yields {}), or a non-object.
    for empty_payload in ({}, [], None, "text"):
        with patch.object(adapter, "run_json", AsyncMock(return_value=empty_payload)):
            assert await target(*args) == fallback

    # A real envelope is passed through untouched.
    envelope = {"success": True, "issues": []}
    with patch.object(adapter, "run_json", AsyncMock(return_value=envelope)):
        assert await target(*args) is envelope


# ── Health timeout (CLI_HEALTH_TIMEOUT) ──────────────────────────────────


@pytest.mark.asyncio
async def test_handshake_passes_health_timeout_to_run_json():
    """handshake() passes health_timeout to both version and health calls."""
    adapter = CLIAdapter(command="life-index", timeout=5.0, health_timeout=30.0)
    calls = []

    async def fake_run_json(args, timeout=None):
        calls.append((args, timeout))
        if args == ["version"]:
            return {"package_version": "2.1.0"}
        if args == ["health"]:
            return {"status": "healthy"}
        raise AssertionError(f"unexpected command: {args}")

    with patch.object(adapter, "run_json", side_effect=fake_run_json):
        await adapter.handshake()

    assert len(calls) == 2
    assert calls[0] == (["version"], 30.0)
    assert calls[1] == (["health"], 30.0)


@pytest.mark.asyncio
async def test_data_audit_passes_health_timeout_to_run_json():
    """data_audit() passes health_timeout to its run_json call."""
    adapter = CLIAdapter(command="life-index", timeout=5.0, health_timeout=30.0)

    with patch.object(
        adapter, "run_json", AsyncMock(return_value={"success": True})
    ) as run_json:
        await adapter.data_audit()

    run_json.assert_called_once_with(
        ["health", "--data-audit"], timeout=30.0
    )


@pytest.mark.asyncio
async def test_run_uses_default_timeout_not_health_timeout():
    """Ordinary run() uses CLI_TIMEOUT, not CLI_HEALTH_TIMEOUT."""
    adapter = CLIAdapter(command="life-index", timeout=5.0, health_timeout=30.0)

    with patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(0, b"ok", b""),
    ) as mock_run:
        await adapter.run(["search", "--query", "test"])

    expected_kwargs = {"capture_output": True, "env": ANY, "timeout": 5.0}
    if hasattr(subprocess, "CREATE_NO_WINDOW"):
        expected_kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    mock_run.assert_called_once_with(
        ["life-index", "search", "--query", "test"],
        **expected_kwargs,
    )


# ── M7 preview bytes, log redaction, compat TTL cache ─────────────────────


@pytest.mark.parametrize(
    ("flag", "value"),
    [
        ("--input", "/secret/input.json"),
        ("--source-root", "/photos/library"),
        ("--plan", "/secret/plan.json"),
        ("--edit", "/secret/edit.json"),
        ("--output", "/secret/out.bin"),
        ("--metadata-output", "/secret/meta.json"),
    ],
)
def test_redact_for_log_redacts_each_locator_flag(flag, value):
    """Every locator flag's value is redacted from log output."""
    from backend.adapter.cli_adapter import _redact_for_log

    out = _redact_for_log(["import", "x", flag, value, "--json"])
    assert value not in out
    assert "<redacted>" in out


def test_redact_for_log_preserves_safe_ids_and_switches():
    """Safe ids (--import-id, --attachment, --proposal-id) are not redacted."""
    from backend.adapter.cli_adapter import _redact_for_log

    out = _redact_for_log(
        ["import", "review", "--import-id", "imp_parent",
         "--attachment", "att_aaaaaaaaaaaa", "--proposal-id", "prop_x", "--json"]
    )
    assert "imp_parent" in out
    assert "att_aaaaaaaaaaaa" in out
    assert "prop_x" in out
    assert "--json" in out


def test_redact_for_log_redacts_multiple_locator_values():
    """Multiple locator flags in one command are all redacted."""
    from backend.adapter.cli_adapter import _redact_for_log

    out = _redact_for_log(
        ["import", "stage", "--plan", "/secret/plan.json",
         "--source-root", "/photos", "--json"]
    )
    assert "/secret/plan.json" not in out
    assert "/photos" not in out
    assert "stage" in out


@pytest.mark.asyncio
async def test_run_preview_bytes_returns_raw_stdout_undecoded(adapter):
    """run_preview_bytes returns exact stdout bytes, never decoded (JPEG magic)."""
    raw = b"\xff\xd8\xff\xe0\x00\x10JFIF"  # JPEG SOI, invalid as UTF-8
    with patch.object(adapter, "_probe_cli_version", AsyncMock(return_value={"compatible": True})), patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(0, raw, b""),
    ):
        result = await adapter.run_preview_bytes(
            ["import", "preview", "--import-id", "imp_p",
             "--attachment", "att_a", "--output", "-", "--json"]
        )

    assert result == raw
    assert isinstance(result, bytes)


@pytest.mark.asyncio
async def test_run_preview_bytes_raises_clierror_on_nonzero(adapter):
    """run_preview_bytes raises CLIError when the preview exits non-zero."""
    with patch.object(adapter, "_probe_cli_version", AsyncMock(return_value={"compatible": True})), patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(1, b"", b"preview failed"),
    ):
        with pytest.raises(CLIError) as exc_info:
            await adapter.run_preview_bytes(
                ["import", "preview", "--import-id", "imp_p",
                 "--attachment", "att_a", "--output", "-", "--json"]
            )

    assert exc_info.value.returncode == 1


def test_preview_concurrency_semaphore_caps_at_four():
    """The preview semaphore is configured for exactly 4 concurrent reads."""
    from backend.adapter import cli_adapter

    assert cli_adapter._PREVIEW_CONCURRENCY_LIMIT == 4


@pytest.mark.asyncio
async def test_preview_semaphore_blocks_the_fifth_concurrent_acquire():
    """Acquiring 4 permits blocks a 5th (concurrency cap enforced at runtime)."""
    from backend.adapter import cli_adapter

    sem = cli_adapter._PREVIEW_CONCURRENCY
    held = 0
    try:
        for _ in range(4):
            await sem.acquire()
            held += 1
        fifth = asyncio.ensure_future(sem.acquire())
        await asyncio.sleep(0.01)
        assert not fifth.done(), "preview semaphore must cap at 4 concurrent"
        fifth.cancel()
        try:
            await fifth
        except asyncio.CancelledError:
            pass
    finally:
        for _ in range(held):
            sem.release()


@pytest.mark.asyncio
async def test_run_logs_redacted_locator_values(adapter, caplog):
    """run() logs locator values redacted, switches and subcommands preserved."""
    import logging

    with patch(
        "backend.adapter.cli_adapter.subprocess.run",
        return_value=_completed(0, b"ok", b""),
    ):
        with caplog.at_level(logging.INFO, logger="backend.adapter.cli_adapter"):
            await adapter.run(
                ["import", "stage", "--plan", "/secret/plan.json",
                 "--source-root", "/photos", "--json"]
            )

    logged = " ".join(rec.getMessage() for rec in caplog.records)
    assert "/secret/plan.json" not in logged
    assert "/photos" not in logged
    assert "stage" in logged


@pytest.mark.asyncio
async def test_compat_probe_cached_within_ttl(adapter):
    """A positive compatibility probe is trusted within the TTL (no re-probe)."""
    calls = []

    async def fake_probe():
        calls.append(1)
        return {"compatible": True}

    with patch.object(adapter, "_probe_cli_version", side_effect=fake_probe):
        await adapter._ensure_cli_compatible()
        await adapter._ensure_cli_compatible()

    assert len(calls) == 1  # second call served from the positive cache


@pytest.mark.asyncio
async def test_requests_share_one_version_probe():
    """Each request builds its own adapter; together they check the version once."""
    commands = []

    async def fake_run(self, args, timeout=None):
        commands.append(args[0])
        await asyncio.sleep(0.01)
        return '{"package_version": "2.1.0"}'

    with patch.object(CLIAdapter, "run", fake_run):
        await asyncio.gather(*(CLIAdapter().run_json(["aggregate"]) for _ in range(5)))
        await CLIAdapter().run_json(["aggregate"])

    assert commands.count("version") == 1
    assert commands.count("aggregate") == 6


@pytest.mark.asyncio
async def test_compat_probe_not_cached_when_incompatible(adapter):
    """A negative probe is never cached — each call re-probes."""
    calls = []

    async def fake_probe():
        calls.append(1)
        return {
            "compatible": False,
            "error": {"code": "CLI_VERSION_UNSUPPORTED", "message": "too old"},
            "package_version": "2.0.0",
            "minimum_supported_version": "2.1.0",
        }

    with patch.object(adapter, "_probe_cli_version", side_effect=fake_probe):
        for _ in range(2):
            with pytest.raises(CLIError):
                await adapter._ensure_cli_compatible()

    assert len(calls) == 2  # negative result never cached


def test_adapter_module_owns_no_literal_version_floor():
    """B1 structural guard: ``cli_adapter.py`` defines no ``X.Y.Z`` floor of its own.

    The only CLI floor is ``MIN_CLI_REPO_VERSION`` in ``backend/core/contracts.py``;
    the adapter must re-export it (an ``ast.Name``), never restate a string literal.
    """
    adapter_source = _S1_BACKEND_ROOT / "adapter" / "cli_adapter.py"
    tree = ast.parse(adapter_source.read_text(encoding="utf-8"), filename=str(adapter_source))
    literal_floors: list[str] = []
    for node in tree.body:
        if not (isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant)):
            continue
        value = node.value.value
        if not isinstance(value, str):
            continue
        parts = value.split(".")
        if len(parts) == 3 and all(part.isdigit() for part in parts):
            literal_floors.extend(target.id for target in node.targets if isinstance(target, ast.Name))

    assert literal_floors == [], f"second CLI floor literal(s) restated in the adapter: {literal_floors}"
