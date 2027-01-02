"""OpenAPI contract guards for the GUI 1.0 surface.

``openapi.json`` is exported from the routers' ``response_model`` declarations
and ``src/api/generated.ts`` is generated from ``openapi.json``, so those
declarations are the only description of the response shapes.  Routes that send
CLI-owned values verbatim are not re-validated by FastAPI at runtime; this module
is what holds every declared model to the JSON its route actually sends.
"""

from __future__ import annotations

import copy
import importlib
import json
from typing import Any

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
import httpx
import pytest

from backend.core.contracts import (
    SCHEMA_AGGREGATE,
    SCHEMA_ATTACHMENT_INSPECT,
    SCHEMA_BRIEF,
    SCHEMA_DIGEST,
    SCHEMA_HEALTH,
    SCHEMA_INDEX_TREE,
    SCHEMA_JOURNAL,
)
from backend.main import app


def _module(feature: str) -> Any:
    # The feature packages re-export ``router`` (the APIRouter), which shadows
    # the submodule of the same name for ``import ... as``.
    return importlib.import_module(f"backend.features.{feature}.router")


system, reader, media, search, brief, ask, remote, capture = (
    _module(name)
    for name in ("system", "reader", "media", "search", "brief", "ask", "remote", "capture")
)

#: In-scope operations that answer with a stream or raw bytes, not JSON.
NON_JSON_OPERATIONS = {
    ("POST", "/api/ask/stream"),
    ("GET", "/api/v1/media/file/{file_path}"),
    ("HEAD", "/api/v1/media/file/{file_path}"),
}
BARE_PATHS = {"/api/ask/health"}
#: The only operations still publishing ``data`` as an untyped object.  This
#: list only shrinks: a new route names its model instead of joining it.
UNTYPED_DATA_OPERATIONS = {
    ("PUT", "/api/v1/journals/{journal_id}"),
    ("POST", "/api/v1/journals/{journal_id}/edit"),
    ("POST", "/api/v1/journals/{journal_id}/confirm"),
    ("GET", "/api/v1/media/inspect/{file_path}"),
    ("GET", "/api/v1/reader/digest"),
    ("POST", "/api/v1/reader/digest/link"),
}


def _json_routes() -> dict[tuple[str, str], APIRoute]:
    routes: dict[tuple[str, str], APIRoute] = {}
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        path = route.path_format
        if not (path.startswith(("/api/v1/", "/api/ask/")) or path == "/api/system/config"):
            continue
        for method in route.methods:
            if (method, path) not in NON_JSON_OPERATIONS:
                routes[(method, path)] = route
    return routes


# ── static schema guard ───────────────────────────────────────────────────


def test_every_json_operation_publishes_a_typed_200_schema():
    schema = app.openapi()
    components = schema["components"]["schemas"]
    routes = _json_routes()
    assert routes
    untyped: set[tuple[str, str]] = set()

    for (method, path), route in routes.items():
        label = f"{method} {path}"
        assert route.response_model is not None, f"{label}: no response_model"
        body = schema["paths"][path][method.lower()]["responses"]["200"]["content"][
            "application/json"
        ]["schema"]
        assert "$ref" in body, f"{label}: untyped 200 schema {body}"
        properties = components[body["$ref"].rsplit("/", 1)[-1]]["properties"]
        if path in BARE_PATHS:
            assert "ok" not in properties, f"{label}: must stay a bare payload"
            continue
        arms = [arm for arm in properties["data"]["anyOf"] if arm.get("type") != "null"]
        assert len(arms) == 1, f"{label}: ambiguous data schema {arms}"
        if "$ref" not in arms[0]:
            assert arms[0].get("type") == "object", f"{label}: generic data schema {arms[0]}"
            untyped.add((method, path))

    assert untyped == UNTYPED_DATA_OPERATIONS


@pytest.mark.parametrize(
    ("path", "model_name"),
    [
        ("/api/v1/fragments", "FragmentCaptureData"),
        ("/api/v1/journals", "JournalCaptureData"),
    ],
)
def test_capture_creates_publish_named_open_schemas(path, model_name):
    schema = app.openapi()
    components = schema["components"]["schemas"]
    body = schema["paths"][path]["post"]["responses"]["200"]["content"]["application/json"]
    envelope = components[body["schema"]["$ref"].rsplit("/", 1)[-1]]

    assert {"$ref": f"#/components/schemas/{model_name}"} in envelope["properties"]["data"]["anyOf"]
    assert components[model_name]["additionalProperties"] is True


def test_search_entry_model_matches_the_projection_exactly():
    assert set(search.SearchQueryResultEntry.model_fields) == set(search._ENTRY_FIELDS)


# ── wire conformance ──────────────────────────────────────────────────────


class StubRunner:
    """Deterministic CLIRunner double: replays JSON payloads in order."""

    health_timeout = 1.0

    def __init__(self, *payloads: dict[str, Any]):
        self._payloads = list(payloads)

    async def _next(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        # Routes annotate CLI payloads in place.
        return copy.deepcopy(self._payloads.pop(0))

    run_json = run_write_json = run_write_with_data_file = _next

    async def run_text(self, *args: Any, **kwargs: Any) -> str:
        return ""


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("LIFE_INDEX_PUBLIC_LINK_AUTH_ENABLED", raising=False)
    monkeypatch.delenv("LIFE_INDEX_HOST_AGENT_URL", raising=False)
    yield TestClient(app)
    app.dependency_overrides.clear()


def _cli(feature: Any, *payloads: dict[str, Any]) -> None:
    runner = StubRunner(*payloads)
    app.dependency_overrides[feature.get_cli_runner] = lambda: runner


def _host_agent(monkeypatch: pytest.MonkeyPatch, payload: dict[str, Any]) -> None:
    transport = httpx.MockTransport(lambda request: httpx.Response(200, json=payload))
    monkeypatch.setattr(ask, "get_ask_agent_url", lambda: "http://127.0.0.1:9")
    monkeypatch.setattr(
        ask, "_create_async_client", lambda timeout: httpx.AsyncClient(transport=transport)
    )


def _journal(data: dict[str, Any]) -> dict[str, Any]:
    return {"success": True, "schema_version": SCHEMA_JOURNAL, "data": data}


ENTRY_ID = "2026/04/life-index_2026-04-01_001"
REL_PATH = f"Journals/{ENTRY_ID}.md"
EXTRA = {"additive_field": {"kept": [1, None]}}

DELETE_PAYLOAD = {
    "rel_path": REL_PATH,
    "id": "entry-1",
    "title": "Walk",
    "display_label": None,
    "date": "2026-04-01",
    "entry_kind": "journal",
    "file_sha256": "abc123",
    "attachments": {
        "moves": ["attachments/2026/04/a.png"],
        "kept": [
            {
                "rel_path": "attachments/2026/04/b.png",
                "reason": "shared",
                "used_by": [REL_PATH],
                **EXTRA,
            }
        ],
    },
    "referenced_by": [{"rel_path": REL_PATH, "entry_kind": "journal"}],
    "unreadable_paths": [],
    "recoverable": True,
    "restore_command": None,
    "dry_run": False,
    "applied": True,
    "deleted_at": "2026-04-02T10:00:00+08:00",
    "write_outcome": "success",
    "index_status": "complete",
    "side_effects_status": "complete",
    "side_effects": [{"name": "index"}],
    **EXTRA,
}

RESTORE_PAYLOAD = {
    "rel_path": REL_PATH,
    "id": "entry-1",
    "entry_kind": "journal",
    "attachments": ["attachments/2026/04/a.png"],
    "missing_attachments": [],
    "dry_run": False,
    "applied": True,
    "write_outcome": "success",
    **EXTRA,
}

SEARCH_PAYLOAD = {
    "results": [
        {
            "entry_kind": "journal",
            "id": "entry-1",
            "rel_path": REL_PATH,
            "title": "Walk",
            "display_label": "Walk",
            "date": "2026-04-01",
            "snippet": "a <mark>walk</mark>",
            "abstract": "A walk.",
            "topics": ["life"],
            "moods": ["calm"],
            "people": ["A"],
            "tags": ["t"],
            "location": "Lake",
            "project": "P",
            "match_level": "l3",
            "confidence": 0.9,
            "matched_wordings": ["walk"],
            "matched_in": ["title"],
            "attachment_count": 1,
        }
    ],
    "total_matches": 1,
    "has_more": False,
    "no_confident_match": False,
    "entity_expansion": {"terms": []},
    "warnings": [],
    "meta": {},
    "overview": {"outside_filters": 2},
}

FRAGMENT_PAYLOAD = {
    "success": True,
    "id": "frag-1",
    "rel_path": REL_PATH,
    "date": "2026-04-01",
    "expressed_at": "2026-04-01T10:00:00+08:00",
    "ingested_at": "2026-04-01T10:00:05+08:00",
    "deduplicated": False,
    "write_outcome": "created",
    "index_status": "complete",
    "stored_text": "note",
    "attachments": [{"rel_path": "attachments/2026/04/a.png"}],
    "attachment_exif": [{"rel_path": "attachments/2026/04/a.png"}],
    "unapplied_attachments_count": 1,
    "unapplied_attachments": ["b.png"],
    "dedupe_warning": "partial check",
    "warnings": ["slow index"],
    **EXTRA,
}

JOURNAL_WRITE_PAYLOAD = {
    "success": True,
    "id": "entry-1",
    "journal_path": REL_PATH,
    "rel_path": REL_PATH,
    "write_outcome": "created",
    "index_status": "complete",
    "needs_confirmation": True,
    "confirmation": {"kind": "related_entries"},
    "confirmation_message": "Pick related entries",
    "related_candidates": [{"rel_path": REL_PATH}],
    "attachments_processed": [{"rel_path": "attachments/2026/04/a.png"}],
    "location_auto_filled": True,
    "weather_auto_filled": False,
    **EXTRA,
}

TREE_PAYLOAD = {
    "success": True,
    "schema_version": SCHEMA_INDEX_TREE,
    "command": "index-tree.discover",
    "generated_at": "2026-04-01T00:00:00Z",
    "data": {
        "facets": {},
        "entries": [{"rel_path": REL_PATH}],
        "entry_pointers": [REL_PATH],
        "digests": [],
        "freshness": {"stale": False},
        **EXTRA,
    },
    **EXTRA,
}


def _prepare_handshake(monkeypatch):
    _cli(
        system,
        {"package_version": "2.1.0"},
        {"schema_version": SCHEMA_HEALTH, "status": "healthy", "data": {"checks": []}},
    )


def _prepare_system_config(monkeypatch):
    monkeypatch.setattr(system, "resolve_host_agent_url", lambda: None)
    monkeypatch.setattr(system, "save_persisted_host_agent_url", lambda url: None)


def _prepare_tailscale(monkeypatch):
    monkeypatch.setattr(remote, "detect_tailscale_serve_https_url", lambda: None)


#: (method, OpenAPI path) -> (setup, request path, TestClient.request kwargs)
CASES: dict[tuple[str, str], tuple[Any, str, dict[str, Any]]] = {
    ("GET", "/api/v1/system/handshake"): (_prepare_handshake, "/api/v1/system/handshake", {}),
    ("GET", "/api/system/config"): (_prepare_system_config, "/api/system/config", {}),
    ("PUT", "/api/system/config"): (
        _prepare_system_config,
        "/api/system/config",
        {"json": {"host_agent_url": None}},
    ),
    ("GET", "/api/ask/health"): (
        lambda mp: mp.setattr(ask, "get_ask_agent_url", lambda: None),
        "/api/ask/health",
        {},
    ),
    ("GET", "/api/ask/orbit-config"): (
        lambda mp: _host_agent(
            mp,
            {
                "provider": "openai",
                "model": "m",
                "base_url": "",
                "api_key_set": False,
                "provider_configured": False,
                "reasoning_effort": "default",
                "config_path": "orbit.json",
            },
        ),
        "/api/ask/orbit-config",
        {},
    ),
    ("PUT", "/api/ask/orbit-config"): (
        lambda mp: _host_agent(
            mp,
            {
                "provider": "openai",
                "model": "m",
                "base_url": "",
                "api_key_set": True,
                "provider_configured": True,
            },
        ),
        "/api/ask/orbit-config",
        {"json": {"model": "m"}},
    ),
    ("POST", "/api/ask/orbit-reset"): (
        lambda mp: _host_agent(mp, {"cleared": 3}),
        "/api/ask/orbit-reset",
        {},
    ),
    ("GET", "/api/v1/reader/entries"): (
        lambda mp: _cli(
            reader,
            _journal(
                {
                    "items": [{"rel_path": REL_PATH}],
                    "total_matches": 1,
                    "has_more": False,
                    "sort": "date_desc",
                }
            ),
            {"schema_version": SCHEMA_INDEX_TREE, "data": {"digests": [{"date": "2026-04-01"}]}},
        ),
        "/api/v1/reader/entries?month=2026-04",
        {},
    ),
    ("GET", "/api/v1/reader/deleted"): (
        lambda mp: _cli(
            reader,
            _journal({"items": [{"rel_path": REL_PATH}], "total_matches": 1, "total_found": 1}),
        ),
        "/api/v1/reader/deleted",
        {},
    ),
    ("GET", "/api/v1/reader/journal"): (
        lambda mp: _cli(reader, _journal({"rel_path": REL_PATH, "title": "Walk", **EXTRA})),
        f"/api/v1/reader/journal?rel_path={REL_PATH}",
        {},
    ),
    ("POST", "/api/v1/reader/batch-get"): (
        lambda mp: _cli(reader, _journal({"items": [{"rel_path": REL_PATH}], **EXTRA})),
        "/api/v1/reader/batch-get",
        {"json": {"rel_paths": [REL_PATH]}},
    ),
    ("GET", "/api/v1/reader/digests"): (
        lambda mp: _cli(
            reader,
            {"success": True, "schema_version": SCHEMA_DIGEST, "items": [{"date": "2026-04-01"}]},
        ),
        "/api/v1/reader/digests",
        {},
    ),
    ("GET", "/api/v1/reader/digest"): (
        lambda mp: _cli(
            reader,
            {"success": True, "schema_version": SCHEMA_DIGEST, "digest": {"date": "2026-04-01"}},
        ),
        "/api/v1/reader/digest?date=2026-04-01",
        {},
    ),
    ("POST", "/api/v1/reader/digest/link"): (
        lambda mp: _cli(reader, {"success": True, "schema_version": SCHEMA_DIGEST}),
        "/api/v1/reader/digest/link",
        {"json": {"date": "2026-04-01", "add": [REL_PATH]}},
    ),
    ("GET", "/api/v1/media/inspect/{file_path}"): (
        lambda mp: _cli(
            media,
            {"success": True, "schema_version": SCHEMA_ATTACHMENT_INSPECT, "data": {"file": {}}},
        ),
        "/api/v1/media/inspect/attachments/2026/04/a.png",
        {},
    ),
    ("POST", "/api/v1/search/query"): (
        lambda mp: _cli(search, SEARCH_PAYLOAD),
        "/api/v1/search/query",
        {"json": {"query": "walk"}},
    ),
    ("GET", "/api/v1/search/index-tree/discover"): (
        lambda mp: _cli(search, TREE_PAYLOAD),
        "/api/v1/search/index-tree/discover",
        {},
    ),
    ("POST", "/api/v1/search/index-tree/navigate"): (
        lambda mp: _cli(search, TREE_PAYLOAD),
        "/api/v1/search/index-tree/navigate",
        {"json": {}},
    ),
    ("GET", "/api/v1/brief"): (
        lambda mp: _cli(brief, {"schema_version": SCHEMA_BRIEF, **EXTRA}),
        "/api/v1/brief",
        {},
    ),
    ("GET", "/api/v1/brief/heatmap"): (
        lambda mp: _cli(
            brief,
            {
                "schema_version": SCHEMA_AGGREGATE,
                "buckets": [{"key": "2026-04-01", "count": 2}],
                "result": {"count": 1},
            },
        ),
        "/api/v1/brief/heatmap?month=2026-04",
        {},
    ),
    ("POST", "/api/v1/fragments"): (
        lambda mp: _cli(capture, FRAGMENT_PAYLOAD),
        "/api/v1/fragments",
        {
            "data": {
                "text": "note",
                "expressed_at": "2026-04-01T10:00:00+08:00",
                "date": "2026-04-01",
                "source_channel": "gui",
                "source_message_id": "msg-1",
            }
        },
    ),
    ("POST", "/api/v1/journals"): (
        lambda mp: _cli(capture, JOURNAL_WRITE_PAYLOAD),
        "/api/v1/journals",
        {"data": {"title": "Walk", "content": "Around the lake"}},
    ),
    ("PUT", "/api/v1/journals/{journal_id}"): (
        lambda mp: _cli(capture, {"success": True, **EXTRA}),
        f"/api/v1/journals/{ENTRY_ID}",
        {"json": {"title": "New"}},
    ),
    ("POST", "/api/v1/journals/{journal_id}/edit"): (
        lambda mp: _cli(capture, {"success": True, **EXTRA}),
        f"/api/v1/journals/{ENTRY_ID}/edit",
        {"data": {"patch": json.dumps({"title": "New"})}},
    ),
    ("POST", "/api/v1/journals/{journal_id}/confirm"): (
        lambda mp: _cli(capture, {"success": True, **EXTRA}),
        f"/api/v1/journals/{ENTRY_ID}/confirm",
        {"json": {"location": "Lake"}},
    ),
    ("POST", "/api/v1/journals/{journal_id}/delete/preview"): (
        lambda mp: _cli(capture, _journal(DELETE_PAYLOAD)),
        f"/api/v1/journals/{ENTRY_ID}/delete/preview",
        {},
    ),
    ("POST", "/api/v1/journals/{journal_id}/delete"): (
        lambda mp: _cli(capture, _journal(DELETE_PAYLOAD)),
        f"/api/v1/journals/{ENTRY_ID}/delete",
        {"json": {"expected_sha256": "abc123"}},
    ),
    ("POST", "/api/v1/journals/{journal_id}/restore"): (
        lambda mp: _cli(capture, _journal(RESTORE_PAYLOAD)),
        f"/api/v1/journals/{ENTRY_ID}/restore",
        {},
    ),
    ("GET", "/api/v1/remote/channels"): (_prepare_tailscale, "/api/v1/remote/channels", {}),
    ("POST", "/api/v1/remote/pair"): (
        _prepare_tailscale,
        "/api/v1/remote/pair",
        {"json": {"channel": "custom_https", "custom_origin": "https://journal.example.com"}},
    ),
    ("POST", "/api/v1/remote/revoke"): (_prepare_tailscale, "/api/v1/remote/revoke", {}),
}


def _send(
    key: tuple[str, str], client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> httpx.Response:
    prepare, url, kwargs = CASES[key]
    prepare(monkeypatch)
    response = client.request(key[0], url, **kwargs)
    assert response.status_code == 200, response.text
    return response


def test_every_json_operation_has_a_conformance_case():
    assert set(CASES) == set(_json_routes())


@pytest.mark.parametrize("key", list(CASES), ids=lambda key: f"{key[0]} {key[1]}")
def test_wire_json_round_trips_losslessly_through_the_declared_model(
    key, client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    response = _send(key, client, monkeypatch)
    model = _json_routes()[key].response_model

    # Strict: a wrong type or missing required field raises.  Equality: a wire
    # key the model does not declare (and does not keep as an extra) is lost.
    parsed = model.model_validate_json(response.content, strict=True)
    assert parsed.model_dump(mode="json", exclude_unset=True) == response.json()


# ── additive CLI fields survive ───────────────────────────────────────────


@pytest.mark.parametrize(
    "key",
    [
        ("GET", "/api/v1/reader/journal"),
        ("POST", "/api/v1/reader/batch-get"),
        ("GET", "/api/v1/brief"),
        ("GET", "/api/v1/search/index-tree/discover"),
        ("POST", "/api/v1/search/index-tree/navigate"),
        ("POST", "/api/v1/fragments"),
        ("POST", "/api/v1/journals"),
        ("POST", "/api/v1/journals/{journal_id}/delete/preview"),
        ("POST", "/api/v1/journals/{journal_id}/delete"),
        ("POST", "/api/v1/journals/{journal_id}/restore"),
        ("PUT", "/api/v1/journals/{journal_id}"),
    ],
    ids=lambda key: f"{key[0]} {key[1]}",
)
def test_route_keeps_unknown_cli_fields(
    key, client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    data = _send(key, client, monkeypatch).json()["data"]
    assert data["additive_field"] == EXTRA["additive_field"]
    if key[1].startswith("/api/v1/search/index-tree/"):
        assert data["data"]["entries"] == [{"rel_path": REL_PATH}]
        assert data["data"]["additive_field"] == EXTRA["additive_field"]


def test_handshake_keeps_unknown_error_detail_fields(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    _prepare_handshake(monkeypatch)
    real = system.run_handshake

    async def with_extra_error_field(runner):
        result = await real(runner)
        result["error"] = {"code": "X", "message": "m", **EXTRA}
        return result

    monkeypatch.setattr(system, "run_handshake", with_extra_error_field)
    error = client.get("/api/v1/system/handshake").json()["data"]["error"]
    assert error["additive_field"] == EXTRA["additive_field"]


@pytest.mark.parametrize(
    ("model", "required"),
    [
        (reader.ReaderJournalData, {"backlink_state": "empty"}),
        (brief.BriefData, {"schema_version": SCHEMA_BRIEF, "incomplete_sections": []}),
        (search.IndexTreeData, {"schema_version": SCHEMA_INDEX_TREE}),
        (capture.JournalDeleteData, {"rel_path": REL_PATH}),
        (capture.JournalRestoreData, {"rel_path": REL_PATH}),
        (system.SystemHandshakeErrorDetail, {"code": "X", "message": "m"}),
    ],
    ids=lambda value: getattr(value, "__name__", ""),
)
def test_additive_models_are_open(model, required):
    assert model.model_json_schema(mode="serialization")["additionalProperties"] is True
    dumped = model.model_validate({**required, **EXTRA}).model_dump()
    assert dumped["additive_field"] == EXTRA["additive_field"]


# ── declaring a model never changes what is sent ──────────────────────────


@pytest.mark.parametrize(
    ("feature", "method", "url", "kwargs", "cli_data"),
    [
        (
            reader,
            "GET",
            "/api/v1/reader/entries",
            {},
            {"items": [], "total_matches": None, "has_more": False, "sort": None},
        ),
        (reader, "POST", "/api/v1/reader/batch-get", {"json": {"rel_paths": [REL_PATH]}}, {}),
        (
            capture,
            "POST",
            f"/api/v1/journals/{ENTRY_ID}/delete",
            {"json": {"expected_sha256": "abc123"}},
            {"applied": "yes", "referenced_by": None},
        ),
        (capture, "POST", f"/api/v1/journals/{ENTRY_ID}/restore", {}, {"attachments": {}}),
    ],
    ids=["entries", "batch-get", "delete", "restore"],
)
def test_off_contract_cli_values_are_sent_verbatim_not_turned_into_errors(
    feature, method, url, kwargs, cli_data, client: TestClient
):
    """A write the CLI already committed must never surface as a 500."""
    _cli(feature, _journal(cli_data))
    response = client.request(method, url, **kwargs)

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    for name, value in cli_data.items():
        assert data[name] == value
    if feature is capture:
        assert data == cli_data


def test_absent_optional_keys_are_not_padded_onto_the_wire(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
):
    channels = _send(("GET", "/api/v1/remote/channels"), client, monkeypatch).json()["data"]
    for name in ("custom_https", "cloudflare_quick_tunnel"):
        assert "serve_configured" not in channels[name]
        assert "https_url" not in channels[name]

    health = _send(("GET", "/api/ask/health"), client, monkeypatch).json()
    assert set(health) == {"state", "configured", "ready", "reason"}
