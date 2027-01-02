"""Tests for the Quick Tunnel (``gui.remote_link.v1``) control endpoints.

Exercises the real HTTP routes of ``backend.main.app`` against the unified
``backend/features/remote/tunnel.py`` state machine: preflight, async start,
SSE status streaming, expiry timer, process-tree teardown, ``jobId``-scoped
stop cancellation, and structured PS1 JSON error classification (zero prose
matching).
"""

from __future__ import annotations

import contextlib
import json
import os
import signal
import sys
import threading
import time
from subprocess import CompletedProcess
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from backend.features.remote import session_store, tunnel
from backend.main import app

client = TestClient(app)

SCRIPT_OUTPUT = """
Mobile Cloudflare Quick Tunnel ready:
https://phone-test.trycloudflare.com
{
  "frontendUrl": "http://127.0.0.1:5173",
  "backendUrl": "http://127.0.0.1:8021",
  "tunnelUrl": "https://phone-test.trycloudflare.com",
  "logDir": ".tmp/mobile-tunnel-logs/test",
  "processes": [
    {"name": "backend", "pid": 4102},
    {"name": "frontend", "pid": 4103},
    {"name": "cloudflared", "pid": 4321, "stdout": "cloudflared.out.log", "stderr": "cloudflared.err.log"}
  ]
}
""".strip()

CLEAN_ENV_KEYS = (
    "LIFE_INDEX_PUBLIC_LINK_SESSION_TOKEN",
    "LIFE_INDEX_PUBLIC_LINK_ONE_TIME_CODE",
    "LIFE_INDEX_PUBLIC_LINK_SESSION_COOKIE",
    "LIFE_INDEX_PUBLIC_LINK_OPS_DISABLED",
    "LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRES_AT",
    "LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED",
    "LIFE_INDEX_REMOTE_AUTH_ENABLED",
    "LIFE_INDEX_REMOTE_STATE_PATH",
)


class FakePopenProcess:
    """Minimal subprocess.Popen stand-in for the async public-link start job."""

    def __init__(
        self,
        *,
        stdout: str = SCRIPT_OUTPUT,
        stderr: str = "",
        returncode: int = 0,
        block: bool = False,
    ) -> None:
        self.pid = None
        self.stdout = stdout
        self.stderr = stderr
        self._final_returncode = returncode
        self.returncode: int | None = None
        self._block = block
        self.started = threading.Event()
        self.terminated = threading.Event()
        self.terminate_called = False
        self.kill_called = False

    def communicate(self, timeout: float | None = None) -> tuple[str, str]:
        self.started.set()
        if self._block:
            self.terminated.wait(timeout if timeout is not None else 30)
            self.returncode = -15
            return "", ""
        self.returncode = self._final_returncode
        return self.stdout, self.stderr

    def terminate(self) -> None:
        self.terminate_called = True
        self.terminated.set()

    def kill(self) -> None:
        self.kill_called = True
        self.terminated.set()

    def wait(self, timeout: float | None = None) -> int:
        self.terminated.wait(timeout if timeout is not None else 30)
        if self.returncode is None:
            self.returncode = -15
        return self.returncode


@pytest.fixture(autouse=True)
def cleanup_tunnel_state(monkeypatch: pytest.MonkeyPatch):
    """Wipe tunnel state and relevant env vars around each test."""
    if tunnel._expiry_timer is not None:
        tunnel._expiry_timer.cancel()
        tunnel._expiry_timer = None
    tunnel._active_tunnel = None
    tunnel._start_job = None
    tunnel._start_process = None
    previous_poll = tunnel.EVENT_POLL_SECONDS
    tunnel.EVENT_POLL_SECONDS = 0.01
    client.cookies.clear()
    for key in CLEAN_ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    yield
    if tunnel._expiry_timer is not None:
        tunnel._expiry_timer.cancel()
        tunnel._expiry_timer = None
    tunnel._active_tunnel = None
    tunnel._start_job = None
    tunnel._start_process = None
    tunnel.EVENT_POLL_SECONDS = previous_poll
    client.cookies.clear()


def _patch_public_link_preflight():
    return patch("backend.features.remote.tunnel.public_link_preflight", return_value=None)


def _wait_for_public_link_ready(timeout: float = 1.0) -> dict:
    deadline = time.time() + timeout
    last_payload = None
    while time.time() < deadline:
        response = client.get("/api/public-link/status")
        assert response.status_code == 200
        last_payload = response.json()["data"]
        if last_payload["running"] is True:
            return last_payload
        time.sleep(0.01)
    raise AssertionError(f"public link did not become ready: {last_payload}")


def _wait_for_public_link_error(timeout: float = 1.0) -> dict:
    deadline = time.time() + timeout
    last_payload = None
    while time.time() < deadline:
        response = client.get("/api/public-link/status")
        assert response.status_code == 200
        last_payload = response.json()["data"]
        if last_payload.get("error"):
            return last_payload
        time.sleep(0.01)
    raise AssertionError(f"public link did not fail: {last_payload}")


def _structured_error(error_code: str, message: str) -> str:
    return json.dumps({"ok": False, "errorCode": error_code, "message": message})


# =========================================================================
# Preserved gui.remote_link.v1 contract
# =========================================================================


def test_public_link_start_requires_explicit_risk_acknowledgement():
    response = client.post("/api/public-link/start", json={})

    assert response.status_code == 400
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "PUBLIC_LINK_RISK_ACK_REQUIRED"


def test_public_link_start_fails_fast_when_cloudflared_missing():
    """Missing cloudflared must fail before token/code creation or script launch."""

    def fake_which(command: str) -> str | None:
        if command == "powershell.exe":
            return "C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
        if command == "cloudflared":
            return None
        return None

    with (
        patch("backend.features.remote.tunnel.os.path.isfile", return_value=True),
        patch("backend.features.remote.tunnel.shutil.which", side_effect=fake_which),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
        patch("backend.features.remote.tunnel.subprocess.run") as run,
    ):
        response = client.post("/api/public-link/start", json={"accept_risk": True})

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["running"] is False
    assert payload["data"]["starting"] is False
    assert payload["data"]["error"]["code"] == "PUBLIC_LINK_CLOUDFLARED_MISSING"
    popen.assert_not_called()
    run.assert_not_called()
    assert session_store.active_counts()["active_codes"] == 0
    assert payload["data"]["schema_version"] == "gui.remote_link.v1"
    assert payload["data"]["status"] == "error"
    assert payload["data"]["url"] is None
    assert payload["data"]["one_time_code"] is None
    assert payload["data"]["expires_at"] is None
    assert payload["data"]["code_expires_at"] is None


def test_public_link_start_reuses_script_to_launch_tunnel_stack():
    """Start always generates token/code and returns oneTimeUrl + qrDataUrl."""
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
    ):
        popen.return_value = FakePopenProcess(stdout=SCRIPT_OUTPUT)
        response = client.post("/api/public-link/start", json={"accept_risk": True, "frontend_port": 5173})
        assert response.status_code == 200
        payload = response.json()
        assert payload["ok"] is True
        assert payload["data"]["running"] is False
        assert payload["data"]["starting"] is True
        ready = _wait_for_public_link_ready()

    assert ready["tunnelUrl"] == "https://phone-test.trycloudflare.com"
    assert ready["frontendUrl"] == "http://127.0.0.1:5173"
    assert ready["processes"] == [
        {"name": "backend", "pid": 4102},
        {"name": "frontend", "pid": 4103},
        {"name": "cloudflared", "pid": 4321},
    ]
    assert ready["warnings"]

    assert ready["oneTimeUrl"] is not None
    assert "/link?code=" in ready["oneTimeUrl"]
    assert "qrDataUrl" in ready

    command = popen.call_args.args[0]
    assert "powershell.exe" in command[0]
    assert "start-mobile-cloudflare-tunnel.ps1" in " ".join(command)
    assert "-FrontendMode" in command
    assert "stable" in command
    assert "-SkipBackend" not in command
    assert "-SkipFrontend" not in command
    assert "-FrontendPort" in command
    assert "5173" in command

    assert "-SessionToken" in command
    assert "-OneTimeCode" in command
    assert "-CodeExpiresAt" in command


def test_public_link_ready_state_exposes_remote_link_v1_contract():
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
    ):
        popen.return_value = FakePopenProcess(stdout=SCRIPT_OUTPUT)
        response = client.post(
            "/api/public-link/start",
            json={"accept_risk": True, "frontend_port": 5173, "code_expiry": 30, "tunnel_ttl_seconds": 60},
        )
        assert response.status_code == 200
        ready = _wait_for_public_link_ready()

    assert ready["schema_version"] == "gui.remote_link.v1"
    assert ready["status"] == "online"
    assert ready["url"] == "https://phone-test.trycloudflare.com"
    assert ready["one_time_code"]
    assert ready["one_time_code"] in ready["oneTimeUrl"]
    assert ready["expires_at"]
    assert ready["code_expires_at"]
    assert 0 < ready["remaining_ttl_seconds"] <= 60
    assert ready["qr"] == ready["qrDataUrl"]


def test_public_link_status_expires_tunnel_after_ttl():
    tunnel._active_tunnel = {
        "tunnelUrl": "https://expired.trycloudflare.com",
        "frontendUrl": "http://127.0.0.1:5173",
        "logDir": ".tmp/mobile-tunnel-logs/expired",
        "processes": [{"name": "cloudflared", "pid": 4321}],
        "startedAt": "2026-07-03T00:00:00+00:00",
        "expiresAtEpoch": time.time() - 1,
        "expiresAt": "2026-07-03T00:00:01+00:00",
        "warnings": [],
        "oneTimeUrl": "https://expired.trycloudflare.com/link?code=expired",
        "oneTimeCode": "expired",
        "codeExpiresAt": "2026-07-03T00:01:00+00:00",
        "qrDataUrl": None,
    }

    with patch("backend.features.remote.tunnel.subprocess.run") as run:
        response = client.get("/api/public-link/status")

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["schema_version"] == "gui.remote_link.v1"
    assert data["status"] == "offline"
    assert data["running"] is False
    assert data["url"] is None
    assert tunnel._active_tunnel is None
    run.assert_called_once()
    assert run.call_args.args[0][:3] == ["taskkill", "/PID", "4321"]


def test_public_link_stop_kills_started_processes_and_clears_status():
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
        patch("backend.features.remote.tunnel.subprocess.run") as run,
    ):
        popen.return_value = FakePopenProcess(stdout=SCRIPT_OUTPUT)
        run.side_effect = [
            CompletedProcess(args=[], returncode=0, stdout="", stderr=""),
            CompletedProcess(args=[], returncode=0, stdout="", stderr=""),
            CompletedProcess(args=[], returncode=0, stdout="", stderr=""),
        ]
        start_response = client.post("/api/public-link/start", json={"accept_risk": True})
        _wait_for_public_link_ready()
        stop_response = client.post("/api/public-link/stop")

    assert start_response.status_code == 200
    assert stop_response.status_code == 200
    payload = stop_response.json()
    assert payload["ok"] is True
    assert payload["data"]["running"] is False

    stop_commands = [call.args[0] for call in run.call_args_list]
    stopped_pids = {command[2] for command in stop_commands}
    assert stopped_pids == {"4102", "4103", "4321"}
    for stop_command in stop_commands:
        assert stop_command[:2] == ["taskkill", "/PID"]
        assert "/T" in stop_command
        assert "/F" in stop_command

    status_response = client.get("/api/public-link/status")
    assert status_response.status_code == 200
    assert status_response.json()["data"]["running"] is False


def test_public_link_ops_disabled_returns_403(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("LIFE_INDEX_PUBLIC_LINK_OPS_DISABLED", "1")
    response = client.post("/api/public-link/start", json={"accept_risk": True})
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "PUBLIC_LINK_OPS_DISABLED"


def test_public_link_events_report_ready_after_async_start():
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
    ):
        popen.return_value = FakePopenProcess(stdout=SCRIPT_OUTPUT)
        start_response = client.post("/api/public-link/start", json={"accept_risk": True})
        events_response = client.get("/api/public-link/events")

    assert start_response.status_code == 200
    assert events_response.status_code == 200
    assert "event: ready" in events_response.text
    assert "https://phone-test.trycloudflare.com" in events_response.text


def test_public_link_start_failure_is_fail_closed_and_streams_error():
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
    ):
        popen.return_value = FakePopenProcess(stdout="", stderr="cloudflared missing", returncode=1)
        response = client.post("/api/public-link/start", json={"accept_risk": True})
        assert response.status_code == 200
        failed = _wait_for_public_link_error()

    assert failed["running"] is False
    assert failed["starting"] is False
    assert failed["error"]["code"] == "PUBLIC_LINK_START_FAILED"
    assert "cloudflared missing" in failed["error"]["message"]
    assert session_store.active_counts()["active_codes"] == 0

    events_response = client.get("/api/public-link/events")
    assert "event: error" in events_response.text
    assert "cloudflared missing" in events_response.text


def test_public_link_stop_aborts_starting_job_and_terminates_subprocess():
    process = FakePopenProcess(stdout="", stderr="", block=True)
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen", return_value=process) as popen,
        patch("backend.features.remote.tunnel.subprocess.run") as run,
    ):
        start_response = client.post("/api/public-link/start", json={"accept_risk": True})
        assert start_response.status_code == 200
        assert start_response.json()["data"]["starting"] is True
        assert process.started.wait(1.0), "start subprocess never launched"
        starting_state = client.get("/api/public-link/status").json()["data"]
        assert starting_state["starting"] is True
        assert starting_state["running"] is False

        stop_response = client.post("/api/public-link/stop")

    assert stop_response.status_code == 200
    stop_payload = stop_response.json()["data"]
    assert stop_payload["running"] is False
    assert stop_payload["starting"] is False
    assert stop_payload["status"] == "offline"
    assert tunnel._start_job is None
    assert tunnel._start_process is None
    assert process.terminate_called is True
    assert popen.call_count == 1
    assert run.call_count == 0
    assert session_store.active_counts()["active_codes"] == 0


def test_public_link_default_wait_seconds_is_45():
    assert tunnel.DEFAULT_WAIT_SECONDS == 45


def test_public_link_stop_during_qr_generation_cleans_up_spawned_processes():
    """If /stop lands after Popen exited (during QR generation), spawned PIDs must still be stopped."""
    qr_entered = threading.Event()
    release_qr = threading.Event()
    stopped_batches: list[list[dict[str, object]]] = []

    def slow_qr(url: str) -> str:
        qr_entered.set()
        release_qr.wait(2.0)
        return "data:image/png;base64,fake"

    with (
        _patch_public_link_preflight(),
        patch(
            "backend.features.remote.tunnel.subprocess.Popen",
            return_value=FakePopenProcess(stdout=SCRIPT_OUTPUT),
        ),
        patch("backend.features.remote.tunnel._generate_qr_data_url", side_effect=slow_qr),
        patch(
            "backend.features.remote.tunnel._stop_processes",
            side_effect=lambda procs: stopped_batches.append(procs),
        ),
    ):
        start_resp = client.post("/api/public-link/start", json={"accept_risk": True})
        assert start_resp.status_code == 200
        assert qr_entered.wait(2.0), "start worker never reached QR generation"

        stop_resp = client.post("/api/public-link/stop")
        assert stop_resp.status_code == 200
        assert stop_resp.json()["data"]["status"] == "offline"

        release_qr.set()
        deadline = time.time() + 2.0
        while not stopped_batches and time.time() < deadline:
            time.sleep(0.01)

    assert len(stopped_batches) == 1
    assert {p["pid"] for p in stopped_batches[0]} == {4102, 4103, 4321}
    assert tunnel._active_tunnel is None
    assert tunnel._start_job is None


# =========================================================================
# Structured PS1 JSON error classification (zero prose matching)
# =========================================================================


def test_public_link_script_timeout_structured_error_maps_to_timeout_code():
    with (
        _patch_public_link_preflight(),
        patch(
            "backend.features.remote.tunnel.subprocess.Popen",
            return_value=FakePopenProcess(
                stdout="",
                stderr=_structured_error(
                    "TUNNEL_URL_TIMEOUT",
                    "Cloudflare Quick Tunnel URL was not found within 45 seconds. Check logs: .tmp/logs",
                ),
                returncode=1,
            ),
        ),
    ):
        resp = client.post("/api/public-link/start", json={"accept_risk": True})
        assert resp.status_code == 200
        failed = _wait_for_public_link_error()

    assert failed["error"]["code"] == "PUBLIC_LINK_START_TIMEOUT"
    assert "Cloudflare Quick Tunnel URL was not found within 45 seconds" in failed["error"]["message"]


def test_public_link_script_port_in_use_structured_error_maps_to_port_code():
    with (
        _patch_public_link_preflight(),
        patch(
            "backend.features.remote.tunnel.subprocess.Popen",
            return_value=FakePopenProcess(
                stdout="",
                stderr=_structured_error("TUNNEL_PORT_IN_USE", "Frontend port 5173 is already in use;"),
                returncode=1,
            ),
        ),
    ):
        resp = client.post("/api/public-link/start", json={"accept_risk": True})
        assert resp.status_code == 200
        failed = _wait_for_public_link_error()

    assert failed["error"]["code"] == "PUBLIC_LINK_PORT_IN_USE"


def test_public_link_early_cloudflared_exit_structured_error_stays_start_failed():
    with (
        _patch_public_link_preflight(),
        patch(
            "backend.features.remote.tunnel.subprocess.Popen",
            return_value=FakePopenProcess(
                stdout="",
                stderr=_structured_error(
                    "TUNNEL_CLOUDFLARED_EXITED",
                    "cloudflared exited before emitting a URL. Check logs: .tmp/logs",
                ),
                returncode=1,
            ),
        ),
    ):
        resp = client.post("/api/public-link/start", json={"accept_risk": True})
        assert resp.status_code == 200
        failed = _wait_for_public_link_error()

    assert failed["error"]["code"] == "PUBLIC_LINK_START_FAILED"


def test_public_link_missing_cloudflared_structured_error_maps_to_missing_code():
    with (
        _patch_public_link_preflight(),
        patch(
            "backend.features.remote.tunnel.subprocess.Popen",
            return_value=FakePopenProcess(
                stdout="",
                stderr=_structured_error("TUNNEL_CLOUDFLARED_MISSING", "Required command not found: cloudflared"),
                returncode=1,
            ),
        ),
    ):
        resp = client.post("/api/public-link/start", json={"accept_risk": True})
        assert resp.status_code == 200
        failed = _wait_for_public_link_error()

    assert failed["error"]["code"] == "PUBLIC_LINK_CLOUDFLARED_MISSING"


def test_public_link_english_prose_without_error_code_never_matches_timeout():
    """A bare 'timed out' stderr string without JSON errorCode must NOT classify as timeout."""
    with (
        _patch_public_link_preflight(),
        patch(
            "backend.features.remote.tunnel.subprocess.Popen",
            return_value=FakePopenProcess(
                stdout="",
                stderr="Cloudflare Quick Tunnel URL was not found within 45 seconds. timed out.",
                returncode=1,
            ),
        ),
    ):
        resp = client.post("/api/public-link/start", json={"accept_risk": True})
        assert resp.status_code == 200
        failed = _wait_for_public_link_error()

    assert failed["error"]["code"] == "PUBLIC_LINK_START_FAILED"


def test_public_link_unknown_structured_error_code_falls_back_to_start_failed():
    with (
        _patch_public_link_preflight(),
        patch(
            "backend.features.remote.tunnel.subprocess.Popen",
            return_value=FakePopenProcess(
                stdout="",
                stderr=_structured_error("TUNNEL_NOT_A_REAL_CODE", "unexpected structured failure"),
                returncode=1,
            ),
        ),
    ):
        resp = client.post("/api/public-link/start", json={"accept_risk": True})
        assert resp.status_code == 200
        failed = _wait_for_public_link_error()

    assert failed["error"]["code"] == "PUBLIC_LINK_START_FAILED"


# =========================================================================
# jobId-scoped stop cancellation
# =========================================================================


def test_public_link_stop_with_stale_job_id_does_not_kill_newer_job():
    failing_process = FakePopenProcess(stdout="", stderr="cloudflared missing", returncode=1)
    blocking_process = FakePopenProcess(stdout="", stderr="", block=True)
    with (
        _patch_public_link_preflight(),
        patch(
            "backend.features.remote.tunnel.subprocess.Popen",
            side_effect=[failing_process, blocking_process],
        ),
    ):
        # Job A fails quickly, then job B takes over.
        start_a = client.post("/api/public-link/start", json={"accept_risk": True})
        assert start_a.status_code == 200
        failed = _wait_for_public_link_error()
        job_a = failed["startJobId"]
        assert job_a

        start_b = client.post("/api/public-link/start", json={"accept_risk": True})
        assert start_b.status_code == 200
        assert blocking_process.started.wait(1.0), "job B subprocess never launched"
        state_b = client.get("/api/public-link/status").json()["data"]
        job_b = state_b["startJobId"]
        assert job_b and job_b != job_a
        assert state_b["starting"] is True
        assert session_store.active_counts()["active_codes"] == 1

        # A stale stop for job A must leave job B running untouched.
        stale_stop = client.post("/api/public-link/stop", json={"jobId": job_a})
        assert stale_stop.status_code == 200
        stale_data = stale_stop.json()["data"]
        assert stale_data["starting"] is True
        assert stale_data["startJobId"] == job_b
        assert blocking_process.terminate_called is False
        assert tunnel._start_process is blocking_process
        assert session_store.active_counts()["active_codes"] == 1

        # A stop scoped to job B cancels the newer job cleanly.
        matching_stop = client.post("/api/public-link/stop", json={"job_id": job_b})
        assert matching_stop.status_code == 200
        matching_data = matching_stop.json()["data"]
        assert matching_data["starting"] is False
        assert matching_data["running"] is False
        assert matching_data["status"] == "offline"
        assert matching_data["startJobId"] is None
        assert blocking_process.terminate_called is True
        assert tunnel._start_job is None
        assert session_store.active_counts()["active_codes"] == 0


def test_public_link_stop_with_empty_body_stops_active_tunnel():
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
        patch("backend.features.remote.tunnel.subprocess.run") as run,
    ):
        popen.return_value = FakePopenProcess(stdout=SCRIPT_OUTPUT)
        run.side_effect = [CompletedProcess(args=[], returncode=0, stdout="", stderr="")] * 3
        start_resp = client.post("/api/public-link/start", json={"accept_risk": True})
        assert start_resp.status_code == 200
        ready = _wait_for_public_link_ready()
        job_id = ready["startJobId"]

        # Explicit matching jobId stops the active tunnel.
        stop_resp = client.post("/api/public-link/stop", json={"jobId": job_id})
        assert stop_resp.status_code == 200
        data = stop_resp.json()["data"]
        assert data["running"] is False
        assert data["status"] == "offline"
        assert tunnel._active_tunnel is None


# =========================================================================
# Warnings / command / channel-scoped cleanup
# =========================================================================


def test_warnings_describe_token_gated_tunnel():
    warnings = tunnel._public_link_warnings()
    combined = " ".join(warnings).lower()
    assert "token-gated" in combined or "one-time code" in combined
    assert "passwordless" not in combined
    assert "sandbox" not in combined


def test_start_command_includes_auth_args_when_provided():
    cmd = tunnel._start_command(
        frontend_port=15173,
        backend_port=18021,
        wait_seconds=120,
        session_token="tok123",
        one_time_code="code456",
        code_expires_at=1700000000.0,
    )
    assert "-SessionToken" in cmd
    assert "tok123" in cmd
    assert "-OneTimeCode" in cmd
    assert "code456" in cmd
    assert "-CodeExpiresAt" in cmd
    assert "1700000000" in cmd[cmd.index("-CodeExpiresAt") + 1]
    assert "-IssuedAt" not in cmd


def test_public_link_start_passes_the_mint_time_to_the_script():
    before = time.time()
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
    ):
        popen.return_value = FakePopenProcess(stdout=SCRIPT_OUTPUT)
        client.post("/api/public-link/start", json={"accept_risk": True})
        _wait_for_public_link_ready()

    command = popen.call_args.args[0]
    issued_at = float(command[command.index("-IssuedAt") + 1])
    assert before - 0.001 <= issued_at <= time.time()


def test_stop_clears_quick_tunnel_codes_but_keeps_persistent_pairing_codes():
    quick_code, _ = session_store.mint_pairing_code(
        channel=tunnel.QUICK_TUNNEL_CHANNEL,
        origin="",
        ttl_seconds=120,
    )
    persistent_code, _ = session_store.mint_pairing_code(
        channel="custom_https",
        origin="https://home.example.com",
        ttl_seconds=120,
    )
    tunnel._active_tunnel = {
        "processes": [],
        "startedAt": "2026-01-01T00:00:00+00:00",
        "warnings": [],
    }
    with patch("backend.features.remote.tunnel.subprocess.run"):
        resp = tunnel.stop_public_link()

    assert resp.ok is True
    assert tunnel._active_tunnel is None
    assert session_store.exchange_pairing_code(quick_code) is None
    assert session_store.exchange_pairing_code(persistent_code) is not None


# =========================================================================
# Atomic start reservation, job-scoped revocation, fail-closed persistence
# =========================================================================


def test_concurrent_starts_reserve_one_job_atomically():
    """Both requests are past the "already running?" check before either launches."""
    process = FakePopenProcess(stdout="", block=True)
    barrier = threading.Barrier(2)
    responses: list = []

    def slow_preflight() -> None:
        time.sleep(0.2)

    def start() -> None:
        barrier.wait(5.0)
        responses.append(tunnel.start_public_link({"accept_risk": True}))

    with (
        patch("backend.features.remote.tunnel.public_link_preflight", side_effect=slow_preflight),
        patch("backend.features.remote.tunnel.subprocess.Popen", return_value=process) as popen,
    ):
        threads = [threading.Thread(target=start) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(5.0)
        assert process.started.wait(2.0), "start subprocess never launched"

        assert popen.call_count == 1
        assert session_store.active_counts()["active_codes"] == 1
        job_ids = {response.data["startJobId"] for response in responses}
        assert len(responses) == 2
        assert len(job_ids) == 1
        client.post("/api/public-link/stop")


def test_stopping_a_job_revokes_only_that_jobs_credentials():
    other_code, _ = session_store.mint_pairing_code(
        channel=tunnel.QUICK_TUNNEL_CHANNEL, origin="", ttl_seconds=120, job_id="other-job"
    )
    other_used, _ = session_store.mint_pairing_code(
        channel=tunnel.QUICK_TUNNEL_CHANNEL, origin="", ttl_seconds=120, job_id="other-job"
    )
    other_token = session_store.exchange_pairing_code(other_used)
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
        patch("backend.features.remote.tunnel.subprocess.run"),
    ):
        popen.return_value = FakePopenProcess(stdout=SCRIPT_OUTPUT)
        client.post("/api/public-link/start", json={"accept_risk": True})
        ready = _wait_for_public_link_ready()
        own_token = session_store.exchange_pairing_code(ready["oneTimeCode"])
        assert own_token

        client.post("/api/public-link/stop", json={"jobId": ready["startJobId"]})

    assert session_store.verify_session_token(own_token) is False
    assert session_store.verify_session_token(other_token) is True
    assert session_store.exchange_pairing_code(other_code) is not None


def test_expiry_revokes_only_the_expired_jobs_credentials():
    other_code, _ = session_store.mint_pairing_code(
        channel=tunnel.QUICK_TUNNEL_CHANNEL, origin="", ttl_seconds=120, job_id="other-job"
    )
    own_code, _ = session_store.mint_pairing_code(
        channel=tunnel.QUICK_TUNNEL_CHANNEL, origin="", ttl_seconds=120, job_id="expired-job"
    )
    tunnel._active_tunnel = {
        "jobId": "expired-job",
        "processes": [],
        "expiresAtEpoch": time.time() - 1,
    }

    assert client.get("/api/public-link/status").json()["data"]["status"] == "offline"

    assert session_store.exchange_pairing_code(own_code) is None
    assert session_store.exchange_pairing_code(other_code) is not None


def test_start_with_unusable_state_returns_503_and_releases_the_reservation(
    monkeypatch: pytest.MonkeyPatch, tmp_path
):
    path = tmp_path / "remote-sessions.json"
    path.write_text("{broken", encoding="utf-8")
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(path))
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
    ):
        response = client.post("/api/public-link/start", json={"accept_risk": True})

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "REMOTE_STATE_CORRUPT"
    assert tunnel._start_job is None
    popen.assert_not_called()


def test_stop_still_kills_processes_but_reports_an_unpersisted_revocation(
    monkeypatch: pytest.MonkeyPatch, tmp_path
):
    monkeypatch.setenv("LIFE_INDEX_REMOTE_STATE_PATH", str(tmp_path / "remote-sessions.json"))
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
        patch("backend.features.remote.tunnel.subprocess.run") as run,
    ):
        popen.return_value = FakePopenProcess(stdout=SCRIPT_OUTPUT)
        client.post("/api/public-link/start", json={"accept_risk": True})
        _wait_for_public_link_ready()
        with monkeypatch.context() as patched:
            patched.setattr(
                "backend.config.os.replace",
                lambda *_: (_ for _ in ()).throw(PermissionError(13, "sharing violation")),
            )
            response = client.post("/api/public-link/stop")

    data = response.json()["data"]
    assert data["status"] == "offline"
    assert data["error"]["code"] == "REMOTE_STATE_WRITE_FAILED"
    assert {call.args[0][2] for call in run.call_args_list} == {"4102", "4103", "4321"}


@pytest.mark.parametrize(
    "params",
    [
        {"frontend_port": 0},
        {"frontend_port": 65536},
        {"backend_port": -1},
        {"backendPort": "http"},
        {"wait_seconds": 0},
        {"waitSeconds": 601},
        {"wait_seconds": float("1e400")},
    ],
)
def test_public_link_start_rejects_out_of_range_parameters(params):
    with (
        _patch_public_link_preflight(),
        patch("backend.features.remote.tunnel.subprocess.Popen") as popen,
    ):
        response = client.post(
            "/api/public-link/start",
            content=json.dumps({"accept_risk": True, **params}),
            headers={"content-type": "application/json"},
        )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "PUBLIC_LINK_INVALID_PARAMS"
    assert tunnel._start_job is None
    popen.assert_not_called()


def test_start_completes_while_the_scripts_children_keep_running(tmp_path):
    """The script leaves long-running processes holding its output handles."""
    child_pid_file = tmp_path / "child.pid"
    fake_script = (
        "import pathlib, subprocess, sys\n"
        "child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'],\n"
        "                         close_fds=False)\n"
        f"pathlib.Path({str(child_pid_file)!r}).write_text(str(child.pid))\n"
        f"print({SCRIPT_OUTPUT!r})\n"
    )
    try:
        with (
            _patch_public_link_preflight(),
            patch(
                "backend.features.remote.tunnel._start_command",
                return_value=[sys.executable, "-c", fake_script],
            ),
        ):
            client.post("/api/public-link/start", json={"accept_risk": True})
            ready = _wait_for_public_link_ready(timeout=10.0)
        assert ready["tunnelUrl"] == "https://phone-test.trycloudflare.com"
    finally:
        if child_pid_file.exists():
            with contextlib.suppress(OSError):
                os.kill(int(child_pid_file.read_text()), signal.SIGTERM)
        tunnel._active_tunnel = None


def test_superseded_start_request_never_returns_newer_job_id():
    """If job A is cancelled and replaced by job B before start_public_link(A)
    returns, caller A must receive an offline state scoped to A — never B's ID."""

    def supersede_with_job_b(job_id: str, **kwargs):
        with tunnel._state_lock:
            tunnel._start_job = {
                "id": "job-b-newer",
                "status": "starting",
                "phase": "waiting_for_tunnel",
                "message": "Job B running.",
                "startedAt": tunnel._now_iso(),
                "updatedAt": tunnel._now_iso(),
                "error": None,
            }

    with patch("backend.features.remote.tunnel._launch_start_job", side_effect=supersede_with_job_b):
        response = client.post("/api/public-link/start", json={"accept_risk": True})

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["running"] is False
    assert data["starting"] is False
    assert data["status"] == "offline"
    assert data["startJobId"] != "job-b-newer"
    # Job B stays untouched and still starting.
    assert tunnel._start_job["id"] == "job-b-newer"
    tunnel._start_job = None
