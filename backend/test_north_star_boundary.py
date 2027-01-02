"""Executable north-star boundary gate: the GUI must not embed model intelligence.

North star (CHARTER「北极星」APEX): Life Index = tools + Skills for agents;
intelligence — planning / multi-hop / reasoning / synthesis — belongs to the host
agent; the GUI is **presentation only** and reaches the agent through the
backend-mediated host-agent handoff interface. The GUI must therefore **never call an LLM
directly**. This gate fails if backend production code imports an LLM/model SDK.

This is the intelligence-boundary sibling of ``test_l1_boundary.py`` (the
data-access boundary). Together they machine-enforce "GUI = thin presentation
over CLI tools + host agent", which prose alone failed to hold.
"""

from __future__ import annotations

import ast
from pathlib import Path

import pytest

PROJECT_ROOT = Path(__file__).resolve().parents[1]
BACKEND_ROOT = PROJECT_ROOT / "backend"

# LLM / model SDKs the presentation-layer backend must never import. The GUI
# never calls a model directly; it forwards requests to the host-agent handoff
# interface and never falls back to a direct model call.
FORBIDDEN_LLM_MODULES = {
    "anthropic",
    "openai",
    "cohere",
    "mistralai",
    "ollama",
    "litellm",
    "llama_cpp",
    "google.generativeai",
    "google.genai",
    "vertexai",
    "transformers",
    "orbit",
}

FORBIDDEN_RUNTIME_CLI_TOKENS = frozenset({"codex", "claude"})

_REASON = (
    "GUI is presentation-only and must never call an LLM directly; route through "
    "the backend-mediated host-agent handoff interface (CHARTER north-star APEX)."
)

_RUNTIME_REASON = (
    "GUI backend must remain runtime-neutral and never embed hardcoded external "
    "agent runtime subprocess commands (codex/claude)."
)


def _production_python_files() -> list[Path]:
    files: list[Path] = []
    for path in BACKEND_ROOT.rglob("*.py"):
        if path.name.startswith("test_"):
            continue
        if "__pycache__" in path.parts:
            continue
        files.append(path)
    return files


def _forbidden_reason(module: str | None) -> str | None:
    if not module:
        return None
    top = module.split(".")[0]
    for forbidden in FORBIDDEN_LLM_MODULES:
        if module == forbidden or module.startswith(f"{forbidden}.") or (
            "." not in forbidden and top == forbidden
        ):
            return _REASON
    return None


def test_backend_does_not_call_llm_directly() -> None:
    violations: list[str] = []

    for path in _production_python_files():
        relative_path = path.relative_to(PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))

        for node in ast.walk(tree):
            line = getattr(node, "lineno", 1)

            if isinstance(node, ast.Import):
                for alias in node.names:
                    reason = _forbidden_reason(alias.name)
                    if reason:
                        violations.append(f"{relative_path}:{line}: import {alias.name} - {reason}")

            if isinstance(node, ast.ImportFrom) and node.module:
                reason = _forbidden_reason(node.module)
                if reason:
                    violations.append(
                        f"{relative_path}:{line}: from {node.module} import ... - {reason}"
                    )

            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                token = node.value.strip().lower()
                if token in FORBIDDEN_RUNTIME_CLI_TOKENS:
                    violations.append(
                        f"{relative_path}:{line}: literal {node.value!r} - {_RUNTIME_REASON}"
                    )

    assert not violations, "North-star boundary violations found:\n" + "\n".join(violations)


# ── Single CLI execution engine ───────────────────────────────────────────
#
# ARCH-1 retirement gate: the backend owns exactly one CLI execution engine
# (``backend.core.cli_runner.CLIRunner``), one ``CLIError`` class
# (``backend.core.errors.CLIError``) and one feature-sliced layout. The
# retired ``backend/adapter/`` duplicate engine must never come back.


def test_backend_adapter_directory_is_retired() -> None:
    """``backend/adapter/`` has no surviving source files on disk.

    Tolerates stale untracked ``__pycache__`` folders left behind by a developer's
    local ``git pull`` while failing immediately if any real file returns.
    """
    adapter_dir = BACKEND_ROOT / "adapter"
    surviving_files = (
        [
            p.relative_to(PROJECT_ROOT).as_posix()
            for p in adapter_dir.rglob("*")
            if p.is_file() and "__pycache__" not in p.parts
        ]
        if adapter_dir.exists()
        else []
    )
    assert not surviving_files, (
        "backend/adapter/ was retired (ARCH-1); the only CLI engine is "
        f"backend.core.cli_runner.CLIRunner. Found: {surviving_files}"
    )


def test_backend_routers_directory_is_retired() -> None:
    """``backend/routers/`` has no surviving source files on disk.

    ARCH-2 retired the legacy router package when all remote access moved into
    the unified ``backend/features/remote/`` feature slice.  Tolerate stale
    ``__pycache__`` folders while failing immediately if any real file returns.
    """
    routers_dir = BACKEND_ROOT / "routers"
    surviving_files = (
        [
            p.relative_to(PROJECT_ROOT).as_posix()
            for p in routers_dir.rglob("*")
            if p.is_file() and "__pycache__" not in p.parts
        ]
        if routers_dir.exists()
        else []
    )
    assert not surviving_files, (
        "backend/routers/ was retired (ARCH-2); remote access lives in "
        f"backend.features.remote. Found: {surviving_files}"
    )


def test_zero_backend_files_import_retired_public_link_modules() -> None:
    """No Python file under backend/ imports the retired public-link modules."""
    retired_prefixes = (
        "backend.routers",
        "backend.public_link_auth",
        "backend.features.public_link",
    )
    violations: list[str] = []
    for path in BACKEND_ROOT.rglob("*.py"):
        if "__pycache__" in path.parts:
            continue
        relative_path = path.relative_to(PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            line = getattr(node, "lineno", 1)
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if any(
                        alias.name == prefix or alias.name.startswith(f"{prefix}.")
                        for prefix in retired_prefixes
                    ):
                        violations.append(f"{relative_path}:{line}: import {alias.name}")
            if isinstance(node, ast.ImportFrom) and node.module:
                if any(
                    node.module == prefix or node.module.startswith(f"{prefix}.")
                    for prefix in retired_prefixes
                ):
                    violations.append(f"{relative_path}:{line}: from {node.module} import ...")
    assert not violations, (
        "Retired public-link module references found:\n" + "\n".join(violations)
    )


def test_zero_backend_files_import_the_retired_cli_adapter() -> None:
    """No Python file under backend/ imports CLIAdapter or backend.adapter."""
    violations: list[str] = []
    for path in BACKEND_ROOT.rglob("*.py"):
        if "__pycache__" in path.parts:
            continue
        relative_path = path.relative_to(PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            line = getattr(node, "lineno", 1)
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name == "backend.adapter" or alias.name.startswith(
                        "backend.adapter."
                    ):
                        violations.append(
                            f"{relative_path}:{line}: import {alias.name}"
                        )
            if isinstance(node, ast.ImportFrom) and node.module:
                if node.module == "backend.adapter" or node.module.startswith(
                    "backend.adapter."
                ):
                    violations.append(
                        f"{relative_path}:{line}: from {node.module} import ..."
                    )
            if (
                isinstance(node, ast.Name)
                and node.id == "CLIAdapter"
            ):
                violations.append(f"{relative_path}:{line}: reference to CLIAdapter")

    assert not violations, "Retired CLIAdapter/backend.adapter references found:\n" + "\n".join(
        violations
    )


def test_exactly_one_cli_error_class_exists_under_backend() -> None:
    """``class CLIError`` is defined exactly once: ``backend/core/errors.py``."""
    definitions: list[str] = []
    for path in BACKEND_ROOT.rglob("*.py"):
        if "__pycache__" in path.parts:
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.ClassDef) and node.name == "CLIError":
                definitions.append(path.relative_to(PROJECT_ROOT).as_posix())

    assert definitions == ["backend/core/errors.py"], (
        "CLIError must have exactly one definition (backend/core/errors.py); found: "
        f"{definitions}"
    )


# ── Unsupported CLI subcommand / directory-scan gates (retired from adapter tests) ──


def _backend_uses_no_unsupported_cli_subcommand(first_token: str) -> None:
    """No production backend code builds a CLI argv starting with *first_token*.

    There are no locked ``life-index stats`` / ``life-index get`` commands;
    dashboard statistics must be composed from supported read-only CLI
    surfaces (health, aggregate, search), and journal detail resolution goes
    through ``journal get``. Keyword-argument list literals (e.g.
    ``tags=["stats"]``) are excluded.
    """
    violations: list[str] = []
    for path in _production_python_files():
        relative_path = path.relative_to(PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))

        keyword_list_lines: set[int] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.keyword) and isinstance(node.value, ast.List):
                keyword_list_lines.add(node.value.lineno)

        for node in ast.walk(tree):
            if not (isinstance(node, ast.List) and node.elts):
                continue
            if node.lineno in keyword_list_lines:
                continue
            first = node.elts[0]
            if (
                isinstance(first, ast.Constant)
                and isinstance(first.value, str)
                and first.value == first_token
            ):
                violations.append(
                    f"{relative_path}:{node.lineno}: unsupported CLI subcommand {first_token!r}"
                )
    assert not violations, (
        f"Unsupported {first_token!r} CLI subcommand found:\n" + "\n".join(violations)
    )


def test_backend_does_not_construct_unsupported_stats_command() -> None:
    _backend_uses_no_unsupported_cli_subcommand("stats")


def test_backend_does_not_construct_unsupported_get_command() -> None:
    _backend_uses_no_unsupported_cli_subcommand("get")


def test_backend_does_not_perform_directory_scans() -> None:
    """Production backend never scans user-data directories.

    ``os.scandir``, ``os.listdir``, ``os.walk`` and ``Path.iterdir`` bypass
    CLI-mediated reads and are forbidden direct structural reads.
    """
    forbidden = {
        "scandir": "os.scandir is a direct directory scan.",
        "listdir": "os.listdir is a direct directory scan.",
        "walk": "os.walk is a direct directory scan.",
        "iterdir": "Path.iterdir is a direct directory scan.",
    }
    violations: list[str] = []
    for path in _production_python_files():
        relative_path = path.relative_to(PROJECT_ROOT).as_posix()
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                message = forbidden.get(node.func.attr)
                if message:
                    violations.append(
                        f"{relative_path}:{node.lineno}: .{node.func.attr}(...) - {message}"
                    )
    assert not violations, "Directory scan calls in production code:\n" + "\n".join(violations)


# core is the layer features build on: the dependency never points back.


def _features_imports(source: str, relative_path: str) -> list[str]:
    """Modules under ``backend.features`` that *source* imports, absolute or relative."""
    package = relative_path.split("/")[:-1]
    found: list[str] = []
    for node in ast.walk(ast.parse(source, filename=relative_path)):
        if isinstance(node, ast.Import):
            targets = [alias.name for alias in node.names]
        elif isinstance(node, ast.ImportFrom):
            parts = package[: len(package) - node.level + 1] if node.level else []
            base = ".".join([*parts, node.module] if node.module else parts)
            targets = [base, *(f"{base}.{alias.name}" for alias in node.names)]
        else:
            continue
        forbidden = [
            target
            for target in targets
            if target == "backend.features" or target.startswith("backend.features.")
        ]
        if forbidden:
            found.extend(forbidden if isinstance(node, ast.Import) else forbidden[:1])
    return found


@pytest.mark.parametrize(
    "statement",
    [
        "import backend.features.remote.auth",
        "from backend.features.remote.auth import auth_env_enabled",
        "from backend.features import remote",
        "from backend import features",
        "from ..features.remote import auth",
        "from .. import features",
        "def late():\n    from backend.features.remote import auth",
    ],
)
def test_core_import_gate_sees_every_import_form(statement: str) -> None:
    assert _features_imports(statement, "backend/core/security.py")


def test_core_never_imports_features() -> None:
    found = sorted(
        (path.relative_to(PROJECT_ROOT).as_posix(), module)
        for path in (BACKEND_ROOT / "core").rglob("*.py")
        for module in _features_imports(
            path.read_text(encoding="utf-8"), path.relative_to(PROJECT_ROOT).as_posix()
        )
    )
    assert found == [], f"backend/core must not import backend.features; found: {found}"


# ── Single host-path grammar ──────────────────────────────────────────────
#
# ARCH-4 retirement gate: host paths are detected and redacted in one module
# (``backend.core.host_paths``), and reader redaction goes by field meaning —
# never by a list of prose keys exempted from a redact-everything walk.


def _parse_backend(relative_path: str) -> ast.Module:
    return ast.parse((PROJECT_ROOT / relative_path).read_text(encoding="utf-8"))


def test_reader_prose_exemption_list_is_retired() -> None:
    tree = _parse_backend("backend/features/reader/router.py")
    names = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)}
    assert "_READER_USER_PROSE_KEYS" not in names


def test_security_delegates_host_path_detection_to_the_shared_grammar() -> None:
    tree = _parse_backend("backend/core/security.py")
    names = {node.id for node in ast.walk(tree) if isinstance(node, ast.Name)}
    assert not names & {"_WINDOWS_DRIVE_PATTERN", "_UNC_PATTERN", "_UNIX_ABSOLUTE_PATTERN"}
    imported_modules = {
        alias.name for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names
    }
    assert "re" not in imported_modules, "security.py must not define its own path regexes"
    assert any(
        isinstance(node, ast.ImportFrom)
        and node.module == "backend.core.host_paths"
        and "find_local_host_paths" in {alias.name for alias in node.names}
        for node in ast.walk(tree)
    )
