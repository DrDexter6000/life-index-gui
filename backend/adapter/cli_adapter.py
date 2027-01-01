"""CLI Adapter — async subprocess wrapper for life-index commands."""

import asyncio
import json
import logging
import os
import re
import shlex
import shutil
import subprocess
import time

from backend import config
from backend.core import cli_runner as core_cli_runner
from backend.core.cli_runner import build_cli_subprocess_env, unwrap_windows_cmd_shim
from backend.core.contracts import MIN_CLI_REPO_VERSION
from backend.core.errors import CLIError as RunnerCLIError

logger = logging.getLogger(__name__)

#: The one CLI floor for the whole backend, owned by ``backend.core.contracts``.
#: The legacy ``/api/version`` / ``/api/health`` handshake re-exports it so it can
#: never drift below the v1 handshake floor again (a second literal here once let
#: CLI 2.0.0 pass as compatible after 2.1.0-only features landed).
MIN_SUPPORTED_CLI_VERSION = MIN_CLI_REPO_VERSION

# Preview byte-streams are capped at 4 concurrent reads so a burst of image
# previews cannot exhaust subprocess/file-handle capacity. Module-level so the
# cap spans every adapter instance and request.
_PREVIEW_CONCURRENCY_LIMIT = 4
_PREVIEW_CONCURRENCY = asyncio.Semaphore(_PREVIEW_CONCURRENCY_LIMIT)

# How long a positive CLI-compatibility probe is trusted before re-probing.
# Negative probes are never cached so a CLI upgrade is detected promptly.
_COMPAT_CACHE_TTL_SECONDS = 300.0

# Shared by every adapter, because each request builds its own: when a CLI command
# last proved compatible, and the version probe currently running for it.
_compat_ok_at: dict[str, float] = {}
_compat_probes: dict[str, asyncio.Task[dict]] = {}

# Flags whose values are user-data locators / temp paths and must never appear
# in logs. Values are redacted; the flag names themselves are not sensitive.
_REDACT_LOCATOR_FLAGS = frozenset(
    {"--input", "--source-root", "--plan", "--edit", "--output", "--metadata-output"}
)

_WINDOWS_NO_WINDOW_KWARGS: dict[str, int] = (
    {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if os.name == "nt" else {}
)


def _redact_for_log(cmd: list[str]) -> str:
    """Render a CLI argv list for logging with locator values redacted.

    Walks the token list and replaces the value following any locator flag
    (``--plan``, ``--source-root``, ``--input``, ``--edit``, ``--output``,
    ``--metadata-output``) with ``<redacted>``. Safe ids (``--import-id``,
    ``--attachment``, ``--proposal-id``) and switches are preserved.
    """
    redacted: list[str] = []
    i = 0
    n = len(cmd)
    while i < n:
        token = cmd[i]
        redacted.append(token)
        if token in _REDACT_LOCATOR_FLAGS and i + 1 < n:
            redacted.append("<redacted>")
            i += 2
        else:
            i += 1
    return shlex.join(redacted)


class CLIError(Exception):
    """Raised when a CLI command fails."""

    def __init__(self, returncode: int, stderr: str, stdout: str = ""):
        self.returncode = returncode
        self.stderr = stderr
        self.stdout = stdout
        super().__init__(f"CLI exited with code {returncode}: {stderr[:200]}")


class CLIAdapter:
    """Wraps `life-index` CLI calls as async subprocess invocations."""

    def __init__(
        self,
        command: str = config.CLI_COMMAND,
        timeout: float = config.CLI_TIMEOUT,
        health_timeout: float = config.CLI_HEALTH_TIMEOUT,
    ):
        self._command = command
        self._timeout = timeout
        self._health_timeout = health_timeout

    async def run(
        self,
        args: list[str],
        timeout: float | None = None,
    ) -> str:
        """Run a CLI command and return stdout. Raises CLIError on failure.

        Runs a blocking ``subprocess.run`` inside a worker thread instead of
        ``asyncio.create_subprocess_exec``. The async variant raises
        ``NotImplementedError`` on Windows when the running loop is a
        ``SelectorEventLoop`` (the loop uvicorn configures), which broke every
        CLI-backed endpoint. The thread approach is independent of the event
        loop policy and behaves identically on every platform, so dev and
        production share one code path.
        """
        cmd = [*shlex.split(self._command), *args]
        if cmd:
            cmd[0] = unwrap_windows_cmd_shim(cmd[0])
        effective_timeout = timeout or self._timeout

        logger.info("CLI: %s", _redact_for_log(cmd))

        env = build_cli_subprocess_env()

        try:
            completed = await asyncio.to_thread(
                subprocess.run,
                cmd,
                capture_output=True,
                env=env,
                timeout=effective_timeout,
                **_WINDOWS_NO_WINDOW_KWARGS,
            )
        except FileNotFoundError:
            resolved = shutil.which(cmd[0]) if cmd else None
            if not resolved or resolved == cmd[0]:
                raise
            resolved = unwrap_windows_cmd_shim(resolved)
            completed = await asyncio.to_thread(
                subprocess.run,
                [resolved, *cmd[1:]],
                capture_output=True,
                env=env,
                timeout=effective_timeout,
                **_WINDOWS_NO_WINDOW_KWARGS,
            )
        except subprocess.TimeoutExpired:
            raise CLIError(-1, f"Command timed out after {effective_timeout}s")

        stdout = completed.stdout.decode("utf-8", errors="replace")
        stderr = completed.stderr.decode("utf-8", errors="replace")

        if completed.returncode != 0:
            raise CLIError(completed.returncode, stderr, stdout)

        return stdout

    async def run_bytes(
        self,
        args: list[str],
        timeout: float | None = None,
    ) -> bytes:
        """Run a CLI command and return raw stdout bytes."""
        if not _is_handshake_call(args):
            await self._ensure_cli_compatible()

        cmd = [*shlex.split(self._command), *args]
        if cmd:
            cmd[0] = unwrap_windows_cmd_shim(cmd[0])
        effective_timeout = timeout or self._timeout

        logger.info("CLI: %s", _redact_for_log(cmd))

        env = build_cli_subprocess_env()

        try:
            completed = await asyncio.to_thread(
                subprocess.run,
                cmd,
                capture_output=True,
                env=env,
                timeout=effective_timeout,
                **_WINDOWS_NO_WINDOW_KWARGS,
            )
        except FileNotFoundError:
            resolved = shutil.which(cmd[0]) if cmd else None
            if not resolved or resolved == cmd[0]:
                raise
            resolved = unwrap_windows_cmd_shim(resolved)
            completed = await asyncio.to_thread(
                subprocess.run,
                [resolved, *cmd[1:]],
                capture_output=True,
                env=env,
                timeout=effective_timeout,
                **_WINDOWS_NO_WINDOW_KWARGS,
            )
        except subprocess.TimeoutExpired:
            raise CLIError(-1, f"Command timed out after {effective_timeout}s")

        stderr = completed.stderr.decode("utf-8", errors="replace")
        stdout_text = completed.stdout.decode("utf-8", errors="replace")

        if completed.returncode != 0:
            raise CLIError(completed.returncode, stderr, stdout_text)

        return completed.stdout

    async def run_preview_bytes(
        self,
        args: list[str],
        timeout: float | None = None,
    ) -> bytes:
        """Run a preview CLI command and return raw stdout bytes (undecoded).

        Preview payloads are binary (image bytes); decoding would corrupt
        them, so the success path returns ``completed.stdout`` verbatim.
        Concurrency is capped by the module-level preview semaphore so a burst
        of previews cannot exhaust subprocess / file-handle capacity.
        """
        if not _is_handshake_call(args):
            await self._ensure_cli_compatible()

        cmd = [*shlex.split(self._command), *args]
        if cmd:
            cmd[0] = unwrap_windows_cmd_shim(cmd[0])
        effective_timeout = timeout or self._timeout

        logger.info("CLI: %s", _redact_for_log(cmd))

        env = build_cli_subprocess_env()

        async with _PREVIEW_CONCURRENCY:
            try:
                completed = await asyncio.to_thread(
                    subprocess.run,
                    cmd,
                    capture_output=True,
                    env=env,
                    timeout=effective_timeout,
                    **_WINDOWS_NO_WINDOW_KWARGS,
                )
            except FileNotFoundError:
                resolved = shutil.which(cmd[0]) if cmd else None
                if not resolved or resolved == cmd[0]:
                    raise
                resolved = unwrap_windows_cmd_shim(resolved)
                completed = await asyncio.to_thread(
                    subprocess.run,
                    [resolved, *cmd[1:]],
                    capture_output=True,
                    env=env,
                    timeout=effective_timeout,
                    **_WINDOWS_NO_WINDOW_KWARGS,
                )
            except subprocess.TimeoutExpired:
                raise CLIError(-1, f"Command timed out after {effective_timeout}s")

        stderr = completed.stderr.decode("utf-8", errors="replace")
        stdout_text = completed.stdout.decode("utf-8", errors="replace")

        if completed.returncode != 0:
            raise CLIError(completed.returncode, stderr, stdout_text)

        return completed.stdout

    async def _ensure_cli_compatible(self) -> None:
        """Fail closed before any feature CLI command below the GUI floor.

        A positive probe is trusted for ``_COMPAT_CACHE_TTL_SECONDS`` so the
        CLI version is not re-probed on every request; a negative probe is
        never cached, so a CLI upgrade is detected promptly.
        """
        if time.time() - _compat_ok_at.get(self._command, 0.0) < _COMPAT_CACHE_TTL_SECONDS:
            return

        version_probe = await self._shared_version_probe()
        if version_probe.get("compatible") is True:
            return

        error = version_probe.get("error")
        error_data = error if isinstance(error, dict) else {}
        code = str(error_data.get("code") or "CLI_VERSION_UNSUPPORTED")
        package_version = version_probe.get("package_version") or "unknown"
        minimum = version_probe.get("minimum_supported_version") or MIN_SUPPORTED_CLI_VERSION
        message = str(
            error_data.get("message")
            or f"Life Index CLI {package_version} is incompatible; GUI requires CLI {minimum} or newer."
        )
        payload = {
            "ok": False,
            "error": {"code": code, "message": message},
        }
        raise CLIError(-2, json.dumps(payload, ensure_ascii=False))

    async def run_json(
        self,
        args: list[str],
        timeout: float | None = None,
    ) -> dict | list:
        """Run a CLI command and parse JSON output."""
        if not _is_handshake_call(args):
            await self._ensure_cli_compatible()
        stdout = await self.run(args, timeout=timeout)
        text = stdout.strip()
        if not text:
            return {}
        return json.loads(text)

    async def handshake(self) -> dict:
        """Run the GUI/CLI compatibility handshake.

        Uses ``CLI_HEALTH_TIMEOUT`` so cold-start CLI launches
        (e.g. ``life-index health`` on first load) are not rejected
        by the shorter general-purpose ``CLI_TIMEOUT``.
        """
        try:
            version_probe = await self._shared_version_probe()
        except CLIError as exc:
            return {
                "status": "degraded",
                "cli_available": False,
                "compatible": False,
                "package_version": None,
                "repo_version": None,
                "minimum_supported_version": MIN_SUPPORTED_CLI_VERSION,
                "health": None,
                "error": {
                    "returncode": exc.returncode,
                    "message": exc.stderr or exc.stdout,
                },
            }

        if version_probe.get("compatible") is not True:
            return version_probe

        try:
            health_payload = await self.run_json(
                ["health"], timeout=self._health_timeout
            )
        except CLIError as exc:
            return {
                "status": "degraded",
                "cli_available": True,
                "compatible": True,
                "package_version": version_probe["package_version"],
                "repo_version": version_probe["repo_version"],
                "minimum_supported_version": version_probe["minimum_supported_version"],
                "health": None,
                "error": {
                    "returncode": exc.returncode,
                    "message": exc.stderr or exc.stdout,
                },
            }
        except (TypeError, ValueError) as exc:
            return _invalid_health_result(version_probe, f"Life Index CLI returned invalid health JSON: {exc}")

        if not isinstance(health_payload, dict):
            return _invalid_health_result(
                version_probe,
                "Life Index CLI returned a non-object health JSON payload.",
            )

        health_data = health_payload
        health_body = health_data.get("data")
        health_body_data = health_body if isinstance(health_body, dict) else {}
        health_status = str(
            health_data.get("status") or health_body_data.get("status") or ""
        ).lower()
        health_success = health_data.get("success", True) is not False
        healthy = health_success and health_status in {"", "ok", "healthy", "pass"}

        return {
            **version_probe,
            "status": "ok" if healthy else "degraded",
            "health": health_data,
        }

    async def _shared_version_probe(self) -> dict:
        """Probe the version once for all requests that need it at the same time."""
        probe = _compat_probes.get(self._command)
        if probe is None or probe.done() or probe.get_loop() is not asyncio.get_running_loop():
            probe = asyncio.create_task(self._probe_cli_version())
            _compat_probes[self._command] = probe
        version_probe = await asyncio.shield(probe)
        if version_probe.get("compatible") is True:
            _compat_ok_at[self._command] = time.time()
        return version_probe

    async def _probe_cli_version(self) -> dict:
        """Probe and normalize only the CLI version for feature gating."""
        try:
            version_payload = await self.run_json(
                ["version"], timeout=self._health_timeout
            )
        except (TypeError, ValueError) as exc:
            return _invalid_version_result(
                f"Life Index CLI returned invalid version JSON: {exc}"
            )
        return _normalize_version_payload(version_payload)

    async def data_audit(self) -> dict:
        """Run ``health --data-audit`` and return the CLI payload.

        Read-only diagnostic surface; safe for GUI consumption per the
        M2 S1 maintenance surface inventory.  Uses ``CLI_HEALTH_TIMEOUT``
        so cold-start CLI launches are not prematurely timed out.
        """
        try:
            return await self.run_json(
                ["health", "--data-audit"], timeout=self._health_timeout
            )
        except CLIError:
            return {
                "success": False,
                "error": "data-audit-unavailable",
            }

    async def verify(self) -> dict:
        """Run ``verify --json`` and return integrity diagnostics.

        Read-only diagnostic surface; safe for GUI consumption per the
        M2 S1 maintenance surface inventory (section 2.1).
        CLI may exit non-zero on issues — treat as diagnostic payload,
        not fatal error.
        """
        try:
            return await self.run_json(["verify", "--json"])
        except CLIError as exc:
            # CLI exits non-zero when issues found — capture stdout as diagnostic
            try:
                payload = json.loads(exc.stdout) if exc.stdout else {}
                return (
                    payload
                    if isinstance(payload, dict)
                    else {"success": False, "issues_count": 0, "raw_output": exc.stdout}
                )
            except Exception:
                return {"success": False, "error": "verify-unavailable", "issues_count": 0}

    async def index_check(self) -> dict:
        """Run ``index --check --json`` and return index health diagnostics.

        Read-only diagnostic surface; safe for GUI consumption per the
        M2 S1 maintenance surface inventory (section 3.1).
        CLI exits non-zero when unhealthy — treat as diagnostic payload.
        """
        try:
            return await self.run_json(["index", "--check", "--json"])
        except CLIError as exc:
            try:
                payload = json.loads(exc.stdout) if exc.stdout else {}
                return (
                    payload
                    if isinstance(payload, dict)
                    else {"healthy": False, "error": "index-check-unavailable"}
                )
            except Exception:
                return {"healthy": False, "error": "index-check-unavailable"}

    async def index_cache_dry_run(self) -> dict:
        """Run ``index --cache-dry-run`` and return cache metadata diagnostics.

        Read-only cache-only metadata check; safe for GUI consumption per the
        M2 S1 maintenance surface inventory (section 3.2).
        """
        try:
            return await self.run_json(["index", "--cache-dry-run"])
        except CLIError:
            return {"success": False, "error": "cache-dry-run-unavailable"}

    async def maintenance_audit(self, domain: str | None = None) -> dict:
        """Run ``maintenance audit --json`` and return the CLI payload.

        Read-only diagnostic surface for the Data Doctor maintenance contract.
        Optional *domain* filters audit to specific domains (CSV string).
        CLI may exit non-zero on issues — treat as diagnostic payload.
        """
        fallback = _maintenance_unavailable("maintenance-audit-unavailable")
        args = ["maintenance", "audit"]
        if domain:
            args.extend(["--domain", domain])
        args.append("--json")
        try:
            return _cli_envelope_or_fallback(await self.run_json(args), fallback)
        except CLIError as exc:
            return _safe_json_stdout(exc, fallback)

    async def maintenance_plan(self, issue_id: str) -> dict:
        """Run ``maintenance plan --issue-id <id> --json`` and return plan payload.

        Read-only repair plan for a specific maintenance issue.
        CLI may exit non-zero — treat as diagnostic payload.
        """
        fallback = _maintenance_unavailable("maintenance-plan-unavailable")
        args = ["maintenance", "plan", "--issue-id", issue_id, "--json"]
        try:
            return _cli_envelope_or_fallback(await self.run_json(args), fallback)
        except CLIError as exc:
            return _safe_json_stdout(exc, fallback)

    async def maintenance_repair_dry_run(self, issue_id: str) -> dict:
        """Run ``maintenance repair --issue-id <id> --dry-run --json``.

        Read-only dry-run preview of repair actions.
        CLI may exit non-zero — treat as diagnostic payload.
        """
        fallback = _maintenance_unavailable("maintenance-repair-dry-run-unavailable")
        args = ["maintenance", "repair", "--issue-id", issue_id, "--dry-run", "--json"]
        try:
            return _cli_envelope_or_fallback(await self.run_json(args), fallback)
        except CLIError as exc:
            return _safe_json_stdout(exc, fallback)

    async def maintenance_repair_apply(self, issue_id: str) -> dict:
        """Run ``maintenance repair --issue-id <id> --apply --json``.

        Destructive write operation: executes through :class:`CLIRunner`'s
        write channel, which serializes every GUI write behind the one
        process-wide module lock and runs the subprocess with
        ``timeout=None`` so a long commit is never killed mid-write. The
        CLI compatibility gate still runs before the write.

        If the CLI exits non-zero but returns a JSON object on stdout, return
        that parsed envelope instead of discarding it. A spawn failure, an
        empty stdout, invalid JSON or a non-object JSON value yields an
        explicit failure envelope — never an empty dict, which the router
        could otherwise mistake for a CLI result.
        """
        fallback = _maintenance_unavailable("maintenance-repair-apply-unavailable")
        args = ["maintenance", "repair", "--issue-id", issue_id, "--apply", "--json"]
        try:
            await self._ensure_cli_compatible()
        except CLIError:
            return fallback
        runner = core_cli_runner.CLIRunner(command=self._command)
        try:
            payload = await runner.run_write_json(args)
        except RunnerCLIError as exc:
            return _safe_json_stdout(exc, fallback)
        except OSError:
            return fallback
        return _cli_envelope_or_fallback(payload, fallback)


def _maintenance_unavailable(code: str) -> dict:
    """The explicit failure envelope for a maintenance command that produced none."""
    return {"success": False, "error": code}


def _cli_envelope_or_fallback(payload: object, fallback: dict) -> dict:
    """Return *payload* only when it is a non-empty JSON object, else *fallback*.

    Fail-closed: an empty object, a non-object JSON value (list, null, number,
    string) or ``None`` (nothing parsed) can never be mistaken for a CLI
    envelope — they all degrade to the explicit failure envelope instead.
    """
    return payload if isinstance(payload, dict) and payload else fallback


def _safe_json_stdout(exc: CLIError | RunnerCLIError, fallback: dict) -> dict:
    """Parse JSON from CLIError stdout; return *fallback* unless it is a JSON object.

    A timeout (empty stdout), a crash or a stderr-only exit carries no payload
    on stdout, so the structured ``fallback`` is returned — never ``{}``.
    """
    stdout = exc.stdout or ""
    try:
        payload = json.loads(stdout) if stdout.strip() else None
    except ValueError:
        payload = None
    return _cli_envelope_or_fallback(payload, fallback)


def _normalize_version_payload(payload: object) -> dict:
    """Normalize a version response using one strict compatibility policy."""
    version_data = payload if isinstance(payload, dict) else {}
    manifest = version_data.get("bootstrap_manifest")
    manifest_data = manifest if isinstance(manifest, dict) else {}
    package_version = (
        version_data.get("package_version")
        or version_data.get("version")
        or version_data.get("repo_version")
    )
    repo_version = manifest_data.get("repo_version") or version_data.get(
        "repo_version"
    )
    result = {
        "status": "degraded",
        "cli_available": True,
        "compatible": False,
        "package_version": package_version,
        "repo_version": repo_version,
        "minimum_supported_version": MIN_SUPPORTED_CLI_VERSION,
        "health": None,
    }
    if _version_parts(package_version) is None:
        result["error"] = {
            "code": "CLI_VERSION_INVALID",
            "message": (
                "Life Index CLI reported an unparseable version "
                f"{package_version or 'unknown'!r}; GUI requires CLI "
                f"{MIN_SUPPORTED_CLI_VERSION} or newer."
            ),
        }
        return result
    if not _version_gte(package_version, MIN_SUPPORTED_CLI_VERSION):
        result["error"] = {
            "code": "CLI_VERSION_UNSUPPORTED",
            "message": (
                f"Life Index CLI {package_version} is below the GUI minimum "
                f"CLI {MIN_SUPPORTED_CLI_VERSION}; upgrade the CLI before using GUI data features."
            ),
        }
        return result
    result["status"] = "ok"
    result["compatible"] = True
    return result


def _invalid_version_result(message: str) -> dict:
    """Return the structured result for malformed version JSON."""
    result = _normalize_version_payload(None)
    result["error"]["message"] = message
    return result


def _invalid_health_result(version_probe: dict, message: str) -> dict:
    """Return a degraded handshake result for malformed health JSON."""
    return {
        **version_probe,
        "status": "degraded",
        "health": None,
        "error": {
            "code": "CLI_HEALTH_INVALID",
            "message": message,
        },
    }


def _version_gte(actual: str | None, minimum: str) -> bool:
    """Compare strictly parseable dotted numeric versions."""
    actual_parts = _version_parts(actual)
    minimum_parts = _version_parts(minimum)
    if actual_parts is None or minimum_parts is None:
        return False
    return actual_parts >= minimum_parts


def _version_parts(value: str | None) -> tuple[int, ...] | None:
    """Parse only an exact MAJOR.MINOR.PATCH CLI version."""
    if not isinstance(value, str):
        return None
    normalized = value.strip()
    if not re.fullmatch(r"\d+\.\d+\.\d+", normalized):
        return None
    return tuple(int(part) for part in normalized.split("."))


def _is_handshake_call(args: list[str]) -> bool:
    """Allow only the exact version/health probes used by ``handshake``."""
    return args in (["version"], ["health"])
