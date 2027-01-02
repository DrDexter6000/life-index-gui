"""Pytest shared configuration and sandbox safety guards for backend tests.

Enforces three non-negotiable test invariants:
1. Production data isolation: every test process runs with
   ``LIFE_INDEX_VALIDATION_MODE=1``, ``LIFE_INDEX_NO_NET=1``, and an isolated
   temporary ``LIFE_INDEX_DATA_DIR`` so no test can ever read/mutate the
   owner's real ``~/Documents/Life-Index`` archive or trigger outbound weather
   network calls.
2. Real-CLI contract test guard: if ``LIFE_INDEX_CLI`` is not set and
   ``life-index`` is not on ``PATH``, skip real-CLI tests across both
   ``test_real_*.py``, ``backend/tests/contract/``, and ``test_real_cli_*``
   items with a clear reason.
3. CLI compatibility isolation: the shared ``CLIRunner`` compatibility gate
   caches positive ``version`` probes process-wide; every test starts (and
   ends) with an empty cache so no test can inherit another test's verdict.
"""

from __future__ import annotations

import os
from pathlib import Path
import shutil

import pytest

from backend.core.cli_runner import clear_compatibility_cache
from backend.features.remote.session_store import reset_for_tests as reset_remote_sessions


@pytest.fixture(autouse=True)
def _enforce_isolated_sandbox_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    """Guarantee every test runs in isolated, offline validation mode."""
    sandbox_dir = tmp_path / "life-index-sandbox"
    sandbox_dir.mkdir(parents=True, exist_ok=True)
    monkeypatch.setenv("LIFE_INDEX_VALIDATION_MODE", "1")
    monkeypatch.setenv("LIFE_INDEX_NO_NET", "1")
    monkeypatch.setenv("LIFE_INDEX_DATA_DIR", str(sandbox_dir))
    monkeypatch.delenv("LIFE_INDEX_DEFAULT_LOCATION", raising=False)
    monkeypatch.delenv("LIFE_INDEX_SEARCH_LEVEL", raising=False)
    # A developer-shell override would point the session-store reset below at
    # their real remote session file.
    monkeypatch.delenv("LIFE_INDEX_REMOTE_STATE_PATH", raising=False)


@pytest.fixture(autouse=True)
def _clear_cli_compatibility_cache() -> None:
    """No test may leak cached CLI compatibility state to another test."""
    clear_compatibility_cache()
    yield
    clear_compatibility_cache()


@pytest.fixture(autouse=True)
def _reset_remote_session_store(_enforce_isolated_sandbox_env: None) -> None:
    """No test may leak pairing codes, sessions, or env-code usage."""
    reset_remote_sessions()
    yield
    reset_remote_sessions()


def _is_real_cli_test(item: pytest.Item) -> bool:
    rel_parts = item.path.parts
    if "contract" in rel_parts and "tests" in rel_parts:
        return True
    if item.path.name.startswith("test_real_") and item.path.name.endswith(".py"):
        return True
    if item.name.startswith("test_real_cli_"):
        return True
    return False


def pytest_collection_modifyitems(config, items):  # noqa: ANN001
    """Guard real-CLI contract tests unless explicitly enabled or configured."""
    cli_env = os.environ.get("LIFE_INDEX_CLI")
    explicit_opt_in = os.environ.get("LIFE_INDEX_RUN_REAL_CLI_TESTS") == "1"
    cli_on_path = shutil.which("life-index") is not None

    if cli_env or (explicit_opt_in and cli_on_path):
        return

    for item in items:
        if _is_real_cli_test(item):
            item.add_marker(
                pytest.mark.skip(
                    reason=(
                        "Real CLI contract tests run when LIFE_INDEX_CLI or "
                        "LIFE_INDEX_RUN_REAL_CLI_TESTS=1 is set (e.g. .dev/test-backend.ps1) "
                        "and execute strictly in LIFE_INDEX_VALIDATION_MODE=1 sandbox."
                    )
                )
            )
