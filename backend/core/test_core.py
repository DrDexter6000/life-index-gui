"""Unit tests for the backend.core layer (contracts, errors, runner,
command builders, handshake, security, tunnel helpers).

Every externally visible claim of the layer is pinned here:

- CLI v2.1.0 schema registry semantics (``"2.0"`` is NEVER a repo version);
- the full error-code table including ``zero_commit`` / ``retryable`` flags;
- UTF-8 **no-BOM** ``--data-file`` temp files with cleanup even on failure;
- write commands never receive a kill timeout (soft timeout keeps waiting);
- every CLI subprocess runs with ``PYTHONUTF8=1`` unless the caller already set
  it (inherited value kept, ``extra_env`` wins);
- Windows ``.cmd`` FileNotFoundError fallback keeps the exact first argv;
- all command-builder validations (fragment/journal/reader/media/search/
  brief/aggregate);
- reader-first handshake failing closed below CLI repo 2.1.0;
- channel-isolation guards and local-host-path detection with no URL or
  date false positives.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import time
from typing import Any

import pytest

import backend.core.cli_runner as cli_runner_module
from backend.core import commands
from backend.core.cli_runner import (
    CLIRunner,
    clear_compatibility_cache,
    mark_cli_compatible,
    redact_args_for_log,
    unwrap_windows_cmd_shim,
    write_utf8_no_bom_tempfile,
)
from backend.core.contracts import (
    MIN_CLI_REPO_VERSION,
    SCHEMA_HEALTH,
    SCHEMA_JOURNAL,
    classify_backlinks,
    is_version_at_least,
    parse_semver,
    require_schema_version,
)
from backend.core.errors import (
    CLI_FALLBACK_ERROR,
    CLI_ERROR_TABLE,
    CLIError,
    MappedError,
    extract_cli_error_envelope,
    map_cli_error,
)
from backend.core.handshake import run_handshake
from backend.core.presentation import clean_body_lines
from backend.core.security import (
    RoutePosture,
    apply_router_posture,
    contains_local_host_path,
    get_route_posture,
    is_loopback_host,
    is_loopback_origin,
    is_remote_ai_disabled,
    is_remote_listener_mode,
    resolve_route_posture,
    route_posture,
)
from backend.core.temp_io import (
    read_executable_shim_bytes,
    read_json_sidecar,
    write_private_temp_file,
)
from backend.core.tunnel_launcher import (
    detect_tailscale_serve_configured,
    detect_tailscale_serve_https_url,
    generate_pairing_qr_data_url,
    validate_custom_https_origin,
)

# ---------------------------------------------------------------------------
# contracts
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("2.0.0", (2, 0, 0)),
        ("v2.0.0", (2, 0, 0)),
        ("2.1.7", (2, 1, 7)),
        ("2.0.0-beta.1", (2, 0, 0)),
        ("2.0.0+build.5", (2, 0, 0)),
        ("v2.1.3-rc.1+build.9", (2, 1, 3)),
        ("  2.0.0  ", (2, 0, 0)),
    ],
)
def test_parse_semver_accepts_clean_versions(raw: str, expected: tuple[int, int, int]) -> None:
    assert parse_semver(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [
        "2.0",  # onboarding_schema_version shape — never a repo version
        "2",
        "two.0.0",
        "2.0.0.1",
        "2.0.0-",
        "2.0.0+",
        "",
        "latest",
        "2.0 .0",
    ],
)
def test_parse_semver_rejects_malformed_versions(raw: str) -> None:
    assert parse_semver(raw) is None


def test_parse_semver_rejects_non_string() -> None:
    assert parse_semver(None) is None  # type: ignore[arg-type]
    assert parse_semver(2.0) is None  # type: ignore[arg-type]


def test_is_version_at_least_floor() -> None:
    assert is_version_at_least("2.1.0") is True
    assert is_version_at_least("v2.1.0") is True
    assert is_version_at_least("2.1.7") is True
    assert is_version_at_least("2.2.0") is True
    # Every 2.0.x CLI is below the floor: native ``--people`` intersection,
    # TOKENIZER_VERSION=3 snippets and native ``backlinked_by_items`` are only
    # guaranteed from 2.1.0 on, and the GUI no longer carries shims for them.
    assert is_version_at_least("2.0.0") is False
    assert is_version_at_least("2.0.9") is False
    assert is_version_at_least("1.9.9") is False
    assert is_version_at_least("1.4.5") is False
    # an onboarding schema generation is never parseable as a repo version
    assert is_version_at_least("2.0") is False
    assert is_version_at_least(None) is False


def test_is_version_at_least_custom_minimum() -> None:
    assert is_version_at_least("1.9.9", minimum="1.9.9") is True
    assert is_version_at_least("1.9.8", minimum="1.9.9") is False


def test_min_cli_repo_version_constant() -> None:
    assert MIN_CLI_REPO_VERSION == "2.1.0"


def test_require_schema_version_accepts_exact_and_additive() -> None:
    payload = {
        "schema_version": SCHEMA_HEALTH,
        "data": {"status": "healthy", "checks": []},
        "brand_new_future_field": {"anything": True},
    }
    assert require_schema_version(payload, SCHEMA_HEALTH) is payload


@pytest.mark.parametrize(
    "payload",
    [
        [{"schema_version": SCHEMA_HEALTH}],
        "m16.health.v0",
        None,
        {"data": {}},  # missing schema_version
        {"schema_version": "m16.health.v2"},  # wrong generation
    ],
)
def test_require_schema_version_rejects_mismatch(payload: object) -> None:
    with pytest.raises(ValueError):
        require_schema_version(payload, SCHEMA_HEALTH)


@pytest.mark.parametrize(
    ("backlinked_by", "status", "expected"),
    [
        (None, "ok", "index_missing"),
        ([], "ok", "empty"),
        (["Journals/2026/a.md"], "ok", "linked"),
        ([], "missing", "index_missing"),
        (["Journals/2026/a.md"], "unavailable", "index_missing"),
        ([], None, "empty"),
        ("weird", "ok", "index_missing"),
        ({"count": 1}, "ok", "index_missing"),
        (42, "ok", "index_missing"),
    ],
)
def test_classify_backlinks(
    backlinked_by: object, status: str | None, expected: str
) -> None:
    assert classify_backlinks(backlinked_by, status) == expected


# ---------------------------------------------------------------------------
# errors — closed table + envelope extraction
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("code", "status", "zero_commit", "retryable"),
    [
        ("E0001", 400, True, False),
        ("E0005", 503, True, True),
        ("E0100", 400, True, False),
        ("E0200", 500, False, False),
        ("E0203", 400, True, False),
        ("E0204", 400, True, False),
        ("E0205", 422, False, False),
        ("E0206", 409, True, False),
        ("E0207", 409, True, True),
        ("E0505", 409, True, False),
        ("E0903", 409, True, False),
        ("E0905", 422, True, False),
        ("JOURNAL_PATH_INVALID", 400, True, False),
        ("ATTACHMENT_PATH_INVALID", 400, True, False),
        ("ATTACHMENT_NOT_FOUND", 404, True, False),
        ("ATTACHMENT_NOT_FILE", 400, True, False),
        ("ATTACHMENT_MEDIA_INVALID", 400, True, False),
        ("ATTACHMENT_RANGE_INVALID", 416, True, False),
        ("ATTACHMENT_UNSUPPORTED_MEDIA", 415, True, False),
        ("ATTACHMENT_DECODE_FAILED", 422, True, False),
        ("CLI_TIMEOUT", 504, False, False),
        ("CLI_UNAVAILABLE", 503, True, True),
    ],
)
def test_error_table_rows(
    code: str, status: int, zero_commit: bool, retryable: bool
) -> None:
    mapped = CLI_ERROR_TABLE[code]
    assert isinstance(mapped, MappedError)
    assert mapped.code == code
    assert mapped.http_status == status
    assert mapped.zero_commit is zero_commit
    assert mapped.retryable is retryable
    # user-facing messages never leak host paths or raw CLI text
    assert ":\\" not in mapped.message
    assert "/home/" not in mapped.message


def test_zero_commit_flag_only_where_guaranteed() -> None:
    mutation_possible = {
        "E0200",
        "E0205",
        "CLI_TIMEOUT",
        "JOURNAL_DELETE_FAILED",
        "JOURNAL_RESTORE_FAILED",
    }
    # mutation-possible failures must not claim zero disk mutation
    for code in mutation_possible:
        assert CLI_ERROR_TABLE[code].zero_commit is False
    # every other code in the table is a pre-mutation rejection
    for code, mapped in CLI_ERROR_TABLE.items():
        if code not in mutation_possible:
            assert mapped.zero_commit is True, code


def test_lead_reviewed_message_copy_is_pinned() -> None:
    """Exact user-facing copy verified against the real CLI v2.0.0 binary."""
    assert CLI_ERROR_TABLE["E0505"].message == (
        "碎片原话不可修改，仅支持编辑 location / date / links（补记请另发碎片）"
    )
    assert CLI_ERROR_TABLE["ATTACHMENT_DECODE_FAILED"].message == (
        "预览生成失败：文件可能损坏，或宿主机缺少 HEIC 解码依赖 pillow-heif"
    )


def test_extract_envelope_from_stdout_success_marker() -> None:
    envelope = {
        "success": False,
        "schema_version": SCHEMA_JOURNAL,
        "error": {
            "code": "E0206",
            "message": "该消息已保存过",
            "details": {"leftover_attachments": ["a.jpg"]},
        },
    }
    code, message, details = extract_cli_error_envelope(
        json.dumps(envelope, ensure_ascii=False), ""
    )
    assert code == "E0206"
    assert message == "该消息已保存过"
    assert details == {"leftover_attachments": ["a.jpg"]}


def test_extract_envelope_from_stderr_ok_marker() -> None:
    envelope = {"ok": False, "error": {"code": "E0207", "message": "已存在"}}
    code, message, details = extract_cli_error_envelope(
        "", json.dumps(envelope, ensure_ascii=False)
    )
    assert code == "E0207"
    assert message == "已存在"
    assert details is None


def test_extract_envelope_prefers_stdout_over_stderr() -> None:
    stdout = json.dumps({"ok": False, "error": {"code": "E0206", "message": "m"}})
    stderr = json.dumps({"ok": False, "error": {"code": "E0505", "message": "x"}})
    code, _message, _details = extract_cli_error_envelope(stdout, stderr)
    assert code == "E0206"


@pytest.mark.parametrize(
    ("stdout", "stderr"),
    [
        ("", ""),
        ("not json at all", ""),
        ("[1, 2, 3]", ""),  # JSON but not an object
        (
            json.dumps({"success": True, "error": {"code": "E0206"}}),
            "",
        ),  # not negative
        (json.dumps({"ok": False, "error": "broken"}), ""),  # error not a dict
        (
            json.dumps({"ok": False, "error": {"code": "  ", "message": "m"}}),
            "",
        ),  # blank code
        (
            json.dumps({"ok": False, "error": {"code": "E0001"}}),
            "",
        ),  # message/details optional → still extracts code
    ],
)
def test_extract_envelope_channel_guards(stdout: str, stderr: str) -> None:
    code, message, details = extract_cli_error_envelope(stdout, stderr)
    if stdout.strip() == json.dumps({"ok": False, "error": {"code": "E0001"}}):
        assert code == "E0001"
        assert message is None
        assert details is None
    else:
        assert (code, message, details) == (None, None, None)


def test_map_cli_error_uses_envelope_code() -> None:
    exc = CLIError(
        1,
        "",
        json.dumps(
            {
                "success": False,
                "error": {
                    "code": "E0207",
                    "message": "collision",
                    "details": {"leftover_attachments": ["b.jpg"]},
                },
            }
        ),
        code=None,
        details=None,
    )
    mapped = map_cli_error(exc)
    assert mapped is CLI_ERROR_TABLE["E0207"]
    assert mapped.zero_commit is True
    assert mapped.retryable is True


def test_map_cli_error_uses_runner_code_fallback() -> None:
    exc = CLIError(-1, "Command timed out after 10s", code="CLI_TIMEOUT")
    assert map_cli_error(exc) is CLI_ERROR_TABLE["CLI_TIMEOUT"]


def test_map_cli_error_fallback_does_not_leak_paths() -> None:
    exc = CLIError(1, "Traceback (most recent call last): C:\\Users\\secret\\x.md")
    mapped = map_cli_error(exc)
    assert mapped is CLI_FALLBACK_ERROR
    assert mapped.http_status == 502
    assert "secret" not in mapped.message
    assert "Traceback" not in mapped.message
    assert "C:\\" not in mapped.message


def test_cli_error_attributes() -> None:
    exc = CLIError(1, "boom", "out", code="E0001", details={"k": 1})
    assert exc.returncode == 1
    assert exc.stderr == "boom"
    assert exc.stdout == "out"
    assert exc.code == "E0001"
    assert exc.details == {"k": 1}


# ---------------------------------------------------------------------------
# cli_runner — subprocess fakes
# ---------------------------------------------------------------------------


class FakeSubprocess:
    """Replace ``subprocess.run`` with a scripted fake; records every call."""

    def __init__(
        self,
        results: list[Any] | None = None,
        *,
        stdout: bytes = b"",
        returncode: int = 0,
        sleep: float = 0.0,
        raise_first_file_not_found: bool = False,
    ):
        self.calls: list[dict[str, Any]] = []
        self._script = list(results or [])
        self.stdout = stdout
        self.returncode = returncode
        self.sleep = sleep
        self.raise_first_file_not_found = raise_first_file_not_found
        self.overlapping_calls = 0
        self._active = 0
        self.max_concurrent = 0

    def __call__(self, cmd, capture_output=False, env=None, timeout=None, **_kwargs):  # noqa: ANN001
        self.calls.append({"cmd": list(cmd), "env": env, "timeout": timeout})
        if self.raise_first_file_not_found and len(self.calls) == 1:
            raise FileNotFoundError(2, "No such file or directory", cmd[0])
        item = self._script.pop(0) if self._script else None
        if isinstance(item, Exception):
            raise item
        self._active += 1
        self.max_concurrent = max(self.max_concurrent, self._active)
        if self._active > 1:
            self.overlapping_calls += 1
        try:
            if self.sleep:
                time.sleep(self.sleep)
            if isinstance(item, tuple):
                returncode, stdout = item
            else:
                returncode, stdout = self.returncode, self.stdout
            return subprocess.CompletedProcess(
                args=cmd, returncode=returncode, stdout=stdout, stderr=b""
            )
        finally:
            self._active -= 1


@pytest.fixture()
def fake_run(monkeypatch: pytest.MonkeyPatch):
    def _install(fake: FakeSubprocess) -> FakeSubprocess:
        monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
        # These tests script the *target* command's output (parsing, timeouts,
        # locks, env plumbing), so warm the shared compatibility gate for the
        # command they construct runners with.  The dedicated unprimed-gate
        # tests below patch subprocess.run directly instead.
        mark_cli_compatible("life-index")
        return fake

    return _install


@pytest.mark.asyncio
async def test_write_utf8_no_bom_tempfile_roundtrip() -> None:
    payload = {"text": "中文内容\n第二行", "kind": "fragment"}
    path = write_utf8_no_bom_tempfile(payload)
    try:
        fd = os.open(path, os.O_RDONLY)
        try:
            raw = os.read(fd, 1024 * 1024)
        finally:
            os.close(fd)
        assert not raw.startswith(b"\xef\xbb\xbf"), "payload file must have no BOM"
        assert raw.startswith(b"{")
        assert json.loads(raw.decode("utf-8")) == payload
    finally:
        os.unlink(path)


@pytest.mark.asyncio
async def test_run_write_with_data_file_no_bom_and_cleanup(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = {"text": "含中文与\n换行", "date": "2026-12-21"}
    seen: dict[str, Any] = {}

    def fake(cmd, capture_output=False, env=None, timeout=None, **_kwargs):
        seen["cmd"] = list(cmd)
        seen["timeout"] = timeout
        data_file = cmd[cmd.index("--data-file") + 1]
        fd = os.open(data_file, os.O_RDONLY)
        try:
            seen["raw"] = os.read(fd, 1024 * 1024)
        finally:
            os.close(fd)
        return subprocess.CompletedProcess(
            args=cmd,
            returncode=0,
            stdout=json.dumps({"ok": True, "journal_path": "Journals/x.md"}).encode(),
            stderr=b"",
        )

    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    mark_cli_compatible("life-index")
    runner = CLIRunner(command="life-index")
    result = await runner.run_write_with_data_file(
        ["write", "--compact", "--json"], payload
    )

    assert result == {"ok": True, "journal_path": "Journals/x.md"}
    assert seen["cmd"][0] == "life-index"
    assert seen["cmd"][1:4] == ["write", "--compact", "--json"]
    assert seen["cmd"][4] == "--data-file"
    # exact bytes: UTF-8, no BOM, Chinese intact
    assert not seen["raw"].startswith(b"\xef\xbb\xbf")
    assert json.loads(seen["raw"].decode("utf-8")) == payload
    # kill-timeout must never be armed for writes
    assert seen["timeout"] is None
    # temp file removed
    assert not os.path.exists(seen["cmd"][5])


@pytest.mark.asyncio
async def test_run_write_data_file_cleanup_on_cli_error_envelope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    envelope = {
        "success": False,
        "error": {
            "code": "E0206",
            "message": "conflict",
            "details": {"existing_entry": "Journals/2026/a.md"},
        },
    }
    data_file_holder: list[str] = []

    def fake(cmd, capture_output=False, env=None, timeout=None, **_kwargs):
        data_file_holder.append(cmd[cmd.index("--data-file") + 1])
        return subprocess.CompletedProcess(
            args=cmd,
            returncode=1,
            stdout=json.dumps(envelope, ensure_ascii=False).encode("utf-8"),
            stderr=b"",
        )

    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    mark_cli_compatible("life-index")
    runner = CLIRunner(command="life-index")
    with pytest.raises(CLIError) as excinfo:
        await runner.run_write_with_data_file(
            ["write", "--compact", "--json"], {"text": "x"}
        )

    # structured CLI envelope preserved on the exception
    assert excinfo.value.code == "E0206"
    assert excinfo.value.details == {"existing_entry": "Journals/2026/a.md"}
    assert excinfo.value.returncode == 1
    # temp payload file cleaned up even on the failure path
    assert data_file_holder and not os.path.exists(data_file_holder[0])


@pytest.mark.asyncio
async def test_write_soft_timeout_does_not_kill(fake_run) -> None:
    """Soft timeout must NOT arm a kill timeout: the slow write still lands."""
    fake = FakeSubprocess(
        sleep=0.25, stdout=json.dumps({"ok": True, "journal_path": "Journals/x.md"}).encode()
    )
    fake_run(fake)
    runner = CLIRunner(command="life-index")
    start = time.monotonic()
    result = await runner.run_write_json(
        ["write", "--compact", "--json"],
        soft_timeout=0.05,
        extra_env={"LIFE_INDEX_NO_NET": "1"},
    )
    elapsed = time.monotonic() - start

    assert result == {"ok": True, "journal_path": "Journals/x.md"}
    # the call waited past the soft timeout instead of raising at 0.05s
    assert elapsed >= 0.2
    # subprocess.run received NO kill timeout on the write path
    assert fake.calls[0]["timeout"] is None
    # extra_env merged over os.environ
    assert fake.calls[0]["env"]["LIFE_INDEX_NO_NET"] == "1"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "invoke",
    [
        pytest.param(lambda runner: runner.run_json(["search", "--compact", "--json"]), id="read-json"),
        pytest.param(lambda runner: runner.run_text(["journal", "--help"]), id="read-text"),
        pytest.param(lambda runner: runner.run_bytes(["attachment", "media", "a.jpg"]), id="read-bytes"),
        pytest.param(lambda runner: runner.run_write_json(["write", "--compact", "--json"]), id="write-json"),
        pytest.param(
            lambda runner: runner.run_write_with_data_file(
                ["fragment", "add", "--compact", "--json"], {"text": "中文"}
            ),
            id="write-data-file",
        ),
    ],
)
async def test_cli_subprocess_env_defaults_pythonutf8(fake_run, monkeypatch, invoke) -> None:
    """Every CLI subprocess (read and write paths alike) runs in UTF-8 mode.

    Without ``PYTHONUTF8`` a Windows child Python round-trips user text through
    the legacy ANSI code page and ``stored_text`` / snippets come back garbled.
    The runner must set it itself — callers cannot be relied on to.
    """
    monkeypatch.delenv("PYTHONUTF8", raising=False)
    fake = FakeSubprocess(stdout=json.dumps({"ok": True, "text": "中文"}, ensure_ascii=False).encode("utf-8"))
    fake_run(fake)
    await invoke(CLIRunner(command="life-index"))

    assert len(fake.calls) == 1
    assert fake.calls[0]["env"]["PYTHONUTF8"] == "1"
    # the rest of the inherited environment is still passed through
    assert fake.calls[0]["env"].get("PATH") == os.environ.get("PATH")


@pytest.mark.asyncio
async def test_cli_subprocess_env_keeps_inherited_and_explicit_pythonutf8(fake_run, monkeypatch) -> None:
    """An inherited ``PYTHONUTF8`` is honoured; an explicit ``extra_env`` still wins."""
    monkeypatch.setenv("PYTHONUTF8", "0")
    fake = FakeSubprocess(stdout=json.dumps({"ok": True}).encode("utf-8"))
    fake_run(fake)
    runner = CLIRunner(command="life-index")

    await runner.run_json(["search", "--compact", "--json"])
    await runner.run_write_json(["write", "--compact", "--json"], extra_env={"PYTHONUTF8": "1"})

    assert fake.calls[0]["env"]["PYTHONUTF8"] == "0"  # inherited value is never overwritten
    assert fake.calls[1]["env"]["PYTHONUTF8"] == "1"  # explicit caller override wins


@pytest.mark.asyncio
async def test_write_commands_are_serialized(fake_run) -> None:
    fake = FakeSubprocess(sleep=0.05)
    fake_run(fake)
    runner = CLIRunner(command="life-index")
    await asyncio.gather(
        runner.run_write_json(["write", "--compact", "--json"]),
        runner.run_write_json(["write", "--compact", "--json"]),
    )
    assert fake.overlapping_calls == 0, "write commands must never overlap"
    assert len(fake.calls) == 2


@pytest.mark.asyncio
async def test_read_timeout_raises_cli_timeout(fake_run) -> None:
    fake_run(FakeSubprocess(results=[subprocess.TimeoutExpired(cmd=["life-index"], timeout=5)]))
    runner = CLIRunner(command="life-index")
    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["health", "--json"])
    assert excinfo.value.code == "CLI_TIMEOUT"
    assert excinfo.value.returncode == -1
    assert map_cli_error(excinfo.value).http_status == 504


@pytest.mark.asyncio
async def test_read_timeout_arms_hard_timeout(fake_run) -> None:
    fake = FakeSubprocess()
    fake_run(fake)
    runner = CLIRunner(command="life-index", timeout=7.5)
    await runner.run_json(["brief", "--view", "day", "--json"])
    assert fake.calls[0]["timeout"] == 7.5


@pytest.mark.asyncio
async def test_windows_cmd_file_not_found_fallback(fake_run, monkeypatch) -> None:
    fake = FakeSubprocess(
        results=[
            FileNotFoundError(2, "No such file or directory", "life-index"),
            (0, json.dumps({"package_version": "2.0.0"}).encode()),
        ],
    )
    fake_run(fake)
    monkeypatch.setattr(cli_runner_module.shutil, "which", lambda name: "C:\\tools\\life-index.cmd")
    runner = CLIRunner(command="life-index")
    result = await runner.run_json(["version", "--json"])

    assert result == {"package_version": "2.0.0"}
    # first attempt keeps the exact original cmd[0] for observers
    assert fake.calls[0]["cmd"][0] == "life-index"
    # retry uses the resolved absolute shim path
    assert fake.calls[1]["cmd"][0] == "C:\\tools\\life-index.cmd"
    assert fake.calls[1]["cmd"][1:] == fake.calls[0]["cmd"][1:]


@pytest.mark.asyncio
async def test_windows_cmd_shim_unwraps_to_direct_exe(
    fake_run, monkeypatch, tmp_path
) -> None:
    """Single-line Windows .cmd shims unwrap to the direct .exe so cmd.exe never truncates newlines."""
    exe_path = tmp_path / "life-index.exe"
    exe_path.write_bytes(b"MZ")
    shim_path = tmp_path / "life-index.CMD"
    shim_path.write_text(f'@echo off\r\n"{exe_path}" %*\r\n', encoding="utf-8")

    monkeypatch.setattr(cli_runner_module.os, "name", "nt")
    assert unwrap_windows_cmd_shim(str(shim_path)) == str(exe_path)

    # Multi-line scripts with extra commands are NOT unwrapped.
    complex_shim = tmp_path / "complex.cmd"
    complex_shim.write_text(
        f'@echo off\r\nset FOO=bar\r\n"{exe_path}" %*\r\n', encoding="utf-8"
    )
    assert unwrap_windows_cmd_shim(str(complex_shim)) == str(complex_shim)

    fake = FakeSubprocess(
        results=[
            FileNotFoundError(2, "No such file or directory", "life-index"),
            (0, json.dumps({"success": True}).encode()),
        ],
    )
    fake_run(fake)
    monkeypatch.setattr(cli_runner_module.shutil, "which", lambda name: str(shim_path))
    runner = CLIRunner(command="life-index")
    payload_text = "第一行\n\n第二行正文"
    result = await runner.run_write_json(
        ["edit", "--journal", "Journals/2026/12/x.md", "--replace-content", payload_text, "--json"]
    )
    assert result == {"success": True}
    assert fake.calls[1]["cmd"][0] == str(exe_path)
    assert fake.calls[1]["cmd"][-2] == payload_text


@pytest.mark.asyncio
async def test_missing_cli_maps_to_unavailable(fake_run, monkeypatch) -> None:
    fake = FakeSubprocess(
        results=[FileNotFoundError(2, "No such file or directory", "life-index")]
    )
    fake_run(fake)
    monkeypatch.setattr(cli_runner_module.shutil, "which", lambda name: None)
    runner = CLIRunner(command="life-index")
    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["version", "--json"])
    assert excinfo.value.code == "CLI_UNAVAILABLE"
    assert map_cli_error(excinfo.value).http_status == 503


@pytest.mark.asyncio
async def test_run_json_returns_empty_dict_for_empty_stdout(fake_run) -> None:
    """An empty / whitespace-only CLI stdout parses to {} (no CLIError)."""
    fake_run(
        FakeSubprocess(
            results=[
                (0, b""),
                (0, b"   \n\t "),
            ]
        )
    )
    runner = CLIRunner(command="life-index")
    assert (await runner.run_json(["index", "--cache-dry-run"])) == {}
    assert (await runner.run_json(["index", "--cache-dry-run"])) == {}


def test_runner_runs_a_real_subprocess_on_selector_event_loop():
    """Root-cause-A regression guard (ported from the retired adapter tests).

    The runner must run a real subprocess even on a ``SelectorEventLoop`` —
    the loop uvicorn configures on Windows, where an
    ``asyncio.create_subprocess_exec`` implementation raises
    ``NotImplementedError`` and would break every CLI-backed endpoint. Uses
    the Python executable as an always-present command and drives an explicit
    ``SelectorEventLoop`` so the regression is caught on any platform/CI,
    not only on Windows.
    """
    import shlex
    import sys

    runner = CLIRunner(command=shlex.join([sys.executable]), timeout=30.0)
    loop = asyncio.SelectorEventLoop()
    try:
        stdout = loop.run_until_complete(
            runner.run_text(["-c", "import sys; sys.stdout.write('smoke-ok')"])
        )
    finally:
        loop.close()

    assert stdout.strip() == "smoke-ok"


@pytest.mark.asyncio
async def test_run_json_parses_and_validates_object(fake_run) -> None:
    fake_run(
        FakeSubprocess(
            results=[
                (0, b'{"ok": true, "data": {"x": 1}}'),
                (0, b"[1, 2, 3]"),
                (0, b"not json"),
                (1, b'{"ok": false, "error": {"code": "E0905"}}'),
            ]
        )
    )
    runner = CLIRunner(command="life-index")
    assert (await runner.run_json(["brief", "--view", "day", "--json"])) == {
        "ok": True,
        "data": {"x": 1},
    }
    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["brief", "--view", "day", "--json"])
    assert excinfo.value.code == "CLI_OUTPUT_INVALID"
    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["brief", "--view", "day", "--json"])
    assert excinfo.value.code == "CLI_OUTPUT_INVALID"
    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["digest", "show", "--json", "--date", "2026-12-21"])
    assert excinfo.value.code == "E0905"


@pytest.mark.asyncio
async def test_run_bytes_returns_raw_stdout(fake_run) -> None:
    fake_run(FakeSubprocess(stdout=b"\x89PNG\r\n\x1a\nbinary"))
    runner = CLIRunner(command="life-index")
    data = await runner.run_bytes(
        commands.attachment_media_args("Journals/a.jpg", metadata_output="m.json")
    )
    assert data.startswith(b"\x89PNG")


@pytest.mark.asyncio
async def test_media_read_concurrency_capped_at_four(fake_run) -> None:
    fake = FakeSubprocess(sleep=0.05)
    fake_run(fake)
    runner = CLIRunner(command="life-index")
    await asyncio.gather(
        *[
            runner.run_bytes(commands.attachment_inspect_args(f"Journals/{i}.jpg"))
            for i in range(6)
        ]
    )
    assert len(fake.calls) == 6
    assert fake.max_concurrent <= 4, "media reads must cap at 4 concurrent processes"


# ---------------------------------------------------------------------------
# cli_runner — shared CLI compatibility gate (single execution boundary)
# ---------------------------------------------------------------------------


def _incompatible_cli_version_payload() -> dict[str, Any]:
    return _version_payload("2.0.0")


def _spawned_arg_lists(fake: FakeSubprocess) -> list[list[str]]:
    """The CLI argv (without the executable prefix) of every fake spawn."""
    return [call["cmd"][1:] for call in fake.calls]


@pytest.mark.asyncio
async def test_gate_refuses_incompatible_cli_before_spawning_target(monkeypatch) -> None:
    """A 2.0.0 CLI never reaches a data command; the verdict is not cached."""
    fake = FakeSubprocess(results=[(0, json.dumps(_incompatible_cli_version_payload()).encode())])
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["search", "--compact", "--json"])
    assert excinfo.value.code == "CLI_VERSION_UNSUPPORTED"
    assert excinfo.value.returncode == -2
    assert MIN_CLI_REPO_VERSION in excinfo.value.stderr
    # Only the version probe ran — the target data command never spawned.
    assert _spawned_arg_lists(fake) == [["version", "--json"]]

    # Failures are never cached: the next request measures again.
    with pytest.raises(CLIError):
        await runner.run_json(["search", "--compact", "--json"])
    assert _spawned_arg_lists(fake) == [["version", "--json"], ["version", "--json"]]


@pytest.mark.asyncio
async def test_gate_fails_closed_on_unparseable_cli_version(monkeypatch) -> None:
    fake = FakeSubprocess(results=[(0, json.dumps({"package_version": "dev"}).encode())])
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["brief", "--view", "day", "--json"])
    assert excinfo.value.code == "CLI_VERSION_INVALID"
    assert excinfo.value.returncode == -2
    assert _spawned_arg_lists(fake) == [["version", "--json"]]


@pytest.mark.asyncio
async def test_gate_propagates_probe_failures_without_caching(monkeypatch) -> None:
    """A spawn failure surfaces the real CLIError (CLI_UNAVAILABLE) and probes again next time."""
    fake = FakeSubprocess(
        results=[FileNotFoundError(2, "No such file or directory", "life-index")]
    )
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    monkeypatch.setattr(cli_runner_module.shutil, "which", lambda name: None)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["search", "--compact", "--json"])
    assert excinfo.value.code == "CLI_UNAVAILABLE"
    with pytest.raises(CLIError):
        await runner.run_json(["search", "--compact", "--json"])
    assert len(fake.calls) == 2


@pytest.mark.asyncio
async def test_gate_success_is_cached_for_ttl(monkeypatch) -> None:
    fake = FakeSubprocess(
        results=[
            (0, json.dumps(_version_payload("2.1.0")).encode()),
            (0, b'{"ok": true}'),
            (0, b'{"ok": true}'),
        ]
    )
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    assert await runner.run_json(["search", "--compact", "--json"]) == {"ok": True}
    assert await runner.run_json(["digest", "show", "--json", "--date", "2026-12-21"]) == {"ok": True}
    # Exactly one version probe for both commands.
    probes = [args for args in _spawned_arg_lists(fake) if args[:2] == ["version", "--json"]]
    assert probes == [["version", "--json"]]


@pytest.mark.asyncio
async def test_gate_positive_cache_expires_after_ttl(monkeypatch) -> None:
    fake = FakeSubprocess(
        results=[
            (0, json.dumps(_version_payload("2.1.0")).encode()),
            (0, b'{"ok": true}'),
            (0, json.dumps(_version_payload("2.1.0")).encode()),
            (0, b'{"ok": true}'),
        ]
    )
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    await runner.run_json(["search", "--compact", "--json"])
    cli_runner_module._compat_ok_at["life-index"] -= (
        cli_runner_module._COMPAT_OK_TTL_SECONDS + 1
    )
    await runner.run_json(["search", "--compact", "--json"])
    probes = [args for args in _spawned_arg_lists(fake) if args[:2] == ["version", "--json"]]
    assert probes == [["version", "--json"], ["version", "--json"]]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "args",
    [
        ["version"],
        ["version", "--json"],
        ["health"],
        ["health", "--json"],
        ["journal", "--help"],
    ],
)
async def test_gate_skips_handshake_and_capability_probes(monkeypatch, args) -> None:
    """Only exact known handshake/capability probe shapes skip the gate."""
    fake = FakeSubprocess(stdout=b"{}")
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    await runner.run_json(args)
    # The target command ran directly — no pre-probe was spawned.
    assert _spawned_arg_lists(fake) == [args]


@pytest.mark.asyncio
async def test_gate_does_not_exempt_user_query_containing_dash_h(monkeypatch) -> None:
    """A user-supplied ``-h`` / ``--help`` argument value never bypasses the gate."""
    fake = FakeSubprocess(results=[(0, json.dumps(_incompatible_cli_version_payload()).encode())])
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["index-tree", "shadow", "--query", "-h", "--json"])
    assert excinfo.value.code == "CLI_VERSION_UNSUPPORTED"
    assert _spawned_arg_lists(fake) == [["version", "--json"]]


@pytest.mark.asyncio
async def test_gate_probe_failure_strips_stdout_from_diagnostic_helper(monkeypatch) -> None:
    """A failing ``version --json`` stdout must never be parsed as a diagnostic envelope."""
    fake = FakeSubprocess(results=[(1, b'{"package_version": "fail"}')])
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    fallback = {"success": False, "error": "data-audit-unavailable"}
    result = await cli_runner_module.run_diagnostic_json(
        runner, ["health", "--data-audit", "--json"], fallback
    )
    assert result == fallback
    assert _spawned_arg_lists(fake) == [["version", "--json"]]


@pytest.mark.asyncio
async def test_gate_cancelling_one_waiter_does_not_cancel_shared_probe(monkeypatch) -> None:
    """Cancelling one concurrent caller never kills the single-flight probe for others."""
    fake = FakeSubprocess(
        results=[
            (0, json.dumps(_version_payload("2.1.0")).encode()),
            (0, b'{"ok": true}'),
        ],
        sleep=0.05,
    )
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    first = asyncio.create_task(runner.run_json(["search", "--compact", "--json"]))
    second = asyncio.create_task(runner.run_json(["search", "--compact", "--json"]))
    await asyncio.sleep(0.01)
    first.cancel()

    with pytest.raises(asyncio.CancelledError):
        await first
    assert await second == {"ok": True}


def test_cli_error_table_maps_version_gate_codes_as_zero_commit() -> None:
    for code in ("CLI_VERSION_UNSUPPORTED", "CLI_VERSION_INVALID"):
        mapped = map_cli_error(CLIError(-2, "too old", "", code=code))
        assert mapped.code == code
        assert mapped.http_status == 503
        assert mapped.zero_commit is True


@pytest.mark.asyncio
async def test_gate_guards_health_data_audit_probe(monkeypatch) -> None:
    """``health --data-audit`` is a data surface, NOT a bare health probe."""
    fake = FakeSubprocess(results=[(0, json.dumps(_incompatible_cli_version_payload()).encode())])
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["health", "--data-audit", "--json"])
    assert excinfo.value.code == "CLI_VERSION_UNSUPPORTED"
    assert _spawned_arg_lists(fake) == [["version", "--json"]]


@pytest.mark.asyncio
async def test_gate_version_probe_uses_the_health_timeout(monkeypatch) -> None:
    """The cold-start probe gets ``health_timeout``, the target command the read timeout."""
    fake = FakeSubprocess(
        results=[
            (0, json.dumps(_version_payload("2.1.0")).encode()),
            (0, b"{}"),
        ]
    )
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index", health_timeout=45.0)

    await runner.run_json(["index", "--check", "--json"])
    assert fake.calls[0]["timeout"] == 45.0
    assert fake.calls[1]["timeout"] == runner.timeout


@pytest.mark.asyncio
async def test_gate_coalesces_concurrent_probes_into_one(monkeypatch) -> None:
    fake = FakeSubprocess(
        results=[(0, json.dumps(_version_payload("2.1.0")).encode())]
        + [(0, b'{"ok": true}') for _ in range(6)],
        sleep=0.02,
    )
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    results = await asyncio.gather(
        *[runner.run_json(["search", "--compact", "--json"]) for _ in range(6)]
    )
    assert results == [{"ok": True}] * 6
    probes = [args for args in _spawned_arg_lists(fake) if args[:2] == ["version", "--json"]]
    assert probes == [["version", "--json"]]
    assert len(fake.calls) == 7


@pytest.mark.asyncio
async def test_gate_concurrent_requests_share_one_incompatible_verdict(monkeypatch) -> None:
    fake = FakeSubprocess(
        results=[(0, json.dumps(_incompatible_cli_version_payload()).encode())],
        sleep=0.02,
    )
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    outcomes = await asyncio.gather(
        *[runner.run_json(["search", "--compact", "--json"]) for _ in range(4)],
        return_exceptions=True,
    )
    assert all(
        isinstance(outcome, CLIError) and outcome.code == "CLI_VERSION_UNSUPPORTED"
        for outcome in outcomes
    )
    probes = [args for args in _spawned_arg_lists(fake) if args[:2] == ["version", "--json"]]
    assert probes == [["version", "--json"]]


@pytest.mark.asyncio
async def test_gate_blocks_writes_on_incompatible_cli(monkeypatch) -> None:
    """The write channel is gated before the write lock and before any spawn."""
    fake = FakeSubprocess(results=[(0, json.dumps(_incompatible_cli_version_payload()).encode())])
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    with pytest.raises(CLIError) as excinfo:
        await runner.run_write_json(["write", "--compact", "--json"])
    assert excinfo.value.code == "CLI_VERSION_UNSUPPORTED"
    assert _spawned_arg_lists(fake) == [["version", "--json"]]
    # Every spawn carried the probe's hard timeout — no timeout=None write ran.
    assert all(call["timeout"] is not None for call in fake.calls)


@pytest.mark.asyncio
async def test_gate_blocks_data_file_writes_on_incompatible_cli(monkeypatch) -> None:
    fake = FakeSubprocess(results=[(0, json.dumps(_incompatible_cli_version_payload()).encode())])
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    with pytest.raises(CLIError):
        await runner.run_write_with_data_file(
            ["fragment", "add", "--compact", "--json"], {"text": "x"}
        )
    assert _spawned_arg_lists(fake) == [["version", "--json"]]


@pytest.mark.asyncio
async def test_gate_guards_media_byte_reads(monkeypatch) -> None:
    fake = FakeSubprocess(results=[(0, json.dumps(_incompatible_cli_version_payload()).encode())])
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    with pytest.raises(CLIError) as excinfo:
        await runner.run_bytes(commands.attachment_inspect_args("Journals/a.jpg"))
    assert excinfo.value.code == "CLI_VERSION_UNSUPPORTED"
    assert _spawned_arg_lists(fake) == [["version", "--json"]]


@pytest.mark.asyncio
async def test_mark_and_clear_compatibility_cache(monkeypatch) -> None:
    fake = FakeSubprocess(stdout=b'{"ok": true}')
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index")

    mark_cli_compatible("life-index")
    await runner.run_json(["search", "--compact", "--json"])
    assert _spawned_arg_lists(fake)[0] == ["search", "--compact", "--json"]  # no probe

    clear_compatibility_cache()
    with pytest.raises(CLIError) as excinfo:
        await runner.run_json(["search", "--compact", "--json"])
    # `{"ok": true}` carries no version → unparseable → refused.
    assert excinfo.value.code == "CLI_VERSION_INVALID"
    assert _spawned_arg_lists(fake)[1] == ["version", "--json"]


def test_redact_args_for_log_redacts_locator_and_content_flags() -> None:
    cmd = [
        "life-index",
        "write",
        "--data-file",
        "C:\\Users\\me\\AppData\\Local\\Temp\\li-payload-abc.json",
        "--set-title",
        "私密标题",
        "--journal",
        "Journals/2026/12/x.md",
        "--query",
        "秘密搜索词",
        "--compact",
        "--json",
    ]
    rendered = redact_args_for_log(cmd)
    assert "li-payload-abc" not in rendered
    assert "私密标题" not in rendered
    assert "Journals/2026/12/x.md" not in rendered
    assert "秘密搜索词" not in rendered
    assert "<redacted>" in rendered
    assert "--compact" in rendered
    assert "--json" in rendered
    assert "write" in rendered


def test_text_starting_with_a_dash_reaches_the_cli_and_stays_out_of_logs() -> None:
    # argparse would read a separate "---" or "-5度" as another option.
    edit = commands.journal_edit_args("Journals/x.md", title="-5度的早晨", content_replace="---\n私密正文")
    assert edit[3:] == ["--set-title=-5度的早晨", "--replace-content=---\n私密正文"]
    search = commands.search_compact_args(query="-旧书店", people=["-某人"])
    assert "--query=-旧书店" in search and "--people=-某人" in search

    rendered = redact_args_for_log([*edit, *search])
    for private in ("早晨", "私密正文", "旧书店", "某人"):
        assert private not in rendered
    assert "--level 3" in rendered


def test_clean_body_lines_keeps_symbols_that_are_not_markdown() -> None:
    assert clean_body_lines("> **引用** _强调_ `C#` a_b 3 > 2 <b>") == ["引用 强调 C# a_b 3 > 2 <b>"]


def test_redact_args_for_log_preserves_switches() -> None:
    rendered = redact_args_for_log(["digest", "link", "--date", "2026-12-21", "--json"])
    assert "--date" in rendered
    assert "2026-12-21" in rendered


# ---------------------------------------------------------------------------
# command builders
# ---------------------------------------------------------------------------


def test_system_builders() -> None:
    assert commands.version_args() == ["version", "--json"]
    assert commands.health_args() == ["health", "--json"]
    assert commands.health_data_audit_args() == ["health", "--data-audit", "--json"]
    assert commands.index_check_args() == ["index", "--check", "--json"]
    assert commands.verify_args() == ["verify", "--json"]


def test_capture_base_args() -> None:
    assert commands.fragment_add_base_args() == ["fragment", "add", "--compact", "--json"]
    assert commands.journal_write_base_args() == ["write", "--compact", "--json"]


def test_build_fragment_payload_minimal_shape() -> None:
    payload = commands.build_fragment_payload(
        text="今天看到了海",
        expressed_at="2026-12-21T10:30:00+08:00",
        date="2026-12-21",
        source_channel="wechat",
        source_message_id="msg-42",
    )
    assert payload["text"] == "今天看到了海"
    assert payload["expressed_at"] == "2026-12-21T10:30:00+08:00"
    assert payload["date"] == "2026-12-21"
    assert payload["source"] == {"channel": "wechat", "message_id": "msg-42"}
    assert "attachments" not in payload


def test_build_fragment_payload_never_declares_schema_or_kind() -> None:
    """The CLI sets schema_version/kind on storage and rejects client keys."""
    payload = commands.build_fragment_payload(
        text="x",
        expressed_at="2026-12-21T10:30:00+08:00",
        date="2026-12-21",
        source_channel="wechat",
        source_message_id="m1",
    )
    assert "schema_version" not in payload
    assert "kind" not in payload


def test_build_fragment_payload_full_shape() -> None:
    place = {
        "lat": 24.44,
        "lon": 118.06,
        "from": "device",
        "observed_at": "2026-12-21T10:30:00+08:00",
    }
    payload = commands.build_fragment_payload(
        text="海边",
        expressed_at="2026-12-21T10:30:00Z",
        date="2026-12-21",
        source_channel="im",
        source_message_id="m1",
        place=place,
        reply_to=[{"id": "a" * 32}],
        location="鼓浪屿",
        weather="晴",
        occurred="2026-12-21T02:30:00Z",
        attachments=[
            {"source_path": "C:/Pictures/a.jpg", "description": "海"},
            "D:/Pictures/b.png",
        ],
    )
    assert payload["place"] == place
    assert payload["reply_to"] == [{"id": "a" * 32}]
    assert payload["location"] == "鼓浪屿"
    assert payload["weather"] == "晴"
    assert payload["occurred"] == "2026-12-21T02:30:00Z"
    assert payload["attachments"] == [
        {"source_path": "C:/Pictures/a.jpg", "description": "海"},
        {"source_path": "D:/Pictures/b.png"},
    ]


@pytest.mark.parametrize(
    "kwargs",
    [
        {"text": "   "},  # empty text
        {"expressed_at": "2026-12-21T10:30:00"},  # naive — no tz offset
        {"date": "2026/12/21"},  # not ISO
        {"date": "2026-02-30"},  # not a real day
        {"source_channel": ""},  # empty channel
        {"source_message_id": None},  # missing id → not a str
    ],
)
def test_build_fragment_payload_rejects_contract_violations(kwargs: dict) -> None:
    base: dict[str, Any] = {
        "text": "正文",
        "expressed_at": "2026-12-21T10:30:00+08:00",
        "date": "2026-12-21",
        "source_channel": "wechat",
        "source_message_id": "m1",
    }
    base.update(kwargs)
    with pytest.raises(ValueError):
        commands.build_fragment_payload(**base)


def test_build_fragment_payload_rejects_source_url() -> None:
    with pytest.raises(ValueError, match="source_url"):
        commands.build_fragment_payload(
            text="x",
            expressed_at="2026-12-21T10:30:00+08:00",
            date="2026-12-21",
            source_channel="wechat",
            source_message_id="m1",
            attachments=[{"source_path": "C:/a.jpg", "source_url": "https://x/a.jpg"}],
        )


def test_build_fragment_payload_rejects_unknown_attachment_fields() -> None:
    with pytest.raises(ValueError, match="unsupported fields"):
        commands.build_fragment_payload(
            text="x",
            expressed_at="2026-12-21T10:30:00+08:00",
            date="2026-12-21",
            source_channel="wechat",
            source_message_id="m1",
            attachments=[{"source_path": "C:/a.jpg", "bytes": b"no"}],
        )


def test_build_fragment_payload_rejects_attachment_without_path() -> None:
    with pytest.raises(ValueError):
        commands.build_fragment_payload(
            text="x",
            expressed_at="2026-12-21T10:30:00+08:00",
            date="2026-12-21",
            source_channel="wechat",
            source_message_id="m1",
            attachments=[{"description": "no path"}],
        )


def _fragment_kwargs(**overrides: Any) -> dict[str, Any]:
    kwargs: dict[str, Any] = {
        "text": "x",
        "expressed_at": "2026-12-21T10:30:00+08:00",
        "date": "2026-12-21",
        "source_channel": "wechat",
        "source_message_id": "m1",
    }
    kwargs.update(overrides)
    return kwargs


@pytest.mark.parametrize(
    "place",
    [
        "鼓浪屿",  # must be the coordinate object, not a string
        {"lat": 91.0, "lon": 0.0, "from": "device", "observed_at": "2026-12-21T10:30:00+08:00"},
        {"lat": -90.1, "lon": 0.0, "from": "device", "observed_at": "2026-12-21T10:30:00+08:00"},
        {"lat": 0.0, "lon": 181.0, "from": "device", "observed_at": "2026-12-21T10:30:00+08:00"},
        {"lat": True, "lon": 0.0, "from": "device", "observed_at": "2026-12-21T10:30:00+08:00"},
        {"lat": "24.4", "lon": 0.0, "from": "device", "observed_at": "2026-12-21T10:30:00+08:00"},
        {"lat": 0.0, "lon": False, "from": "device", "observed_at": "2026-12-21T10:30:00+08:00"},
        {"lat": 0.0, "lon": 0.0, "from": "gps", "observed_at": "2026-12-21T10:30:00+08:00"},
        {"lat": 0.0, "lon": 0.0, "from": 1, "observed_at": "2026-12-21T10:30:00+08:00"},
        {"lat": 0.0, "lon": 0.0, "from": "device", "observed_at": "2026-12-21T10:30:00"},
        {"lat": 0.0, "lon": 0.0, "from": "device"},  # missing observed_at
        {"lon": 0.0, "from": "device", "observed_at": "2026-12-21T10:30:00+08:00"},
        {"lat": 0.0, "lon": 0.0, "from": "device", "observed_at": "2026-12-21T10:30:00+08:00", "accuracy": 5.0},
    ],
)
def test_build_fragment_payload_rejects_invalid_place(place: object) -> None:
    with pytest.raises(ValueError):
        commands.build_fragment_payload(**_fragment_kwargs(place=place))


def test_build_fragment_payload_accepts_integer_coordinates() -> None:
    payload = commands.build_fragment_payload(
        **_fragment_kwargs(
            place={"lat": 24, "lon": 118, "from": "stated", "observed_at": "2026-12-21T10:30:00+08:00"}
        )
    )
    assert payload["place"] == {
        "lat": 24,
        "lon": 118,
        "from": "stated",
        "observed_at": "2026-12-21T10:30:00+08:00",
    }


@pytest.mark.parametrize(
    "reply_to",
    [
        "m0",  # bare string — must be a list of objects
        [],  # empty list
        [{"relation": "reply"}],  # missing id
        [{"id": ""}],  # blank id
        [{"id": "   "}],  # whitespace id
        [{"id": 5}],  # non-string id
        ["m0"],  # non-dict item
        [{"id": "a", "extra": 1}],  # unsupported field
    ],
)
def test_build_fragment_payload_rejects_invalid_reply_to(reply_to: object) -> None:
    with pytest.raises(ValueError):
        commands.build_fragment_payload(**_fragment_kwargs(reply_to=reply_to))


def test_build_fragment_payload_accepts_reply_to_list() -> None:
    payload = commands.build_fragment_payload(
        **_fragment_kwargs(reply_to=[{"id": "b" * 32}, {"id": "c" * 32}])
    )
    assert payload["reply_to"] == [{"id": "b" * 32}, {"id": "c" * 32}]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("location", {"name": "厦门"}),  # dicts were the old (wrong) shape
        ("weather", {"condition": "晴"}),
        ("location", ""),
        ("location", "   "),
        ("weather", None),
    ],
)
def test_build_fragment_payload_location_weather_are_plain_strings(
    field: str, value: object
) -> None:
    if value is None:
        # None means "not provided" — the key must stay absent, not fail
        payload = commands.build_fragment_payload(**_fragment_kwargs())
        assert field not in payload
        return
    with pytest.raises(ValueError):
        commands.build_fragment_payload(**_fragment_kwargs(**{field: value}))


def test_build_fragment_payload_accepts_plain_string_location_weather() -> None:
    payload = commands.build_fragment_payload(**_fragment_kwargs(location="鼓浪屿", weather="晴"))
    assert payload["location"] == "鼓浪屿"
    assert payload["weather"] == "晴"


def test_journal_edit_args_flags() -> None:
    args = commands.journal_edit_args(
        "Journals/2026/12/life-index_2026-12-21_001.md",
        title="新标题",
        location="厦门",
        tags="a,b",
        content_append="补充一段",
        add_attachments=["C:/pic/a.jpg", "C:/pic/b.jpg"],
    )
    assert args[:3] == [
        "edit",
        "--journal",
        "Journals/2026/12/life-index_2026-12-21_001.md",
    ]
    assert args[3:] == [
        "--set-title",
        "新标题",
        "--set-location",
        "厦门",
        "--set-tags",
        "a,b",
        "--append-content",
        "补充一段",
        "--add-attachment",
        "C:/pic/a.jpg",
        "--add-attachment",
        "C:/pic/b.jpg",
    ]
    # real `life-index edit` always outputs JSON; passing --json is an
    # argparse exit-2 error — the builder must never emit it
    assert "--json" not in args


def test_journal_edit_args_rejects_double_content_mutation() -> None:
    with pytest.raises(ValueError, match="mutually exclusive"):
        commands.journal_edit_args(
            "Journals/x.md",
            content_append="追加",
            content_replace="替换",
        )


def test_journal_edit_args_minimal() -> None:
    args = commands.journal_edit_args("Journals/x.md")
    assert args == ["edit", "--journal", "Journals/x.md"]
    assert "--json" not in args


def test_reader_list_recent_args() -> None:
    # --recent is mandatory on `life-index journal list`
    assert commands.journal_list_recent_args() == [
        "journal",
        "list",
        "--recent",
        "--limit",
        "20",
        "--offset",
        "0",
        "--json",
    ]
    assert "--recent" in commands.journal_list_recent_args(limit=5, offset=40)
    assert commands.journal_list_recent_args(limit=5, offset=40) == [
        "journal",
        "list",
        "--recent",
        "--limit",
        "5",
        "--offset",
        "40",
        "--json",
    ]
    with pytest.raises(ValueError):
        commands.journal_list_recent_args(limit=0)
    with pytest.raises(ValueError):
        commands.journal_list_recent_args(offset=-1)


def test_reader_journal_get_mutual_exclusion() -> None:
    assert commands.journal_get_args(rel_path="Journals/a.md") == [
        "journal",
        "get",
        "--json",
        "--path",
        "Journals/a.md",
    ]
    assert commands.journal_get_args(entry_id="entry-9") == [
        "journal",
        "get",
        "--json",
        "--id",
        "entry-9",
    ]
    with pytest.raises(ValueError, match="exactly one"):
        commands.journal_get_args()
    with pytest.raises(ValueError, match="exactly one"):
        commands.journal_get_args(rel_path="Journals/a.md", entry_id="entry-9")


def test_reader_batch_get_caps_at_fifty() -> None:
    paths = [f"Journals/{i}.md" for i in range(30)]
    ids = [f"e{i}" for i in range(20)]
    args = commands.journal_batch_get_args(rel_paths=paths, entry_ids=ids)
    assert args[0:3] == ["journal", "batch-get", "--json"]
    assert args.count("--path") == 30
    assert args.count("--id") == 20

    with pytest.raises(ValueError, match="at least one"):
        commands.journal_batch_get_args()
    with pytest.raises(ValueError, match="capped at 50"):
        commands.journal_batch_get_args(
            rel_paths=[f"Journals/{i}.md" for i in range(51)]
        )


def test_reader_digest_show_args() -> None:
    assert commands.digest_show_args(date="2026-12-21") == [
        "digest",
        "show",
        "--json",
        "--date",
        "2026-12-21",
    ]
    assert commands.digest_show_args(digest_id="d-1", revision=3) == [
        "digest",
        "show",
        "--json",
        "--id",
        "d-1",
        "--revision",
        "3",
    ]
    with pytest.raises(ValueError, match="exactly one"):
        commands.digest_show_args()
    with pytest.raises(ValueError, match="exactly one"):
        commands.digest_show_args(date="2026-12-21", digest_id="d-1")
    with pytest.raises(ValueError):
        commands.digest_show_args(date="21-12-2026")
    with pytest.raises(ValueError):
        commands.digest_show_args(date="2026-12-21", revision=0)


def test_reader_digest_link_args_optimistic_concurrency() -> None:
    assert commands.digest_link_args(
        date="2026-12-21",
        add=["Journals/a.md", "Journals/b.md"],
        remove=["Journals/c.md"],
        expected_revision=7,
        expected_file_sha256="deadbeef",
    ) == [
        "digest",
        "link",
        "--date",
        "2026-12-21",
        "--add",
        "Journals/a.md",
        "--add",
        "Journals/b.md",
        "--remove",
        "Journals/c.md",
        "--expected-revision",
        "7",
        "--expected-file-sha256",
        "deadbeef",
        "--json",
    ]
    with pytest.raises(ValueError):
        commands.digest_link_args(date="2026-12-21", expected_revision=0)


def test_media_args_original_with_range() -> None:
    args = commands.attachment_media_args(
        "Journals/att/x.jpg",
        metadata_output="C:\\temp\\m.json",
        range_header="bytes=100-199",
    )
    assert args == [
        "attachment",
        "media",
        "Journals/att/x.jpg",
        "--variant",
        "original",
        "--output",
        "-",
        "--metadata-output",
        "C:\\temp\\m.json",
        "--range",
        "bytes=100-199",
    ]


def test_media_args_variant_defaults_and_bounds() -> None:
    thumb = commands.attachment_media_args(
        "Journals/att/x.jpg", metadata_output="m.json", variant="thumbnail"
    )
    assert "--max-px" in thumb
    assert thumb[thumb.index("--max-px") + 1] == "160"
    preview = commands.attachment_media_args(
        "Journals/att/x.jpg", metadata_output="m.json", variant="preview"
    )
    assert preview[preview.index("--max-px") + 1] == "1400"
    pinned = commands.attachment_media_args(
        "Journals/att/x.jpg", metadata_output="m.json", variant="preview", max_px=800
    )
    assert pinned[pinned.index("--max-px") + 1] == "800"
    with pytest.raises(ValueError):
        commands.attachment_media_args(
            "Journals/att/x.jpg", metadata_output="m.json", variant="blurred"
        )
    with pytest.raises(ValueError):
        commands.attachment_media_args(
            "Journals/att/x.jpg", metadata_output="m.json", variant="preview", max_px=10
        )
    with pytest.raises(ValueError):
        commands.attachment_media_args(
            "Journals/att/x.jpg",
            metadata_output="m.json",
            variant="preview",
            max_px=5000,
        )


def test_media_args_range_only_on_original() -> None:
    args = commands.attachment_media_args(
        "Journals/a.jpg",
        metadata_output="m.json",
        variant="thumbnail",
        range_header="bytes=0-1",
    )
    assert "--range" not in args


def test_media_inspect_args() -> None:
    assert commands.attachment_inspect_args("Journals/a.jpg") == [
        "attachment",
        "inspect",
        "Journals/a.jpg",
        "--json",
    ]


def test_search_compact_args_defaults_and_filters() -> None:
    assert commands.search_compact_args() == [
        "search",
        "--compact",
        "--json",
        "--level",
        "3",
        "--limit",
        "20",
    ]
    args = commands.search_compact_args(
        query="海边 黄昏",
        topics=["旅行", "摄影"],
        moods=["平静"],
        people=["Morgan", "小李"],
        tags=["海", "黄昏"],
        date_from="2026-01-01",
        date_to="2026-12-31",
        level=2,
        limit=5,
        offset=10,
    )
    assert args == [
        "search",
        "--compact",
        "--json",
        "--level",
        "2",
        "--limit",
        "5",
        "--offset",
        "10",
        "--query",
        "海边 黄昏",
        "--topic",
        "旅行",
        "--topic",
        "摄影",
        "--mood",
        "平静",
        "--people",
        "Morgan,小李",
        "--tags",
        "海,黄昏",
        "--date-from",
        "2026-01-01",
        "--date-to",
        "2026-12-31",
    ]


def test_search_compact_args_offset_and_tags_omitted_when_default() -> None:
    args = commands.search_compact_args(offset=0)
    assert "--offset" not in args
    assert "--tags" not in args
    args = commands.search_compact_args(tags=[])
    assert "--tags" not in args


def test_search_compact_args_offset_emitted_only_when_positive() -> None:
    args = commands.search_compact_args(offset=1)
    assert args[args.index("--offset") + 1] == "1"


def test_search_compact_args_rejects_negative_offset() -> None:
    with pytest.raises(ValueError):
        commands.search_compact_args(offset=-1)


def test_search_compact_args_empty_query_omits_flag() -> None:
    args = commands.search_compact_args(query="   ")
    assert "--query" not in args


@pytest.mark.parametrize("kwargs", [{"level": 0}, {"level": 4}, {"limit": 0}])
def test_search_compact_args_rejects_out_of_range(kwargs: dict) -> None:
    with pytest.raises(ValueError):
        commands.search_compact_args(**kwargs)


def test_search_compact_args_has_attachments() -> None:
    assert "--has-attachments" not in commands.search_compact_args()
    assert "--has-attachments" not in commands.search_compact_args(has_attachments=False)
    args = commands.search_compact_args(has_attachments=True)
    assert "--has-attachments" in args
    with pytest.raises(ValueError):
        commands.search_compact_args(has_attachments="true")  # type: ignore[arg-type]


def test_index_tree_discover_args() -> None:
    assert commands.index_tree_discover_args(
        date_from="2026-01",
        date_to="2026-12",
        facets=["topic", "people"],
    ) == [
        "index-tree",
        "discover",
        "--from",
        "2026-01",
        "--to",
        "2026-12",
        "--facet",
        "topic",
        "--facet",
        "people",
        "--json",
    ]
    assert commands.index_tree_discover_args() == ["index-tree", "discover", "--json"]


def test_index_tree_navigate_args_filters() -> None:
    args = commands.index_tree_navigate_args(
        date_from="2026-01",
        date_to="2026-12",
        filters=[("project", ["Life Index", "SkyVision"])],
    )
    assert args == [
        "index-tree",
        "navigate",
        "--from",
        "2026-01",
        "--to",
        "2026-12",
        "--filter",
        "project=Life Index||SkyVision",
        "--json",
    ]
    with pytest.raises(ValueError):
        commands.index_tree_navigate_args(filters=[("project", [])])


def test_brief_args() -> None:
    assert commands.brief_args() == ["brief", "--view", "day", "--json"]
    assert commands.brief_args(view="session", date="2026-12-21") == [
        "brief",
        "--view",
        "session",
        "--date",
        "2026-12-21",
        "--json",
    ]
    with pytest.raises(ValueError):
        commands.brief_args(view="week")


def test_aggregate_daily_counts_args() -> None:
    assert commands.aggregate_daily_counts_args(
        since="2026-01-01", until="2026-01-31"
    ) == [
        "aggregate",
        "--range",
        "2026-01-01..2026-01-31",
        "--unit",
        "day",
        "--predicate",
        "journal_count",
        "--json",
    ]
    with pytest.raises(ValueError):
        commands.aggregate_daily_counts_args(since="2026-02-01", until="2026-01-31")
    with pytest.raises(ValueError):
        commands.aggregate_daily_counts_args(since="2026-01", until="2026-01-31")


# ---------------------------------------------------------------------------
# handshake
# ---------------------------------------------------------------------------


class FakeHandshakeRunner:
    """Scripted CLIRunner double recording every run_json call."""

    def __init__(
        self,
        *,
        version_payload: dict[str, Any] | None = None,
        health_payload: dict[str, Any] | None = None,
        version_error: CLIError | None = None,
        health_error: CLIError | None = None,
    ):
        self.health_timeout = 30.0
        self.calls: list[tuple[list[str], float | None]] = []
        self._version_payload = version_payload
        self._health_payload = health_payload
        self._version_error = version_error
        self._health_error = health_error

    async def run_json(self, args: list[str], *, timeout: float | None = None) -> dict[str, Any]:
        self.calls.append((list(args), timeout))
        if args == ["version", "--json"]:
            if self._version_error is not None:
                raise self._version_error
            assert self._version_payload is not None
            return self._version_payload
        if args == ["health", "--json"]:
            if self._health_error is not None:
                raise self._health_error
            assert self._health_payload is not None
            return self._health_payload
        raise AssertionError(f"unexpected handshake probe: {args}")


def _version_payload(
    repo_version: str | None,
    *,
    onboarding_schema_version: str | None = None,
    **extra: Any,
) -> dict[str, Any]:
    manifest: dict[str, Any] = {"repo_version": repo_version}
    if onboarding_schema_version is not None:
        manifest["onboarding_schema_version"] = onboarding_schema_version
    return {
        "package_version": "9.9.9",
        "bootstrap_manifest": manifest,
        **extra,
    }


def _health_payload(**extra: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "schema_version": SCHEMA_HEALTH,
        "success": True,
        "data": {
            "status": "healthy",
            "checks": [
                {"name": "data_directory", "status": "ok"},
                {
                    "name": "search_index",
                    "status": "ok",
                    "suggested_command": "life-index index --check --json",
                },
            ],
        },
    }
    payload.update(extra)
    return payload


@pytest.mark.asyncio
async def test_handshake_healthy_v2() -> None:
    runner = FakeHandshakeRunner(
        version_payload=_version_payload("2.1.0"),
        health_payload=_health_payload(),
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]

    assert result["status"] == "ok"
    assert result["compatible"] is True
    assert result["upgrade_required"] is False
    assert result["repo_version"] == "2.1.0"
    assert result["minimum_repo_version"] == "2.1.0"
    assert result["health_status"] == "healthy"
    # checks preserved verbatim including read-only suggested_command
    assert result["checks"][1]["suggested_command"].startswith("life-index index --check")
    # probe order: version first, health second with the long cold-start budget
    assert runner.calls == [(["version", "--json"], 30.0), (["health", "--json"], 30.0)]


@pytest.mark.asyncio
async def test_handshake_tolerates_additive_fields() -> None:
    runner = FakeHandshakeRunner(
        version_payload=_version_payload(
            "2.1.0", future_envelope_field={"nested": [1, 2]}
        ),
        health_payload=_health_payload(additive_magic="yes"),
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]
    assert result["status"] == "ok"
    assert result["health"]["additive_magic"] == "yes"


@pytest.mark.asyncio
async def test_handshake_fails_closed_below_floor_without_data_endpoints() -> None:
    runner = FakeHandshakeRunner(version_payload=_version_payload("1.4.5"))
    result = await run_handshake(runner)  # type: ignore[arg-type]

    assert result["status"] == "incompatible"
    assert result["compatible"] is False
    assert result["upgrade_required"] is True
    assert result["error"]["code"] == "CLI_VERSION_UNSUPPORTED"
    assert MIN_CLI_REPO_VERSION in result["error"]["message"]
    # reader-first: NO data endpoint was ever called
    assert runner.calls == [(["version", "--json"], 30.0)]


@pytest.mark.asyncio
@pytest.mark.parametrize("repo_version", ["2.0.0", "2.0.9", "v2.0.9"])
async def test_handshake_fails_closed_on_every_2_0_x_cli(repo_version: str) -> None:
    """2.1.0 is the floor: a 2.0.x CLI is incompatible and never reaches health."""
    runner = FakeHandshakeRunner(
        version_payload=_version_payload(repo_version),
        health_payload=_health_payload(),
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]

    assert result["status"] == "incompatible"
    assert result["compatible"] is False
    assert result["upgrade_required"] is True
    assert result["error"]["code"] == "CLI_VERSION_UNSUPPORTED"
    assert MIN_CLI_REPO_VERSION in result["error"]["message"]
    assert result["health"] is None
    # reader-first: NO health or data endpoint was ever called
    assert runner.calls == [(["version", "--json"], 30.0)]


@pytest.mark.asyncio
@pytest.mark.parametrize("repo_version", ["2.1.0", "2.2.0"])
async def test_handshake_accepts_cli_at_or_above_2_1_0_floor(repo_version: str) -> None:
    runner = FakeHandshakeRunner(
        version_payload=_version_payload(repo_version),
        health_payload=_health_payload(),
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]

    assert result["status"] == "ok"
    assert result["compatible"] is True
    assert result["upgrade_required"] is False
    assert result["repo_version"] == repo_version
    assert result["minimum_repo_version"] == "2.1.0"
    assert runner.calls == [(["version", "--json"], 30.0), (["health", "--json"], 30.0)]


@pytest.mark.asyncio
async def test_handshake_never_treats_onboarding_schema_as_repo_version() -> None:
    runner = FakeHandshakeRunner(
        version_payload=_version_payload(
            "1.9.9", onboarding_schema_version="2.0"
        )
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]
    assert result["status"] == "incompatible"
    assert result["upgrade_required"] is True
    # the "2.0" onboarding generation is surfaced as metadata, never compared
    assert result["onboarding_schema_version"] == "2.0"


@pytest.mark.asyncio
async def test_handshake_falls_back_to_package_version() -> None:
    runner = FakeHandshakeRunner(
        version_payload={
            "package_version": "2.1.1",
            "bootstrap_manifest": {},
        },
        health_payload=_health_payload(),
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]
    assert result["status"] == "ok"
    assert result["compatible"] is True


@pytest.mark.asyncio
async def test_handshake_unparseable_version_fails_closed() -> None:
    runner = FakeHandshakeRunner(
        version_payload=_version_payload(None) | {"package_version": "dev"}
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]
    assert result["status"] == "incompatible"
    assert result["error"]["code"] == "CLI_VERSION_INVALID"


@pytest.mark.asyncio
async def test_handshake_cli_unavailable() -> None:
    runner = FakeHandshakeRunner(
        version_error=CLIError(-3, "not found", code="CLI_UNAVAILABLE")
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]
    assert result["status"] == "unavailable"
    assert result["compatible"] is False
    assert result["cli_available"] is False
    assert runner.calls == [(["version", "--json"], 30.0)]


@pytest.mark.asyncio
async def test_handshake_health_probe_failure_degrades() -> None:
    runner = FakeHandshakeRunner(
        version_payload=_version_payload("2.1.0"),
        health_error=CLIError(-1, "timed out", code="CLI_TIMEOUT"),
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]
    assert result["status"] == "degraded"
    assert result["compatible"] is True
    assert result["error"]["code"] == "CLI_HEALTH_UNAVAILABLE"


@pytest.mark.asyncio
async def test_handshake_health_schema_mismatch_degrades() -> None:
    runner = FakeHandshakeRunner(
        version_payload=_version_payload("2.1.0"),
        health_payload={"schema_version": "m16.health.v9", "data": {"status": "healthy"}},
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]
    assert result["status"] == "degraded"
    assert result["health"] is None
    assert result["error"]["code"] == "CLI_HEALTH_INVALID"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("echoed", "expected_detail"),
    [
        (
            "m16.health.v9",
            f"CLI payload schema_version mismatch: expected {SCHEMA_HEALTH!r}, got 'm16.health.v9'",
        ),
        (
            r"C:\Users\John Doe\Life-Index\.index",
            f"CLI payload schema_version mismatch: expected {SCHEMA_HEALTH!r}, got '<redacted-path>'",
        ),
        (
            "loaded from /workspace/life-index/health.json",
            f"CLI payload schema_version mismatch: expected {SCHEMA_HEALTH!r}, "
            "got 'loaded from <redacted-path>'",
        ),
    ],
)
async def test_handshake_health_schema_mismatch_scrubs_detail(echoed: str, expected_detail: str) -> None:
    """The schema-mismatch detail echoes a CLI-controlled string: host paths in it are redacted."""
    runner = FakeHandshakeRunner(
        version_payload=_version_payload("2.1.0"),
        health_payload={"schema_version": echoed, "data": {"status": "healthy"}},
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]
    assert result["status"] == "degraded"
    assert result["health"] is None
    assert result["error"]["code"] == "CLI_HEALTH_INVALID"
    assert result["error"]["detail"] == expected_detail


@pytest.mark.asyncio
async def test_handshake_unhealthy_and_degraded_statuses() -> None:
    for raw_status, expected in (
        ("unhealthy", "unhealthy"),
        ("degraded", "degraded"),
        ("mystery", "degraded"),
    ):
        runner = FakeHandshakeRunner(
            version_payload=_version_payload("2.1.0"),
            health_payload=_health_payload(data={"status": raw_status, "checks": []}),
        )
        result = await run_handshake(runner)  # type: ignore[arg-type]
        assert result["health_status"] == expected, raw_status
        assert result["status"] == expected, raw_status


@pytest.mark.asyncio
async def test_handshake_scrubs_host_paths_from_health_payload() -> None:
    """Handshake health must never leak host-absolute archive paths."""
    health_payload = {
        "schema_version": SCHEMA_HEALTH,
        "success": True,
        "data": {
            "status": "healthy",
            "journal_count": 23,
            "data_directory": {
                "path": r"D:\Users\owner\Life-Index",
                "exists": True,
            },
            "search_index": {
                "path": "/Users/owner/Life-Index/.index",
                "status": "ok",
            },
            "events": [{"type": "entity_profiles_stale", "severity": "info"}],
            "checks": [
                {"name": "data_directory", "status": "ok", "journal_count": 23},
                {
                    "name": "search_index",
                    "status": "ok",
                    "path": "/Users/owner/Life-Index/.index",
                    "suggested_command": "life-index index --check --json",
                },
                {
                    "name": "archive_link",
                    "status": "warn",
                    "detail": r"resolved D:\Users\owner\Life-Index\Journals\2026\12\a.md",
                },
            ],
        },
    }
    runner = FakeHandshakeRunner(
        version_payload=_version_payload("2.1.0"),
        health_payload=health_payload,
    )
    result = await run_handshake(runner)  # type: ignore[arg-type]
    serialized = json.dumps(result, ensure_ascii=False)

    assert result["status"] == "ok"
    assert result["health_status"] == "healthy"
    assert result["health"]["data"]["status"] == "healthy"
    assert result["health"]["data"]["journal_count"] == 23
    assert result["health"]["data"]["data_directory"] == {"exists": True}
    assert result["health"]["data"]["search_index"] == {"status": "ok"}
    assert result["health"]["data"]["events"] == [
        {"type": "entity_profiles_stale", "severity": "info"}
    ]
    assert result["checks"][0] == {
        "name": "data_directory",
        "status": "ok",
        "journal_count": 23,
    }
    assert result["checks"][1] == {
        "name": "search_index",
        "status": "ok",
        "suggested_command": "life-index index --check --json",
    }
    assert result["checks"][2]["detail"] == "resolved Journals/2026/12/a.md"
    assert result["capabilities"] == {"journal_delete": False}
    assert '"path"' not in serialized
    for fragment in ("D:\\\\Users", "/Users", "owner", "Life-Index", ".index"):
        assert fragment not in serialized


@pytest.mark.asyncio
async def test_handshake_warms_the_shared_compatibility_gate(monkeypatch) -> None:
    """A successful handshake version probe primes CLIRunner's gate: the next
    data command spawns its target directly, with no second version probe."""
    fake = FakeSubprocess(
        results=[
            (0, json.dumps(_version_payload("2.1.0")).encode()),
            (0, json.dumps(_health_payload()).encode()),
            (0, b"usage: life-index journal [-h] {get,batch-get,list}"),
            (0, json.dumps({"success": True}).encode()),
        ]
    )
    monkeypatch.setattr(cli_runner_module.subprocess, "run", fake)
    clear_compatibility_cache()
    runner = CLIRunner(command="life-index-warm-probe")

    result = await run_handshake(runner)
    assert result["status"] == "ok"

    payload = await runner.run_json(["index", "--check", "--json"])
    assert payload == {"success": True}
    # Exactly one version probe (the handshake's own) for the whole flow.
    probes = [
        call["cmd"][1:]
        for call in fake.calls
        if call["cmd"][1:3] == ["version", "--json"]
    ]
    assert probes == [["version", "--json"]]
    assert fake.calls[-1]["cmd"][1:] == ["index", "--check", "--json"]


# ---------------------------------------------------------------------------
# security
# ---------------------------------------------------------------------------


def test_remote_listener_mode_follows_auth_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", raising=False)
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE", raising=False)
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT", raising=False)
    assert is_remote_listener_mode() is False
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN", "t")
    assert is_remote_listener_mode() is True


def test_remote_ai_disabled_flag(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("LIFE_INDEX_REMOTE_AI_DISABLED", raising=False)
    assert is_remote_ai_disabled() is False
    monkeypatch.setenv("LIFE_INDEX_REMOTE_AI_DISABLED", "1")
    assert is_remote_ai_disabled() is True
    monkeypatch.setenv("LIFE_INDEX_REMOTE_AI_DISABLED", "0")
    assert is_remote_ai_disabled() is False


@pytest.mark.parametrize(
    "host_header",
    ["127.0.0.1:8000", "localhost", "LOCALHOST:3000", "[::1]:8000", "testserver"],
)
def test_loopback_host_accepts_desktop_hosts(host_header: str) -> None:
    assert is_loopback_host(host_header) is True


@pytest.mark.parametrize("host_header", ["evil.example.com", "127.0.0.2", "localhost.evil.com", ""])
def test_loopback_host_rejects_non_desktop_hosts(host_header: str) -> None:
    assert is_loopback_host(host_header) is False


def test_loopback_origin() -> None:
    allowed = ["http://127.0.0.1:5173", "http://localhost:3000"]
    assert is_loopback_origin("http://127.0.0.1:5173", allowed)
    assert is_loopback_origin("http://127.0.0.1:5173/", allowed)  # trailing slash
    assert is_loopback_origin("HTTP://LOCALHOST:3000", allowed)
    assert is_loopback_origin("http://localhost:8080", allowed)
    assert is_loopback_origin("http://127.0.0.1", allowed)
    assert is_loopback_origin("http://[::1]", allowed)
    assert not is_loopback_origin("https://evil.example.com", allowed)
    assert not is_loopback_origin("http://127.0.0.1.evil.com:5173", allowed)


def test_security_exposes_no_url_prefix_tables() -> None:
    """Security posture is declarative route metadata, not prefix tables."""
    import backend.core.security as security

    assert not hasattr(security, "_LOCAL_ONLY_CONTROL_PREFIXES")
    assert not hasattr(security, "_AI_ROUTE_PREFIXES")
    assert not hasattr(security, "is_local_only_control_path")
    assert not hasattr(security, "is_ai_route_path")


def test_route_posture_decorator_declares_explicit_posture() -> None:
    from fastapi import APIRouter
    from fastapi.routing import APIRoute

    router = APIRouter()

    @router.get("/explicit")
    @route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
    async def explicit() -> dict:
        return {}

    @router.get("/plain")
    async def plain() -> dict:
        return {}

    routes = {
        route.path: route for route in router.routes if isinstance(route, APIRoute)
    }
    assert get_route_posture(routes["/explicit"]) is RoutePosture.LOCAL_ONLY_CONTROL
    assert get_route_posture(routes["/plain"]) is None


def test_apply_router_posture_respects_overrides_and_survives_include_router() -> None:
    from fastapi import APIRouter, FastAPI
    from fastapi.routing import APIRoute

    router = APIRouter(prefix="/v1/demo")

    @router.get("/default")
    async def default_route() -> dict:
        return {}

    @router.get("/override")
    @route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
    async def override_route() -> dict:
        return {}

    apply_router_posture(router, RoutePosture.REMOTE_DATA)

    local = {
        route.path: get_route_posture(route)
        for route in router.routes
        if isinstance(route, APIRoute)
    }
    assert local["/v1/demo/default"] is RoutePosture.REMOTE_DATA
    assert local["/v1/demo/override"] is RoutePosture.LOCAL_ONLY_CONTROL

    app = FastAPI()
    app.include_router(router, prefix="/api")
    mounted = {
        route.path: get_route_posture(route)
        for route in app.routes
        if isinstance(route, APIRoute)
    }
    assert mounted["/api/v1/demo/default"] is RoutePosture.REMOTE_DATA
    assert mounted["/api/v1/demo/override"] is RoutePosture.LOCAL_ONLY_CONTROL


def _posture_probe_app():
    from fastapi import APIRouter, FastAPI

    router = APIRouter()

    @router.get("/data")
    @route_posture(RoutePosture.REMOTE_DATA)
    async def data() -> dict:
        return {}

    @router.get("/control")
    @route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
    async def control() -> dict:
        return {}

    @router.post("/control-write")
    @route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
    async def control_write() -> dict:
        return {}

    @router.get("/ai")
    @route_posture(RoutePosture.AI_REMOTE)
    async def ai_get() -> dict:
        return {}

    @router.post("/ai")
    @route_posture(RoutePosture.AI_REMOTE)
    async def ai_post() -> dict:
        return {}

    @router.get("/mixed")
    @route_posture(RoutePosture.REMOTE_DATA)
    async def mixed_get() -> dict:
        return {}

    @router.post("/mixed")
    @route_posture(RoutePosture.AI_REMOTE)
    async def mixed_post() -> dict:
        return {}

    @router.get("/mixed-local-ai")
    @route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
    async def mixed_local_get() -> dict:
        return {}

    @router.post("/mixed-local-ai")
    @route_posture(RoutePosture.AI_REMOTE)
    async def mixed_local_post() -> dict:
        return {}

    @router.get("/unclassified")
    async def unclassified() -> dict:
        return {}

    app = FastAPI()
    app.include_router(router, prefix="/api")
    return app


def _http_scope(method: str, path: str) -> dict[str, Any]:
    return {"type": "http", "method": method, "path": path, "root_path": ""}


def test_resolve_route_posture_full_and_no_match() -> None:
    app = _posture_probe_app()

    assert resolve_route_posture(
        app.routes, _http_scope("GET", "/api/data")
    ) == (True, RoutePosture.REMOTE_DATA)
    assert resolve_route_posture(
        app.routes, _http_scope("GET", "/api/control")
    ) == (True, RoutePosture.LOCAL_ONLY_CONTROL)
    assert resolve_route_posture(
        app.routes, _http_scope("GET", "/api/ai")
    ) == (True, RoutePosture.AI_REMOTE)
    assert resolve_route_posture(
        app.routes, _http_scope("GET", "/api/unclassified")
    ) == (True, None)
    assert resolve_route_posture(
        app.routes, _http_scope("GET", "/api/nope")
    ) == (False, None)


@pytest.mark.parametrize(
    ("method", "path", "expected_posture"),
    [
        # Wrong method on REMOTE_DATA stays remote data (still auth-gated).
        ("DELETE", "/api/data", RoutePosture.REMOTE_DATA),
        # Wrong method on a local-only route fails closed to local-only.
        ("DELETE", "/api/control", RoutePosture.LOCAL_ONLY_CONTROL),
        ("GET", "/api/control-write", RoutePosture.LOCAL_ONLY_CONTROL),
        # Wrong method on an AI route resolves AI_REMOTE.
        ("PUT", "/api/ai", RoutePosture.AI_REMOTE),
        # Mixing AI with remote data on the same path stays AI.
        ("PUT", "/api/mixed", RoutePosture.AI_REMOTE),
        # Mixing local-only with anything is local-only (strictest wins).
        ("PUT", "/api/mixed-local-ai", RoutePosture.LOCAL_ONLY_CONTROL),
        # Unclassified partial matches fail closed as local-only.
        ("DELETE", "/api/unclassified", RoutePosture.LOCAL_ONLY_CONTROL),
    ],
)
def test_resolve_route_posture_partial_matches_fail_closed(
    method: str, path: str, expected_posture: RoutePosture
) -> None:
    app = _posture_probe_app()

    assert resolve_route_posture(app.routes, _http_scope(method, path)) == (
        True,
        expected_posture,
    )


@pytest.mark.parametrize(
    ("text", "expected_locator"),
    [
        ("C:\\Users\\a\\secret.txt", "C:\\Users\\a\\secret.txt"),
        ("存在 D:/Photos/2026/海.jpg 里", "D:/Photos/2026/海.jpg"),
        ("\\\\nas\\share\\a.jpg", "\\\\nas\\share\\a.jpg"),
        ("/etc/passwd", "/etc/passwd"),
        ("/home/user/doc.pdf", "/home/user/doc.pdf"),
        ("/Users/me/notes.md", "/Users/me/notes.md"),
        ("config 在 /tmp/li-cache.json", "/tmp/li-cache.json"),
        ("/var/log/app.log", "/var/log/app.log"),
        ("挂载在 /mnt/backup 下", "/mnt/backup"),
    ],
)
def test_contains_local_host_path_detects_locators(
    text: str, expected_locator: str
) -> None:
    assert contains_local_host_path(text) == [expected_locator]


@pytest.mark.parametrize(
    "text",
    [
        "https://example.com/a/b.png",
        "http://example.com",
        "看看 https://example.com/docs/guide.html 页面",
        "2026/09/06",
        "日期 2026/09/06 与 2026-09-06",
        "路径 ratio a/b 1/2",
        "https://example.com/etc/passwd",  # URL path, not a local file
        "http://localhost:3000/home/foo",  # URL path, not a local file
        "plain text with no locators",
        "",
    ],
)
def test_contains_local_host_path_ignores_urls_and_dates(text: str) -> None:
    assert contains_local_host_path(text) == [], text


def test_contains_local_host_path_trims_trailing_punctuation() -> None:
    assert contains_local_host_path("文件在 C:\\Users\\a\\secret.txt.") == [
        "C:\\Users\\a\\secret.txt"
    ]


def test_contains_local_host_path_deduplicates() -> None:
    found = contains_local_host_path("/etc/passwd and again /etc/passwd")
    assert found.count("/etc/passwd") == 1


# ---------------------------------------------------------------------------
# tunnel_launcher
# ---------------------------------------------------------------------------


def test_validate_custom_https_origin_accepts_and_strips_slash() -> None:
    assert validate_custom_https_origin("https://my.host.ts.net/") == "https://my.host.ts.net"
    assert validate_custom_https_origin("https://my.host.ts.net") == "https://my.host.ts.net"
    assert (
        validate_custom_https_origin("https://box.tail1234.ts.net:8443")
        == "https://box.tail1234.ts.net:8443"
    )


@pytest.mark.parametrize(
    "url",
    [
        "http://my.host.ts.net/",  # plaintext rejected
        "https://",  # empty host
        "https://my.host/path",  # not a bare origin
        "https://my.host.ts.net/?q=1",
        "ftp://my.host.ts.net",
        "my.host.ts.net",  # schemeless
        "",
        "https://user:pass@my.host.ts.net",  # credentials
    ],
)
def test_validate_custom_https_origin_rejects(url: str) -> None:
    with pytest.raises(ValueError):
        validate_custom_https_origin(url)


def _tailscale_status(dns_name: str | None, magic: dict[str, Any]) -> bytes:
    self_block: dict[str, Any] = {}
    if dns_name is not None:
        self_block["DNSName"] = dns_name
    return json.dumps({"Self": self_block, **magic}).encode("utf-8")


def _install_tailscale_fake(
    monkeypatch: pytest.MonkeyPatch,
    *,
    which_result: str | None = "/usr/bin/tailscale",
    stdout: bytes = b"",
    returncode: int = 0,
    raise_timeout: bool = False,
) -> list[list[str]]:
    calls: list[list[str]] = []

    def fake_run(cmd, capture_output=False, timeout=None, **_kwargs):  # noqa: ANN001
        calls.append(list(cmd))
        if raise_timeout:
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=timeout)
        return subprocess.CompletedProcess(
            args=cmd, returncode=returncode, stdout=stdout, stderr=b""
        )

    monkeypatch.setattr("backend.core.tunnel_launcher.subprocess.run", fake_run)
    monkeypatch.setattr("backend.core.tunnel_launcher.shutil.which", lambda name: which_result)
    return calls


def test_detect_tailscale_parses_dns_name(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = _install_tailscale_fake(
        monkeypatch,
        stdout=_tailscale_status(
            "box.tail1234.ts.net.", {"MagicDNSSuffix": "tail1234.ts.net"}
        ),
    )
    assert detect_tailscale_serve_https_url() == "https://box.tail1234.ts.net"
    assert calls == [["/usr/bin/tailscale", "status", "--json"]]


def test_detect_tailscale_uses_current_tailnet_suffix(monkeypatch: pytest.MonkeyPatch) -> None:
    _install_tailscale_fake(
        monkeypatch,
        stdout=_tailscale_status(
            "box.tail1234.ts.net.",
            {"CurrentTailnet": {"MagicDNSSuffix": "tail1234.ts.net"}},
        ),
    )
    assert detect_tailscale_serve_https_url() == "https://box.tail1234.ts.net"


@pytest.mark.parametrize(
    "stdout",
    [
        _tailscale_status(None, {"MagicDNSSuffix": "tail1234.ts.net"}),  # no DNSName
        _tailscale_status("box.", {}),  # no MagicDNS anywhere
        _tailscale_status("", {"MagicDNSSuffix": "x.ts.net"}),  # blank DNSName
        b"not json",  # unparsable
    ],
)
def test_detect_tailscale_returns_none_on_incomplete_payload(
    monkeypatch: pytest.MonkeyPatch, stdout: bytes
) -> None:
    _install_tailscale_fake(monkeypatch, stdout=stdout)
    assert detect_tailscale_serve_https_url() is None


def test_detect_tailscale_requires_binary(monkeypatch: pytest.MonkeyPatch) -> None:
    _install_tailscale_fake(monkeypatch, which_result=None)
    assert detect_tailscale_serve_https_url() is None


def test_detect_tailscale_never_raises(monkeypatch: pytest.MonkeyPatch) -> None:
    _install_tailscale_fake(monkeypatch, returncode=1)
    assert detect_tailscale_serve_https_url() is None
    _install_tailscale_fake(monkeypatch, raise_timeout=True)
    assert detect_tailscale_serve_https_url() is None


def test_detect_tailscale_serve_configured_true_when_web_listener_present(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _install_tailscale_fake(
        monkeypatch,
        stdout=json.dumps(
            {
                "Web": {
                    "box.tail1234.ts.net:443": {
                        "Handlers": {"/": {"Proxy": "http://127.0.0.1:5173"}}
                    }
                }
            }
        ).encode("utf-8"),
    )
    assert detect_tailscale_serve_configured() is True
    assert calls == [["/usr/bin/tailscale", "serve", "status", "--json"]]


@pytest.mark.parametrize(
    "stdout",
    [
        b"No serve config",
        b"{}",
        b'{"Web": {}}',
        b'{"Web": {"box.tail1234.ts.net:443": {"Handlers": {}}}}',
        b'{"Web": {"box.tail1234.ts.net:8443": {"Handlers": {"/": {"Proxy": "http://127.0.0.1:5173"}}}}}',
        b'{"Web": {"box.tail1234.ts.net:443": {"Handlers": {"/docs": {"Proxy": "http://127.0.0.1:5173"}}}}}',
        b'{"TCP": {"443": {"HTTPS": true}}}',
        b"not json",
        b'["Web"]',
    ],
)
def test_detect_tailscale_serve_configured_false_without_listeners(
    monkeypatch: pytest.MonkeyPatch, stdout: bytes
) -> None:
    _install_tailscale_fake(monkeypatch, stdout=stdout)
    assert detect_tailscale_serve_configured() is False


def test_detect_tailscale_serve_configured_requires_binary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = _install_tailscale_fake(monkeypatch, which_result=None)
    assert detect_tailscale_serve_configured() is False
    assert calls == []


def test_detect_tailscale_serve_configured_never_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _install_tailscale_fake(monkeypatch, returncode=1)
    assert detect_tailscale_serve_configured() is False
    _install_tailscale_fake(monkeypatch, raise_timeout=True)
    assert detect_tailscale_serve_configured() is False


def test_generate_pairing_qr_data_url() -> None:
    data_url = generate_pairing_qr_data_url("https://my.host.ts.net")
    assert data_url.startswith("data:image/png;base64,")
    import base64

    raw = base64.b64decode(data_url.split(",", 1)[1])
    assert raw.startswith(b"\x89PNG\r\n\x1a\n"), "QR payload must be a PNG image"


def test_contains_local_host_path_covers_generic_posix_and_forward_unc() -> None:
    assert contains_local_host_path("see /srv/data/secret.txt") == ["/srv/data/secret.txt"]
    assert contains_local_host_path("photo at /Volumes/MacHD/a.jpg") == ["/Volumes/MacHD/a.jpg"]
    assert contains_local_host_path("share //nas/share/secret.png here") == ["//nas/share/secret.png"]
    # URLs, dates, and ordinary prose slashes must never false-positive.
    assert contains_local_host_path("https://example.com/srv/x and 2026/12/21 去/不去") == []


def test_redact_args_for_log_redacts_pii_flags_by_default() -> None:
    redacted = redact_args_for_log(
        [
            "life-index",
            "edit",
            "--journal",
            "Journals/2026/a.md",
            "--set-location",
            "Hangzhou",
            "--set-people",
            "Alice",
            "--limit",
            "20",
            "--json",
        ]
    )
    assert "Hangzhou" not in redacted
    assert "Alice" not in redacted
    assert "Journals/2026/a.md" not in redacted
    assert "--limit 20" in redacted
    assert "--json" in redacted


def test_journal_delete_restore_and_help_builders() -> None:
    from backend.core import (
        help_supports_subcommand,
        journal_delete_args,
        journal_help_args,
        journal_list_deleted_args,
        journal_restore_args,
    )

    assert journal_delete_args("Journals/2026/12/a.md", dry_run=True) == [
        "journal",
        "delete",
        "--path",
        "Journals/2026/12/a.md",
        "--dry-run",
        "--json",
    ]
    assert journal_delete_args(
        "Journals/2026/12/a.md",
        apply=True,
        expected_sha256="deadbeef",
    ) == [
        "journal",
        "delete",
        "--path",
        "Journals/2026/12/a.md",
        "--apply",
        "--expected-sha256",
        "deadbeef",
        "--json",
    ]
    with pytest.raises(ValueError):
        journal_delete_args("Journals/2026/12/a.md", apply=True)
    with pytest.raises(ValueError):
        journal_delete_args("Journals/2026/12/a.md", dry_run=True, apply=True)

    assert journal_restore_args("Journals/2026/12/a.md", apply=True) == [
        "journal",
        "restore",
        "--path",
        "Journals/2026/12/a.md",
        "--apply",
        "--json",
    ]
    assert journal_list_deleted_args(limit=10, offset=5) == [
        "journal",
        "list",
        "--deleted",
        "--limit",
        "10",
        "--offset",
        "5",
        "--json",
    ]
    assert journal_help_args() == ["journal", "--help"]
    assert help_supports_subcommand(
        "usage: life-index journal [-h] {get,batch-get,list,delete,restore} ...",
        "delete",
    ) is True
    assert help_supports_subcommand(
        "usage: life-index journal [-h] {get,batch-get,list} ...",
        "delete",
    ) is False
    # Option prose mentioning "delete" outside an argparse {choice} group must not false-positive.
    assert help_supports_subcommand(
        "usage: life-index journal [-h] {get,batch-get,list}\n"
        "options:\n"
        "  --cleanup   delete  stale cache files\n"
        "  delete  legacy prose line\n",
        "delete",
    ) is False


def test_normalize_journal_rel_path_and_scrub_host_paths() -> None:
    from backend.core import (
        canonical_archive_key,
        normalize_journal_rel_path,
        scrub_host_paths,
    )

    assert normalize_journal_rel_path("2026/12/a") == "Journals/2026/12/a.md"
    assert normalize_journal_rel_path("journals\\2026\\12\\a.MD") == "Journals/2026/12/a.md"
    for bad in (
        "",
        "   ",
        "C:foo/bar",
        "C:\\Users\\alice\\a.md",
        "/etc/passwd",
        "2026/../secret",
        "Journals/",
        "2026/12/a*.md",
        "2026/12/a.md:stream",
        "2026/12/a\n.md",
    ):
        with pytest.raises(ValueError):
            normalize_journal_rel_path(bad)

    assert canonical_archive_key("2026/04/LIFE-INDEX_2026-04-02_001.MD") == (
        canonical_archive_key("Journals/2026/04/life-index_2026-04-02_001.md")
    )

    raw_payload = {
        "rel_path": "Journals/2026/12/a.md",
        "path": r"D:\My Data\Life-Index\.trash\maintenance\deleted-entries\Journals\2026\12\a.md",
        "nested": {
            "path": "/Users/alice/secret.md",
            "trash_file": r"D:\My Data\Life-Index\.trash\manifest.json",
            "note": "failed at /Users/alice/private/temp.txt and https://example.com/Journals/z",
        },
    }
    scrubbed = scrub_host_paths(raw_payload, drop_path_keys=True)
    assert "path" not in scrubbed
    assert "path" not in scrubbed["nested"]
    assert scrubbed["nested"]["trash_file"] == "<redacted-path>"
    assert "/Users/alice" not in scrubbed["nested"]["note"]
    assert "https://example.com/Journals/z" in scrubbed["nested"]["note"]


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        # A POSIX root with any name, alone.
        ("/workspace/life-index", "<redacted-path>"),
        ("/app/data/life-index", "<redacted-path>"),
        ("/archive/Example/.index/index.db", "<redacted-path>"),
        ("//nas/archive/Example", "<redacted-path>"),
        ("\\\\nas\\archive\\Example", "<redacted-path>"),
        # The same inside a message, in either case.
        ("Failed at /users/alice/Life-Index/.index", "Failed at <redacted-path>"),
        ("Failed at /WORKSPACE/life-index", "Failed at <redacted-path>"),
        # A segment with a space, alone and inside a message (Windows and POSIX).
        ("C:\\Users\\John Doe\\Life-Index\\.index", "<redacted-path>"),
        ("Search index missing at C:\\Users\\John Doe\\Life-Index\\.index",
         "Search index missing at <redacted-path>"),
        ("Search index missing at C:/Users/John Doe/Life-Index/.index",
         "Search index missing at <redacted-path>"),
        ("D:\\Sample Workspace\\Sandboxes\\life-index-engine\\data-live", "<redacted-path>"),
        ("data at D:\\Sample Workspace\\Sandboxes\\life-index-engine\\data-live failed",
         "data at <redacted-path> failed"),
        ("Search index missing at C:\\Users\\A B\\Life-Index\\.index",
         "Search index missing at <redacted-path>"),
        ("Search index missing at D:\\My A Drive\\Life-Index\\.index",
         "Search index missing at <redacted-path>"),
        (r"share \\nas\My Share\Life-Index\.index gone", "share <redacted-path> gone"),
        ("at /mnt/My Drive/Life-Index/.index", "at <redacted-path>"),
        # Words after a spaced path are not part of it.
        ("at C:\\Users\\John Doe\\Life-Index then it failed", "at <redacted-path> then it failed"),
        # Not host paths: a URL keeps both its ``//`` and its path, a relative
        # archive path and a slash inside words stay as they are, even right
        # after a path.
        ("https://example.com/a/b", "https://example.com/a/b"),
        ("GET https://example.com:443/a/b", "GET https://example.com:443/a/b"),
        ("read/write", "read/write"),
        ("Failed at /users/alice/Life-Index/.index (read/write)",
         "Failed at <redacted-path> (read/write)"),
        ("Journals/2026/12/a.md", "Journals/2026/12/a.md"),
        ("2026/12/a.md", "2026/12/a.md"),
        ("life-index index --check --json", "life-index index --check --json"),
        ("CLI payload schema_version mismatch: expected 'm16.health.v0', got 'm16.health.v9'",
         "CLI payload schema_version mismatch: expected 'm16.health.v0', got 'm16.health.v9'"),
        # A Windows path as a Python ``repr`` prints it (backslashes doubled),
        # which is how an exception message echoes a CLI-supplied value.
        ("got 'C:\\\\Users\\\\John Doe\\\\Life-Index\\\\.index'", "got '<redacted-path>'"),
        ("at D:\\\\Sample Workspace\\\\Sandboxes\\\\life-index-engine\\\\data-live failed",
         "at <redacted-path> failed"),
        # User prose / titles starting with Q:/A: or /route must NEVER be wiped as host paths.
        ("Q: 今天复盘了什么？\n\n一整篇很长的日记正文", "Q: 今天复盘了什么？\n\n一整篇很长的日记正文"),
        ("A: 方案一更好", "A: 方案一更好"),
        ("/home 页面的体验复盘", "/home 页面的体验复盘"),
        ("/home 页面的体验复盘\n\n今天测试了写入流程", "/home 页面的体验复盘\n\n今天测试了写入流程"),
    ],
)
def test_scrub_host_paths_any_root_any_case_and_spaced_segments(raw: str, expected: str) -> None:
    """No root name is special: every host-absolute path is redacted, URLs and prose are not."""
    from backend.core import scrub_host_paths

    assert scrub_host_paths(raw) == expected


def test_reader_scrub_preserves_user_prose_while_dropping_host_paths() -> None:
    """Entry redaction drops ``path`` and rewrites locator fields, never user prose."""
    from backend.core import redact_entry_payload

    raw = {
        "path": r"D:\Sample Workspace\Life-Index\Journals\2026\12\digest.md",
        "rel_path": r"D:\Sample Workspace\Life-Index\Journals\2026\12\a.md",
        "title": "Q: /home 页面的体验复盘",
        "content": "/home 页面的体验复盘\n\n今天优化了 /api/v1/health 和 /maintenance/health 接口。",
        "tags": ["/api/v1/health", "read/write"],
        "location": "/srv/www",
        "trip_note": "walked near /opt/tools and C:\\Notes",
        "diagnostic_note": r"loaded from C:\Users\A B\Life-Index\.index",
        "attachments": [
            r"C:\Users\A B\Pictures\x.jpg",
            {
                "path": r"D:\Sample Workspace\Life-Index\attachments\2026\12\photo.jpg",
                "raw_path": r"D:\Sample Workspace\Life-Index\attachments\2026\12\photo.jpg",
                "source_path": "/Users/alice/Pictures/y.jpg",
                "description": "/etc/hosts 截图",
            },
            {
                "path": r"C:\Users\alice\Desktop\outside.jpg",
                "description": "外部图片说明",
            },
        ],
        "digest": {
            "body": "/var/log/app.log 里的报错",
            "inputs": [{"id": "1", "path": "/Users/alice/secret.md"}],
            "descriptive": {"title": "/opt/tools 整理", "people": ["/home"]},
            "scan": {
                "sources": {"unreadable_paths": ["/Users/alice/locked.md"]},
                "skipped": [
                    {"path": "Journals/2026/04/a.md"},
                    {"path": r"D:\Sample Workspace\Life-Index\Journals\2026\04\b.md"},
                ],
            },
        },
    }

    assert redact_entry_payload(raw) == {
        "rel_path": "Journals/2026/12/a.md",
        "title": raw["title"],
        "content": raw["content"],
        "tags": raw["tags"],
        "location": raw["location"],
        "trip_note": raw["trip_note"],
        "diagnostic_note": "loaded from <redacted-path>",
        "attachments": [
            "<redacted-path>",
            {
                "path": "attachments/2026/12/photo.jpg",
                "raw_path": "attachments/2026/12/photo.jpg",
                "source_path": "<redacted-path>",
                "description": "/etc/hosts 截图",
            },
            {
                "description": "外部图片说明",
            },
        ],
        "digest": {
            "body": raw["digest"]["body"],
            "inputs": [{"id": "1"}],
            "descriptive": raw["digest"]["descriptive"],
            "scan": {
                "sources": {"unreadable_paths": ["<redacted-path>"]},
                "skipped": [
                    {"path": "Journals/2026/04/a.md"},
                    {"path": "Journals/2026/04/b.md"},
                ],
            },
        },
    }
    assert raw["rel_path"].startswith("D:"), "the CLI payload itself is not mutated"


def test_redact_entry_payload_handles_file_uris_drive_relative_and_digest_paths() -> None:
    """file: URIs and Windows drive-relative paths never leak; digest/metadata stay intact."""
    from backend.core.host_paths import redact_entry_payload

    raw = {
        "rel_path": "Journals/2026/04/a.md",
        "metadata": {
            "message": "/etc/hosts 是用户自定义 frontmatter 字段",
            "origin": "Q: why did it rain?",
            "attachments": [
                {"path": "file:///D:/SecretHost/Life-Index/attachments/2026/04/ok.jpg"},
                {"path": "file:///D:/SecretHost/private/leak.jpg"},
                {"path": "file://evil-host/share/attachments/2026/04/unc.jpg"},
                {"path": r"C:SecretHost\rel.jpg"},
            ],
        },
        "attachments": [
            {
                "path": "file:///D:/SecretHost/private/leak.jpg",
                "raw_path": "file:///D:/SecretHost/private/leak.jpg",
                "source_url": "file:///D:/SecretHost/private/leak.jpg",
            },
            {
                "path": "file:///D:/SecretHost/Life-Index/attachments/2026/04/ok%201.jpg",
                "raw_path": r"C:SecretHost\rel.jpg",
                "source_url": "https://example.com/photo.jpg",
            },
        ],
        "stale_reasons": [
            {"reason": "reply_added", "path": "Journals/2026/04/reply.md"},
            {"reason": "host_ref", "path": "file:///D:/SecretHost/private/leak.md"},
        ],
        "replies": [
            {
                "id": "r1",
                "path": "Journals/2026/04/reply.md",
                "content": "回复正文提到 /etc/hosts",
            },
            {
                "id": "r2",
                "path": r"D:\SecretHost\private\outside.md",
                "content": "外链回复",
            },
        ],
    }

    redacted = redact_entry_payload(raw)
    assert redacted["metadata"]["message"] == "/etc/hosts 是用户自定义 frontmatter 字段"
    assert redacted["metadata"]["origin"] == "Q: why did it rain?"
    assert redacted["metadata"]["attachments"] == [
        {"path": "attachments/2026/04/ok.jpg"},
        {},
        {},
        {},
    ]
    assert redacted["attachments"] == [
        {"raw_path": "<redacted-path>", "source_url": "<redacted-path>"},
        {
            "path": "attachments/2026/04/ok 1.jpg",
            "raw_path": "<redacted-path>",
            "source_url": "https://example.com/photo.jpg",
        },
    ]
    assert redacted["stale_reasons"] == [
        {"reason": "reply_added", "path": "Journals/2026/04/reply.md"},
        {"reason": "host_ref", "path": "<redacted-path>"},
    ]
    assert redacted["replies"] == [
        {
            "id": "r1",
            "path": "Journals/2026/04/reply.md",
            "content": "回复正文提到 /etc/hosts",
        },
        {"id": "r2", "content": "外链回复"},
    ]
    assert "SecretHost" not in json.dumps(redacted)
    assert "evil-host" not in json.dumps(redacted)


@pytest.mark.parametrize(
    "root",
    ["etc", "home", "Users", "tmp", "var", "mnt", "opt", "root", "srv", "data", "Volumes", "private"],
)
def test_contains_local_host_path_detects_bare_system_roots(root: str) -> None:
    assert contains_local_host_path(f"看看 /{root} 下面") == [f"/{root}"]


def test_temp_io_private_temp_file_is_byte_exact_and_never_overwrites(tmp_path) -> None:
    raw = b"\x00\r\n\x1a\xff" * 1000
    path = write_private_temp_file(str(tmp_path), "a.bin", raw)
    assert path == os.path.join(str(tmp_path), "a.bin")
    assert (tmp_path / "a.bin").read_bytes() == raw
    with pytest.raises(FileExistsError):
        write_private_temp_file(str(tmp_path), "a.bin", b"other")
    assert (tmp_path / "a.bin").read_bytes() == raw


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ('{"success": true}', {"success": True}),
        ("[1, 2]", None),
        ("not json", None),
        ("", None),
    ],
)
def test_temp_io_read_json_sidecar(tmp_path, raw: str, expected: object) -> None:
    sidecar = tmp_path / "meta.json"
    sidecar.write_text(raw, encoding="utf-8")
    assert read_json_sidecar(str(sidecar), max_bytes=1024) == expected


def test_temp_io_read_json_sidecar_rejects_missing_and_truncated(tmp_path, monkeypatch) -> None:
    assert read_json_sidecar(str(tmp_path / "missing.json"), max_bytes=1024) is None
    sidecar = tmp_path / "meta.json"
    sidecar.write_text('{"success": true}', encoding="utf-8")
    assert read_json_sidecar(str(sidecar), max_bytes=5) is None
    # Valid JSON prefix followed by bytes past max_bytes must fail closed.
    oversized = tmp_path / "oversized.json"
    oversized.write_text('{"ok":1}TRAILING', encoding="utf-8")
    assert read_json_sidecar(str(oversized), max_bytes=8) is None
    # Simulated short reads assemble cleanly across chunks.
    real_read = os.read
    monkeypatch.setattr(os, "read", lambda fd, n: real_read(fd, min(n, 3)))
    assert read_json_sidecar(str(sidecar), max_bytes=1024) == {"success": True}


def test_temp_io_read_executable_shim_bytes_is_capped(tmp_path) -> None:
    shim = tmp_path / "life-index.cmd"
    shim.write_bytes(b"@echo off\r\n\x1a" + b"x" * 5000)
    data = read_executable_shim_bytes(str(shim))
    assert data is not None
    assert len(data) == 4096
    assert data.startswith(b"@echo off\r\n\x1a")
    assert read_executable_shim_bytes(str(shim), max_bytes=3) == b"@ec"
    assert read_executable_shim_bytes(str(tmp_path / "missing.cmd")) is None


@pytest.mark.asyncio
async def test_handshake_probes_journal_delete_capability_via_help(
    caplog: pytest.LogCaptureFixture,
) -> None:
    class CapRunner(FakeHandshakeRunner):
        def __init__(self, help_text: str | Exception) -> None:
            super().__init__(
                version_payload=_version_payload("2.1.0"),
                health_payload=_health_payload(),
            )
            self._help_text = help_text
            self.text_calls: list[list[str]] = []

        async def run_text(self, args: list[str], *, timeout: float | None = None) -> str:
            self.text_calls.append(args)
            if isinstance(self._help_text, Exception):
                raise self._help_text
            return self._help_text

    supported = CapRunner("usage: life-index journal [-h] {get,batch-get,list,delete,restore}")
    res_yes = await run_handshake(supported)  # type: ignore[arg-type]
    assert res_yes["status"] == "ok"
    assert res_yes["capabilities"]["journal_delete"] is True
    assert supported.text_calls == [["journal", "--help"]]

    older = CapRunner("usage: life-index journal [-h] {get,batch-get,list}")
    res_no = await run_handshake(older)  # type: ignore[arg-type]
    assert res_no["status"] == "ok"
    assert res_no["capabilities"]["journal_delete"] is False

    caplog.clear()
    with caplog.at_level("WARNING", logger="backend.core.handshake"):
        failing = CapRunner(CLIError(1, "boom"))
        res_fail = await run_handshake(failing)  # type: ignore[arg-type]
    assert res_fail["status"] == "ok"
    assert res_fail["capabilities"]["journal_delete"] is False
    assert any("capability probe failed" in rec.message for rec in caplog.records)
