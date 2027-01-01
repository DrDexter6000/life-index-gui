"""Feature tests for ``backend/features/search``.

Each test mounts the router on a standalone FastAPI app (``/api`` prefix,
matching ``backend/main.py``) with the injectable ``get_cli_runner``
dependency overridden by a deterministic in-memory double. Externally
visible claims pinned here:

- ``POST /v1/search/query`` runs ``search --compact --json`` through
  ``run_json(args, timeout=60.0)`` and projects the compact payload with the
  pinned result-list fallback order (``results`` → ``merged_results`` →
  ``l3_results`` → ``l2_results`` → ``l1_results``) and total fallback order
  (``total_matches`` → ``total_found`` → ``total_available``), preserving
  ``entry_kind``, ``entity_expansion``, ``warnings`` and ``meta``;
- pagination (``--offset``) and facet filters (``--tags`` …) are forwarded
  into the CLI argv exactly, and an empty query omits ``--query``;
- ``--people`` is the CLI's filter (v2.1.0 intersects it natively, alias
  aware): it is forwarded verbatim, CLI hits are never re-filtered or
  discarded by the GUI, its ``total_matches`` / ``has_more`` pass through
  unchanged, and a missing ``people`` array alone never triggers a
  ``journal batch-get`` (only missing title/summary does);
- CLI failures map through the closed ``map_cli_error`` table (structured
  envelope codes keep their mapped status; envelope-less failures fall back
  to 502 ``CLI_ERROR``) and invalid argv never reaches the CLI;
- index-tree discover/navigate validate ``m31.index_tree.v1`` additively,
  preserve ``entries`` / ``digests`` / ``freshness`` verbatim, and reject a
  wrong ``schema_version`` with 502 ``CLI_CONTRACT_ERROR``.
"""

from __future__ import annotations

import json
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.core.errors import CLIError
from backend.features.search.router import get_cli_runner, router as search_router


class _FakeRunner:
    """Deterministic ``CLIRunner`` double recording every ``run_json`` call."""

    def __init__(
        self,
        payload: dict[str, Any] | None = None,
        error: CLIError | None = None,
    ):
        self.payload = payload
        self.error = error
        self.calls: list[tuple[list[str], dict[str, Any]]] = []

    async def run_json(self, args: list[str], **kwargs: Any) -> dict[str, Any]:
        self.calls.append((args, kwargs))
        if self.error is not None:
            raise self.error
        assert self.payload is not None
        return self.payload


def _client(runner: _FakeRunner) -> TestClient:
    app = FastAPI()
    app.include_router(search_router, prefix="/api")
    app.dependency_overrides[get_cli_runner] = lambda: runner
    return TestClient(app)


_COMPACT_ENTRY = {
    "entry_kind": "journal",
    "id": "j-2026-12-21",
    "rel_path": "journals/2026/12/21.md",
    "title": "晴天的散步",
    "date": "2026-12-21",
    "snippet": "下午沿着河边走了一段",
    "abstract": "河边散步与拍照",
    "topics": ["walk"],
    "moods": ["calm"],
    "people": ["A"],
    "tags": ["river"],
    "location": "riverside",
    "project": "gui",
    # Unpinned extras are dropped by the clean projection.
    "unknown_extra": "must-not-leak",
}

_INDEX_TREE_PAYLOAD = {
    "schema_version": "m31.index_tree.v1",
    "entries": [{"rel_path": "journals/2026/12/21.md", "count": 3}],
    "digests": [{"digest_id": "d1", "title": "December digest"}],
    "freshness": {"status": "fresh", "built_at": "2026-12-21T10:00:00"},
    "facets": {"topic": [{"value": "walk", "count": 3}]},
}


# ── POST /v1/search/query ───────────────────────────────────────────────────


def test_search_query_happy_path_preserves_entry_kind_and_entity_expansion():
    runner = _FakeRunner(
        payload={
            "schema_version": "m31.search_compact.v1",
            "results": [_COMPACT_ENTRY],
            "total_matches": 7,
            "entity_expansion": {"people": ["A"], "expanded_from": []},
            "warnings": [],
            "meta": {"elapsed_ms": 12},
        }
    )
    client = _client(runner)

    response = client.post("/api/v1/search/query", json={"query": "river walk"})

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    data = body["data"]
    assert data["compact"] is True
    assert data["total"] == 7
    assert len(data["results"]) == 1
    entry = data["results"][0]
    for field in (
        "entry_kind",
        "id",
        "rel_path",
        "title",
        "date",
        "snippet",
        "abstract",
        "topics",
        "moods",
        "people",
        "tags",
        "location",
        "project",
    ):
        assert entry[field] == _COMPACT_ENTRY[field]
    assert "unknown_extra" not in entry
    assert data["entity_expansion"] == {"people": ["A"], "expanded_from": []}
    assert data["warnings"] == []
    assert data["meta"] == {"elapsed_ms": 12}

    assert len(runner.calls) == 1
    args, kwargs = runner.calls[0]
    assert args[:3] == ["search", "--compact", "--json"]
    assert args[3:9] == ["--level", "3", "--limit", "20", "--query", "river walk"]
    assert kwargs == {"timeout": 60.0}


def test_search_query_passes_through_match_fidelity_fields_only():
    runner = _FakeRunner(
        payload={
            "results": [
                {
                    **_COMPACT_ENTRY,
                    "match_level": "partial",
                    "confidence": "low",
                    "matched_wordings": ["river", "河边"],
                    "matched_in": ["title", "body"],
                }
            ],
            "total_matches": 1,
            "no_confident_match": True,
        }
    )

    response = _client(runner).post("/api/v1/search/query", json={"query": "river"})

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["no_confident_match"] is True
    entry = data["results"][0]
    assert entry["match_level"] == "partial"
    assert entry["confidence"] == "low"
    assert entry["matched_wordings"] == ["river", "河边"]
    assert entry["matched_in"] == ["title", "body"]
    assert "unknown_extra" not in entry

    # Non-boolean no_confident_match must be ignored rather than coerced to True.
    non_bool_resp = _client(
        _FakeRunner(payload={"results": [], "total_matches": 0, "no_confident_match": "false"})
    ).post("/api/v1/search/query", json={"query": "river"})
    assert "no_confident_match" not in non_bool_resp.json()["data"]


def test_search_query_passes_through_matches_outside_the_filters():
    def query(payload):
        response = _client(_FakeRunner(payload=payload)).post("/api/v1/search/query", json={"query": "river"})
        return response.json()["data"]

    empty = {"results": [], "total_matches": 0}
    assert query({**empty, "overview": {"total_matches": 0, "outside_filters": 3}})["outside_filters"] == 3
    # Absent when the CLI sends no overview (e.g. when no filter was given).
    assert "outside_filters" not in query({**empty, "overview": {"total_matches": 0}})
    assert "outside_filters" not in query(empty)


def test_search_query_forwards_offset_tags_and_facet_filters():
    runner = _FakeRunner(payload={"results": [], "total_matches": 0})
    client = _client(runner)

    response = client.post(
        "/api/v1/search/query",
        json={
            "level": 2,
            "limit": 5,
            "offset": 10,
            "topics": ["walk"],
            "moods": ["calm"],
            "people": ["A"],
            "tags": ["river", "night"],
            "date_from": "2026-01-01",
            "date_to": "2026-01-31",
        },
    )

    assert response.status_code == 200
    args, _ = runner.calls[0]
    assert args == [
        "search",
        "--compact",
        "--json",
        "--level",
        "2",
        "--limit",
        "5",
        "--offset",
        "10",
        "--topic",
        "walk",
        "--mood",
        "calm",
        "--people",
        "A",
        "--tags",
        "river,night",
        "--date-from",
        "2026-01-01",
        "--date-to",
        "2026-01-31",
    ]


def test_search_query_empty_query_runs_pure_facet_browse():
    runner = _FakeRunner(payload={"results": [], "total_matches": 0})
    client = _client(runner)

    response = client.post("/api/v1/search/query", json={"query": "   "})

    assert response.status_code == 200
    args, _ = runner.calls[0]
    assert "--query" not in args


@pytest.mark.parametrize(
    ("result_lists", "expected_ids"),
    [
        (
            {"results": [{"id": "top"}], "merged_results": [{"id": "merged"}]},
            ["top"],
        ),
        (
            {"merged_results": [{"id": "merged"}], "l3_results": [{"id": "l3"}]},
            ["merged"],
        ),
        (
            {"l3_results": [{"id": "l3"}], "l2_results": [{"id": "l2"}], "l1_results": [{"id": "l1"}]},
            ["l3"],
        ),
        ({"l2_results": [{"id": "l2"}], "l1_results": [{"id": "l1"}]}, ["l2"]),
        ({"l1_results": [{"id": "l1"}]}, ["l1"]),
        ({}, []),
    ],
)
def test_search_query_result_list_fallback_order(
    result_lists: dict[str, Any], expected_ids: list[str]
):
    runner = _FakeRunner(payload=result_lists)
    client = _client(runner)

    response = client.post("/api/v1/search/query", json={})

    assert response.status_code == 200
    assert [entry["id"] for entry in response.json()["data"]["results"]] == expected_ids


@pytest.mark.parametrize(
    ("totals", "expected"),
    [
        ({"total_matches": 7, "total_found": 9, "total_available": 99}, 7),
        ({"total_matches": "bad", "total_found": 9, "total_available": 99}, 9),
        ({"total_found": 9, "total_available": 99}, 9),
        ({"total_available": "also-bad"}, 0),  # falls back to len(results) == 0
    ],
)
def test_search_query_total_fallback_order(totals: dict[str, Any], expected: int):
    runner = _FakeRunner(payload={"results": [], **totals})
    client = _client(runner)

    response = client.post("/api/v1/search/query", json={})

    assert response.status_code == 200
    assert response.json()["data"]["total"] == expected


def test_search_query_total_falls_back_to_projected_result_count():
    runner = _FakeRunner(payload={"l2_results": [{"id": "a"}, {"id": "b"}]})
    client = _client(runner)

    response = client.post("/api/v1/search/query", json={})

    assert response.status_code == 200
    assert response.json()["data"]["total"] == 2


def test_search_query_maps_structured_cli_error():
    stdout = json.dumps(
        {"success": False, "error": {"code": "E0005", "message": "occupied"}}
    )
    runner = _FakeRunner(error=CLIError(2, "", stdout))
    client = _client(runner)

    response = client.post("/api/v1/search/query", json={"query": "x"})

    assert response.status_code == 503
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "E0005"


def test_search_query_maps_envelope_less_cli_error_to_fallback():
    runner = _FakeRunner(error=CLIError(1, "search exploded"))
    client = _client(runner)

    response = client.post("/api/v1/search/query", json={"query": "x"})

    assert response.status_code == 502
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "CLI_ERROR"


def test_search_query_rejects_out_of_range_pagination_with_422():
    runner = _FakeRunner(payload={"results": []})
    client = _client(runner)

    response = client.post("/api/v1/search/query", json={"limit": 0})

    assert response.status_code == 422
    assert runner.calls == []


# ── GET /v1/search/index-tree/discover ──────────────────────────────────────


def test_index_tree_discover_returns_entries_digests_and_freshness():
    runner = _FakeRunner(payload=_INDEX_TREE_PAYLOAD)
    client = _client(runner)

    response = client.get(
        "/api/v1/search/index-tree/discover",
        params={
            "date_from": "2026-01-01",
            "date_to": "2026-01-31",
            "facet": ["time", "topic"],
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    data = body["data"]
    assert data["schema_version"] == "m31.index_tree.v1"
    assert data["entries"] == _INDEX_TREE_PAYLOAD["entries"]
    assert data["digests"] == _INDEX_TREE_PAYLOAD["digests"]
    assert data["freshness"] == _INDEX_TREE_PAYLOAD["freshness"]
    assert data["facets"] == _INDEX_TREE_PAYLOAD["facets"]

    args, kwargs = runner.calls[0]
    assert args == [
        "index-tree",
        "discover",
        "--from",
        "2026-01-01",
        "--to",
        "2026-01-31",
        "--facet",
        "time",
        "--facet",
        "topic",
        "--json",
    ]
    assert kwargs == {}


def test_index_tree_discover_without_filters_omits_date_and_facet_flags():
    runner = _FakeRunner(payload=_INDEX_TREE_PAYLOAD)
    client = _client(runner)

    response = client.get("/api/v1/search/index-tree/discover")

    assert response.status_code == 200
    args, _ = runner.calls[0]
    assert args == ["index-tree", "discover", "--json"]


def test_index_tree_discover_cli_failure_maps_to_error_envelope():
    runner = _FakeRunner(error=CLIError(1, "discover failed"))
    client = _client(runner)

    response = client.get("/api/v1/search/index-tree/discover")

    assert response.status_code == 502
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "CLI_ERROR"


# ── POST /v1/search/index-tree/navigate ─────────────────────────────────────


def test_index_tree_navigate_builds_filters_and_preserves_payload():
    runner = _FakeRunner(payload=_INDEX_TREE_PAYLOAD)
    client = _client(runner)

    response = client.post(
        "/api/v1/search/index-tree/navigate",
        json={
            "date_from": "2026-01-01",
            "date_to": "2026-01-31",
            "filters": [{"facet": "topic", "values": ["walk", "river"]}],
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    data = body["data"]
    assert data["entries"] == _INDEX_TREE_PAYLOAD["entries"]
    assert data["digests"] == _INDEX_TREE_PAYLOAD["digests"]
    assert data["freshness"] == _INDEX_TREE_PAYLOAD["freshness"]

    args, _ = runner.calls[0]
    assert args == [
        "index-tree",
        "navigate",
        "--from",
        "2026-01-01",
        "--to",
        "2026-01-31",
        "--filter",
        "topic=walk||river",
        "--json",
    ]


def test_index_tree_navigate_supports_multiple_filters():
    runner = _FakeRunner(payload=_INDEX_TREE_PAYLOAD)
    client = _client(runner)

    response = client.post(
        "/api/v1/search/index-tree/navigate",
        json={
            "filters": [
                {"facet": "topic", "values": ["walk"]},
                {"facet": "mood", "values": ["calm", "focused"]},
            ],
        },
    )

    assert response.status_code == 200
    args, _ = runner.calls[0]
    assert args == [
        "index-tree",
        "navigate",
        "--filter",
        "topic=walk",
        "--filter",
        "mood=calm||focused",
        "--json",
    ]


def test_index_tree_navigate_rejects_empty_filter_values_before_cli():
    runner = _FakeRunner(payload=_INDEX_TREE_PAYLOAD)
    client = _client(runner)

    response = client.post(
        "/api/v1/search/index-tree/navigate",
        json={"filters": [{"facet": "topic", "values": []}]},
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


# ── schema contract enforcement ─────────────────────────────────────────────


def test_index_tree_wrong_schema_version_rejected_with_502():
    wrong_payload = dict(_INDEX_TREE_PAYLOAD, schema_version="m30.index_tree.v0")

    discover = _client(_FakeRunner(payload=wrong_payload))
    response = discover.get("/api/v1/search/index-tree/discover")
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "CLI_CONTRACT_ERROR"

    navigate = _client(_FakeRunner(payload=wrong_payload))
    response = navigate.post("/api/v1/search/index-tree/navigate", json={})
    assert response.status_code == 502
    assert response.json()["error"]["code"] == "CLI_CONTRACT_ERROR"


# ── people filter: forwarded verbatim, CLI hits never re-filtered ────────────
#
# CLI v2.1.0 intersects ``--people`` itself (SQL L0 + Python L2 with Entity
# Graph alias canonicalisation). The GUI used to re-intersect hits by substring,
# which dropped alias-canonicalised hits and re-derived ``total``; these tests
# pin that the CLI answer is now passed through untouched.


def test_search_query_forwards_people_verbatim_and_never_discards_cli_hits():
    """A hit whose ``people`` carries an alias (not the typed name) must survive."""
    runner = _FakeRunner(
        payload={
            "results": [
                {"id": "1", "rel_path": "Journals/2026/05/a.md", "title": "光影集 A", "snippet": "x", "people": ["苏晴"]},
                {"id": "2", "rel_path": "Journals/2026/05/b.md", "title": "光影集 B", "snippet": "x", "people": ["Mina Chen"]},
                {"id": "3", "rel_path": "Journals/2026/05/c.md", "title": "光影集 C", "snippet": "x", "people": []},
                {"id": "4", "rel_path": "Journals/2026/05/d.md", "title": "光影集 D", "snippet": "x"},
            ],
            "total_matches": 4,
            "has_more": False,
        }
    )

    response = _client(runner).post(
        "/api/v1/search/query",
        json={"query": "光影集", "people": ["Mina"]},
    )

    assert response.status_code == 200
    data = response.json()["data"]
    # Every CLI hit survives, in CLI order, with its people array verbatim.
    assert [entry["id"] for entry in data["results"]] == ["1", "2", "3", "4"]
    assert [entry.get("people") for entry in data["results"]] == [["苏晴"], ["Mina Chen"], [], None]
    assert data["total"] == 4
    assert data["has_more"] is False
    # Exactly one CLI call: the search itself — no re-filtering, no hydration.
    assert len(runner.calls) == 1
    args, _ = runner.calls[0]
    assert args[args.index("--people") + 1] == "Mina"


def test_search_query_people_filter_passes_people_string_through_untouched():
    """The GUI neither splits nor normalises ``people``, and a hit whose people
    does not substring-match the typed filter still survives (the CLI vouched
    for it); nested ``metadata.people`` is surfaced as ``people``."""
    runner = _FakeRunner(
        payload={
            "results": [
                {"id": "1", "title": "a", "snippet": "x", "people": "Alice, Bob"},
                {"id": "2", "title": "b", "snippet": "x", "metadata": {"people": ["ALICE CHEN"]}},
            ],
            "total_matches": 2,
        }
    )
    response = _client(runner).post(
        "/api/v1/search/query",
        json={"query": "光影集", "people": ["bob"]},
    )
    assert response.status_code == 200
    results = response.json()["data"]["results"]
    assert [entry["id"] for entry in results] == ["1", "2"]
    assert results[0]["people"] == "Alice, Bob"
    assert results[1]["people"] == ["ALICE CHEN"]
    assert len(runner.calls) == 1


@pytest.mark.parametrize(
    ("payload_extra", "expected_total", "expected_has_more"),
    [
        # The CLI's explicit has_more wins.
        ({"total_matches": 3, "has_more": False}, 3, False),
        ({"total_matches": 40, "has_more": True}, 40, True),
        # No explicit has_more: derived from the CLI's own total, never re-derived
        # as offset + len(results) (which used to shrink the total to 1).
        ({"total_matches": 40}, 40, True),
        # No total at all: the projected result count, and a short page means no more.
        ({}, 1, False),
    ],
)
def test_search_query_people_filter_preserves_cli_total_and_has_more(
    payload_extra: dict[str, Any], expected_total: int, expected_has_more: bool
):
    runner = _FakeRunner(
        payload={
            "results": [{"id": "1", "title": "t1", "snippet": "s", "people": ["苏晴"]}],
            **payload_extra,
        }
    )
    response = _client(runner).post(
        "/api/v1/search/query",
        json={"query": "光影集", "people": ["苏晴"], "limit": 50},
    )

    data = response.json()["data"]
    assert len(data["results"]) == 1
    assert data["total"] == expected_total
    assert data["total_matches"] == expected_total
    assert data["has_more"] is expected_has_more
    assert len(runner.calls) == 1


def test_search_query_people_filter_alone_never_triggers_batch_get():
    """Presentable hits that merely lack ``people`` need no ``journal batch-get``."""
    runner = _FakeRunner(
        payload={
            "merged_results": [
                {"rel_path": "Journals/2026/05/a.md", "title": "光影集 A", "date": "2026-05-01", "snippet": "河边散步"},
                {"rel_path": "Journals/2026/05/b.md", "title": "光影集 B", "date": "2026-05-02", "snippet": "光影集讨论"},
            ],
            "total_matches": 2,
            "has_more": False,
        }
    )
    response = _client(runner).post(
        "/api/v1/search/query",
        json={"query": "光影集", "people": ["苏晴"]},
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert [entry["rel_path"] for entry in data["results"]] == [
        "Journals/2026/05/a.md",
        "Journals/2026/05/b.md",
    ]
    assert data["total"] == 2
    # Only the search call: no batch-get was issued just to fetch people.
    assert [args[:2] for args, _ in runner.calls] == [["search", "--compact"]]


def test_search_query_people_filter_still_hydrates_title_and_summary_for_date_only_hits():
    """Date-only L2 hits (no snippet/abstract) are still hydrated in ONE batch-get,
    and hydration never removes a hit the CLI already filtered for ``--people``."""
    class _SequenceRunner:
        def __init__(self) -> None:
            self.calls: list[list[str]] = []

        async def run_json(self, args: list[str], *, timeout: float | None = None):
            self.calls.append(list(args))
            if args[0] == "search":
                return {
                    "merged_results": [
                        {"rel_path": "Journals/2026/05/a.md", "title": "光影集 A", "date": "2026-05-01"},
                        {"rel_path": "Journals/2026/05/b.md", "title": "光影集 B", "date": "2026-05-02"},
                    ],
                    "total_matches": 2,
                    "has_more": False,
                }
            if args[:2] == ["journal", "batch-get"]:
                return {
                    "success": True,
                    "data": {
                        "items": [
                            {"rel_path": "Journals/2026/05/a.md", "title": "光影集 A", "abstract": "河边散步", "people": ["苏晴"]},
                            {"rel_path": "Journals/2026/05/b.md", "title": "光影集 B", "abstract": "光影集讨论", "people": ["Mina"]},
                        ]
                    },
                }
            raise AssertionError(f"unexpected CLI call: {args}")

    runner = _SequenceRunner()
    response = _client(runner).post(
        "/api/v1/search/query",
        json={"query": "光影集", "people": ["苏晴"]},
    )
    assert response.status_code == 200
    data = response.json()["data"]
    # Both CLI hits survive (the CLI already applied the people filter)…
    assert [entry["rel_path"] for entry in data["results"]] == [
        "Journals/2026/05/a.md",
        "Journals/2026/05/b.md",
    ]
    # …and the missing summaries were backfilled for presentation.
    assert [entry["abstract"] for entry in data["results"]] == ["河边散步", "光影集讨论"]
    assert data["total"] == 2
    # One search + exactly one batch-get (for title/summary, not for filtering).
    assert [call[:2] for call in runner.calls] == [["search", "--compact"], ["journal", "batch-get"]]


def test_search_query_hydration_preserves_matched_fragment_snippet():
    """Regression (G1 audit): a fragment's matched ``snippet`` survives hydration.

    CLI v2.1.0 (TOKENIZER_VERSION=3) snippets are lossless, so the retired
    "prefer the abstract over the jieba-tokenized snippet" branch must not drop
    a genuine match excerpt when a raw-filename title is backfilled.
    """
    rel_path = "Journals/2026/04/life-index_2026-04-01_001.md"

    class _SequenceRunner:
        def __init__(self) -> None:
            self.calls: list[list[str]] = []

        async def run_json(self, args: list[str], *, timeout: float | None = None):
            self.calls.append(list(args))
            if args[0] == "search":
                return {
                    "merged_results": [
                        {
                            "rel_path": rel_path,
                            "title": "life-index_2026-04-01_001.md",
                            "date": "2026-04-01",
                            "entry_kind": "fragment",
                            "snippet": "西湖晨跑遇见老友",
                        }
                    ],
                    "total_matches": 1,
                    "has_more": False,
                }
            if args[:2] == ["journal", "batch-get"]:
                return {
                    "success": True,
                    "data": {
                        "items": [
                            {
                                "rel_path": rel_path,
                                "title": "",
                                "abstract": "清晨沿西湖跑步，遇见久违的老友。",
                                "content": "西湖晨跑遇见老友\n后来一起去吃了早餐。",
                            }
                        ]
                    },
                }
            raise AssertionError(f"unexpected CLI call: {args}")

    runner = _SequenceRunner()
    response = _client(runner).post("/api/v1/search/query", json={"query": "西湖晨跑"})

    assert response.status_code == 200
    assert [call[:2] for call in runner.calls] == [["search", "--compact"], ["journal", "batch-get"]]
    entry = response.json()["data"]["results"][0]
    # Hydration backfilled the missing title and abstract…
    assert entry["title"] not in ("", "life-index_2026-04-01_001.md")
    assert entry["abstract"] == "清晨沿西湖跑步，遇见久违的老友。"
    # …and the matched snippet is CLI truth that stays verbatim.
    assert entry["snippet"] == "西湖晨跑遇见老友"


def test_search_query_surfaces_total_matches_and_has_more_without_people_filter():
    runner = _FakeRunner(
        payload={
            "results": [{"id": str(i), "title": f"t{i}", "snippet": "s"} for i in range(100)],
            "total_matches": 130,
        }
    )
    response = _client(runner).post(
        "/api/v1/search/query",
        json={"query": "光影集", "limit": 100, "offset": 20},
    )
    assert response.status_code == 200
    data = response.json()["data"]
    args, _ = runner.calls[0]
    assert args[args.index("--limit") + 1] == "100"
    assert data["total"] == 130
    assert data["total_matches"] == 130
    assert data["has_more"] is True
    assert len(data["results"]) == 100


def test_search_query_rejects_limit_above_100():
    runner = _FakeRunner(payload={"results": []})
    response = _client(runner).post("/api/v1/search/query", json={"limit": 101})
    assert response.status_code == 422
    assert runner.calls == []


def test_search_query_forwards_native_entry_kind_and_skips_hydration_with_display_label():
    runner = _FakeRunner(
        payload={
            "merged_results": [
                {
                    "rel_path": "Journals/2026/04/life-index_2026-04-01_001.md",
                    "title": "",
                    "display_label": "西湖晨跑碎片",
                    "date": "2026-04-01",
                    "entry_kind": "fragment",
                    "snippet": "西湖晨跑遇见老友",
                }
            ],
            "total_matches": 1,
            "has_more": False,
        }
    )
    response = _client(runner).post(
        "/api/v1/search/query",
        json={"entry_kinds": ["fragment"], "limit": 20},
    )
    assert response.status_code == 200
    args, _ = runner.calls[0]
    assert "--entry-kind" in args
    assert args[args.index("--entry-kind") + 1] == "fragment"
    # Single CLI call only: valid display_label + snippet requires no batch-get hydration.
    assert len(runner.calls) == 1
    assert response.json()["data"]["results"][0]["display_label"] == "西湖晨跑碎片"
    assert response.json()["data"]["results"][0]["snippet"] == "西湖晨跑遇见老友"


def test_search_query_rejects_digest_entry_kind_constitutionally():
    runner = _FakeRunner(payload={"results": []})
    response = _client(runner).post(
        "/api/v1/search/query",
        json={"entry_kinds": ["digest"]},
    )
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


def test_search_query_forwards_has_attachments_and_projects_attachment_count():
    runner = _FakeRunner(
        payload={
            "merged_results": [
                {
                    "rel_path": "Journals/2026/12/life-index_2026-12-24_001.md",
                    "title": "带着照片的日记",
                    "date": "2026-12-24",
                    "entry_kind": "journal",
                    "attachment_count": 3,
                },
                {
                    "rel_path": "Journals/2026/12/life-index_2026-12-24_002.md",
                    "title": "异常计数清洗",
                    "date": "2026-12-24",
                    "entry_kind": "fragment",
                    "attachment_count": True,
                },
                {
                    "rel_path": "Journals/2026/12/life-index_2026-12-24_003.md",
                    "title": "负数计数清洗",
                    "date": "2026-12-24",
                    "entry_kind": "journal",
                    "attachment_count": -1,
                },
            ],
            "total_matches": 3,
            "has_more": False,
        }
    )
    response = _client(runner).post(
        "/api/v1/search/query",
        json={"has_attachments": True, "limit": 20},
    )
    assert response.status_code == 200
    args, _ = runner.calls[0]
    assert "--has-attachments" in args
    results = response.json()["data"]["results"]
    assert results[0]["attachment_count"] == 3
    assert "attachment_count" not in results[1]
    assert "attachment_count" not in results[2]
