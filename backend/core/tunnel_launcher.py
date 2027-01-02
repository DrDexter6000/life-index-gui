"""Allowlisted process launcher helpers for remote transport channels.

Kept deliberately small and testable: the only subprocess surface is a
``tailscale status --json`` probe (best-effort, never raises) plus pure
validation/QR helpers.  Nothing here starts a long-lived server process —
actual listener startup stays with the lead/operator scripts.
"""

from __future__ import annotations

import base64
import io
import json
import shutil
import subprocess
from urllib.parse import urlsplit

#: Short probe budget for ``tailscale status --json`` (seconds).
_TAILSCALE_PROBE_TIMEOUT = 3.0


def _run_tailscale_json(args: list[str]) -> object | None:
    """Run ``tailscale <args>`` with short timeout and no console flash."""
    binary = shutil.which("tailscale")
    if binary is None:
        return None
    run_kwargs: dict[str, object] = {
        "capture_output": True,
        "timeout": _TAILSCALE_PROBE_TIMEOUT,
    }
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if creationflags:
        run_kwargs["creationflags"] = creationflags
    try:
        completed = subprocess.run([binary, *args], **run_kwargs)
    except (OSError, subprocess.TimeoutExpired):
        return None
    if completed.returncode != 0:
        return None
    try:
        return json.loads(completed.stdout.decode("utf-8", errors="replace"))
    except (UnicodeDecodeError, ValueError):
        return None


def detect_tailscale_serve_https_url() -> str | None:
    """Best-effort detection of the tailnet HTTPS origin for this machine.

    Runs ``tailscale status --json`` (only when the binary exists on PATH)
    with a 3-second timeout and never raises: any spawn/parse failure
    returns ``None``.  Returns ``https://<DNSName>`` (trailing dot stripped)
    only when MagicDNS is active for the tailnet, else ``None``.
    """
    payload = _run_tailscale_json(["status", "--json"])
    if payload is None:
        return None
    return _extract_https_origin(payload)


def detect_tailscale_serve_configured() -> bool:
    """Best-effort check that ``tailscale serve`` actually has an HTTPS Web listener.

    Runs ``tailscale serve status --json`` (only when the binary exists on
    PATH) with a 3-second timeout and never raises.  Returns ``True`` only
    when the probe exits 0 and the parsed JSON object carries a non-empty
    ``Web`` mapping with at least one non-empty ``Handlers`` entry; raw
    TCP-only configs, ``No serve config``, ``{}``, and ``{"Web": {}}`` all
    return ``False``.
    """
    payload = _run_tailscale_json(["serve", "status", "--json"])
    if payload is None:
        return False
    return _has_tailscale_serve_listeners(payload)


def _has_tailscale_serve_listeners(payload: object) -> bool:
    """True when a serve status payload serves HTTPS :443 for '/' or '/link'."""
    if not isinstance(payload, dict):
        return False
    web = payload.get("Web")
    if not isinstance(web, dict) or not web:
        return False
    for host_port, host_cfg in web.items():
        if not isinstance(host_port, str) or not host_port.endswith(":443"):
            continue
        if not isinstance(host_cfg, dict):
            continue
        handlers = host_cfg.get("Handlers")
        if isinstance(handlers, dict) and ("/" in handlers or "/link" in handlers):
            return True
    return False


def _extract_https_origin(payload: object) -> str | None:
    """Extract ``https://<DNSName>`` from a tailscale status payload."""
    if not isinstance(payload, dict):
        return None
    self_map = payload.get("Self")
    if not isinstance(self_map, dict):
        return None
    dns_name = self_map.get("DNSName")
    if not isinstance(dns_name, str) or not dns_name.strip():
        return None
    magic_suffix = payload.get("MagicDNSSuffix")
    if not isinstance(magic_suffix, str) or not magic_suffix.strip():
        current_tailnet = payload.get("CurrentTailnet")
        magic_suffix = (
            current_tailnet.get("MagicDNSSuffix")
            if isinstance(current_tailnet, dict)
            else None
        )
        if not isinstance(magic_suffix, str) or not magic_suffix.strip():
            return None
    host = dns_name.strip().rstrip(".")
    if not host:
        return None
    return f"https://{host}"


def validate_custom_https_origin(url: str) -> str:
    """Validate and normalize a user-supplied remote HTTPS origin.

    Requires a strict ``https://`` scheme, a non-empty host, a port (when given)
    in 1..65535, and no credentials/path/query — ``http://`` raises
    ``ValueError``.  Returns the
    origin without a trailing slash (``https://my.host.ts.net/`` →
    ``https://my.host.ts.net``).
    """
    if not isinstance(url, str) or not url.strip():
        raise ValueError("origin must be a non-empty https:// URL")
    parts = urlsplit(url.strip())
    if parts.scheme != "https":
        raise ValueError(f"origin must use the https:// scheme, got {url!r}")
    if not parts.hostname:
        raise ValueError(f"origin must include a host, got {url!r}")
    if "@" in parts.netloc:
        raise ValueError("origin must not carry credentials")
    try:
        port = parts.port  # urlsplit validates the port only when it is read
    except ValueError:
        port = 0
    if port == 0:
        raise ValueError(f"origin port must be between 1 and 65535, got {url!r}")
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        raise ValueError(
            f"origin must be scheme + host[:port] only, got {url!r}"
        )
    return f"https://{parts.netloc}"


def generate_pairing_qr_data_url(url: str) -> str:
    """Render *url* as a PNG ``data:image/png;base64,…`` QR code.

    Uses the ``qrcode`` package (already a backend dependency); the import
    is lazy so importing this module stays cheap.
    """
    import qrcode

    image = qrcode.make(url)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    encoded = base64.b64encode(buffer.getvalue()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


__all__ = [
    "detect_tailscale_serve_configured",
    "detect_tailscale_serve_https_url",
    "generate_pairing_qr_data_url",
    "validate_custom_https_origin",
]
