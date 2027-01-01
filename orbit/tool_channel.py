"""Persistent warm read-only tool channel to `life-index` CLI v2.0.0+.

Prefers a single persistent MCP stdio session (`<cli-venv-python> -m tools.mcp_projection`)
so tool calls execute in milliseconds with zero per-call Python cold starts on Windows,
and falls back transparently to deterministic `life-index` CLI JSON calls if `[mcp]`
is not installed in the CLI environment.

HARD SAFETY INVARIANT:
- Enforces `READ_ONLY_TOOL_ALLOWLIST` at the execution boundary (`fragment_add`
  and any non-allowlisted tool are unconditionally rejected before dispatch).
- Never accesses L1 user-data files directly.
"""

from __future__ import annotations

import asyncio
from contextlib import AsyncExitStack
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
from typing import Any

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from orbit.modules import READ_ONLY_TOOL_ALLOWLIST

logger = logging.getLogger("orbit.tool_channel")

TOOL_CALL_TIMEOUT_SECONDS = 25.0

#: Longest wait for each step of connecting: about 5 s normally, far more on a busy machine.
MCP_START_TIMEOUT_SECONDS = 20.0
# How long the slower fallback is used before MCP is tried again.
MCP_RETRY_SECONDS = 300.0

#: Longest tool result handed to the model, in characters (about 100 search results).
MAX_TOOL_RESULT_CHARS = 40_000

# Minimal fallback schemas used ONLY when the CLI environment lacks `[mcp]`
# and Orbit falls back to CLI subprocess mode. When MCP is connected, Orbit
# passes CLI's native `session.list_tools()` descriptions and `inputSchema`
# verbatim (filtered strictly to `READ_ONLY_TOOL_ALLOWLIST`).
CLI_FALLBACK_TOOL_SCHEMAS: dict[str, dict[str, Any]] = {
    "search": {
        "name": "search",
        "description": "Search Life Index archive via CLI fallback.",
        "parameters": {
            "type": "object",
            "properties": {
                "query": {"type": "string"},
                "date_from": {"type": "string"},
                "date_to": {"type": "string"},
                "limit": {"type": "integer", "default": 8},
                "offset": {"type": "integer", "default": 0},
            },
            "required": ["query"],
        },
    },
    "journal_get": {
        "name": "journal_get",
        "description": "Read a single journal/fragment by canonical rel_path via CLI fallback.",
        "parameters": {
            "type": "object",
            "properties": {"path": {"type": "string"}},
            "required": ["path"],
        },
    },
    "brief": {
        "name": "brief",
        "description": "Read Life Index daily briefing (brief.v1) via CLI fallback.",
        "parameters": {
            "type": "object",
            "properties": {"view": {"type": "string", "enum": ["day", "session"], "default": "day"}},
        },
    },
}

_MAX_CLI_SKILL_CHARS = 32000


def _resolve_cli_program(cli_command: str) -> Path | None:
    """Locate the CLI program, looking through a Windows `.cmd` forwarding shim."""
    resolved = shutil.which(cli_command)
    if not resolved:
        return None
    target = Path(resolved)
    if target.suffix.lower() in {".cmd", ".bat"}:
        try:
            text = target.read_text(encoding="utf-8", errors="ignore")
            match = re.search(r'"([^"]+life-index(?:\.exe)?)"', text, re.IGNORECASE)
            if match:
                target = Path(match.group(1))
        except OSError:
            return None
    return target


def discover_cli_python(cli_command: str = "life-index") -> str | None:
    """Locate the Python interpreter inside `life-index`'s own venv without hardcoding paths."""
    target = _resolve_cli_program(cli_command)
    if target is None:
        return None
    for candidate_name in ("python.exe", "python", "python3"):
        candidate = target.parent / candidate_name
        if candidate.exists():
            return str(candidate)
    return None


def discover_cli_skill_path(cli_command: str = "life-index") -> Path | None:
    """Locate the installed Life Index CLI's canonical `SKILL.md` (SSOT).

    Search order (runtime-neutral, zero hardcoded user paths):
    1. Explicit `ORBIT_SKILL_PATH` environment override.
    2. Sibling/parent of the active `life-index` CLI installation resolved via
       `discover_cli_python()` (automatically tracks CLI upgrades).
    3. Standard runtime-neutral agent skills directory `~/.agents/skills/life-index/SKILL.md`.
    """
    env_override = os.environ.get("ORBIT_SKILL_PATH", "").strip()
    if env_override:
        p = Path(env_override).expanduser()
        if p.is_file():
            return p

    cli_python = discover_cli_python(cli_command)
    if cli_python:
        py_path = Path(cli_python).resolve()
        for ancestor in py_path.parents[:4]:
            for rel in ("SKILL.md", "skill/SKILL.md"):
                candidate = ancestor / rel
                if candidate.is_file():
                    return candidate

    neutral_skill = Path.home() / ".agents" / "skills" / "life-index" / "SKILL.md"
    if neutral_skill.is_file():
        return neutral_skill
    return None


def load_cli_skill_text(cli_command: str = "life-index") -> tuple[str | None, str | None]:
    """Read the installed CLI's official `SKILL.md` verbatim (or `(None, None)`)."""
    skill_path = discover_cli_skill_path(cli_command)
    if skill_path is None:
        return None, None
    try:
        text = skill_path.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return None, None
    if not text:
        return None, None
    if len(text) > _MAX_CLI_SKILL_CHARS:
        text = text[:_MAX_CLI_SKILL_CHARS].rstrip()
    return text, str(skill_path)


def fit_search_page(result: dict[str, Any]) -> dict[str, Any]:
    """Shorten an oversized search page to whole entries and say where to continue.

    Cutting the text instead would hide entries while ``next_offset`` still
    points past them, so the agent would never learn that it skipped any.
    """
    rows, overview = result.get("merged_results"), result.get("overview")
    size = len(json.dumps(result, ensure_ascii=False))
    if size <= MAX_TOOL_RESULT_CHARS or not isinstance(rows, list) or not isinstance(overview, dict):
        return result
    kept = len(rows)
    while kept > 1 and size > MAX_TOOL_RESULT_CHARS:
        kept -= 1
        size -= len(json.dumps(rows[kept], ensure_ascii=False)) + 2
    start = int(overview.get("offset") or 0)
    end = start + kept
    page = {"returned": kept, "next_offset": end}
    hint = (
        f"This page holds entries {start + 1}-{end} of {overview.get('total_matches')}. "
        f"More exist: repeat the same search with offset {end}."
    )
    fitted = {**result, "merged_results": rows[:kept], "overview": {**overview, **page, "hint": hint}, "has_more": True}
    if isinstance(result.get("retrieval_coverage"), dict):
        fitted["retrieval_coverage"] = {**result["retrieval_coverage"], **page, "status": "partial"}
    return fitted


def _build_child_env() -> dict[str, str]:
    """Pass through Life Index data-dir/validation env while keeping Orbit API keys isolated."""
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("ORBIT_", "OPENAI_", "ANTHROPIC_", "DEEPSEEK_"))
    }
    env.setdefault("PYTHONUTF8", "1")
    return env


class LifeIndexToolChannel:
    """Persistent warm MCP stdio channel with automatic deterministic CLI JSON fallback."""

    def __init__(self, cli_command: str = "life-index", mcp_command: str | None = None) -> None:
        self._cli_command = cli_command
        self._cli_program = cli_command
        self._mcp_command = mcp_command
        self._stack: AsyncExitStack | None = None
        self._session: ClientSession | None = None
        self._lock = asyncio.Lock()
        self._transport: str = "uninitialized"
        self._available_tools: set[str] = set()
        self._mcp_tool_schemas: dict[str, dict[str, Any]] = {}
        self._skill_text: str | None = None
        self._skill_source: str | None = None
        self._last_error: str | None = None
        self._mcp_tried_at = 0.0

    @property
    def transport(self) -> str:
        return self._transport

    @property
    def is_ready(self) -> bool:
        return self._transport in {"mcp", "cli"}

    @property
    def last_error(self) -> str | None:
        return self._last_error

    @property
    def available_tools(self) -> frozenset[str]:
        return frozenset(self._available_tools)

    @property
    def skill_text(self) -> str | None:
        return self._skill_text

    @property
    def skill_source(self) -> str | None:
        return self._skill_source

    @property
    def schema_source(self) -> str:
        return "mcp-native" if self._mcp_tool_schemas else "cli-fallback"

    async def start(self) -> bool:
        """Start the persistent MCP session if possible, otherwise validate CLI JSON fallback."""
        async with self._lock:
            self._skill_text, self._skill_source = load_cli_skill_text(self._cli_command)
            if await self._try_start_mcp():
                return True
            return await self._try_verify_cli_fallback()

    async def recover_mcp(self) -> None:
        """Between questions, leave the fallback again if MCP was only slow to start."""
        if self._transport != "cli" or time.monotonic() - self._mcp_tried_at < MCP_RETRY_SECONDS:
            return
        async with self._lock:
            await self._try_start_mcp()

    async def _try_start_mcp(self) -> bool:
        self._mcp_tried_at = time.monotonic()
        self._last_error = None
        cli_python = self._mcp_command or discover_cli_python(self._cli_command)
        if not cli_python:
            return False

        stack = AsyncExitStack()
        try:
            params = StdioServerParameters(
                command=cli_python,
                args=["-m", "tools.mcp_projection"],
                env=_build_child_env(),
            )
            read_stream, write_stream = await asyncio.wait_for(
                stack.enter_async_context(stdio_client(params)),
                timeout=MCP_START_TIMEOUT_SECONDS,
            )
            session = await stack.enter_async_context(ClientSession(read_stream, write_stream))
            await asyncio.wait_for(session.initialize(), timeout=MCP_START_TIMEOUT_SECONDS)
            listed = await asyncio.wait_for(session.list_tools(), timeout=MCP_START_TIMEOUT_SECONDS)
            # Strictly intersect with READ_ONLY_TOOL_ALLOWLIST (excludes fragment_add!)
            # and pass CLI's native MCP tool descriptions + inputSchema through verbatim.
            native_schemas: dict[str, dict[str, Any]] = {}
            for tool in listed.tools:
                if tool.name not in READ_ONLY_TOOL_ALLOWLIST:
                    continue
                raw_schema = getattr(tool, "inputSchema", None)
                parameters = (
                    dict(raw_schema)
                    if isinstance(raw_schema, dict)
                    else {"type": "object", "properties": {}}
                )
                native_schemas[tool.name] = {
                    "name": tool.name,
                    "description": getattr(tool, "description", None) or "",
                    "parameters": parameters,
                }
            allowed = set(native_schemas.keys())
            if not allowed:
                await stack.aclose()
                return False

            self._stack = stack
            self._session = session
            self._transport = "mcp"
            self._available_tools = allowed
            self._mcp_tool_schemas = native_schemas
            self._last_error = None
            logger.info("Orbit connected to persistent MCP channel (%d native read-only tools)", len(allowed))
            return True
        except Exception as exc:
            self._last_error = f"mcp_init_failed:{type(exc).__name__}"
            try:
                await stack.aclose()
            except Exception:
                pass  # A late answer can meet the closing stream; the fallback must still run.
            return False

    async def _try_verify_cli_fallback(self) -> bool:
        program = _resolve_cli_program(self._cli_command)
        # A batch file would pass search text through cmd.exe, which can run it as commands.
        if program is None or program.suffix.lower() in {".cmd", ".bat"}:
            self._transport = "unavailable"
            # Why MCP itself failed says more than the missing fallback does.
            self._last_error = self._last_error or "life_index_cli_not_found"
            return False
        self._cli_program = str(program)
        self._transport = "cli"
        self._available_tools = set(CLI_FALLBACK_TOOL_SCHEMAS.keys()) | {"health"}
        self._mcp_tool_schemas = {}
        self._last_error = None
        logger.info("Orbit using deterministic CLI JSON fallback channel")
        return True

    async def stop(self) -> None:
        async with self._lock:
            if self._stack is not None:
                try:
                    await self._stack.aclose()
                except Exception:
                    pass
            self._stack = None
            self._session = None
            self._mcp_tool_schemas = {}
            self._transport = "stopped"

    def schemas_for_module(self, module_allowed: frozenset[str]) -> list[dict[str, Any]]:
        source = self._mcp_tool_schemas if self._mcp_tool_schemas else CLI_FALLBACK_TOOL_SCHEMAS
        effective = (module_allowed & READ_ONLY_TOOL_ALLOWLIST) & (self._available_tools or set(source.keys()))
        return [source[name] for name in sorted(effective) if name in source]

    async def call_tool(
        self,
        tool_name: str,
        arguments: dict[str, Any],
        *,
        module_allowed: frozenset[str] = READ_ONLY_TOOL_ALLOWLIST,
    ) -> dict[str, Any]:
        """Execute a strictly allowlisted read-only tool call."""
        if tool_name not in READ_ONLY_TOOL_ALLOWLIST or tool_name not in module_allowed:
            raise PermissionError(f"Tool '{tool_name}' is blocked by Orbit read-only allowlist.")

        if self._transport == "mcp" and self._session is not None:
            return await self._call_mcp(tool_name, arguments)
        if self._transport == "cli":
            return await self._call_cli(tool_name, arguments)

        # Lazy reconnect once if channel was not yet initialized
        if await self.start():
            if self._transport == "mcp" and self._session is not None:
                return await self._call_mcp(tool_name, arguments)
            if self._transport == "cli":
                return await self._call_cli(tool_name, arguments)

        raise RuntimeError(self._last_error or "life_index_tool_channel_unavailable")

    async def _call_mcp(self, tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        mcp_args = dict(arguments)
        if tool_name == "search":
            mcp_args.setdefault("compact", True)
        async with self._lock:
            assert self._session is not None
            try:
                result = await asyncio.wait_for(
                    self._session.call_tool(tool_name, mcp_args),
                    timeout=TOOL_CALL_TIMEOUT_SECONDS,
                )
            except Exception:
                # Attempt single reconnect on broken pipe
                if self._stack is not None:
                    try:
                        await self._stack.aclose()
                    except Exception:
                        pass
                self._stack = None
                self._session = None
                if not await self._try_start_mcp():
                    await self._try_verify_cli_fallback()
                    if self._transport == "cli":
                        return await self._call_cli(tool_name, arguments)
                    raise
                assert self._session is not None
                result = await asyncio.wait_for(
                    self._session.call_tool(tool_name, mcp_args),
                    timeout=TOOL_CALL_TIMEOUT_SECONDS,
                )

        if not result.content:
            return {"success": False, "error": {"code": "EMPTY_MCP_RESULT", "message": "Empty MCP content"}}
        raw_text = getattr(result.content[0], "text", "")
        try:
            parsed = json.loads(raw_text)
            return parsed if isinstance(parsed, dict) else {"success": True, "data": parsed}
        except json.JSONDecodeError:
            return {"success": not getattr(result, "isError", False), "raw": raw_text}

    async def _call_cli(self, tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        cmd = [self._cli_program]
        if tool_name == "search":
            cmd.extend(["search", "--json", "--compact"])
            if arguments.get("query"):
                # Joined with "=": argparse reads a separate "-word" as an option.
                cmd.append(f"--query={arguments['query']}")
            if arguments.get("date_from"):
                cmd.extend(["--date-from", str(arguments["date_from"])])
            if arguments.get("date_to"):
                cmd.extend(["--date-to", str(arguments["date_to"])])
            if arguments.get("limit"):
                cmd.extend(["--limit", str(int(arguments["limit"]))])
            if arguments.get("offset"):
                cmd.extend(["--offset", str(int(arguments["offset"]))])
        elif tool_name == "journal_get":
            path_val = str(arguments.get("path") or "").strip()
            cmd.extend(["journal", "get", "--path", path_val, "--json"])
        elif tool_name == "brief":
            view = str(arguments.get("view") or "day")
            cmd.extend(["brief", "--view", view, "--json"])
        elif tool_name == "health":
            cmd.extend(["health", "--json"])
        else:
            raise PermissionError(f"CLI fallback does not support tool '{tool_name}'.")

        win_kwargs: dict[str, Any] = (
            {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)} if os.name == "nt" else {}
        )
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=_build_child_env(),
            **win_kwargs,
        )
        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=TOOL_CALL_TIMEOUT_SECONDS)
        except asyncio.TimeoutError:
            proc.kill()
            await proc.communicate()
            raise TimeoutError(f"CLI tool '{tool_name}' timed out")

        text = stdout.decode("utf-8", errors="replace").strip()
        if not text:
            err = stderr.decode("utf-8", errors="replace").strip()
            return {"success": False, "error": {"code": "CLI_EMPTY_OUTPUT", "message": err or "Empty CLI output"}}
        try:
            parsed = json.loads(text)
            return parsed if isinstance(parsed, dict) else {"success": True, "data": parsed}
        except json.JSONDecodeError:
            return {"success": proc.returncode == 0, "raw": text}
