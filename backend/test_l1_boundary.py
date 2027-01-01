"""Executable architecture gates for GUI/backend L1 access boundaries."""

from __future__ import annotations

import ast
import re
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_ROOT = PROJECT_ROOT / "backend"

ALLOWLISTED_PRODUCTION_FILES = {
    Path("backend/config.py"),
}

FORBIDDEN_IMPORTS = {
    "sqlite3": "SQLite/user-data cache access belongs behind the CLI contract.",
    "fastapi.staticfiles": "Attachment/static-file serving needs a CLI-owned contract or documented R2 exception.",
}

FORBIDDEN_NAMES = {
    "FileResponse": "Direct file responses can bypass the CLI/backend contract.",
    "StaticFiles": "Static file mounts can bypass the CLI/backend contract.",
}

FORBIDDEN_CALL_NAMES = {
    "open": "Production backend code must not directly open user-data files.",
}

FORBIDDEN_CALL_ATTRS = {
    "exists": "Filesystem probes against user data must be CLI-mediated or explicitly excepted.",
    "is_dir": "Filesystem probes against user data must be CLI-mediated or explicitly excepted.",
    "is_file": "Filesystem probes against user data must be CLI-mediated or explicitly excepted.",
    "read_bytes": "Production backend code must not directly read user-data files.",
    "read_text": "Production backend code must not directly read user-data files.",
    "write_bytes": "Production backend code must not directly mutate user-data files.",
    "write_text": "Production backend code must not directly mutate user-data files.",
}

FORBIDDEN_STORAGE_LITERALS = {
    "entity_graph.yaml": "Graph data is a CLI/L2-owned surface.",
    "journals_fts.db": "SQLite/search indexes are CLI/L2-owned surfaces.",
    "journals_vec.db": "SQLite/vector indexes are CLI/L2-owned surfaces.",
    "metadata_cache.db": "SQLite/metadata caches are CLI/L2-owned surfaces.",
    "rollback-manifest.json": "Rollback manifests are CLI-internal surfaces.",
    "import-jobs": "Import job storage is CLI-internal surface.",
}

SUBPROCESS_ALLOWLIST = {
    "backend/adapter/cli_adapter.py",
    "backend/core/cli_runner.py",
    "backend/routers/public_link.py",
    "backend/core/tunnel_launcher.py",
}

HTTP_CLIENT_MODULES = {"httpx", "requests", "urllib.request"}

HTTP_CLIENT_ALLOWLIST_FILES = {
    "backend/routers/host_agent.py",
    # Pure transient geo/weather enrichment (zero L1 archive access, zero LLM calls).
    "backend/routers/geocode.py",
}
HTTP_CLIENT_ALLOWLIST_PREFIXES = (
    "backend/features/ask/",
)


def _is_http_client_allowed(relative_path: str) -> bool:
    return relative_path in HTTP_CLIENT_ALLOWLIST_FILES or relative_path.startswith(
        HTTP_CLIENT_ALLOWLIST_PREFIXES
    )


def _is_forbidden_http_module(module: str | None) -> bool:
    if not module:
        return False
    return module in HTTP_CLIENT_MODULES or module.split(".")[0] in {"httpx", "requests"}


def _production_python_files() -> list[Path]:
    files: list[Path] = []
    for path in BACKEND_ROOT.rglob("*.py"):
        relative_path = path.relative_to(PROJECT_ROOT)
        if path.name.startswith("test_"):
            continue
        if "__pycache__" in path.parts:
            continue
        if relative_path in ALLOWLISTED_PRODUCTION_FILES:
            continue
        files.append(path)
    return files


def test_backend_production_code_does_not_bypass_l1_contract() -> None:
    violations: list[str] = []

    for path in _production_python_files():
        relative_path = path.relative_to(PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))

        for node in ast.walk(tree):
            line = getattr(node, "lineno", 1)

            if isinstance(node, ast.Import):
                for alias in node.names:
                    message = FORBIDDEN_IMPORTS.get(alias.name)
                    if message:
                        violations.append(f"{relative_path}:{line}: import {alias.name} - {message}")
                    if alias.name == "subprocess" and relative_path not in SUBPROCESS_ALLOWLIST:
                        violations.append(
                            f"{relative_path}:{line}: import subprocess - subprocess is allowlisted only in CLI runner and tunnel launcher."
                        )
                    if _is_forbidden_http_module(alias.name) and not _is_http_client_allowed(relative_path):
                        violations.append(
                            f"{relative_path}:{line}: import {alias.name} - outbound HTTP clients are allowlisted only in the host-agent/ask relay."
                        )

            if isinstance(node, ast.ImportFrom) and node.module:
                message = FORBIDDEN_IMPORTS.get(node.module)
                if message:
                    violations.append(f"{relative_path}:{line}: from {node.module} import ... - {message}")
                if node.module == "subprocess" and relative_path not in SUBPROCESS_ALLOWLIST:
                    violations.append(
                        f"{relative_path}:{line}: from subprocess import ... - subprocess is allowlisted only in CLI runner and tunnel launcher."
                    )
                if _is_forbidden_http_module(node.module) and not _is_http_client_allowed(relative_path):
                    violations.append(
                        f"{relative_path}:{line}: from {node.module} import ... - outbound HTTP clients are allowlisted only in the host-agent/ask relay."
                    )

            if isinstance(node, ast.Name):
                message = FORBIDDEN_NAMES.get(node.id)
                if message:
                    violations.append(f"{relative_path}:{line}: {node.id} - {message}")

            if isinstance(node, ast.Call):
                if isinstance(node.func, ast.Name):
                    message = FORBIDDEN_CALL_NAMES.get(node.func.id)
                    if message:
                        violations.append(f"{relative_path}:{line}: {node.func.id}(...) - {message}")

                if isinstance(node.func, ast.Attribute):
                    message = FORBIDDEN_CALL_ATTRS.get(node.func.attr)
                    if message:
                        violations.append(f"{relative_path}:{line}: .{node.func.attr}(...) - {message}")

            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                for literal, message in FORBIDDEN_STORAGE_LITERALS.items():
                    if literal in node.value:
                        violations.append(f"{relative_path}:{line}: literal {literal!r} - {message}")

    assert not violations, "L1 boundary violations found:\n" + "\n".join(violations)


_CLI_SCHEMA_VERSION_RE = re.compile(r"^(?:m\d+\.[a-z0-9_.-]+\.v\d+|brief\.v\d+)$")


def _docstring_constant_ids(tree: ast.AST) -> set[int]:
    """Return ``id(node)`` for all docstring ``ast.Constant`` nodes in *tree*."""
    ids: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            if (
                node.body
                and isinstance(node.body[0], ast.Expr)
                and isinstance(node.body[0].value, ast.Constant)
                and isinstance(node.body[0].value.value, str)
            ):
                ids.add(id(node.body[0].value))
    return ids


def test_feature_packages_do_not_cross_import_siblings() -> None:
    """Feature packages under backend/features/<name> must be a flat sibling set."""
    features_root = BACKEND_ROOT / "features"
    if not features_root.is_dir():
        return

    violations: list[str] = []
    for path in features_root.rglob("*.py"):
        if path.name.startswith("test_") or "__pycache__" in path.parts:
            continue
        rel_parts = path.relative_to(features_root).parts
        if len(rel_parts) < 2:
            continue
        own_feature = rel_parts[0]
        relative_path = path.relative_to(PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))

        for node in ast.walk(tree):
            line = getattr(node, "lineno", 1)
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name.startswith("backend.features."):
                        parts = alias.name.split(".")
                        if len(parts) >= 3 and parts[2] != own_feature:
                            violations.append(
                                f"{relative_path}:{line}: forbidden sibling import {alias.name}"
                            )
            elif isinstance(node, ast.ImportFrom):
                if node.level >= 2:
                    violations.append(
                        f"{relative_path}:{line}: forbidden relative cross-package import (level={node.level}); use explicit backend.core/backend.models imports"
                    )
                elif node.module and node.module.startswith("backend.features."):
                    parts = node.module.split(".")
                    if len(parts) >= 3 and parts[2] != own_feature:
                        violations.append(
                            f"{relative_path}:{line}: forbidden sibling import from {node.module}"
                        )
                elif node.module == "backend.features":
                    for alias in node.names:
                        if alias.name != own_feature:
                            violations.append(
                                f"{relative_path}:{line}: forbidden sibling import {alias.name} from backend.features"
                            )

    assert not violations, "Cross-feature sibling imports found:\n" + "\n".join(violations)


def test_v1_schema_version_literals_live_only_in_contracts() -> None:
    """In v1.0 backend/core + backend/features code, CLI schema_version literals live ONLY in contracts.py."""
    violations: list[str] = []
    for subdir in ("core", "features"):
        root = BACKEND_ROOT / subdir
        if not root.is_dir():
            continue
        for path in root.rglob("*.py"):
            if path.name.startswith("test_") or "__pycache__" in path.parts:
                continue
            relative_path = path.relative_to(PROJECT_ROOT).as_posix()
            if relative_path == "backend/core/contracts.py":
                continue
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            doc_ids = _docstring_constant_ids(tree)
            for node in ast.walk(tree):
                if (
                    isinstance(node, ast.Constant)
                    and isinstance(node.value, str)
                    and id(node) not in doc_ids
                    and _CLI_SCHEMA_VERSION_RE.fullmatch(node.value)
                ):
                    line = getattr(node, "lineno", 1)
                    violations.append(
                        f"{relative_path}:{line}: schema_version literal {node.value!r} must be imported from backend.core.contracts"
                    )

    assert not violations, "Duplicate CLI schema_version literals found:\n" + "\n".join(violations)
