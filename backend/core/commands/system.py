"""CLI v2.0.0 system/diagnostic command builders (pure, no subprocess)."""

from __future__ import annotations


def version_args() -> list[str]:
    """``version --json`` — startup handshake version probe."""
    return ["version", "--json"]


def health_args() -> list[str]:
    """``health --json`` — startup handshake health probe."""
    return ["health", "--json"]


def health_data_audit_args() -> list[str]:
    """``health --data-audit --json`` — read-only data diagnostics."""
    return ["health", "--data-audit", "--json"]


def index_check_args() -> list[str]:
    """``index --check --json`` — index health diagnostics."""
    return ["index", "--check", "--json"]


def index_rebuild_args(*, rebuild: bool = True) -> list[str]:
    """``index [--rebuild] --json`` — desktop-only index refresh or full rebuild."""
    args = ["index"]
    if rebuild:
        args.append("--rebuild")
    args.append("--json")
    return args


def verify_args() -> list[str]:
    """``verify --json`` — archive integrity diagnostics."""
    return ["verify", "--json"]


__all__ = [
    "health_args",
    "health_data_audit_args",
    "index_check_args",
    "index_rebuild_args",
    "verify_args",
    "version_args",
]
