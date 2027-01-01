"""Feature tests for ``backend/features/brief``.

Each test mounts the router on a standalone FastAPI app (``/api`` prefix,
matching ``backend/main.py``) with the injectable ``get_cli_runner``
dependency overridden by a deterministic in-memory double. Externally
visible claims pinned here:

- ``GET /v1/brief`` runs exactly one ``brief --view <view> --json`` call,
  validates ``brief.v1`` additively, preserves every section verbatim
  (including the additive ``digest_status.recently_touched`` /
  ``ingested_today_count`` / ``scan_complete`` / ``unreadable_paths``), and
  derives ``incomplete_sections`` listing every section whose
  ``scan_complete`` is explicitly ``False`` so the UI can never hide a
  partial-scan warning;
- ``GET /v1/brief/heatmap`` computes exact month bounds via
  ``calendar.monthrange`` (leap-year Feb 2024 → ``2024-02-01..2024-02-29``),
  issues exactly ONE ``aggregate --range … --unit day --predicate
  journal_count --json`` call, rejects future months with 400
  ``HEATMAP_MONTH_FUTURE`` before any CLI invocation, and never fabricates
  zero counts: only CLI-reported buckets are projected, malformed bucket
  shapes fail closed with 502 ``CLI_CONTRACT_ERROR``, and a CLI failure
  surfaces as a mapped error instead of a fake all-zero month.
"""

from __future__ import annotations

import calendar
import json
from datetime import datetime
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.core.errors import CLIError
from backend.features.brief.router import get_cli_runner, router as brief_router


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
    app.include_router(brief_router, prefix="/api")
    app.dependency_overrides[get_cli_runner] = lambda: runner
    return TestClient(app)


_BRIEF_PAYLOAD = {
    "schema_version": "brief.v1",
    "calendar": {"date": "2026-12-21", "scan_complete": True},
    "standing_ages": {"items": [], "scan_complete": True},
    "digest_status": {
        "scan_complete": True,
        "recently_touched": ["d1"],
        "ingested_today_count": 2,
        "unreadable_paths": [],
    },
    "recent_7_days": {"items": [], "scan_complete": True, "unreadable_paths": []},
    "archive_activity": {"items": [], "scan_complete": True, "unreadable_paths": []},
    "on_this_day": {"items": []},
}


def _aggregate_payload() -> dict[str, Any]:
    return {
        "success": True,
        "schema_version": "m16.aggregate.v0",
        "buckets": [
            {"key": "2024-02-03", "count": 2, "evidence_paths": []},
            {"key": "2024-02-01", "count": 1, "evidence_paths": []},
        ],
        "result": {"count": 2, "exactness": "exact", "confidence": "high"},
    }


# ── GET /v1/brief ───────────────────────────────────────────────────────────


def test_brief_day_view_preserves_all_sections_and_additive_fields():
    runner = _FakeRunner(payload=_BRIEF_PAYLOAD)
    client = _client(runner)

    response = client.get("/api/v1/brief")

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    data = body["data"]
    assert data["schema_version"] == "brief.v1"
    for section in ("calendar", "standing_ages", "digest_status", "recent_7_days",
                    "archive_activity", "on_this_day"):
        assert data[section] == _BRIEF_PAYLOAD[section]
    digest_status = data["digest_status"]
    assert digest_status["recently_touched"] == ["d1"]
    assert digest_status["ingested_today_count"] == 2
    assert digest_status["scan_complete"] is True
    assert digest_status["unreadable_paths"] == []
    assert data["incomplete_sections"] == []

    args, kwargs = runner.calls[0]
    assert args == ["brief", "--view", "day", "--json"]
    assert kwargs == {}


def test_brief_session_view_forwards_date():
    runner = _FakeRunner(payload=_BRIEF_PAYLOAD)
    client = _client(runner)

    response = client.get(
        "/api/v1/brief", params={"view": "session", "date": "2026-12-21"}
    )

    assert response.status_code == 200
    args, _ = runner.calls[0]
    assert args == ["brief", "--view", "session", "--date", "2026-12-21", "--json"]


def test_brief_invalid_date_fails_before_cli_with_400():
    runner = _FakeRunner(payload=_BRIEF_PAYLOAD)
    client = _client(runner)

    response = client.get("/api/v1/brief", params={"view": "day", "date": "not-a-date"})

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert runner.calls == []


def test_brief_incomplete_sections_populated_on_partial_scan():
    payload = json_deepcopy(_BRIEF_PAYLOAD)
    payload["recent_7_days"]["scan_complete"] = False
    payload["archive_activity"]["scan_complete"] = False
    runner = _FakeRunner(payload=payload)
    client = _client(runner)

    response = client.get("/api/v1/brief")

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["incomplete_sections"] == ["recent_7_days", "archive_activity"]
    # The partial-scan facts themselves are preserved verbatim, never softened.
    assert data["recent_7_days"]["scan_complete"] is False
    assert data["archive_activity"]["scan_complete"] is False
    # Sections with an explicit True (or no flag at all) stay out of the list.
    assert data["digest_status"]["scan_complete"] is True
    assert "digest_status" not in data["incomplete_sections"]
    assert "on_this_day" not in data["incomplete_sections"]


def test_brief_wrong_schema_version_rejected_with_502():
    wrong_payload = dict(_BRIEF_PAYLOAD, schema_version="brief.v2")
    runner = _FakeRunner(payload=wrong_payload)
    client = _client(runner)

    response = client.get("/api/v1/brief")

    assert response.status_code == 502
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "CLI_CONTRACT_ERROR"


def test_brief_cli_failure_maps_to_error_envelope():
    runner = _FakeRunner(error=CLIError(1, "brief exploded"))
    client = _client(runner)

    response = client.get("/api/v1/brief")

    assert response.status_code == 502
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "CLI_ERROR"


# ── GET /v1/brief/heatmap ───────────────────────────────────────────────────


def test_heatmap_leap_year_february_bounds_and_single_aggregate_call():
    runner = _FakeRunner(payload=_aggregate_payload())
    client = _client(runner)

    response = client.get("/api/v1/brief/heatmap", params={"month": "2024-02"})

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    data = body["data"]
    assert data["month"] == "2024-02"
    assert data["since"] == "2024-02-01"
    assert data["until"] == "2024-02-29"
    assert data["total_days_in_month"] == 29
    # Only CLI-reported buckets, date-ascending; missing days are absent,
    # never fabricated as zero counts.
    assert data["days"] == [
        {"date": "2024-02-01", "count": 1},
        {"date": "2024-02-03", "count": 2},
    ]
    assert all(day["date"] != "2024-02-02" for day in data["days"])
    assert data["active_days"] == 2

    # Exactly ONE aggregate invocation for the whole heatmap.
    assert len(runner.calls) == 1
    args, kwargs = runner.calls[0]
    assert args == [
        "aggregate",
        "--range",
        "2024-02-01..2024-02-29",
        "--unit",
        "day",
        "--predicate",
        "journal_count",
        "--json",
    ]
    assert kwargs == {}


def test_heatmap_non_leap_year_february_bounds():
    runner = _FakeRunner(payload={**_aggregate_payload(), "buckets": []})
    client = _client(runner)

    response = client.get("/api/v1/brief/heatmap", params={"month": "2023-02"})

    assert response.status_code == 200
    args, _ = runner.calls[0]
    assert "--range" in args
    assert "2023-02-01..2023-02-28" in args
    assert response.json()["data"]["total_days_in_month"] == 28


def test_heatmap_current_month_is_allowed():
    now = datetime.now()
    current = now.strftime("%Y-%m")
    last_day = calendar.monthrange(now.year, now.month)[1]
    runner = _FakeRunner(payload=_aggregate_payload())
    client = _client(runner)

    response = client.get("/api/v1/brief/heatmap", params={"month": current})

    assert response.status_code == 200
    data = response.json()["data"]
    assert data["month"] == current
    assert data["until"] == f"{current}-{last_day:02d}"


def test_heatmap_future_month_rejected_with_400_before_any_cli_call():
    now = datetime.now()
    future = f"{now.year + 1}-{now.month:02d}"
    runner = _FakeRunner(payload=_aggregate_payload())
    client = _client(runner)

    response = client.get("/api/v1/brief/heatmap", params={"month": future})

    assert response.status_code == 400
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "HEATMAP_MONTH_FUTURE"
    # Rejected before any CLI invocation — no fake zeros, no wasted spawn.
    assert runner.calls == []


def test_heatmap_cli_failure_returns_mapped_error_not_fake_zeros():
    runner = _FakeRunner(error=CLIError(1, "aggregate exploded"))
    client = _client(runner)

    response = client.get("/api/v1/brief/heatmap", params={"month": "2024-02"})

    assert response.status_code == 502
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "CLI_ERROR"
    # No fabricated heatmap data on failure.
    assert body["data"] is None


def test_heatmap_malformed_buckets_fail_closed_with_502():
    bad_count = _aggregate_payload()
    bad_count["buckets"] = [{"key": "2024-02-01", "count": "not-a-count"}]
    missing_buckets = _aggregate_payload()
    del missing_buckets["buckets"]
    missing_total = _aggregate_payload()
    del missing_total["result"]

    for payload in (bad_count, missing_buckets, missing_total):
        runner = _FakeRunner(payload=payload)
        client = _client(runner)
        response = client.get("/api/v1/brief/heatmap", params={"month": "2024-02"})
        assert response.status_code == 502, payload
        assert response.json()["error"]["code"] == "CLI_CONTRACT_ERROR"
        assert response.json()["data"] is None


def test_heatmap_wrong_schema_version_rejected_with_502():
    wrong_payload = dict(_aggregate_payload(), schema_version="m16.aggregate.v9")
    runner = _FakeRunner(payload=wrong_payload)
    client = _client(runner)

    response = client.get("/api/v1/brief/heatmap", params={"month": "2024-02"})

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "CLI_CONTRACT_ERROR"


def test_heatmap_invalid_month_pattern_rejected_with_422():
    runner = _FakeRunner(payload=_aggregate_payload())
    client = _client(runner)

    response = client.get("/api/v1/brief/heatmap", params={"month": "2024-13"})

    assert response.status_code == 422
    assert runner.calls == []


# ── helpers ─────────────────────────────────────────────────────────────────


def json_deepcopy(value: dict[str, Any]) -> dict[str, Any]:
    return json.loads(json.dumps(value))


def test_cross_feature_isolation_holds() -> None:
    """Neither feature package may import its sibling (decoupling invariant)."""
    import ast
    from pathlib import Path

    # This test lives in backend/features/brief/, so parents[1] is backend/features/.
    features_dir = Path(__file__).resolve().parents[1]
    forbidden_sibling = {"search": "features.brief", "brief": "features.search"}
    for package, forbidden in forbidden_sibling.items():
        for path in (features_dir / package).glob("*.py"):
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
            for node in ast.walk(tree):
                modules: list[str] = []
                if isinstance(node, ast.Import):
                    modules = [alias.name for alias in node.names]
                elif isinstance(node, ast.ImportFrom) and node.module:
                    modules = [node.module]
                for module in modules:
                    assert forbidden not in module, (
                        f"{path}: cross-feature import {module}"
                    )
