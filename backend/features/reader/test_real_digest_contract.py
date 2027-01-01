"""Real CLI contract tests for ``GET /api/v1/reader/digest`` and ``POST /api/v1/reader/digest/link``.

Runs the real ``life-index`` CLI against an isolated ``tmp_path`` data dir so
the reader router is continuously verified against actual ``m16.digest.v1``
envelopes — never against invented mock shapes and never touching real user
data.
"""

from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.core.cli_runner import CLIRunner
from backend.features.reader import get_cli_runner, router


def _real_cli_command() -> str | None:
    configured = os.environ.get("LIFE_INDEX_CLI")
    if configured:
        return configured
    if os.environ.get("LIFE_INDEX_CLI_REPO"):
        return f'"{sys.executable}" -m tools'
    return "life-index" if shutil.which("life-index") else None


def _cli_repo_pythonpath() -> str | None:
    configured_repo = os.environ.get("LIFE_INDEX_CLI_REPO")
    if configured_repo:
        return str(Path(configured_repo))
    return None


def test_real_digest_contract_does_not_track_local_checkout_path():
    """Tracked tests must never embed developer-specific checkout paths."""
    source = Path(__file__).read_text(encoding="utf-8")
    legacy_helper_name = "".join(["_CLI", "_REPO", "_ROOT"])
    assert legacy_helper_name not in source


@pytest.mark.skipif(_real_cli_command() is None, reason="Life Index CLI is unavailable")
@pytest.mark.asyncio
async def test_real_cli_digest_show_and_link_end_to_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Real ``digest show`` + ``digest link`` pass through reader router cleanly."""
    monkeypatch.setenv("LIFE_INDEX_DATA_DIR", str(tmp_path))
    pythonpath = _cli_repo_pythonpath()
    if pythonpath:
        existing_pythonpath = os.environ.get("PYTHONPATH")
        monkeypatch.setenv(
            "PYTHONPATH",
            (
                f"{pythonpath}{os.pathsep}{existing_pythonpath}"
                if existing_pythonpath
                else pythonpath
            ),
        )

    command = _real_cli_command()
    assert command is not None
    runner = CLIRunner(command=command, timeout=30.0)

    # 1. Seed a real fragment on 2026-04-01 and a linking journal on 2026-04-02.
    await runner.run_write_json(
        [
            "fragment",
            "add",
            "--data",
            json.dumps(
                {
                    "text": "Walked by the lake in crisp morning air.",
                    "expressed_at": "2026-04-01T09:15:00+08:00",
                }
            ),
            "--json",
        ]
    )
    await runner.run_write_json(
        [
            "write",
            "--json",
            "--data",
            json.dumps(
                {
                    "title": "Next Day Reflection",
                    "date": "2026-04-02",
                    "content": "Thinking back on yesterday.",
                    "related_entries": ["Journals/2026/04/digest_2026-04-01.md"],
                }
            ),
        ]
    )

    # 2. Publish a real day digest via prepare -> write, then build index.
    prep = await runner.run_json(["digest", "prepare", "--date", "2026-04-01", "--json"])
    digest_write_payload = {
        "date": "2026-04-01",
        "title": "April First Digest",
        "abstract": "A calm morning walk by the lake.",
        "body": "# April First Digest\n\nMorning walk by the lake in crisp air.",
        "topic": ["life"],
        "mood": ["calm"],
        "tags": ["walk"],
        "people": ["Alice"],
        "location": "Hangzhou, China",
        "weather": "Sunny 18C",
        "project": "LifeIndex",
        "written_by": {"persona": "Alfred", "harness": "test", "model": "test-model"},
        "snapshot": prep["snapshot"],
    }
    await runner.run_write_json(
        ["digest", "write", "--data", json.dumps(digest_write_payload), "--json"]
    )
    await runner.run_write_json(["index", "--json"])

    # 3. Exercise the real FastAPI reader router against the real CLI runner.
    app = FastAPI()
    app.include_router(router, prefix="/api")
    app.dependency_overrides[get_cli_runner] = lambda: runner
    client = TestClient(app)

    show_resp = client.get("/api/v1/reader/digest", params={"date": "2026-04-01"})
    assert show_resp.status_code == 200, show_resp.text
    show_body = show_resp.json()
    assert show_body["ok"] is True
    data = show_body["data"]
    digest = data["digest"]
    assert digest["date"] == "2026-04-01"
    assert digest["revision"] == 1
    assert digest["file_sha256"]
    assert digest["descriptive"]["title"] == "April First Digest"
    assert "Morning walk by the lake" in digest["body"]
    assert len(digest["inputs"]) == 1
    assert "path" not in digest
    assert str(tmp_path) not in json.dumps(show_body)
    assert data["backlink_state"] == "linked"
    assert data["backlinked_by_items"][0]["display_label"] == "Next Day Reflection"

    # 3b. Read-only paginated digest list works end-to-end against real CLI.
    list_resp = client.get("/api/v1/reader/digests", params={"limit": 10, "offset": 0})
    assert list_resp.status_code == 200, list_resp.text
    list_data = list_resp.json()["data"]
    assert list_data["total"] == 1
    assert list_data["has_more"] is False
    assert list_data["items"][0]["display_label"] == "April First Digest"
    assert str(tmp_path) not in json.dumps(list_data)

    # 4. Mutate links using the optimistic-concurrency preconditions from digest show.
    link_resp = client.post(
        "/api/v1/reader/digest/link",
        json={
            "date": "2026-04-01",
            "add": ["Journals/2026/04/life-index_2026-04-02_001.md"],
            "expected_revision": digest["revision"],
            "expected_file_sha256": digest["file_sha256"],
        },
    )
    assert link_resp.status_code == 200, link_resp.text
    link_body = link_resp.json()
    assert link_body["ok"] is True
    assert link_body["data"]["revision"] == 2
    assert link_body["data"]["revision_change_kind"] == "relation_only"
    assert "path" not in link_body["data"]
    assert str(tmp_path) not in json.dumps(link_body)

    # 5. Historical revision lookup by digest_id + revision=1 succeeds cleanly.
    rev1_resp = client.get(
        "/api/v1/reader/digest",
        params={"digest_id": digest["id"], "revision": 1},
    )
    assert rev1_resp.status_code == 200, rev1_resp.text
    rev1_data = rev1_resp.json()["data"]
    assert rev1_data["displayed_revision"] == 1
    assert rev1_data["digest"]["revision"] == 1
    assert "path" not in rev1_data["digest"]
