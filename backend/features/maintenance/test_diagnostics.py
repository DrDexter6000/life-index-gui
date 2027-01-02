"""Invariants of the shared diagnostic parser (retired from ``backend/adapter``).

These tests port the fail-closed stdout-parsing and write-channel invariants
that used to live against ``CLIAdapter`` onto the single
:mod:`backend.features.maintenance.diagnostics` helper, so deleting the
adapter does not delete the guarantees:

- A non-zero CLI exit still surfaces the JSON envelope printed on stdout.
- Anything without a usable JSON object degrades to an explicit structured
  failure envelope — never ``{}``.
- ``maintenance repair --apply`` executes through the process-wide write
  channel: serialized behind the global lock, spawned with ``timeout=None``.
"""

import asyncio
import json
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend.core.cli_runner import CLIRunner, _current_write_lock, mark_cli_compatible
from backend.core.errors import CLIError
from backend.features.maintenance.diagnostics import (
    cli_envelope_or_fallback,
    run_diagnostic_json,
    run_maintenance_apply_json,
    safe_json_stdout,
)

ISSUE_ID = "layout.missing_generated_index:INDEX.md"
APPLY_ARGS = ["maintenance", "repair", "--issue-id", ISSUE_ID, "--apply", "--json"]
APPLY_UNAVAILABLE = {"success": False, "error": "maintenance-repair-apply-unavailable"}


@pytest.fixture(autouse=True)
def _prime_cli_compatibility_gate():
    """These tests script the target command's own stdout (parsing semantics),
    so warm the shared compatibility gate for the real CLIRunner they drive.
    The gate's unprimed verdicts are covered in backend/core/test_core.py."""
    mark_cli_compatible("life-index")
    yield


# ── safe_json_stdout matrix ────────────────────────────────────────────────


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
    """safe_json_stdout never yields {} — only a real JSON object or the fallback."""
    fallback = {"success": False, "error": "fallback-code"}
    result = safe_json_stdout(CLIError(1, "stderr", stdout), fallback)

    assert result == (fallback if expected == "fallback" else expected)


def test_cli_envelope_or_fallback_rejects_every_non_envelope_shape():
    fallback = {"success": False, "error": "fallback-code"}
    for payload in (None, {}, [], "text", 42, True):
        assert cli_envelope_or_fallback(payload, fallback) is fallback
    envelope = {"success": True}
    assert cli_envelope_or_fallback(envelope, fallback) is envelope


# ── Read-only diagnostics fail closed ──────────────────────────────────────


class _FailingRunner:
    """CLIRunner double whose read path raises the given CLIError."""

    def __init__(self, exc: CLIError) -> None:
        self._exc = exc
        self.args_seen: list[list[str]] = []

    async def run_json(self, args, *, timeout=None):
        self.args_seen.append(list(args))
        raise self._exc


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("args", "fallback"),
    [
        (
            ["maintenance", "audit", "--json"],
            {"success": False, "error": "maintenance-audit-unavailable"},
        ),
        (
            ["maintenance", "plan", "--issue-id", ISSUE_ID, "--json"],
            {"success": False, "error": "maintenance-plan-unavailable"},
        ),
        (
            ["maintenance", "repair", "--issue-id", ISSUE_ID, "--dry-run", "--json"],
            {"success": False, "error": "maintenance-repair-dry-run-unavailable"},
        ),
        (
            ["verify", "--json"],
            {"success": False, "error": "verify-unavailable", "issues_count": 0},
        ),
        (
            ["index", "--check", "--json"],
            {"healthy": False, "error": "index-check-unavailable"},
        ),
        (
            ["index", "--cache-dry-run"],
            {"success": False, "error": "cache-dry-run-unavailable"},
        ),
    ],
)
async def test_read_only_diagnostics_fail_closed(args, fallback):
    """Timeout, crash, empty or non-object stdout → the explicit failure envelope."""
    runner = _FailingRunner(CLIError(-1, "Command timed out after 10s"))

    result = await run_diagnostic_json(runner, args, fallback)

    assert result == fallback
    assert runner.args_seen == [args]


@pytest.mark.asyncio
async def test_read_only_diagnostics_preserve_a_nonzero_exit_envelope():
    """A non-zero exit whose stdout carries JSON still yields that envelope."""
    runner = _FailingRunner(
        CLIError(1, "verification failed", '{"success": false, "issues_count": 2}')
    )

    result = await run_diagnostic_json(runner, ["verify", "--json"], {"success": False})

    assert result == {"success": False, "issues_count": 2}


@pytest.mark.asyncio
async def test_read_only_diagnostics_pass_the_timeout_through():
    class _RecordingRunner:
        def __init__(self) -> None:
            self.calls: list[tuple[list[str], float]] = []

        async def run_json(self, args, *, timeout=None):
            self.calls.append((list(args), timeout))
            return {"success": True}

    runner = _RecordingRunner()

    result = await run_diagnostic_json(
        runner, ["health", "--data-audit"], {"success": False}, timeout=45.0
    )

    assert result == {"success": True}
    assert runner.calls == [(["health", "--data-audit"], 45.0)]


# ── Apply: fail-closed stdout safety ───────────────────────────────────────


def _completed(returncode: int = 0, stdout: bytes = b"", stderr: bytes = b""):
    """Build a subprocess.CompletedProcess-like mock."""
    return MagicMock(returncode=returncode, stdout=stdout, stderr=stderr)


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
async def test_maintenance_apply_never_returns_empty_dict(stdout):
    """A non-envelope stdout from apply degrades to the explicit failure envelope."""
    with patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(0, stdout.encode("utf-8"), b""),
    ):
        result = await run_maintenance_apply_json(CLIRunner(command="life-index"), ISSUE_ID)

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
async def test_maintenance_apply_cli_error_without_envelope_returns_fallback(
    returncode, stdout, stderr
):
    """A failed apply whose stdout carries no JSON object reports the fallback code."""
    with patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(returncode, stdout.encode("utf-8"), stderr.encode("utf-8")),
    ):
        result = await run_maintenance_apply_json(CLIRunner(command="life-index"), ISSUE_ID)

    assert result == APPLY_UNAVAILABLE


@pytest.mark.asyncio
async def test_maintenance_apply_cli_error_with_envelope_keeps_it():
    """A real JSON error envelope on a failed apply is still surfaced verbatim."""
    envelope = {"success": False, "error": {"code": "E0701", "message": "target busy"}}
    with patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(1, json.dumps(envelope).encode("utf-8"), b"repair failed"),
    ):
        result = await run_maintenance_apply_json(CLIRunner(command="life-index"), ISSUE_ID)

    assert result == envelope


@pytest.mark.asyncio
async def test_maintenance_apply_keeps_string_error_envelope_on_nonzero():
    """A string ``error`` envelope on non-zero stdout survives even without a code object."""
    envelope = {"success": False, "error": "repair-busy"}
    with patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(1, json.dumps(envelope).encode("utf-8"), b"repair busy"),
    ):
        result = await run_maintenance_apply_json(CLIRunner(command="life-index"), ISSUE_ID)

    assert result == envelope


@pytest.mark.asyncio
async def test_maintenance_apply_runner_error_without_stdout_returns_fallback():
    """A runner-level failure (e.g. a timeout raise) with no stdout payload still degrades."""
    with patch(
        "backend.core.cli_runner.CLIRunner.run_write_json",
        new_callable=AsyncMock,
        side_effect=CLIError(-1, "Command timed out after 5.0s"),
    ):
        result = await run_maintenance_apply_json(CLIRunner(command="life-index"), ISSUE_ID)

    assert result == APPLY_UNAVAILABLE


@pytest.mark.asyncio
async def test_maintenance_apply_spawn_failure_returns_fallback():
    """When the CLI executable cannot be spawned/resolved, return the fallback."""
    with patch(
        "backend.core.cli_runner.subprocess.run",
        side_effect=FileNotFoundError("life-index"),
    ), patch("backend.core.cli_runner.shutil.which", return_value=None):
        result = await run_maintenance_apply_json(CLIRunner(command="life-index"), ISSUE_ID)

    assert result == APPLY_UNAVAILABLE


# ── Apply: write-channel invariants ────────────────────────────────────────


@pytest.mark.asyncio
async def test_maintenance_apply_uses_write_subprocess_without_kill_timeout():
    """The apply spawn goes through the write path with timeout=None (never killed)."""
    envelope = {
        "schema_version": "m33.maintenance_repair.v0",
        "issue_id": ISSUE_ID,
        "success": True,
        "dry_run": False,
        "applied": True,
        "error": None,
    }
    with patch(
        "backend.core.cli_runner.subprocess.run",
        return_value=_completed(0, json.dumps(envelope).encode("utf-8"), b""),
    ) as spawn:
        result = await run_maintenance_apply_json(CLIRunner(command="life-index"), ISSUE_ID)

    spawn.assert_called_once()
    called_cmd = spawn.call_args.args[0]
    assert called_cmd[:1] == ["life-index"]
    assert called_cmd[1:] == APPLY_ARGS
    assert spawn.call_args.kwargs["timeout"] is None
    assert spawn.call_args.kwargs["capture_output"] is True
    assert result == envelope


@pytest.mark.asyncio
async def test_maintenance_apply_waits_for_global_cli_runner_write_lock():
    """Apply shares CLIRunner's process-wide write lock instead of a per-instance lock."""
    envelope = {
        "schema_version": "m33.maintenance_repair.v0",
        "issue_id": ISSUE_ID,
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
        with patch(
            "backend.core.cli_runner.subprocess.run", side_effect=fake_subprocess_run
        ):
            task = asyncio.create_task(run_maintenance_apply_json(CLIRunner(command="life-index"), ISSUE_ID))
            await asyncio.sleep(0.05)
            assert writes == [], "apply must wait while the shared write lock is held"
            lock.release()
            result = await task
    finally:
        if lock.locked():
            lock.release()

    assert writes == [["life-index", *APPLY_ARGS]]
    assert result == envelope
