"""Cloudflare Quick Tunnel lifecycle state machine (``gui.remote_link.v1``).

Owns the entire Quick Tunnel lifecycle: preflight, async start job, SSE
status streaming, expiry timer, process-tree teardown, and ``jobId``-scoped
cancellation.  Failure classification is strictly structured: the PowerShell
script emits ``{"ok": false, "errorCode": "...", "message": "..."}`` and this
module maps closed ``errorCode`` values to API error codes — zero English
prose substring matching.

Pairing codes are minted through the shared :mod:`session_store` so Quick
Tunnel redemption/revocation share the one ``RemoteSession`` authority, while
the spawned listener still receives the legacy env-seeded auth values for
standalone backward compatibility.  Each code is tagged with its ``jobId``, so
ending one job never revokes another job's code or session.
"""

from __future__ import annotations

import asyncio
import base64
from datetime import datetime, timezone
import io
import json
import logging
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
from typing import Any, AsyncIterator

from fastapi.responses import JSONResponse

from backend.config import RemoteSessionStateError
from backend.features.remote import session_store
from backend.models.response import APIResponse

logger = logging.getLogger(__name__)

PROJECT_ROOT = Path(__file__).resolve().parents[3]
SCRIPT_PATH = PROJECT_ROOT / "scripts" / "start-mobile-cloudflare-tunnel.ps1"
DEFAULT_FRONTEND_PORT = int(os.environ.get("LIFE_INDEX_PUBLIC_LINK_FRONTEND_PORT", "15173"))
DEFAULT_BACKEND_PORT = int(os.environ.get("LIFE_INDEX_PUBLIC_LINK_BACKEND_PORT", "18021"))
DEFAULT_WAIT_SECONDS = int(os.environ.get("LIFE_INDEX_PUBLIC_LINK_WAIT_SECONDS", "45"))
DEFAULT_CODE_EXPIRY = int(os.environ.get("LIFE_INDEX_PUBLIC_LINK_CODE_EXPIRY", "120"))
DEFAULT_TUNNEL_TTL_SECONDS = int(os.environ.get("LIFE_INDEX_REMOTE_LINK_TTL_SECONDS", str(12 * 60 * 60)))
EVENT_POLL_SECONDS = float(os.environ.get("LIFE_INDEX_PUBLIC_LINK_EVENT_POLL_SECONDS", "1"))
REMOTE_LINK_SCHEMA_VERSION = "gui.remote_link.v1"
QUICK_TUNNEL_CHANNEL = session_store.QUICK_TUNNEL_CHANNEL
#: Script time beyond the URL wait: port probes plus the authenticated backend
#: readiness check (PS1 ``-BackendReadyTimeoutSeconds`` default: 25).
START_OVERHEAD_SECONDS = 60
MAX_PORT = 65535
MAX_WAIT_SECONDS = 600

#: Closed mapping from the PS1 script's structured ``errorCode`` to API codes.
PS1_ERROR_CODE_MAP: dict[str, str] = {
    "TUNNEL_URL_TIMEOUT": "PUBLIC_LINK_START_TIMEOUT",
    "TUNNEL_PORT_IN_USE": "PUBLIC_LINK_PORT_IN_USE",
    "TUNNEL_CLOUDFLARED_EXITED": "PUBLIC_LINK_START_FAILED",
    "TUNNEL_CLOUDFLARED_MISSING": "PUBLIC_LINK_CLOUDFLARED_MISSING",
    "TUNNEL_COMMAND_MISSING": "PUBLIC_LINK_START_FAILED",
    "TUNNEL_AUTH_INVALID": "PUBLIC_LINK_START_FAILED",
    "TUNNEL_DATA_DIR_MISSING": "PUBLIC_LINK_START_FAILED",
    "TUNNEL_START_FAILED": "PUBLIC_LINK_START_FAILED",
}
_PS1_ERROR_CODE_MAP = PS1_ERROR_CODE_MAP

_active_tunnel: dict[str, Any] | None = None
_start_job: dict[str, Any] | None = None
_start_process: subprocess.Popen[str] | None = None
_expiry_timer: threading.Timer | None = None
_state_lock = threading.Lock()


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _iso_from_epoch(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, tz=timezone.utc).isoformat()


def _error(status_code: int, code: str, message: str) -> JSONResponse:
    payload = APIResponse.error_response(code, message)
    return JSONResponse(status_code=status_code, content=payload.model_dump())


def _ops_disabled() -> bool:
    return os.environ.get("LIFE_INDEX_PUBLIC_LINK_OPS_DISABLED") == "1"


def _body_bool(body: dict[str, Any], *names: str) -> bool:
    return any(body.get(name) is True for name in names)


def _body_int(body: dict[str, Any], *names: str, default: int) -> int:
    for name in names:
        value = body.get(name)
        if value is None:
            continue
        try:
            parsed = int(value)
        except (TypeError, ValueError, OverflowError):
            continue
        if parsed > 0:
            return parsed
    return default


def _ranged_int(body: dict[str, Any], *names: str, default: int, maximum: int) -> int | None:
    """A supplied or default integer in 1..maximum, else ``None`` (invalid)."""
    value = next((body[name] for name in names if body.get(name) is not None), default)
    try:
        parsed = int(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return parsed if 1 <= parsed <= maximum else None


def _body_str(body: dict[str, Any] | None, *names: str) -> str | None:
    if not isinstance(body, dict):
        return None
    for name in names:
        value = body.get(name)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def _remote_contract_fields(
    *,
    status: str,
    url: str | None = None,
    one_time_code: str | None = None,
    expires_at: str | None = None,
    code_expires_at: str | None = None,
    qr: str | None = None,
    error: dict[str, str] | None = None,
    remaining_ttl_seconds: int | None = None,
) -> dict[str, Any]:
    return {
        "schema_version": REMOTE_LINK_SCHEMA_VERSION,
        "status": status,
        "url": url,
        "one_time_code": one_time_code,
        "expires_at": expires_at,
        "code_expires_at": code_expires_at,
        "remaining_ttl_seconds": remaining_ttl_seconds,
        "qr": qr,
        "error": error,
    }


def _public_link_warnings() -> list[str]:
    return [
        "This starts a temporary token-gated Cloudflare Quick Tunnel for owner-only mobile access.",
        "Prerequisites: cloudflared must be installed, and the stable mobile server must be able to serve a built dist/ "
        "on the configured frontend port.",
        "The tunnel is protected by a one-time code exchanged for an HttpOnly session cookie — "
        "share the code only with the intended device, then stop the tunnel when done.",
        "For persistent private access, graduate to a named tunnel with Cloudflare Access or another "
        "owner-approved auth layer.",
    ]


def public_link_preflight() -> dict[str, str] | None:
    if not os.path.isfile(SCRIPT_PATH):
        return {
            "code": "PUBLIC_LINK_SCRIPT_MISSING",
            "message": "Public link startup script is missing.",
        }
    if shutil.which("powershell.exe") is None:
        return {
            "code": "PUBLIC_LINK_POWERSHELL_MISSING",
            "message": "powershell.exe is required to start the public link tunnel script.",
        }
    if shutil.which("cloudflared") is None:
        return {
            "code": "PUBLIC_LINK_CLOUDFLARED_MISSING",
            "message": "cloudflared is required to create a Cloudflare Quick Tunnel.",
        }
    return None


def _job_id() -> str:
    return secrets.token_urlsafe(8)


def _update_start_job(
    job_id: str,
    *,
    status: str,
    phase: str,
    message: str,
    error: dict[str, str] | None = None,
) -> None:
    with _state_lock:
        if _start_job is None or _start_job.get("id") != job_id:
            return
        _start_job.update({
            "status": status,
            "phase": phase,
            "message": message,
            "updatedAt": _now_iso(),
            "error": error,
        })


def _revoke_quick_tunnel(job_id: str | None) -> dict[str, str] | None:
    """Revoke an ended job's codes/sessions; teardown never depends on it.

    Returns the structured error when the revocation did not persist.
    """
    try:
        if job_id:
            session_store.revoke_job(job_id)
        else:
            session_store.revoke_channel(QUICK_TUNNEL_CHANNEL)
    except RemoteSessionStateError as exc:
        logger.warning("Quick Tunnel revocation did not persist: %s", exc.code, exc_info=exc)
        return {"code": exc.code, "message": str(exc)}
    return None


def _release_start_job(job_id: str) -> None:
    """Drop the start reservation of a job that never launched."""
    global _start_job
    with _state_lock:
        if _start_job is not None and _start_job.get("id") == job_id:
            _start_job = None


def _is_current_job(job_id: str) -> bool:
    with _state_lock:
        return _start_job is not None and _start_job.get("id") == job_id


def _fail_start_job(job_id: str, code: str, message: str) -> None:
    _revoke_quick_tunnel(job_id)
    _update_start_job(
        job_id,
        status="error",
        phase="failed",
        message=message,
        error={"code": code, "message": message},
    )


def _terminate_start_process(process: Any) -> None:
    """Best-effort termination of an in-flight start subprocess (never raises)."""
    pid = getattr(process, "pid", None)
    if os.name == "nt" and isinstance(pid, int) and pid > 0:
        try:
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T", "/F"],
                capture_output=True,
                text=True,
                timeout=10,
            )
        except (OSError, subprocess.TimeoutExpired):
            pass
    try:
        process.terminate()
    except Exception:
        pass
    try:
        process.wait(timeout=5)
    except Exception:
        try:
            process.kill()
        except Exception:
            pass


def _run_script(
    command: list[str], *, job_id: str, timeout: float
) -> tuple[subprocess.Popen[str], str, str] | None:
    """Run the start script to completion; ``None`` if the job was cancelled first.

    Output is captured in files, not pipes: the long-running processes the
    script leaves behind inherit its handles, and a pipe would not reach EOF
    until they exit.
    """
    global _start_process
    with tempfile.TemporaryFile("w+", errors="replace") as out, tempfile.TemporaryFile(
        "w+", errors="replace"
    ) as err:
        process = subprocess.Popen(command, stdout=out, stderr=err, text=True)
        with _state_lock:
            cancelled = _start_job is None or _start_job.get("id") != job_id
            if not cancelled:
                _start_process = process
        if cancelled:
            _terminate_start_process(process)
            return None
        try:
            piped_out, piped_err = process.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            _terminate_start_process(process)
            raise
        finally:
            with _state_lock:
                if _start_process is process:
                    _start_process = None
        # communicate() yields None for a stream that was not a pipe.
        if piped_out is None:
            out.seek(0)
            piped_out = out.read()
        if piped_err is None:
            err.seek(0)
            piped_err = err.read()
        return process, piped_out, piped_err


def _stop_processes(processes: list[dict[str, Any]]) -> None:
    for process in reversed(processes):
        pid = process.get("pid")
        if not isinstance(pid, int):
            continue
        subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], capture_output=True, text=True, timeout=10)


def _cancel_expiry_timer() -> None:
    global _expiry_timer
    if _expiry_timer is not None:
        _expiry_timer.cancel()
        _expiry_timer = None


def _expire_active_tunnel_if_needed(job_id: str | None = None) -> None:
    """Tear down the active tunnel once its TTL passes (only *job_id*'s, if given)."""
    global _active_tunnel, _start_job
    with _state_lock:
        active = _active_tunnel
        if active is None:
            return
        active_job_id = active.get("jobId")
        if job_id is not None and active_job_id != job_id:
            return
        try:
            expires_at_epoch = float(active.get("expiresAtEpoch"))
        except (TypeError, ValueError):
            return
        if expires_at_epoch > time.time():
            return
        # Detach under the same lock as the check, so a newer job is never hit.
        _active_tunnel = None
        _start_job = None
        _cancel_expiry_timer()
    _revoke_quick_tunnel(active_job_id)
    _stop_processes(active.get("processes", []))


def _schedule_tunnel_expiry(job_id: str, expires_at_epoch: float) -> None:
    global _expiry_timer
    _cancel_expiry_timer()
    delay = max(0.0, expires_at_epoch - time.time())
    _expiry_timer = threading.Timer(delay, _expire_active_tunnel_if_needed, args=(job_id,))
    _expiry_timer.daemon = True
    _expiry_timer.start()


def _public_state(running: bool = False) -> dict[str, Any]:
    with _state_lock:
        active = dict(_active_tunnel) if _active_tunnel is not None else None
        job = dict(_start_job) if _start_job is not None else None

    if not running or active is None:
        starting = job is not None and job.get("status") == "starting"
        error = job.get("error") if job and job.get("status") == "error" else None
        status = "starting" if starting else "error" if error else "offline"
        return {
            "running": False,
            "tunnelUrl": None,
            "frontendUrl": None,
            "logDir": None,
            "processes": [],
            "startedAt": None,
            "warnings": _public_link_warnings(),
            "oneTimeUrl": None,
            "qrDataUrl": None,
            "starting": starting,
            "startJobId": job.get("id") if job else None,
            "phase": job.get("phase") if job else None,
            "message": job.get("message") if job else None,
            "error": error,
            **_remote_contract_fields(status=status, error=error),
        }
    expires_at_epoch = active.get("expiresAtEpoch")
    remaining_ttl_seconds = None
    if isinstance(expires_at_epoch, (int, float)):
        remaining_ttl_seconds = max(0, int(expires_at_epoch - time.time()))
    state = {
        "running": True,
        "tunnelUrl": active.get("tunnelUrl"),
        "frontendUrl": active.get("frontendUrl"),
        "logDir": active.get("logDir"),
        "processes": active.get("processes", []),
        "startedAt": active.get("startedAt"),
        "warnings": active.get("warnings", _public_link_warnings()),
        "oneTimeUrl": active.get("oneTimeUrl"),
        "oneTimeCode": active.get("oneTimeCode"),
        "qrDataUrl": active.get("qrDataUrl"),
        "expiresAt": active.get("expiresAt"),
        "codeExpiresAt": active.get("codeExpiresAt"),
        "remainingTtlSeconds": remaining_ttl_seconds,
        "starting": False,
        "startJobId": job.get("id") if job else None,
        "phase": "ready",
        "message": "Public link ready.",
        "error": None,
        **_remote_contract_fields(
            status="online",
            url=active.get("tunnelUrl"),
            one_time_code=active.get("oneTimeCode"),
            expires_at=active.get("expiresAt"),
            code_expires_at=active.get("codeExpiresAt"),
            qr=active.get("qrDataUrl"),
            remaining_ttl_seconds=remaining_ttl_seconds,
        ),
    }
    return state


def _parse_trailing_json(stdout: str) -> dict[str, Any]:
    decoder = json.JSONDecoder()
    for index, char in enumerate(stdout):
        if char != "{":
            continue
        try:
            value, _end = decoder.raw_decode(stdout[index:])
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict) and "tunnelUrl" in value:
            return value
    raise ValueError("Cloudflare tunnel script did not return a JSON object with tunnelUrl.")


def _parse_structured_tunnel_error(stderr: str, stdout: str) -> tuple[str, str] | None:
    """Find the PS1 script's ``{"ok": false, "errorCode": ...}`` object.

    Returns ``(errorCode, message)`` or ``None``.  No human-readable prose is
    inspected: only a JSON object carrying an explicit ``errorCode`` counts.
    """
    decoder = json.JSONDecoder()
    for blob in (stderr or "", stdout or ""):
        for index, char in enumerate(blob):
            if char != "{":
                continue
            try:
                value, _end = decoder.raw_decode(blob[index:])
            except json.JSONDecodeError:
                continue
            if not isinstance(value, dict):
                continue
            if value.get("ok") is not False:
                continue
            error_code = value.get("errorCode")
            if not isinstance(error_code, str) or not error_code:
                continue
            message = value.get("message")
            return error_code, str(message) if message is not None else ""
    return None


def _normalize_processes(processes: Any) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    if not isinstance(processes, list):
        return normalized
    for item in processes:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "process")
        try:
            pid = int(item.get("pid"))
        except (TypeError, ValueError):
            continue
        normalized.append({"name": name, "pid": pid})
    return normalized


def _start_command(
    frontend_port: int,
    backend_port: int,
    wait_seconds: int,
    session_token: str | None = None,
    one_time_code: str | None = None,
    code_expires_at: float | None = None,
    issued_at: float | None = None,
) -> list[str]:
    cmd: list[str] = [
        "powershell.exe",
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        str(SCRIPT_PATH),
        "-FrontendMode",
        "stable",
        "-FrontendPort",
        str(frontend_port),
        "-BackendPort",
        str(backend_port),
        "-TunnelUrlWaitSeconds",
        str(wait_seconds),
    ]
    if session_token is not None:
        cmd.extend(["-SessionToken", session_token])
    if one_time_code is not None:
        cmd.extend(["-OneTimeCode", one_time_code])
    if code_expires_at is not None:
        cmd.extend(["-CodeExpiresAt", str(int(code_expires_at))])
    if issued_at is not None:
        cmd.extend(["-IssuedAt", f"{issued_at:.6f}"])
    return cmd


def _generate_qr_data_url(text: str) -> str | None:
    """Encode *text* into a QR code and return a data:image/png URL, or None."""
    try:
        import qrcode  # noqa: F811
    except ImportError:
        return None
    img = qrcode.make(text)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _sse_frame(event_type: str, data: dict[str, Any]) -> str:
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    return f"event: {event_type}\ndata: {text}\n\n"


def _run_start_job(
    job_id: str,
    command: list[str],
    wait_seconds: int,
    one_time_code: str,
    *,
    tunnel_expires_at: float,
    code_expires_at: float,
) -> None:
    global _active_tunnel

    _update_start_job(
        job_id,
        status="starting",
        phase="launching",
        message="Starting the stable mobile stack and Cloudflare tunnel.",
    )
    try:
        if not _is_current_job(job_id):
            _revoke_quick_tunnel(job_id)
            return
        _update_start_job(
            job_id,
            status="starting",
            phase="waiting_for_tunnel",
            message="Waiting for Cloudflare to return a tunnel URL.",
        )
        result = _run_script(command, job_id=job_id, timeout=wait_seconds + START_OVERHEAD_SECONDS)
    except subprocess.TimeoutExpired:
        _fail_start_job(job_id, "PUBLIC_LINK_START_TIMEOUT", "Timed out waiting for Cloudflare tunnel URL.")
        return
    except OSError as exc:
        _fail_start_job(job_id, "PUBLIC_LINK_START_FAILED", str(exc))
        return
    if result is None:
        _revoke_quick_tunnel(job_id)
        return
    process, stdout, stderr = result

    if process.returncode != 0:
        detail = (stderr or "").strip() or (stdout or "").strip() or "Cloudflare tunnel script failed."
        error_code = "PUBLIC_LINK_START_FAILED"
        parsed_error = _parse_structured_tunnel_error(stderr or "", stdout or "")
        if parsed_error is not None:
            ps1_code, ps1_message = parsed_error
            error_code = PS1_ERROR_CODE_MAP.get(ps1_code, "PUBLIC_LINK_START_FAILED")
            if ps1_message.strip():
                detail = ps1_message.strip()
        _fail_start_job(job_id, error_code, detail)
        return

    try:
        script_payload = _parse_trailing_json(stdout or "")
    except ValueError as exc:
        _fail_start_job(job_id, "PUBLIC_LINK_OUTPUT_INVALID", str(exc))
        return

    tunnel_url = script_payload.get("tunnelUrl")
    if not isinstance(tunnel_url, str) or not tunnel_url.startswith("https://"):
        _fail_start_job(job_id, "PUBLIC_LINK_OUTPUT_INVALID", "Cloudflare tunnel script returned an invalid tunnelUrl.")
        return

    processes = _normalize_processes(script_payload.get("processes"))
    one_time_url = f"{tunnel_url}/link?code={one_time_code}"
    qr_data_url = _generate_qr_data_url(one_time_url)

    state: dict[str, Any] = {
        "jobId": job_id,
        "tunnelUrl": tunnel_url,
        "frontendUrl": script_payload.get("frontendUrl"),
        "logDir": script_payload.get("logDir"),
        "processes": processes,
        "startedAt": _now_iso(),
        "expiresAtEpoch": tunnel_expires_at,
        "expiresAt": _iso_from_epoch(tunnel_expires_at),
        "warnings": _public_link_warnings(),
        "oneTimeUrl": one_time_url,
        "oneTimeCode": one_time_code,
        "codeExpiresAtEpoch": code_expires_at,
        "codeExpiresAt": _iso_from_epoch(code_expires_at),
        "qrDataUrl": qr_data_url,
    }

    aborted = False
    with _state_lock:
        if _start_job is None or _start_job.get("id") != job_id:
            aborted = True
        else:
            _active_tunnel = state
            _start_job.update({
                "status": "ready",
                "phase": "ready",
                "message": "Public link ready.",
                "updatedAt": _now_iso(),
                "error": None,
            })
            _schedule_tunnel_expiry(job_id, tunnel_expires_at)
    if aborted:
        _revoke_quick_tunnel(job_id)
        if processes:
            _stop_processes(processes)


def public_link_status() -> APIResponse[dict[str, Any]]:
    _expire_active_tunnel_if_needed()
    return APIResponse.success(_public_state(_active_tunnel is not None))


async def stream_events() -> AsyncIterator[str]:
    while True:
        _expire_active_tunnel_if_needed()
        state = _public_state(_active_tunnel is not None)
        if state.get("error"):
            yield _sse_frame("error", state)
            return
        if state.get("running"):
            yield _sse_frame("ready", state)
            return
        yield _sse_frame("status", state)
        if not state.get("starting"):
            return
        await asyncio.sleep(EVENT_POLL_SECONDS)


def _cancelled_job_state(job_id: str) -> dict[str, Any]:
    """Offline response scoped to *job_id* when it was cancelled/superseded.

    Never returns another job's ``startJobId`` to a superseded start caller,
    so a late cancel on the old request can never target a newer job.
    """
    return {
        "running": False,
        "tunnelUrl": None,
        "frontendUrl": None,
        "logDir": None,
        "processes": [],
        "startedAt": None,
        "warnings": _public_link_warnings(),
        "oneTimeUrl": None,
        "qrDataUrl": None,
        "starting": False,
        "startJobId": job_id,
        "phase": None,
        "message": None,
        "error": None,
        **_remote_contract_fields(status="offline", error=None),
    }


def start_public_link(
    body: dict[str, Any] | None = None,
) -> APIResponse[dict[str, Any]] | JSONResponse:
    global _start_job

    payload = body if isinstance(body, dict) else {}

    if _ops_disabled():
        return _error(403, "PUBLIC_LINK_OPS_DISABLED", "Public link controls are disabled for this backend process.")

    if not _body_bool(payload, "accept_risk", "acceptRisk"):
        return _error(400, "PUBLIC_LINK_RISK_ACK_REQUIRED", "Explicit public exposure acknowledgement is required.")

    frontend_port = _ranged_int(
        payload, "frontend_port", "frontendPort", default=DEFAULT_FRONTEND_PORT, maximum=MAX_PORT
    )
    backend_port = _ranged_int(
        payload, "backend_port", "backendPort", default=DEFAULT_BACKEND_PORT, maximum=MAX_PORT
    )
    wait_seconds = _ranged_int(
        payload, "wait_seconds", "waitSeconds", default=DEFAULT_WAIT_SECONDS, maximum=MAX_WAIT_SECONDS
    )
    if frontend_port is None or backend_port is None or wait_seconds is None:
        return _error(
            400,
            "PUBLIC_LINK_INVALID_PARAMS",
            f"Ports must be 1..{MAX_PORT} and wait_seconds 1..{MAX_WAIT_SECONDS}.",
        )
    code_expiry = _body_int(payload, "code_expiry", "codeExpiry", default=DEFAULT_CODE_EXPIRY)
    tunnel_ttl = _body_int(
        payload,
        "tunnel_ttl_seconds",
        "tunnelTtlSeconds",
        default=DEFAULT_TUNNEL_TTL_SECONDS,
    )

    _expire_active_tunnel_if_needed()

    # Check and reserve in one critical section: two concurrent starts can
    # never both launch.
    job_id = _job_id()
    with _state_lock:
        running = _active_tunnel is not None
        starting = _start_job is not None and _start_job.get("status") == "starting"
        if not running and not starting:
            now = _now_iso()
            _start_job = {
                "id": job_id,
                "status": "starting",
                "phase": "queued",
                "message": "Public link start requested.",
                "startedAt": now,
                "updatedAt": now,
                "error": None,
            }
    if running or starting:
        return APIResponse.success(_public_state(running))

    try:
        _launch_start_job(
            job_id,
            frontend_port=frontend_port,
            backend_port=backend_port,
            wait_seconds=wait_seconds,
            code_expiry=code_expiry,
            tunnel_ttl=tunnel_ttl,
        )
    except RemoteSessionStateError as exc:
        _release_start_job(job_id)
        logger.warning("Public link start could not mint a pairing code: %s", exc.code, exc_info=exc)
        return _error(503, exc.code, "远程会话状态不可用，公开链接未启动，请稍后重试。")
    except BaseException:
        _release_start_job(job_id)
        raise
    with _state_lock:
        still_mine = _start_job is not None and _start_job.get("id") == job_id
        active_mine = _active_tunnel is not None and _active_tunnel.get("jobId") == job_id
    if not still_mine and not active_mine:
        return APIResponse.success(_cancelled_job_state(job_id))
    return APIResponse.success(_public_state(active_mine))


def _launch_start_job(
    job_id: str,
    *,
    frontend_port: int,
    backend_port: int,
    wait_seconds: int,
    code_expiry: int,
    tunnel_ttl: int,
) -> None:
    """Preflight, mint the job's pairing code and start its worker thread."""
    preflight_error = public_link_preflight()
    if preflight_error is not None:
        _update_start_job(
            job_id,
            status="error",
            phase="preflight_failed",
            message=preflight_error["message"],
            error=preflight_error,
        )
        return

    # Always generate a fresh session token, one-time code, and absolute expiry.
    session_token = secrets.token_urlsafe(32)
    # Taken before minting: a revocation racing this start then covers it.
    issued_at = time.time()
    tunnel_expires_at = issued_at + tunnel_ttl
    one_time_code, code_expires_at = session_store.mint_pairing_code(
        channel=QUICK_TUNNEL_CHANNEL,
        origin="",
        ttl_seconds=code_expiry,
        session_ttl_seconds=tunnel_ttl,
        job_id=job_id,
    )
    # A stop that landed before the mint had nothing to revoke yet.
    if not _is_current_job(job_id):
        _revoke_quick_tunnel(job_id)
        return

    command = _start_command(
        frontend_port,
        backend_port,
        wait_seconds,
        session_token=session_token,
        one_time_code=one_time_code,
        code_expires_at=code_expires_at,
        issued_at=issued_at,
    )
    thread = threading.Thread(
        target=_run_start_job,
        args=(job_id, command, wait_seconds, one_time_code),
        kwargs={
            "tunnel_expires_at": tunnel_expires_at,
            "code_expires_at": code_expires_at,
        },
        name=f"public-link-start-{job_id}",
        daemon=True,
    )
    thread.start()


def stop_tunnel(job_id: str | None = None) -> dict[str, Any]:
    """Stop the active/starting tunnel, optionally scoped to *job_id*.

    When *job_id* is supplied, only a matching active/starting job is stopped;
    a stale stop request for an older job never kills a newer job.
    """
    global _active_tunnel, _start_job, _start_process

    _expire_active_tunnel_if_needed()
    revocation_error: dict[str, str] | None = None
    should_stop = False
    active: dict[str, Any] | None = None
    start_process: Any = None
    with _state_lock:
        active = dict(_active_tunnel) if _active_tunnel is not None else None
        job = dict(_start_job) if _start_job is not None else None
        current_job_id = job.get("id") if job is not None else None
        if current_job_id is None and active is not None:
            current_job_id = active.get("jobId") or active.get("id")
        is_starting = job is not None and job.get("status") == "starting"
        start_process = _start_process if is_starting else None
        matches = not job_id or current_job_id == job_id
        if matches and (active is not None or is_starting):
            should_stop = True
            _active_tunnel = None
            _start_job = None
            _start_process = None
            _cancel_expiry_timer()

    if should_stop:
        revocation_error = _revoke_quick_tunnel(current_job_id)
        if active is not None:
            _stop_processes(active.get("processes", []))
        if start_process is not None:
            _terminate_start_process(start_process)

    state = _public_state(_active_tunnel is not None)
    if revocation_error is not None:
        # The tunnel is down, but do not present that as a clean revocation.
        state["error"] = revocation_error
    return state


def stop_public_link(
    body: dict[str, Any] | None = None,
) -> APIResponse[dict[str, Any]] | JSONResponse:
    if _ops_disabled():
        return _error(403, "PUBLIC_LINK_OPS_DISABLED", "Public link controls are disabled for this backend process.")
    job_id = _body_str(body, "jobId", "job_id")
    return APIResponse.success(stop_tunnel(job_id=job_id))


# Concise lifecycle aliases for callers importing the state machine directly.
def start(body: dict[str, Any] | None = None) -> APIResponse[dict[str, Any]] | JSONResponse:
    return start_public_link(body)


def stop(job_id: str | None = None) -> dict[str, Any]:
    return stop_tunnel(job_id=job_id)


def status() -> APIResponse[dict[str, Any]]:
    return public_link_status()


def events() -> AsyncIterator[str]:
    return stream_events()


__all__ = [
    "DEFAULT_WAIT_SECONDS",
    "EVENT_POLL_SECONDS",
    "PS1_ERROR_CODE_MAP",
    "QUICK_TUNNEL_CHANNEL",
    "REMOTE_LINK_SCHEMA_VERSION",
    "SCRIPT_PATH",
    "events",
    "public_link_preflight",
    "public_link_status",
    "start",
    "start_public_link",
    "status",
    "stop",
    "stop_public_link",
    "stop_tunnel",
    "stream_events",
]
