"""Contract tests for the reader feature router (mocked CLIRunner).

Every test mounts the reader router on a standalone FastAPI app with a
stubbed :class:`~backend.core.cli_runner.CLIRunner` — no real CLI, no user
data.  The stub records every argv so tests can directly falsify the
promises made in the router docstrings: single batched navigate (no per-day
``digest show``), strict 3-state backlinks (``None`` never coerced to
``[]``; titles come from the CLI-native ``backlinked_by_items``, so no
backlink ``batch-get`` is ever issued), and the closed error-code → HTTP
mapping.
"""

from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.core.cli_runner import CLIRunner
from backend.core.commands.reader import (
    digest_link_args,
    digest_list_args,
    digest_show_args,
    journal_batch_get_args,
    journal_get_args,
    journal_list_recent_args,
)
from backend.core.commands.search import index_tree_navigate_args
from backend.core.contracts import (
    SCHEMA_DIGEST,
    SCHEMA_INDEX_TREE,
    SCHEMA_JOURNAL,
)
from backend.core.errors import CLIError
from backend.features.reader import get_cli_runner, router

app = FastAPI()
app.include_router(router, prefix="/api")
client = TestClient(app)


class StubRunner:
    """Deterministic CLIRunner double recording every CLI invocation.

    Queued results are consumed FIFO; each entry is either a payload to
    return or an exception to raise.  An empty queue on an unexpected call
    fails the test loudly instead of fabricating a payload.
    """

    def __init__(self) -> None:
        self.json_calls: list[list[str]] = []
        self.write_calls: list[list[str]] = []
        self._json_results: list[Any] = []
        self._write_results: list[Any] = []

    def queue_json(self, result: Any) -> None:
        self._json_results.append(result)

    def queue_write(self, result: Any) -> None:
        self._write_results.append(result)

    async def run_json(self, args: list[str], **kwargs: Any) -> dict[str, Any]:
        self.json_calls.append(list(args))
        return self._pop(self._json_results, args)

    async def run_write_json(self, args: list[str], **kwargs: Any) -> dict[str, Any]:
        self.write_calls.append(list(args))
        return self._pop(self._write_results, args)

    def _pop(self, queue: list[Any], args: list[str]) -> Any:
        if not queue:
            raise AssertionError(f"unexpected CLI call: {args}")
        result = queue.pop(0)
        if isinstance(result, Exception):
            raise result
        return result


@pytest.fixture(autouse=True)
def _runner_override():
    stub = StubRunner()
    app.dependency_overrides[get_cli_runner] = lambda: stub
    yield stub
    app.dependency_overrides.clear()


def _stub() -> StubRunner:
    return app.dependency_overrides[get_cli_runner]()


def _cli_error(code: str, details: dict[str, Any] | None = None) -> CLIError:
    """Build a CLIError carrying a structured v2 error envelope on stderr."""
    envelope = {
        "success": False,
        "error": {"code": code, "message": "boom", "details": details or {}},
    }
    return CLIError(1, json.dumps(envelope), "", code=code, details=details)


def _journal_list_payload(items: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "success": True,
        "schema_version": SCHEMA_JOURNAL,
        "data": {
            "items": items,
            "total_matches": len(items),
            "has_more": False,
            "sort": "date_desc",
        },
    }


def _entry(date: str, title: str) -> dict[str, Any]:
    return {
        "entry_kind": "journal",
        "display_label": title,
        "rel_path": f"Journals/{date.replace('-', '/')[:7]}/life-index_{date}_001.md",
        "id": f"{date[:7]}/life-index_{date}_001",
        "date": date,
        "title": title,
    }


def _navigate_payload(digests: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "success": True,
        "schema_version": SCHEMA_INDEX_TREE,
        "data": {"digests": digests},
    }


#: Sentinel for ``_native_backlink_item``: ``display_label=None`` must build a real
#: CLI-native ``"display_label": null`` entry, not fall back to a readable label.
_UNSET = object()


def _native_backlink_item(rel_path: str, display_label: Any = _UNSET) -> dict[str, Any]:
    """One CLI v2.1.0 native ``backlinked_by_items`` entry (always 4 fields).

    Without *display_label* the entry gets a readable default; pass ``None``
    explicitly for the CLI's verbatim ``null`` label.
    """
    return {
        "rel_path": rel_path,
        "display_label": (
            f"Linked {rel_path.rsplit('/', 1)[-1].removesuffix('.md')}"
            if display_label is _UNSET
            else display_label
        ),
        "date": "2026-04-02",
        "entry_kind": "digest" if "/digest_" in rel_path else "journal",
    }


def _digest_payload(
    *,
    backlinked_by: Any = None,
    relation_index_status: str = "ok",
    revision: int = 1,
    revisions: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Sanitized real CLI ``life-index digest show --json`` (m16.digest.v1) payload.

    Mirrors CLI v2.1.0: ``backlinked_by`` stays a bare ``rel_path`` list and the
    native 4-field ``backlinked_by_items`` always accompanies it (``None`` when
    the relation index could not answer).
    """
    if backlinked_by is None and relation_index_status == "ok":
        backlinked_by = []
    backlinked_by_items: Any = (
        [_native_backlink_item(path) for path in backlinked_by]
        if isinstance(backlinked_by, list)
        else None
    )
    return {
        "success": True,
        "schema_version": SCHEMA_DIGEST,
        "displayed_revision": revision,
        "digest": {
            "id": "3ae1e82833544486bc48ca64fe93a333",
            "date": "2026-04-01",
            "level": "day",
            "revision": revision,
            "revisions_available": [1, 2] if revision == 2 else [1],
            "rel_path": "Journals/2026/04/digest_2026-04-01.md",
            "path": "/tmp/archive/Journals/2026/04/digest_2026-04-01.md",
            "file_sha256": "701a4d3cb69f4afa56832e3ed48214630eeebf2cc015f455e87f09dca39aa9f4",
            "day_boundary": "00:00",
            "inputs": [
                {
                    "id": "e74fe73ffc9842ea938e9c1126b5ca81",
                    "path": "Journals/2026/04/life-index_2026-04-01_001.md",
                    "sha256": "9f41585e13cb011e388d51a8cfe08c8725c26a5d91a90f46040fc377abdbfe9e",
                }
            ],
            "related_entries": ["Journals/2026/04/life-index_2026-04-02_001.md"],
            "written_at": "2026-04-01T22:00:00+08:00",
            "written_by": {"persona": "Alfred", "harness": "test", "model": "test-model"},
            "descriptive": {
                "title": "April First Digest",
                "abstract": "A calm morning walk by the lake.",
                "location": "Hangzhou, China",
                "weather": "Sunny 18C",
                "project": "LifeIndex",
                "topic": ["life"],
                "mood": ["calm"],
                "tags": ["walk"],
                "people": ["Alice"],
            },
            "body": "# April First Digest\n\nMorning walk by the lake in crisp air.",
            "parsed": True,
            "problems": [],
            "quotes": [],
            "unchecked_markers": [],
        },
        "backlinked_by": backlinked_by,
        "backlinked_by_items": backlinked_by_items,
        "backlinked_by_scope": "current_live_sources",
        "relation_index_status": relation_index_status,
        "revisions": revisions or [],
        "stale": False,
        "stale_reasons": [],
        "replies": [],
        "replies_total": 0,
        "scan": {
            "sources": {"complete": True, "unreadable_paths": [], "problems": []},
            "replies": {"complete": True, "unreadable_paths": [], "problems": []},
        },
        "error": None,
    }


#: Outgoing links (related entry, then source fragment) of ``_digest_payload``.
DIGEST_OUTGOING_CALL = journal_batch_get_args(
    rel_paths=[
        "Journals/2026/04/life-index_2026-04-02_001.md",
        "Journals/2026/04/life-index_2026-04-01_001.md",
    ]
)


def _digest_link_payload() -> dict[str, Any]:
    """Sanitized real CLI ``life-index digest link --json`` (m16.digest.v1) payload."""
    return {
        "success": True,
        "schema_version": SCHEMA_DIGEST,
        "date": "2026-04-01",
        "id": "3ae1e82833544486bc48ca64fe93a333",
        "revision": 4,
        "previous_revision": 3,
        "revision_rel_path": "Journals/2026/04/.revisions/digest_2026-04-01.rev3.md",
        "rel_path": "Journals/2026/04/digest_2026-04-01.md",
        "path": "/tmp/archive/Journals/2026/04/digest_2026-04-01.md",
        "file_sha256": "f2b20390425411a32d83e03407cb52cee335c253e15fce6321e69d32b0a6cb38",
        "related_entries": ["Journals/2026/04/life-index_2026-04-02_001.md"],
        "added": ["Journals/2026/04/life-index_2026-04-02_001.md"],
        "removed": ["Journals/2026/04/life-index_2026-04-03_001.md"],
        "revision_change_kind": "relation_only",
        "deduplicated": False,
        "side_effects": [],
        "error": None,
        "write_outcome": "success",
        "index_status": "complete",
        "side_effects_status": "complete",
    }


# ── GET /api/v1/reader/entries ────────────────────────────────────────────


def test_entries_returns_items_and_empty_digests_without_navigate():
    stub = _stub()
    items = [_entry("2026-04-19", "First"), _entry("2026-04-18", "Second")]
    stub.queue_json(_journal_list_payload(items))

    response = client.get("/api/v1/reader/entries")

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["data"]["items"] == items  # verbatim, incl. entry_kind/display_label
    assert body["data"]["digests"] == []
    assert body["data"]["total_matches"] == 2
    assert body["data"]["has_more"] is False
    assert body["data"]["sort"] == "date_desc"
    # Exactly one CLI call: the journal list. No navigate, no digest show.
    assert stub.json_calls == [journal_list_recent_args(limit=20, offset=0)]
    assert stub.write_calls == []


def test_entries_pagination_params_are_forwarded():
    stub = _stub()
    stub.queue_json(_journal_list_payload([]))

    response = client.get("/api/v1/reader/entries", params={"limit": 5, "offset": 10})

    assert response.status_code == 200
    assert stub.json_calls == [journal_list_recent_args(limit=5, offset=10)]


def test_entries_with_month_fetches_digests_in_one_navigate_call():
    stub = _stub()
    stub.queue_json(_journal_list_payload([_entry("2026-04-19", "First")]))
    digests = [{"digest_id": "digest_2026-04-01", "date": "2026-04-01"}]
    stub.queue_json(_navigate_payload(digests))

    response = client.get(
        "/api/v1/reader/entries", params={"month": "2026-04", "include_digests": True}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["data"]["digests"] == digests
    # Exactly TWO calls total: journal list + one batched navigate. The
    # month's digests must never be fetched via per-day `digest show` loops.
    assert stub.json_calls == [
        journal_list_recent_args(limit=20, offset=0),
        index_tree_navigate_args(date_from="2026-04", date_to="2026-04"),
    ]
    assert not any(call[:2] == ["digest", "show"] for call in stub.json_calls)


def test_entries_include_digests_derives_month_range_from_items():
    stub = _stub()
    items = [_entry("2026-03-05", "Early"), _entry("2026-04-18", "Late")]
    stub.queue_json(_journal_list_payload(items))
    stub.queue_json(_navigate_payload([]))

    response = client.get(
        "/api/v1/reader/entries", params={"include_digests": True}
    )

    assert response.status_code == 200
    assert stub.json_calls == [
        journal_list_recent_args(limit=20, offset=0),
        index_tree_navigate_args(date_from="2026-03", date_to="2026-04"),
    ]


def test_entries_include_digests_without_dates_skips_navigate():
    stub = _stub()
    stub.queue_json(_journal_list_payload([{"title": "No date here"}]))

    response = client.get(
        "/api/v1/reader/entries", params={"include_digests": True}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["data"]["digests"] == []
    assert len(stub.json_calls) == 1  # no navigable month range -> no navigate


def test_entries_rejects_malformed_month_without_cli_calls():
    stub = _stub()

    response = client.get("/api/v1/reader/entries", params={"month": "2026-13"})

    assert response.status_code == 400
    body = response.json()
    assert body["error"]["code"] == "VALIDATION_ERROR"
    assert stub.json_calls == []


def test_entries_maps_journal_list_cli_error():
    stub = _stub()
    stub.queue_json(_cli_error("CLI_TIMEOUT"))

    response = client.get("/api/v1/reader/entries")

    assert response.status_code == 504
    assert response.json()["error"]["code"] == "CLI_TIMEOUT"


# ── GET /api/v1/reader/journal — strict 3-state backlinks ─────────────────


@pytest.mark.parametrize(
    ("backlinked_by", "relation_index_status", "expected_state"),
    [
        pytest.param(None, "missing", "index_missing", id="none-status-missing"),
        pytest.param(None, None, "index_missing", id="none-no-status"),
        pytest.param([], "ok", "empty", id="empty-list-is-empty-not-missing"),
        pytest.param(
            ["Journals/2026/04/life-index_2026-04-01_001.md"],
            "ok",
            "linked",
            id="non-empty-is-linked",
        ),
        pytest.param({"bad": "shape"}, "ok", "index_missing", id="wrong-shape-fails-closed"),
    ],
)
def test_journal_preserves_verbatim_backlinked_by_with_state(
    backlinked_by: Any, relation_index_status: str | None, expected_state: str
):
    stub = _stub()
    entry = {
        "entry_kind": "journal",
        "title": "Day one",
        "date": "2026-04-01",
        "metadata": {"place": "Shanghai", "attachments": [{"exif": {"ISO": 100}}]},
        "related_entries": [],
        "content": "body text",
        "notes": "a note",
        "attachments": [{"rel_path": "Attachments/img.png", "exif": {"ISO": 100}}],
        "word_count": 2,
        "backlinked_by": backlinked_by,
        "backlinked_by_items": (
            [_native_backlink_item(path) for path in backlinked_by]
            if isinstance(backlinked_by, list)
            else None
        ),
        "relation_index_status": relation_index_status,
    }
    stub.queue_json(
        {"success": True, "schema_version": SCHEMA_JOURNAL, "data": entry}
    )
    # Nothing else is queued: any extra CLI call (e.g. a backlink batch-get)
    # makes the stub fail the test loudly.

    response = client.get(
        "/api/v1/reader/journal", params={"rel_path": "Journals/2026/04/x.md"}
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["backlink_state"] == expected_state
    # Verbatim 3-state: None stays None, [] stays [], a linked list stays the
    # bare rel_path strings the CLI sent (titles live in backlinked_by_items).
    assert data["backlinked_by"] == backlinked_by
    assert data["backlinked_by_items"] == entry["backlinked_by_items"]
    # CLI v2.1.0 ships native backlinked_by_items: exactly ONE CLI call, never
    # a backlink batch-get (and no outgoing links to title either).
    assert stub.json_calls == [journal_get_args(rel_path="Journals/2026/04/x.md")]
    assert data["relation_index_status"] == relation_index_status
    # Presentation fields pass through untouched.
    assert data["metadata"]["place"] == "Shanghai"
    assert data["metadata"]["attachments"][0]["exif"] == {"ISO": 100}
    assert data["attachments"][0]["exif"] == {"ISO": 100}
    assert data["related_entries"] == []
    assert data["content"] == "body text"
    assert data["notes"] == "a note"
    assert data["word_count"] == 2


def test_journal_get_titles_only_outgoing_links_never_backlinks():
    """With linked backlinks AND an outgoing link, the one batch-get carries
    only the outgoing path: backlink titles are the CLI's (backlinked_by_items)."""
    stub = _stub()
    backlink_path = "Journals/2026/04/life-index_2026-04-02_001.md"
    outgoing_path = "Journals/2026/04/life-index_2026-04-03_001.md"
    backlink_items = [_native_backlink_item(backlink_path, display_label=None)]
    # The fixture is a genuine CLI-native null label, not a readable default.
    assert backlink_items == [
        {
            "rel_path": backlink_path,
            "display_label": None,
            "date": "2026-04-02",
            "entry_kind": "journal",
        }
    ]
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {
                "id": "2026/04/x",
                "title": "Day one",
                "date": "2026-04-01",
                "content": "body text",
                "backlinked_by": [backlink_path],
                "backlinked_by_items": backlink_items,
                "relation_index_status": "ok",
                "related_entries": [outgoing_path],
            },
        }
    )
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {
                "items": [
                    {
                        "rel_path": outgoing_path,
                        "title": "Outgoing Day",
                        "date": "2026-04-03",
                        "entry_kind": "journal",
                    }
                ]
            },
        }
    )

    response = client.get(
        "/api/v1/reader/journal", params={"rel_path": "Journals/2026/04/x.md"}
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["backlink_state"] == "linked"
    # A null display_label is passed through untouched, not rewritten to "Linked …".
    assert data["backlinked_by_items"] == backlink_items
    assert data["backlinked_by_items"][0]["display_label"] is None
    assert data["backlinked_by"] == [backlink_path]
    assert data["related_entries_items"] == [
        {
            "rel_path": outgoing_path,
            "date": "2026-04-03",
            "entry_kind": "journal",
            "title": "Outgoing Day",
        }
    ]
    assert stub.json_calls == [
        journal_get_args(rel_path="Journals/2026/04/x.md"),
        journal_batch_get_args(rel_paths=[outgoing_path]),
    ]


def test_journal_by_entry_id():
    stub = _stub()
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {"id": "2026/04/x", "backlinked_by": [], "relation_index_status": "ok"},
        }
    )

    response = client.get("/api/v1/reader/journal", params={"entry_id": "2026/04/x"})

    assert response.status_code == 200
    assert response.json()["data"]["backlink_state"] == "empty"
    assert stub.json_calls == [journal_get_args(entry_id="2026/04/x")]


def test_journal_rejects_ambiguous_locators_without_cli_calls():
    stub = _stub()

    both = client.get(
        "/api/v1/reader/journal",
        params={"rel_path": "Journals/a.md", "entry_id": "2026/04/x"},
    )
    neither = client.get("/api/v1/reader/journal")

    for response in (both, neither):
        assert response.status_code == 400
        assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert stub.json_calls == []


def test_journal_maps_path_invalid_to_400():
    stub = _stub()
    stub.queue_json(_cli_error("JOURNAL_PATH_INVALID"))

    response = client.get(
        "/api/v1/reader/journal", params={"rel_path": "../outside.md"}
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "JOURNAL_PATH_INVALID"


def test_journal_fails_closed_on_schema_mismatch():
    stub = _stub()
    stub.queue_json(
        {"success": True, "schema_version": "m16.journal.v0", "data": {}}
    )

    response = client.get(
        "/api/v1/reader/journal", params={"rel_path": "Journals/2026/04/x.md"}
    )

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


# ── POST /api/v1/reader/batch-get ─────────────────────────────────────────


def test_batch_get_annotates_backlink_state_verbatim():
    stub = _stub()
    items = [
        {"id": "a", "backlinked_by": None, "relation_index_status": "missing"},
        {"id": "b", "backlinked_by": [], "relation_index_status": "ok"},
        {"id": "c", "backlinked_by": ["Journals/2026/04/x.md"], "relation_index_status": "ok"},
    ]
    stub.queue_json(
        {"success": True, "schema_version": SCHEMA_JOURNAL, "data": {"items": items}}
    )

    response = client.post(
        "/api/v1/reader/batch-get",
        json={"rel_paths": ["Journals/a.md"], "entry_ids": ["b", "c"]},
    )

    assert response.status_code == 200
    returned = response.json()["data"]["items"]
    assert [item["backlink_state"] for item in returned] == [
        "index_missing",
        "empty",
        "linked",
    ]
    assert returned[0]["backlinked_by"] is None  # never coerced to []
    assert returned[1]["backlinked_by"] == []
    assert returned[2]["backlinked_by"] == ["Journals/2026/04/x.md"]
    assert stub.json_calls == [
        journal_batch_get_args(
            rel_paths=["Journals/a.md"], entry_ids=["b", "c"]
        )
    ]


def test_batch_get_rejects_over_cap_without_cli_calls():
    stub = _stub()

    response = client.post(
        "/api/v1/reader/batch-get",
        json={"rel_paths": [f"Journals/{n}.md" for n in range(51)]},
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert stub.json_calls == []


def test_batch_get_rejects_empty_body_without_cli_calls():
    stub = _stub()

    response = client.post("/api/v1/reader/batch-get", json={})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert stub.json_calls == []


# ── GET /api/v1/reader/digest ─────────────────────────────────────────────


def test_digest_show_happy_path_with_real_cli_payload_and_scrubbed_path():
    stub = _stub()
    payload = _digest_payload(
        revision=2,
        backlinked_by=[
            "Journals/2026/04/life-index_2026-04-02_001.md",
            "Journals/2026/04/digest_2026-04-03.md",
        ],
        revisions=[
            {
                "revision": 1,
                "rel_path": "Journals/2026/04/.revisions/digest_2026-04-01.rev1.md",
                "path": "/tmp/archive/Journals/2026/04/.revisions/digest_2026-04-01.rev1.md",
                "file_sha256": "abc123",
                "problems": [],
            }
        ],
    )
    stub.queue_json(payload)
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {
                "items": [
                    {
                        "rel_path": "Journals/2026/04/life-index_2026-04-02_001.md",
                        "title": "Next Day Reflection",
                        "date": "2026-04-02",
                        "entry_kind": "journal",
                    }
                ]
            },
        }
    )

    response = client.get(
        "/api/v1/reader/digest", params={"date": "2026-04-01", "revision": 2}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    data = body["data"]
    assert data["displayed_revision"] == 2
    assert data["digest"]["id"] == "3ae1e82833544486bc48ca64fe93a333"
    assert data["digest"]["date"] == "2026-04-01"
    assert data["digest"]["revision"] == 2
    assert data["digest"]["file_sha256"] == (
        "701a4d3cb69f4afa56832e3ed48214630eeebf2cc015f455e87f09dca39aa9f4"
    )
    assert data["digest"]["descriptive"]["title"] == "April First Digest"
    assert "Morning walk" in data["digest"]["body"]
    # Host-absolute filesystem paths must never reach the browser.
    assert "path" not in data["digest"]
    assert "path" not in data["revisions"][0]
    assert data["backlink_state"] == "linked"
    # Backlinks are the CLI's own answer: bare paths verbatim plus its native
    # 4-field backlinked_by_items (journal AND digest sources), never re-fetched.
    assert data["backlinked_by"] == [
        "Journals/2026/04/life-index_2026-04-02_001.md",
        "Journals/2026/04/digest_2026-04-03.md",
    ]
    assert data["backlinked_by_items"] == payload["backlinked_by_items"]
    assert [item["entry_kind"] for item in data["backlinked_by_items"]] == ["journal", "digest"]
    assert {item["display_label"] for item in data["backlinked_by_items"]} == {
        "Linked life-index_2026-04-02_001",
        "Linked digest_2026-04-03",
    }
    # Exactly two CLI calls: the digest read and ONE batch-get for the digest's
    # own outgoing links. No backlink batch-get at all.
    assert stub.json_calls == [
        digest_show_args(date="2026-04-01", revision=2),
        DIGEST_OUTGOING_CALL,
    ]


@pytest.mark.parametrize(
    ("backlinked_by", "relation_index_status", "expected_state"),
    [
        pytest.param(None, "missing", "index_missing", id="none-status-missing"),
        pytest.param([], "ok", "empty", id="empty-list"),
    ],
)
def test_digest_show_preserves_strict_three_state_backlinks(
    backlinked_by: Any, relation_index_status: str, expected_state: str
):
    stub = _stub()
    payload = _digest_payload(
        backlinked_by=backlinked_by,
        relation_index_status=relation_index_status,
    )
    stub.queue_json(payload)

    response = client.get(
        "/api/v1/reader/digest", params={"date": "2026-04-01"}
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["backlink_state"] == expected_state
    assert data["backlinked_by"] == backlinked_by
    assert data["backlinked_by_items"] == payload["backlinked_by_items"]
    assert stub.json_calls == [digest_show_args(date="2026-04-01"), DIGEST_OUTGOING_CALL]


def test_digest_show_fails_closed_when_digest_object_is_missing():
    stub = _stub()
    # Regression guard: the old invented {"data": {...}} envelope must fail closed.
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_DIGEST,
            "data": {"digest_id": "digest_2026-04-01", "date": "2026-04-01"},
        }
    )

    response = client.get(
        "/api/v1/reader/digest", params={"date": "2026-04-01"}
    )

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


def test_digest_show_fails_closed_on_schema_mismatch():
    stub = _stub()
    bad = _digest_payload()
    bad["schema_version"] = "m16.digest.v0"
    stub.queue_json(bad)

    response = client.get(
        "/api/v1/reader/digest", params={"date": "2026-04-01"}
    )

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


def test_digest_show_titles_outgoing_links_in_one_batch_get():
    stub = _stub()
    stub.queue_json(_digest_payload())
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {
                "items": [
                    {
                        "rel_path": "Journals/2026/04/life-index_2026-04-01_001.md",
                        "display_label": "湖边晨走",
                        "entry_kind": "fragment",
                    },
                    {
                        "rel_path": "Journals/2026/04/life-index_2026-04-02_001.md",
                        "title": "Next Day Reflection",
                        "entry_kind": "journal",
                    },
                ]
            },
        }
    )

    data = client.get("/api/v1/reader/digest", params={"date": "2026-04-01"}).json()["data"]

    assert data["related_entries_items"] == [
        {
            "rel_path": "Journals/2026/04/life-index_2026-04-02_001.md",
            "date": "2026-04-02",
            "entry_kind": "journal",
            "title": "Next Day Reflection",
        }
    ]
    assert data["source_items"] == [
        {
            "rel_path": "Journals/2026/04/life-index_2026-04-01_001.md",
            "date": "2026-04-01",
            "entry_kind": "fragment",
            "title": "湖边晨走",
        }
    ]


def test_outgoing_links_survive_batch_get_failure_without_titles():
    stub = _stub()
    stub.queue_json(_digest_payload())
    stub.queue_json(_cli_error("E0005"))

    response = client.get("/api/v1/reader/digest", params={"date": "2026-04-01"})

    assert response.status_code == 200
    (item,) = response.json()["data"]["related_entries_items"]
    assert item["rel_path"] == "Journals/2026/04/life-index_2026-04-02_001.md"
    assert "title" not in item


@pytest.mark.parametrize("code", ["E0906", "JOURNAL_NOT_FOUND"])
def test_missing_entries_are_404_not_gateway_errors(code: str):
    stub = _stub()
    stub.queue_json(_cli_error(code))

    response = client.get("/api/v1/reader/digest", params={"date": "2026-04-05"})

    assert response.status_code == 404
    assert response.json()["error"]["code"] == code


def test_digest_list_returns_paginated_items_and_scrubs_host_path():
    stub = _stub()
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_DIGEST,
            "command": "digest list",
            "total": 2,
            "limit": 1,
            "offset": 0,
            "has_more": True,
            "items": [
                {
                    "digest_id": "3ae1e82833544486bc48ca64fe93a333",
                    "rel_path": "Journals/2026/04/digest_2026-04-01.md",
                    "path": "/tmp/archive/Journals/2026/04/digest_2026-04-01.md",
                    "date": "2026-04-01",
                    "display_label": "April First Digest",
                    "excerpt": "A calm morning walk.",
                    "abstract": "A calm morning walk.",
                }
            ],
            "scan": {"complete": True, "skipped": [], "unreadable_paths": []},
            "error": None,
        }
    )

    response = client.get(
        "/api/v1/reader/digests",
        params={"limit": 1, "offset": 0, "date_from": "2026-04-01", "date_to": "2026-04-30"},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["total"] == 2
    assert data["has_more"] is True
    assert len(data["items"]) == 1
    assert data["items"][0]["display_label"] == "April First Digest"
    assert "path" not in data["items"][0]
    assert stub.json_calls == [
        digest_list_args(limit=1, offset=0, date_from="2026-04-01", date_to="2026-04-30")
    ]


def test_digest_list_rejects_invalid_date_without_cli_calls():
    stub = _stub()
    response = client.get("/api/v1/reader/digests", params={"date_from": "bad-date"})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert stub.json_calls == []


def test_digest_show_requires_exactly_one_locator():
    stub = _stub()

    both = client.get(
        "/api/v1/reader/digest",
        params={"date": "2026-04-01", "digest_id": "digest_2026-04-01"},
    )
    neither = client.get("/api/v1/reader/digest")

    for response in (both, neither):
        assert response.status_code == 400
        assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert stub.json_calls == []


def test_digest_show_maps_e0905_to_422():
    stub = _stub()
    stub.queue_json(_cli_error("E0905"))

    response = client.get(
        "/api/v1/reader/digest", params={"digest_id": "digest_2026-04-01"}
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "E0905"


# ── POST /api/v1/reader/digest/link ───────────────────────────────────────


def test_digest_link_happy_path_returns_real_cli_payload_and_scrubs_path():
    stub = _stub()
    stub.queue_write(_digest_link_payload())

    response = client.post(
        "/api/v1/reader/digest/link",
        json={
            "date": "2026-04-01",
            "add": ["Journals/2026/04/life-index_2026-04-02_001.md"],
            "remove": ["Journals/2026/04/life-index_2026-04-03_001.md"],
            "expected_revision": 3,
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["data"]["revision_change_kind"] == "relation_only"
    assert body["data"]["revision"] == 4
    assert "path" not in body["data"]
    assert stub.write_calls == [
        digest_link_args(
            date="2026-04-01",
            add=["Journals/2026/04/life-index_2026-04-02_001.md"],
            remove=["Journals/2026/04/life-index_2026-04-03_001.md"],
            expected_revision=3,
        )
    ]
    assert stub.json_calls == []  # write goes through run_write_json only


def test_digest_link_fails_closed_on_schema_mismatch():
    stub = _stub()
    bad = _digest_link_payload()
    bad["schema_version"] = "m16.digest.v0"
    stub.queue_write(bad)

    response = client.post(
        "/api/v1/reader/digest/link",
        json={"date": "2026-04-01", "add": ["Journals/a.md"]},
    )

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "INVALID_CLI_PAYLOAD"


def test_digest_link_requires_add_or_remove():
    stub = _stub()

    response = client.post(
        "/api/v1/reader/digest/link", json={"date": "2026-04-01"}
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert stub.write_calls == []


def test_digest_link_maps_e0903_conflict_to_409():
    stub = _stub()
    stub.queue_write(
        _cli_error("E0903", details={"expected_revision": 3, "actual_revision": 5})
    )

    response = client.post(
        "/api/v1/reader/digest/link",
        json={"date": "2026-04-01", "add": ["Journals/a.md"], "expected_revision": 3},
    )

    assert response.status_code == 409
    body = response.json()
    assert body["error"]["code"] == "E0903"


def test_digest_link_maps_e0001_self_link_to_400_with_details():
    stub = _stub()
    stub.queue_write(
        _cli_error("E0001", details={"self_link": "Journals/2026/04/digest.md"})
    )

    response = client.post(
        "/api/v1/reader/digest/link",
        json={"date": "2026-04-01", "add": ["Journals/2026/04/digest.md"]},
    )

    assert response.status_code == 400
    body = response.json()
    assert body["error"]["code"] == "E0001"
    assert body["error"]["details"] == {"self_link": "Journals/2026/04/digest.md"}


def test_digest_link_rejects_invalid_date_without_cli_calls():
    stub = _stub()

    response = client.post(
        "/api/v1/reader/digest/link",
        json={"date": "2026-02-30", "add": ["Journals/a.md"]},
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert stub.write_calls == []


def test_reader_list_deleted_returns_paginated_items_and_scrubs_host_path():
    stub = _stub()
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {
                "items": [
                    {
                        "id": "entry-1",
                        "rel_path": "Journals/2026/12/life-index_2026-12-24_001.md",
                        "path": r"D:\ExampleUser\Life-Index\.trash\maintenance\deleted-entries\Journals\2026\12\life-index_2026-12-24_001.md",
                        "display_label": "Winter Walk",
                        "date": "2026-12-24",
                        "entry_kind": "journal",
                        "deleted_at": "2026-12-24T12:00:00+08:00",
                    }
                ],
                "total_matches": 1,
                "total_found": 1,
                "has_more": False,
                "sort": "deleted_at_desc",
            },
        }
    )

    response = client.get("/api/v1/reader/deleted", params={"limit": 10, "offset": 0})
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["sort"] == "deleted_at_desc"
    assert data["total_matches"] == 1
    assert len(data["items"]) == 1
    assert "path" not in data["items"][0]
    assert data["items"][0]["deleted_at"] == "2026-12-24T12:00:00+08:00"
    assert stub.json_calls == [
        ["journal", "list", "--deleted", "--limit", "10", "--offset", "0", "--json"]
    ]


def test_reader_journal_skips_batch_get_for_deleted_related_entries():
    stub = _stub()
    deleted_rel = "Journals/2026/04/life-index_2026-04-02_001.md"
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {
                "id": "entry-2",
                "rel_path": "Journals/2026/04/life-index_2026-04-03_001.md",
                "title": "Next Day",
                "date": "2026-04-03",
                "content": "body",
                "entry_kind": "journal",
                "related_entries": [deleted_rel],
                "deleted_related_entries": [deleted_rel],
                "backlinked_by": [],
                "relation_index_status": "ok",
            },
        }
    )

    response = client.get(
        "/api/v1/reader/journal",
        params={"rel_path": "Journals/2026/04/life-index_2026-04-03_001.md"},
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["deleted_related_entries"] == [deleted_rel]
    # Because the only related entry is deleted, no wasted batch-get call was issued.
    assert len(stub.json_calls) == 1


def test_reader_journal_skips_batch_get_when_deleted_related_differs_in_prefix_or_case():
    stub = _stub()
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {
                "id": "entry-3",
                "rel_path": "Journals/2026/04/life-index_2026-04-03_001.md",
                "title": "Next Day",
                "date": "2026-04-03",
                "content": "body",
                "entry_kind": "journal",
                "related_entries": ["2026/04/LIFE-INDEX_2026-04-02_001.MD"],
                "deleted_related_entries": ["Journals/2026/04/life-index_2026-04-02_001.md"],
                "backlinked_by": [],
                "relation_index_status": "ok",
            },
        }
    )

    response = client.get(
        "/api/v1/reader/journal",
        params={"rel_path": "Journals/2026/04/life-index_2026-04-03_001.md"},
    )
    assert response.status_code == 200
    assert len(stub.json_calls) == 1


def test_reader_deleted_tolerates_null_counts_and_scrubs_nested_and_error_host_paths():
    stub = _stub()
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {
                "items": [
                    {
                        "id": "entry-1",
                        "rel_path": "Journals/2026/12/life-index_2026-12-24_001.md",
                        "path": r"D:\SecretUser\Life-Index\.trash\a.md",
                        "nested": {
                            "path": "/Users/alice/secret.md",
                            "origin": r"D:\SecretUser\private\note.txt",
                        },
                        "display_label": "Winter Walk",
                        "date": "2026-12-24",
                        "entry_kind": "journal",
                        "deleted_at": "2026-12-24T12:00:00+08:00",
                    }
                ],
                "total_matches": None,
                "total_found": None,
                "has_more": False,
                "sort": "deleted_at_desc",
            },
        }
    )

    ok_res = client.get("/api/v1/reader/deleted")
    assert ok_res.status_code == 200
    ok_data = ok_res.json()["data"]
    assert ok_data["total_matches"] == 1
    assert ok_data["total_found"] == 1
    assert "SecretUser" not in ok_res.text
    assert "/Users/alice" not in ok_res.text
    assert "path" not in ok_data["items"][0]["nested"]
    assert ok_data["items"][0]["nested"]["origin"] == "<redacted-path>"

    stub.queue_json(
        _cli_error(
            "JOURNAL_NOT_FOUND",
            details={
                "deleted": True,
                "rel_path": "Journals/2026/12/life-index_2026-12-24_001.md",
                "path": r"D:\SecretUser\Life-Index\.trash\deleted.md",
            },
        )
    )
    err_res = client.get(
        "/api/v1/reader/journal",
        params={"rel_path": "Journals/2026/12/life-index_2026-12-24_001.md"},
    )
    assert err_res.status_code == 404
    assert "SecretUser" not in err_res.text
    assert err_res.json()["error"]["details"] == {
        "deleted": True,
        "rel_path": "Journals/2026/12/life-index_2026-12-24_001.md",
    }


def test_digest_link_redacts_by_field_meaning_over_http():
    """Through the real route: locator fields are redacted, user prose is not."""
    stub = _stub()
    payload = _digest_link_payload()
    prose = {"title": "/opt/tools 整理", "location": "/srv/www", "tags": ["/api/v1/health"]}
    payload.update(prose)
    payload["added"] = [r"D:\SecretUser\Life-Index\Journals\2026\04\a.md"]
    payload["side_effects"] = [{"detail": "failed at /Users/alice/private/temp.txt"}]
    stub.queue_write(payload)

    response = client.post(
        "/api/v1/reader/digest/link",
        json={"date": "2026-04-01", "add": ["Journals/2026/04/a.md"]},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    assert {key: data[key] for key in prose} == prose
    assert data["added"] == ["Journals/2026/04/a.md"]
    assert data["side_effects"] == [{"detail": "failed at <redacted-path>"}]
    assert "SecretUser" not in response.text
    assert "/Users/alice" not in response.text


def test_journal_batch_entries_and_digest_scan_redact_host_paths_over_http():
    """All reader surfaces redact host paths while keeping archive attachment locators and prose."""
    legacy_entry = _entry("2026-04-01", "Original")
    legacy_entry["path"] = r"D:\SecretHost\Life-Index\Journals\2026\04\life-index_2026-04-01_001.md"
    legacy_entry["title"] = "Q: /api/v1/health 复盘"
    legacy_entry["content"] = "正文提到 /etc/hosts 与 /home"
    legacy_entry["attachments"] = [
        {
            "path": r"D:\SecretHost\Life-Index\attachments\2026\04\photo.jpg",
            "raw_path": r"D:\SecretHost\Life-Index\attachments\2026\04\photo.jpg",
            "description": "/var/log 截图",
        },
        {
            "path": "file:///D:/SecretHost/private/leak.jpg",
            "raw_path": r"C:SecretHost\rel.jpg",
        },
    ]
    legacy_entry["metadata"] = {
        "message": "/etc/hosts 自定义备注",
        "attachments": [
            {"path": r"D:\SecretHost\Life-Index\attachments\2026\04\photo.jpg"}
        ],
    }

    # 1. GET /reader/journal
    stub = _stub()
    stub.queue_json({"success": True, "schema_version": SCHEMA_JOURNAL, "data": legacy_entry})
    res_get = client.get("/api/v1/reader/journal", params={"rel_path": legacy_entry["rel_path"]})
    assert res_get.status_code == 200
    assert "SecretHost" not in res_get.text
    d_get = res_get.json()["data"]
    assert "path" not in d_get
    assert d_get["attachments"][0]["path"] == "attachments/2026/04/photo.jpg"
    assert d_get["attachments"][0]["raw_path"] == "attachments/2026/04/photo.jpg"
    assert d_get["attachments"][0]["description"] == "/var/log 截图"
    assert d_get["attachments"][1] == {"raw_path": "<redacted-path>"}
    assert d_get["metadata"]["message"] == "/etc/hosts 自定义备注"
    assert d_get["metadata"]["attachments"][0]["path"] == "attachments/2026/04/photo.jpg"
    assert d_get["title"] == legacy_entry["title"]
    assert d_get["content"] == legacy_entry["content"]

    # 2. POST /reader/batch-get
    stub = _stub()
    stub.queue_json({"success": True, "schema_version": SCHEMA_JOURNAL, "data": {"items": [legacy_entry]}})
    res_batch = client.post("/api/v1/reader/batch-get", json={"rel_paths": [legacy_entry["rel_path"]]})
    assert res_batch.status_code == 200
    assert "SecretHost" not in res_batch.text
    assert res_batch.json()["data"]["items"][0]["attachments"][0]["path"] == "attachments/2026/04/photo.jpg"

    # 3. GET /reader/entries
    stub = _stub()
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {"items": [legacy_entry], "total_matches": 1, "has_more": False, "sort": "date_desc"},
        }
    )
    res_entries = client.get("/api/v1/reader/entries")
    assert res_entries.status_code == 200
    assert "SecretHost" not in res_entries.text
    assert res_entries.json()["data"]["items"][0]["attachments"][0]["path"] == "attachments/2026/04/photo.jpg"

    # 4. GET /reader/digests & GET /reader/digest top-level scan
    scan_with_host = {
        "sources": {"complete": False, "unreadable_paths": [r"C:\SecretHost\locked.md"]},
        "skipped": [
            {"path": "Journals/2026/04/a.md"},
            {"path": r"D:\SecretHost\Life-Index\Journals\2026\04\b.md"},
        ],
    }
    stub = _stub()
    stub.queue_json({"success": True, "schema_version": SCHEMA_DIGEST, "items": [], "scan": scan_with_host})
    res_digests = client.get("/api/v1/reader/digests")
    assert res_digests.status_code == 200
    assert "SecretHost" not in res_digests.text
    assert res_digests.json()["data"]["scan"]["sources"]["unreadable_paths"] == ["<redacted-path>"]
    assert res_digests.json()["data"]["scan"]["skipped"] == [
        {"path": "Journals/2026/04/a.md"},
        {"path": "Journals/2026/04/b.md"},
    ]

    stub = _stub()
    digest_payload = _digest_payload()
    digest_payload["digest"]["inputs"] = [
        {
            "id": "src-1",
            "path": r"D:\SecretHost\Life-Index\Journals\2026\04\life-index_2026-04-01_001.md",
        }
    ]
    digest_payload["digest"]["related_entries"] = [
        r"D:\SecretHost\Life-Index\Journals\2026\04\life-index_2026-04-02_001.md",
    ]
    digest_payload["scan"] = scan_with_host
    digest_payload["stale"] = True
    digest_payload["stale_reasons"] = [
        {"reason": "reply_added", "path": "Journals/2026/04/reply_001.md"},
    ]
    digest_payload["replies"] = [
        {
            "id": "r1",
            "path": "Journals/2026/04/reply_001.md",
            "content": "回复正文 /etc/hosts",
        }
    ]
    stub.queue_json(digest_payload)
    stub.queue_json(
        {
            "success": True,
            "schema_version": SCHEMA_JOURNAL,
            "data": {"items": []},
        }
    )
    res_digest = client.get("/api/v1/reader/digest", params={"date": "2026-04-01"})
    assert res_digest.status_code == 200
    assert "SecretHost" not in res_digest.text
    assert res_digest.json()["data"]["scan"]["sources"]["unreadable_paths"] == ["<redacted-path>"]
    assert res_digest.json()["data"]["scan"]["skipped"][0]["path"] == "Journals/2026/04/a.md"
    assert (
        res_digest.json()["data"]["digest"]["inputs"][0]["path"]
        == "Journals/2026/04/life-index_2026-04-01_001.md"
    )
    assert res_digest.json()["data"]["source_items"][0]["rel_path"] == (
        "Journals/2026/04/life-index_2026-04-01_001.md"
    )
    assert res_digest.json()["data"]["related_entries_items"][0]["rel_path"] == (
        "Journals/2026/04/life-index_2026-04-02_001.md"
    )
    assert res_digest.json()["data"]["stale_reasons"] == [
        {"reason": "reply_added", "path": "Journals/2026/04/reply_001.md"},
    ]
    assert res_digest.json()["data"]["replies"] == [
        {
            "id": "r1",
            "path": "Journals/2026/04/reply_001.md",
            "content": "回复正文 /etc/hosts",
        }
    ]
    assert "path" not in res_digest.json()["data"]["digest"]
