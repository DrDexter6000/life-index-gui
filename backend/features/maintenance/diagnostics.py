"""Diagnostic-envelope helpers for the maintenance CLI surfaces.

The shared JSON-on-nonzero-exit parsing primitives
(:func:`run_diagnostic_json`, :func:`safe_json_stdout`,
:func:`cli_envelope_or_fallback`) live at the single execution boundary in
:mod:`backend.core.cli_runner` so every feature family (including the
system health data-audit) shares one implementation; this module re-exports
them for the maintenance surfaces and adds the maintenance-specific
destructive-apply wrapper.

The diagnostic commands (``verify --json``, ``index --check --json``,
``maintenance audit/plan/repair …``) deliberately exit non-zero when they
found issues.  Their stdout still carries the JSON diagnostic envelope, so
:func:`run_diagnostic_json` parses ``backend.core.errors.CLIError.stdout``
instead of discarding it, and degrades to an explicit structured *fallback*
envelope — never ``{}`` — when no usable JSON object was produced.

``maintenance repair --apply`` is a destructive write and goes through
:func:`run_maintenance_apply_json`, i.e. :meth:`CLIRunner.run_write_json`'s
serialized, never-killed write channel.
"""

from __future__ import annotations

from typing import Any

from backend.core.cli_runner import (
    cli_envelope_or_fallback,
    run_diagnostic_json,
    safe_json_stdout,
)
from backend.core.cli_runner import CLIRunner
from backend.core.errors import CLIError
from backend.core.presentation import scrub_host_paths

__all__ = [
    "cli_envelope_or_fallback",
    "maintenance_unavailable",
    "run_diagnostic_json",
    "run_maintenance_apply_json",
    "safe_json_stdout",
]


def maintenance_unavailable(code: str) -> dict[str, Any]:
    """The explicit failure envelope for a diagnostic command that produced none."""
    return {"success": False, "error": code}


async def run_maintenance_apply_json(runner: CLIRunner, issue_id: str) -> dict[str, Any]:
    """Run ``maintenance repair --issue-id <id> --apply --json`` on the write channel.

    Destructive write operation: executes through :meth:`CLIRunner.run_write_json`,
    which serializes every GUI write behind the one process-wide module lock
    and runs the subprocess with ``timeout=None`` so a long commit is never
    killed mid-write.

    If the CLI exits non-zero but returns a JSON object on stdout, return
    that parsed envelope instead of discarding it. A spawn failure, an
    empty stdout, invalid JSON or a non-object JSON value yields an
    explicit failure envelope — never an empty dict, which the router
    could otherwise mistake for a CLI result.  The envelope is
    host-path-scrubbed with relative archive locators preserved.
    """
    fallback = maintenance_unavailable("maintenance-repair-apply-unavailable")
    args = ["maintenance", "repair", "--issue-id", issue_id, "--apply", "--json"]
    try:
        payload = await runner.run_write_json(args)
    except CLIError as exc:
        return scrub_host_paths(safe_json_stdout(exc, fallback), drop_path_keys=False)
    except OSError:
        return fallback
    return scrub_host_paths(
        cli_envelope_or_fallback(payload, fallback), drop_path_keys=False
    )
