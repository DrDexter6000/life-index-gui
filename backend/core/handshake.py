"""Reader-first CLI v2.1.0 startup handshake for the GUI 1.0 backend.

Order matters: the GUI probes ``version --json`` first and **fails closed
below the CLI repo-version floor without ever touching data endpoints**.
Only a compatible CLI earns a ``health --json`` call.

Two version-like fields exist in the CLI payload and must never be confused:

- ``bootstrap_manifest.repo_version`` (fallback ``package_version``) — the
  product version compared against ``MIN_CLI_REPO_VERSION`` (2.1.0);
- ``bootstrap_manifest.onboarding_schema_version`` — an onboarding data
  schema generation (e.g. ``"2.0"``), which is surfaced for display only
  and is NEVER compared as a product version (``"2.0"`` is not a semver
  and would fail closed if misused as one).
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from backend.core.cli_runner import (
    CLIRunner,
    invalidate_cli_compatibility,
    mark_cli_compatible,
)
from backend.core.commands.reader import help_supports_subcommand, journal_help_args
from backend.core.commands.system import health_args, version_args
from backend.core.contracts import (
    MIN_CLI_REPO_VERSION,
    SCHEMA_HEALTH,
    is_version_at_least,
    parse_semver,
    require_schema_version,
)
from backend.core.errors import CLIError
from backend.core.presentation import scrub_host_paths

logger = logging.getLogger(__name__)


async def run_handshake(runner: CLIRunner | None = None) -> dict[str, Any]:
    """Run the reader-first GUI/CLI handshake and return its result dict.

    Result ``status`` values (closed set):

    - ``"ok"`` — compatible CLI, health payload validated;
    - ``"degraded"`` — compatible CLI whose health probe failed or carried
      a non-healthy / schema-mismatched payload;
    - ``"unhealthy"`` — compatible CLI whose health payload explicitly
      reports an unhealthy archive;
    - ``"incompatible"`` — CLI present but below the repo-version floor;
      ``upgrade_required=True`` with actionable upgrade guidance and NO
      data endpoint called;
    - ``"unavailable"`` — the CLI could not be spawned / answered at all.
    """
    runner = runner or CLIRunner()
    command = getattr(runner, "command", None)
    command_key = command if isinstance(command, str) and command else None
    try:
        version_payload = await runner.run_json(
            version_args(), timeout=getattr(runner, "health_timeout", None)
        )
    except CLIError as exc:
        if command_key:
            invalidate_cli_compatibility(command_key)
        return _terminal_result(
            status="unavailable",
            cli_available=False,
            error={
                "code": "CLI_UNAVAILABLE",
                "message": "无法启动 Life Index CLI，请确认 CLI 已安装并在 PATH 中。",
                "returncode": exc.returncode,
            },
        )
    if not isinstance(version_payload, dict):
        if command_key:
            invalidate_cli_compatibility(command_key)
        return _terminal_result(
            status="unavailable",
            cli_available=True,
            error={
                "code": "CLI_VERSION_INVALID",
                "message": "Life Index CLI 返回的版本信息不是 JSON 对象。",
            },
        )
    base = _evaluate_version(version_payload)
    if base["status"] == "incompatible":
        if command_key:
            invalidate_cli_compatibility(command_key)
        return base
    # A compatible CLI warms the shared execution gate so the first data
    # command after startup needs no second version probe.
    if command_key:
        mark_cli_compatible(command_key)
    health_result, capabilities = await asyncio.gather(
        _probe_health(runner, base),
        _probe_capabilities(runner),
    )
    health_result["capabilities"] = capabilities
    return health_result


async def _probe_capabilities(runner: CLIRunner) -> dict[str, bool]:
    """Probe additive CLI subcommands via ``--help``; fail closed on older CLIs."""
    run_text = getattr(runner, "run_text", None)
    if not callable(run_text):
        return {"journal_delete": False}
    try:
        help_text = await run_text(
            journal_help_args(), timeout=getattr(runner, "health_timeout", None)
        )
    except Exception as exc:
        logger.warning("CLI capability probe failed: %s", exc)
        return {"journal_delete": False}
    return {
        "journal_delete": isinstance(help_text, str)
        and help_supports_subcommand(help_text, "delete"),
    }


def _terminal_result(
    *,
    status: str,
    cli_available: bool,
    error: dict[str, Any],
) -> dict[str, Any]:
    """Build the closed result shape for probes that never got version data."""
    return {
        "status": status,
        "cli_available": cli_available,
        "compatible": False,
        "upgrade_required": False,
        "package_version": None,
        "repo_version": None,
        "onboarding_schema_version": None,
        "minimum_repo_version": MIN_CLI_REPO_VERSION,
        "health_status": None,
        "checks": [],
        "health": None,
        "capabilities": {"journal_delete": False},
        "error": error,
    }


def _evaluate_version(version_payload: dict[str, Any]) -> dict[str, Any]:
    manifest = version_payload.get("bootstrap_manifest")
    manifest_data = manifest if isinstance(manifest, dict) else {}
    package_version = version_payload.get("package_version") or version_payload.get("version")
    repo_version = manifest_data.get("repo_version") or version_payload.get("repo_version")
    onboarding_schema_version = manifest_data.get("onboarding_schema_version")

    # The comparison uses ONLY repo_version / package_version.
    # onboarding_schema_version (e.g. "2.0") is display metadata and never
    # a product version.
    compatible = is_version_at_least(repo_version or package_version, MIN_CLI_REPO_VERSION)

    base: dict[str, Any] = {
        "status": "degraded",
        "cli_available": True,
        "compatible": compatible,
        "upgrade_required": False,
        "package_version": package_version,
        "repo_version": repo_version,
        "onboarding_schema_version": onboarding_schema_version,
        "minimum_repo_version": MIN_CLI_REPO_VERSION,
        "health_status": None,
        "checks": [],
        "health": None,
        "capabilities": {"journal_delete": False},
        "error": None,
    }

    if not compatible:
        reported = repo_version or package_version
        parseable = parse_semver(reported) is not None if reported else False
        if parseable:
            guidance = (
                f"Life Index CLI 版本过低（{reported}），"
                f"GUI 需要 CLI {MIN_CLI_REPO_VERSION} 或更新版本，请先升级 CLI。"
            )
            code = "CLI_VERSION_UNSUPPORTED"
        else:
            guidance = (
                f"无法识别 Life Index CLI 版本（{reported or '未知'}），"
                f"GUI 需要 CLI {MIN_CLI_REPO_VERSION} 或更新版本，请先升级 CLI。"
            )
            code = "CLI_VERSION_INVALID"
        base["status"] = "incompatible"
        base["upgrade_required"] = True
        base["error"] = {"code": code, "message": guidance}
        return base

    return base


async def _probe_health(
    runner: CLIRunner,
    base: dict[str, Any],
) -> dict[str, Any]:
    try:
        health_payload = await runner.run_json(
            health_args(), timeout=getattr(runner, "health_timeout", None)
        )
    except CLIError as exc:
        base["status"] = "degraded"
        base["error"] = {
            "code": "CLI_HEALTH_UNAVAILABLE",
            "message": "CLI 已兼容但健康检查失败，功能可能受限。",
            "returncode": exc.returncode,
        }
        return base

    try:
        validated = require_schema_version(health_payload, SCHEMA_HEALTH)
    except ValueError as exc:
        base["status"] = "degraded"
        base["error"] = {
            "code": "CLI_HEALTH_INVALID",
            "message": f"CLI 健康检查载荷不符合 {SCHEMA_HEALTH} 契约。",
            # The message echoes whatever the CLI put in ``schema_version``.
            "detail": scrub_host_paths(str(exc)),
        }
        return base

    # Health payloads carry host-absolute archive paths (``data_directory.path``,
    # ``search_index.path``). They are an internal host detail: strip every
    # ``path`` key and redact remaining host prefixes before surfacing ``checks``
    # and ``health`` over the handshake endpoint.
    scrubbed = scrub_host_paths(validated, drop_path_keys=True)
    data = scrubbed.get("data")
    data_map = data if isinstance(data, dict) else {}
    raw_status = str(scrubbed.get("status") or data_map.get("status") or "").lower()
    health_status = raw_status if raw_status in {"healthy", "degraded", "unhealthy"} else "degraded"
    checks = data_map.get("checks")
    checks = [check for check in checks if isinstance(check, dict)] if isinstance(checks, list) else []
    # checks[] entries are read-only display metadata; any
    # suggested_command is shown verbatim and never executed by the GUI.

    if health_status == "healthy":
        base["status"] = "ok"
    elif health_status == "unhealthy":
        base["status"] = "unhealthy"
    else:
        base["status"] = "degraded"
    base["health_status"] = health_status
    base["checks"] = checks
    base["health"] = scrubbed
    return base


__all__ = ["run_handshake"]
