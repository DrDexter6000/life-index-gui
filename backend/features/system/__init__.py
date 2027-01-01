"""System feature package — CLI v2.0.0 handshake & desktop-only config posture."""

from __future__ import annotations

from backend.features.system.router import get_cli_runner, router

__all__ = ["get_cli_runner", "router"]
