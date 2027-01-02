"""Executable architecture gates for GUI/backend L1 access boundaries."""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest


PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_ROOT = PROJECT_ROOT / "backend"

ALLOWLISTED_PRODUCTION_FILES = {
    Path("backend/config.py"),
}

#: The one production module (besides ``ALLOWLISTED_PRODUCTION_FILES``) that may
#: call a raw ``open``.  It stays subject to every other rule in this gate.
RAW_OS_OPEN_ALLOWLIST = {"backend/core/temp_io.py"}

#: Modules whose ``open`` sidesteps the builtin ``open`` rule.
RAW_OPEN_MODULES = {"os", "io", "codecs"}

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
    "backend/core/cli_runner.py",
    "backend/features/remote/tunnel.py",
    "backend/core/tunnel_launcher.py",
}

HTTP_CLIENT_MODULES = {"httpx", "requests", "urllib.request"}

HTTP_CLIENT_ALLOWLIST_FILES = {
    # Pure transient geo/weather enrichment (zero L1 archive access, zero LLM calls).
    "backend/features/geocode/router.py",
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


def _raw_open_violations(tree: ast.AST, relative_path: str) -> list[str]:
    """Detect direct/aliased/wildcard/Path file-open bypasses in production code.

    Flags ``os.open``, ``io.open``, ``codecs.open``, ``Path(...).open()``,
    ``from os|io|codecs import open|*``, and simple assignment rebindings
    (``m = os; m.open(...)``, ``f = open``). Inside ``RAW_OS_OPEN_ALLOWLIST``
    (``backend/core/temp_io.py``), ONLY ``os.open`` is permitted; ``io.open``,
    ``codecs.open``, ``Path.open()``, and wildcard imports remain forbidden.
    """
    allow_os_open = relative_path in RAW_OS_OPEN_ALLOWLIST

    module_aliases: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root in RAW_OPEN_MODULES and (alias.asname is None or alias.name == root):
                    module_aliases[alias.asname or root] = root

    # Follow simple assignment rebindings like ``m = os`` (fixed point).
    changed = True
    while changed:
        changed = False
        for node in ast.walk(tree):
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Name):
                target_mod = module_aliases.get(node.value.id)
                if target_mod:
                    for target in node.targets:
                        if isinstance(target, ast.Name) and target.id not in module_aliases:
                            module_aliases[target.id] = target_mod
                            changed = True

    reason = "raw file opens are allowlisted only via os.open in backend/core/temp_io.py."
    violations: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.level == 0 and node.module in RAW_OPEN_MODULES:
            for alias in node.names:
                if alias.name == "*":
                    violations.append(
                        f"{relative_path}:{node.lineno}: from {node.module} import * - {reason}"
                    )
                elif alias.name == "open":
                    if not (allow_os_open and node.module == "os"):
                        violations.append(
                            f"{relative_path}:{node.lineno}: from {node.module} import open - {reason}"
                        )
        elif (
            isinstance(node, ast.Attribute)
            and node.attr == "open"
            and isinstance(node.value, ast.Name)
            and node.value.id in module_aliases
        ):
            mod = module_aliases[node.value.id]
            if not (allow_os_open and mod == "os"):
                violations.append(
                    f"{relative_path}:{node.lineno}: {mod}.open - {reason}"
                )
        elif (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and node.func.attr == "open"
        ):
            # Catches ``Path(...).open(...)`` and any other ``.open(...)`` call.
            is_allowed_os_call = (
                allow_os_open
                and isinstance(node.func.value, ast.Name)
                and module_aliases.get(node.func.value.id) == "os"
            )
            if not is_allowed_os_call:
                violations.append(
                    f"{relative_path}:{node.lineno}: .open(...) - {reason}"
                )
        elif (
            isinstance(node, ast.Assign)
            and isinstance(node.value, ast.Name)
            and node.value.id == "open"
        ):
            violations.append(
                f"{relative_path}:{node.lineno}: open alias assignment - {reason}"
            )
    return violations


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
        violations.extend(_raw_open_violations(tree, relative_path))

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


@pytest.mark.parametrize(
    "source",
    [
        "import os\nos.open(p, os.O_RDONLY)",
        "import os as system\nsystem.open(p, 0)",
        "import os\nm = os\nm.open(p, 0)",
        "import os.path\nos.open(p, 0)",
        "import os\nopener = os.open",
        "from os import open",
        "from os import open as raw_open\nraw_open(p, 0)",
        "from os import *\nopener = open\nopener(p, 0)",
        "opener = open\nopener(p)",
        "from pathlib import Path\nPath('x').open('rb')",
        "import io\nio.open(p)",
        "from io import open as io_open",
        "import codecs\ncodecs.open(p)",
        "from codecs import open",
        "def late():\n    import os as _os\n    return _os.open(p, 0)",
    ],
)
def test_raw_open_gate_sees_every_form(source: str) -> None:
    assert _raw_open_violations(ast.parse(source), "backend/features/media/router.py")


def test_raw_open_gate_allows_other_os_calls_and_the_single_helper() -> None:
    benign = "import os\nos.close(fd)\nos.unlink(p)"
    assert _raw_open_violations(ast.parse(benign), "backend/core/cli_runner.py") == []
    raw = "import os\nos.open(p, 0)"
    assert _raw_open_violations(ast.parse(raw), "backend/core/temp_io.py") == []
    # Even inside temp_io.py, Path.open() and io.open() remain forbidden.
    assert _raw_open_violations(ast.parse("from pathlib import Path\nPath('x').open()"), "backend/core/temp_io.py")
    assert _raw_open_violations(ast.parse("import io\nio.open(p)"), "backend/core/temp_io.py")


def test_raw_open_allowlist_is_one_helper_still_covered_by_the_other_rules() -> None:
    assert RAW_OS_OPEN_ALLOWLIST == {"backend/core/temp_io.py"}
    scanned = {path.relative_to(PROJECT_ROOT).as_posix() for path in _production_python_files()}
    assert RAW_OS_OPEN_ALLOWLIST <= scanned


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
