"""The single CLI v2.0.0 subprocess executor for GUI 1.0 (``backend/core``).

Every ``life-index`` invocation from the v1.0 backend goes through
:class:`CLIRunner`.  Design rules that are load-bearing, not cosmetic:

- **Thread-based execution** (``asyncio.to_thread(subprocess.run, ...)``):
  ``asyncio.create_subprocess_exec`` raises ``NotImplementedError`` on the
  Windows ``SelectorEventLoop`` uvicorn configures, so all subprocess work
  runs in worker threads and is loop-policy independent.

- **Write commands are NEVER killed on timeout.**  Read paths
  (``run_json``/``run_bytes``) pass ``timeout`` to ``subprocess.run`` so a
  hung CLI cannot pin a request forever.  Write paths
  (``run_write_json``/``run_write_with_data_file``) run ``subprocess.run``
  with ``timeout=None``: the CLI commits journal entries to disk, and
  killing it mid-write could corrupt the archive.  The optional
  ``soft_timeout`` is a caller-side ``asyncio.wait_for(asyncio.shield(task))``
  *observation* deadline only — on expiry we log a warning and **keep
  waiting** for the process to finish committing cleanly; we never cancel
  the underlying work.

- **Write serialization**: all write commands share one module-level
  ``asyncio.Lock`` so concurrent GUI writes cannot interleave CLI mutations.

- **Windows ``.cmd`` fallback**: on Windows, ``life-index`` may be a
  ``.cmd``/``.bat`` shim that ``subprocess.run`` cannot spawn directly
  (``FileNotFoundError``).  On that error we re-resolve via
  ``shutil.which`` and retry once with the absolute path — keeping the
  original ``cmd[0]`` on the first attempt so tests can observe exactly
  ``["life-index", ...]``.

- **Payload files** are written UTF-8 **without BOM** via raw
  ``os.open``-level primitives (``tempfile.mkstemp`` + ``os.write``), never
  builtin ``open`` — the bytes on disk are exactly
  ``json.dumps(...).encode("utf-8")`` and the AST boundary gate's
  no-direct-file-access rule holds.

- **UTF-8 mode for the child**: every subprocess environment gets
  ``PYTHONUTF8=1`` unless the caller (``extra_env``) or the inherited
  environment already set it, so CLI stdout carrying user text (Chinese
  ``stored_text``, snippets) is never decoded through a legacy Windows ANSI
  code page.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import shlex
import shutil
import stat
import subprocess
import tempfile
from collections.abc import Awaitable, Callable
from typing import Any

from backend import config
from backend.core.errors import CLIError, extract_cli_error_envelope

logger = logging.getLogger(__name__)

#: Serializes every write command process-wide: concurrent journal writes
#: must not interleave CLI-side mutations of the archive and its indexes.
_WRITE_LOCK = asyncio.Lock()

#: Caps concurrent media byte reads so a burst of image previews cannot
#: exhaust subprocess / file-handle capacity.
_MEDIA_READ_CONCURRENCY = asyncio.Semaphore(4)

#: Prevents transient cmd.exe console window flashes when backend runs headless on Windows.
_WINDOWS_NO_WINDOW_KWARGS: dict[str, Any] = (
    {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if os.name == "nt" else {}
)

_WINDOWS_CMD_SHIM_LINE_RE = re.compile(
    r'^(?:@)?(?:call\s+)?(?:"([^"]+\.exe)"|(\S+\.exe))\s+%\*\s*$',
    re.IGNORECASE,
)


def unwrap_windows_cmd_shim(executable: str) -> str:
    """Resolve a simple Windows ``.cmd``/``.bat`` forwarding shim to its ``.exe``.

    Spawning a ``.cmd`` shim runs ``cmd.exe``, which truncates command-line
    arguments at the first embedded newline (``\\n``) — silently dropping
    multiline ``--replace-content`` payloads.  Unwrapping single-line
    ``"<target>.exe" %*`` shims invokes the real executable directly without
    ``cmd.exe``.

    Uses raw ``os.open``/``os.read``/``os.stat`` (never builtin ``open`` or
    ``Path.exists``) to stay compliant with the L1 AST boundary gate, and
    returns *executable* unchanged if the file is missing, multi-line, or not
    a plain forwarding shim.
    """
    if os.name != "nt" or not executable.lower().endswith((".cmd", ".bat")):
        return executable
    try:
        fd = os.open(executable, os.O_RDONLY)
        try:
            raw = os.read(fd, 4096)
        finally:
            os.close(fd)
    except OSError:
        return executable

    active_lines: list[str] = []
    for raw_line in raw.decode("utf-8", errors="ignore").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        lowered = line.lower()
        if (
            lowered in {"@echo off", "echo off", "setlocal", "@setlocal", "endlocal", "@endlocal"}
            or lowered.startswith(("rem ", "::"))
        ):
            continue
        active_lines.append(line)

    if len(active_lines) != 1:
        return executable

    match = _WINDOWS_CMD_SHIM_LINE_RE.match(active_lines[0])
    if not match:
        return executable

    target = (match.group(1) or match.group(2) or "").strip()
    if not target:
        return executable
    if "%~dp0" in target.lower():
        shim_dir = os.path.dirname(os.path.abspath(executable)) + os.sep
        target = re.sub(r"%~dp0", lambda _: shim_dir, target, flags=re.IGNORECASE)

    try:
        st = os.stat(target)
    except OSError:
        return executable
    return target if stat.S_ISREG(st.st_mode) else executable


def _rebind_to_running_loop(primitive, factory):  # noqa: ANN001
    """Recreate an asyncio primitive bound to a foreign, dead event loop.

    Module-level asyncio primitives bind to the first loop that uses them.
    Production runs exactly one uvicorn loop, so rebinding never triggers
    there; pytest-asyncio creates a fresh loop per test, which would
    otherwise poison the shared lock/semaphore across tests.
    """
    bound_loop = getattr(primitive, "_loop", None)
    if bound_loop is None:
        return primitive
    running = asyncio.get_running_loop()
    if bound_loop is running:
        return primitive
    return factory()


def _current_write_lock() -> asyncio.Lock:
    """Return the process-wide write lock, rebound to the running loop if needed."""
    global _WRITE_LOCK
    _WRITE_LOCK = _rebind_to_running_loop(_WRITE_LOCK, asyncio.Lock)
    return _WRITE_LOCK


async def wait_for_pending_writes() -> None:
    """Return once in-flight GUI writes (e.g. an index rebuild) have finished.

    Index diagnostics taken mid-rebuild see a half-built index and report
    every entry as missing, so they queue behind the write instead.
    """
    async with _current_write_lock():
        return


def _media_concurrency() -> asyncio.Semaphore:
    global _MEDIA_READ_CONCURRENCY
    _MEDIA_READ_CONCURRENCY = _rebind_to_running_loop(
        _MEDIA_READ_CONCURRENCY, lambda: asyncio.Semaphore(4)
    )
    return _MEDIA_READ_CONCURRENCY

#: Safe non-PII flags whose following value may appear in INFO logs.
#: Every other ``--flag <value>`` pair is redacted by default so new user-data
#: flags (locations, people, filters, tags, content) can never leak into logs.
_SAFE_LOG_VALUE_FLAGS = frozenset(
    {
        "--variant",
        "--max-px",
        "--output",
        "--metadata-output",
        "--range",
        "--limit",
        "--offset",
        "--level",
        "--view",
        "--unit",
        "--predicate",
        "--facet",
        "--from",
        "--to",
        "--date",
        "--revision",
        "--expected-revision",
        "--id",
    }
)


def redact_args_for_log(cmd: list[str]) -> str:
    """Render a CLI argv list for logging with sensitive values redacted.

    Uses a default-redact posture: any ``--flag <value>`` pair (or
    ``--flag=<value>``, the form of values starting with ``-``) whose flag is
    not in :data:`_SAFE_LOG_VALUE_FLAGS` has its value replaced with
    ``<redacted>``.  Boolean switches (followed by another flag or end-of-argv)
    and safe structural parameters are preserved verbatim.
    """
    redacted: list[str] = []
    i = 0
    n = len(cmd)
    while i < n:
        token = cmd[i]
        flag, joined, _ = token.partition("=")
        if joined and flag.startswith("--") and flag not in _SAFE_LOG_VALUE_FLAGS:
            redacted.append(f"{flag}=<redacted>")
            i += 1
            continue
        redacted.append(token)
        if (
            token.startswith("--")
            and token not in _SAFE_LOG_VALUE_FLAGS
            and i + 1 < n
            and not cmd[i + 1].startswith("-")
        ):
            redacted.append("<redacted>")
            i += 2
        else:
            i += 1
    return shlex.join(redacted)


def write_utf8_no_bom_tempfile(payload: dict[str, Any]) -> str:
    """Write *payload* as UTF-8 JSON **without BOM** to a private temp file.

    Uses ``tempfile.mkstemp`` + raw ``os.write`` loop so the bytes on disk are
    exactly ``json.dumps(...).encode("utf-8")`` — never a BOM
    (``\\xef\\xbb\\xbf``), never truncated on short writes, never locale-dependent.
    The caller owns the returned path and must remove it (``os.unlink``) in a
    ``finally`` block.
    """
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    fd, path = tempfile.mkstemp(prefix="li-payload-", suffix=".json")
    try:
        view = memoryview(raw)
        while view:
            written = os.write(fd, view)
            view = view[written:]
    finally:
        os.close(fd)
    return path


def build_cli_subprocess_env(
    extra_env: dict[str, str] | None = None,
) -> dict[str, str]:
    """Build a UTF-8-safe subprocess environment for any ``life-index`` CLI call.

    ``setdefault("PYTHONUTF8", "1")`` ensures CLI stdout carrying non-ASCII user
    text (Chinese titles, people names, snippets) is never encoded through a
    legacy Windows ANSI code page, while honouring an explicitly inherited
    ``PYTHONUTF8``. ``extra_env`` is the per-call override channel and always
    wins when provided.
    """
    env = os.environ.copy()
    env.setdefault("PYTHONUTF8", "1")
    if extra_env:
        env.update(extra_env)
    return env


class CLIRunner:
    """Async wrapper around the ``life-index`` CLI subprocess.

    Read helpers (``run_json`` / ``run_bytes``) enforce a hard timeout that
    kills the subprocess.  Write helpers (``run_write_json`` /
    ``run_write_with_data_file``) never kill on timeout — see the module
    docstring for why.  ``health_timeout`` is the longer budget for
    cold-start probes (``version`` / ``health``).
    """

    def __init__(
        self,
        command: str = config.CLI_COMMAND,
        timeout: float = config.CLI_TIMEOUT,
        health_timeout: float = config.CLI_HEALTH_TIMEOUT,
    ):
        self.command = command
        #: Hard kill timeout for ordinary read commands.
        self.timeout = timeout
        #: Longer budget for cold-start version/health probes.
        self.health_timeout = health_timeout

    # ── read paths: hard kill on timeout ──────────────────────────────────

    async def run_json(
        self,
        args: list[str],
        *,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        """Run a read-only CLI command and parse its stdout JSON object."""
        effective_timeout = timeout if timeout is not None else self.timeout
        cmd = [*shlex.split(self.command), *args]
        logger.info("CLI: %s", redact_args_for_log(cmd))
        completed = await self._spawn(cmd, env=self._build_env(), timeout=effective_timeout)
        stdout, stderr = _decode(completed)
        if completed.returncode != 0:
            raise _cli_error(completed.returncode, stdout, stderr)
        try:
            payload = json.loads(stdout) if stdout.strip() else {}
        except ValueError as exc:
            raise CLIError(-4, stderr, stdout, code="CLI_OUTPUT_INVALID") from exc
        if not isinstance(payload, dict):
            raise CLIError(-4, stderr, stdout, code="CLI_OUTPUT_INVALID")
        return payload

    async def run_text(
        self,
        args: list[str],
        *,
        timeout: float | None = None,
    ) -> str:
        """Run a read-only CLI command and return decoded stdout text (e.g. ``--help``)."""
        effective_timeout = timeout if timeout is not None else self.timeout
        cmd = [*shlex.split(self.command), *args]
        logger.info("CLI: %s", redact_args_for_log(cmd))
        completed = await self._spawn(cmd, env=self._build_env(), timeout=effective_timeout)
        stdout, stderr = _decode(completed)
        if completed.returncode != 0:
            raise _cli_error(completed.returncode, stdout, stderr)
        return stdout

    async def run_bytes(
        self,
        args: list[str],
        *,
        timeout: float | None = None,
    ) -> bytes:
        """Run a read-only CLI command and return raw stdout bytes (media).

        Concurrency is capped by :data:`_MEDIA_READ_CONCURRENCY`.
        """
        effective_timeout = timeout if timeout is not None else self.timeout
        cmd = [*shlex.split(self.command), *args]
        logger.info("CLI: %s", redact_args_for_log(cmd))
        async with _media_concurrency():
            completed = await self._spawn(
                cmd, env=self._build_env(), timeout=effective_timeout
            )
        if completed.returncode != 0:
            stdout, stderr = _decode(completed)
            raise _cli_error(completed.returncode, stdout, stderr)
        return completed.stdout

    # ── write paths: NEVER kill on timeout ────────────────────────────────

    async def run_write_json(
        self,
        args: list[str],
        *,
        extra_env: dict[str, str] | None = None,
        soft_timeout: float | None = None,
        precheck: Callable[[], Awaitable[None]] | None = None,
    ) -> dict[str, Any]:
        """Run a mutating CLI command under the write lock, parse stdout JSON.

        ``precheck`` runs inside the lock right before the mutation, so a
        read-compare-write guard cannot interleave with another GUI write; it
        aborts the write by raising.

        ``subprocess.run`` is invoked **without a kill timeout**: if the CLI
        takes longer than ``soft_timeout``, we log a warning and keep waiting
        until the process finishes committing cleanly on disk.
        """
        async with _current_write_lock():
            if precheck is not None:
                await precheck()
            cmd = [*shlex.split(self.command), *args]
            logger.info("CLI: %s", redact_args_for_log(cmd))
            completed = await self._spawn_write(
                cmd, env=self._build_env(extra_env), soft_timeout=soft_timeout
            )
            stdout, stderr = _decode(completed)
            if completed.returncode != 0:
                # Parse stdout even on failure so structured CLI error
                # envelopes (E0206 / E0207 / E0205, …) survive in
                # CLIError.code / CLIError.details.
                raise _cli_error(completed.returncode, stdout, stderr)
            return _parse_json_object(stdout, stderr)

    async def run_write_with_data_file(
        self,
        base_args: list[str],
        payload: dict[str, Any],
        *,
        extra_env: dict[str, str] | None = None,
        soft_timeout: float | None = None,
    ) -> dict[str, Any]:
        """Run a mutating CLI command with a ``--data-file`` JSON payload.

        Writes the payload to a UTF-8 no-BOM temp file, injects
        ``--data-file <path>`` into *base_args*, executes under the write
        lock (never killing on timeout), and removes the temp file in a
        ``finally`` block even when the CLI fails.
        """
        async with _current_write_lock():
            data_file = write_utf8_no_bom_tempfile(payload)
            try:
                cmd = [
                    *shlex.split(self.command),
                    *base_args,
                    "--data-file",
                    data_file,
                ]
                logger.info("CLI: %s", redact_args_for_log(cmd))
                completed = await self._spawn_write(
                    cmd, env=self._build_env(extra_env), soft_timeout=soft_timeout
                )
                stdout, stderr = _decode(completed)
                if completed.returncode != 0:
                    raise _cli_error(completed.returncode, stdout, stderr)
                return _parse_json_object(stdout, stderr)
            finally:
                try:
                    os.unlink(data_file)
                except OSError:
                    # Temp cleanup must never mask the CLI outcome.
                    logger.debug("payload temp file cleanup failed", exc_info=True)

    # ── subprocess plumbing ───────────────────────────────────────────────

    def _build_env(self, extra_env: dict[str, str] | None = None) -> dict[str, str]:
        return build_cli_subprocess_env(extra_env)

    async def _spawn(
        self,
        cmd: list[str],
        *,
        env: dict[str, str],
        timeout: float,
    ) -> subprocess.CompletedProcess[bytes]:
        """Spawn a read-only command with a hard kill timeout."""
        if cmd:
            unwrapped = unwrap_windows_cmd_shim(cmd[0])
            if unwrapped != cmd[0]:
                cmd = [unwrapped, *cmd[1:]]
        try:
            return await asyncio.to_thread(
                subprocess.run,
                cmd,
                capture_output=True,
                env=env,
                timeout=timeout,
                **_WINDOWS_NO_WINDOW_KWARGS,
            )
        except FileNotFoundError:
            return await self._spawn_resolved(cmd, env=env, timeout=timeout)
        except subprocess.TimeoutExpired:
            raise CLIError(
                -1,
                f"Command timed out after {timeout}s",
                code="CLI_TIMEOUT",
            ) from None

    async def _spawn_resolved(
        self,
        cmd: list[str],
        *,
        env: dict[str, str],
        timeout: float | None,
    ) -> subprocess.CompletedProcess[bytes]:
        """Retry a FileNotFoundError with the ``shutil.which``-resolved path.

        Windows ``.cmd``/``.bat`` shims can fail direct spawning; resolving
        to the absolute path (and unwrapping single-line ``.exe`` shims so
        ``cmd.exe`` never truncates multiline arguments) lets
        ``subprocess.run`` execute directly.  The first attempt always keeps
        the original ``cmd[0]``.
        """
        resolved = shutil.which(cmd[0]) if cmd else None
        if not resolved or resolved == cmd[0]:
            raise CLIError(
                -3,
                f"CLI executable not found: {cmd[0] if cmd else '<empty>'}",
                code="CLI_UNAVAILABLE",
            )
        resolved = unwrap_windows_cmd_shim(resolved)
        logger.info(
            "CLI (resolved %s): %s",
            cmd[0],
            redact_args_for_log([resolved, *cmd[1:]]),
        )
        try:
            return await asyncio.to_thread(
                subprocess.run,
                [resolved, *cmd[1:]],
                capture_output=True,
                env=env,
                timeout=timeout,
                **_WINDOWS_NO_WINDOW_KWARGS,
            )
        except subprocess.TimeoutExpired:
            raise CLIError(
                -1,
                f"Command timed out after {timeout}s",
                code="CLI_TIMEOUT",
            ) from None

    async def _spawn_write(
        self,
        cmd: list[str],
        *,
        env: dict[str, str],
        soft_timeout: float | None,
    ) -> subprocess.CompletedProcess[bytes]:
        """Spawn a write command; the subprocess is NEVER killed.

        ``subprocess.run`` runs with ``timeout=None``.  ``soft_timeout`` is
        only a caller-side observation deadline implemented with
        ``asyncio.wait_for(asyncio.shield(task), ...)``: on expiry we log and
        continue awaiting the shielded task so the CLI can finish committing
        cleanly on disk.  A ``FileNotFoundError`` (Windows ``.cmd`` shim)
        resolves through ``shutil.which`` exactly like the read path.
        """
        if cmd:
            unwrapped = unwrap_windows_cmd_shim(cmd[0])
            if unwrapped != cmd[0]:
                cmd = [unwrapped, *cmd[1:]]
        try:
            task = asyncio.create_task(
                asyncio.to_thread(
                    subprocess.run,
                    cmd,
                    capture_output=True,
                    env=env,
                    timeout=None,
                    **_WINDOWS_NO_WINDOW_KWARGS,
                )
            )
            try:
                if soft_timeout is not None:
                    return await asyncio.wait_for(
                        asyncio.shield(task), timeout=soft_timeout
                    )
                return await task
            except asyncio.TimeoutError:
                logger.warning(
                    "CLI write exceeded soft timeout (%ss); still waiting for "
                    "a clean commit — the subprocess is never killed mid-write.",
                    soft_timeout,
                )
                return await task
        except FileNotFoundError:
            return await self._spawn_resolved(cmd, env=env, timeout=None)


def _decode(completed: subprocess.CompletedProcess[bytes]) -> tuple[str, str]:
    stdout = completed.stdout.decode("utf-8", errors="replace")
    stderr = completed.stderr.decode("utf-8", errors="replace")
    return stdout, stderr


def _parse_json_object(stdout: str, stderr: str) -> dict[str, Any]:
    """Parse a successful CLI stdout into a JSON object."""
    try:
        payload = json.loads(stdout) if stdout.strip() else {}
    except ValueError as exc:
        raise CLIError(-4, stderr, stdout, code="CLI_OUTPUT_INVALID") from exc
    if not isinstance(payload, dict):
        raise CLIError(-4, stderr, stdout, code="CLI_OUTPUT_INVALID")
    return payload


def _cli_error(returncode: int, stdout: str, stderr: str) -> CLIError:
    """Build a CLIError preserving any structured envelope from stdout/stderr."""
    code, _message, details = extract_cli_error_envelope(stdout, stderr)
    return CLIError(returncode, stderr, stdout, code=code, details=details)


__all__ = [
    "CLIRunner",
    "build_cli_subprocess_env",
    "redact_args_for_log",
    "unwrap_windows_cmd_shim",
    "write_utf8_no_bom_tempfile",
]
