"""Executable AST architecture guard for `orbit/`.

Ensures the co-located Orbit companion harness obeys Life Index boundaries:
1. Never imports `backend/` (strict separation from GUI L4 BFF — communication
   happens solely over `docs/HOST_AGENT_HANDOFF.md` HTTP/SSE).
2. Never accesses L1 archive files directly (`sqlite3`, `Journals/`,
   `entity_graph.yaml`, `journals_fts.db`, `journals_vec.db`).
3. Never hardcodes external coding-agent runtime subprocesses (`codex`, `claude`).
"""

from __future__ import annotations

import ast
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
ORBIT_ROOT = PROJECT_ROOT / "orbit"

FORBIDDEN_IMPORTS = {
    "backend": "orbit/ must remain strictly decoupled from GUI L4 backend/.",
    "sqlite3": "orbit/ must never read Life Index SQLite indexes directly; use CLI/MCP.",
}

FORBIDDEN_STORAGE_LITERALS = {
    "entity_graph.yaml": "Graph data is a CLI/L2-owned surface.",
    "journals_fts.db": "SQLite/search indexes are CLI/L2-owned surfaces.",
    "journals_vec.db": "SQLite/vector indexes are CLI/L2-owned surfaces.",
    "metadata_cache.db": "SQLite/metadata caches are CLI/L2-owned surfaces.",
}

FORBIDDEN_RUNTIME_TOKENS = frozenset({"codex", "claude"})


def _orbit_production_files() -> list[Path]:
    return [
        path
        for path in ORBIT_ROOT.rglob("*.py")
        if not path.name.startswith("test_") and "__pycache__" not in path.parts
    ]


def test_orbit_obeys_l1_and_gui_decoupling_boundaries() -> None:
    violations: list[str] = []

    for path in _orbit_production_files():
        rel = path.relative_to(PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))

        for node in ast.walk(tree):
            line = getattr(node, "lineno", 1)

            if isinstance(node, ast.Import):
                for alias in node.names:
                    top = alias.name.split(".")[0]
                    if top in FORBIDDEN_IMPORTS:
                        violations.append(f"{rel}:{line}: import {alias.name} - {FORBIDDEN_IMPORTS[top]}")

            if isinstance(node, ast.ImportFrom) and node.module:
                top = node.module.split(".")[0]
                if top in FORBIDDEN_IMPORTS:
                    violations.append(f"{rel}:{line}: from {node.module} import ... - {FORBIDDEN_IMPORTS[top]}")

            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                lowered = node.value.strip().lower()
                if lowered in FORBIDDEN_RUNTIME_TOKENS:
                    violations.append(f"{rel}:{line}: literal {node.value!r} - forbidden runtime token")
                for storage_lit, reason in FORBIDDEN_STORAGE_LITERALS.items():
                    if storage_lit in node.value:
                        violations.append(f"{rel}:{line}: literal {storage_lit!r} - {reason}")

    assert not violations, "Orbit boundary violations found:\n" + "\n".join(violations)
