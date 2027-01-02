"""Tests for Maintenance Data Doctor router."""

import json
import shlex
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from backend import config
from backend.core.cli_runner import mark_cli_compatible
from backend.features.maintenance import router as maintenance
from backend.main import app

client = TestClient(app)

ISSUE_ID = "layout.missing_generated_index:INDEX.md"
OTHER_ISSUE_ID = "frontmatter.missing_date:2024-01-01.md"

APPLY_PATH = "/api/maintenance/repair/apply"

AUDIT_ARGS = ["maintenance", "audit", "--json"]
PLAN_ARGS = ["maintenance", "plan", "--issue-id", ISSUE_ID, "--json"]
DRY_RUN_ARGS = ["maintenance", "repair", "--issue-id", ISSUE_ID, "--dry-run", "--json"]
APPLY_ARGS = ["maintenance", "repair", "--issue-id", ISSUE_ID, "--apply", "--json"]


def dry_run_success(issue_id: str = ISSUE_ID) -> dict:
    """The real CLI ``m33.maintenance_repair.v0`` dry-run success envelope."""
    return {
        "schema_version": "m33.maintenance_repair.v0",
        "issue_id": issue_id,
        "success": True,
        "dry_run": True,
        "applied": False,
        "planned_paths": ["INDEX.md"],
        "changed_paths": [],
        "error": None,
    }


def apply_success(issue_id: str = ISSUE_ID) -> dict:
    """The real CLI ``m33.maintenance_repair.v0`` apply success envelope."""
    return {
        "schema_version": "m33.maintenance_repair.v0",
        "issue_id": issue_id,
        "success": True,
        "dry_run": False,
        "applied": True,
        "planned_paths": ["INDEX.md"],
        "changed_paths": ["INDEX.md"],
        "error": None,
    }


def mock_runner(run_json=None, *, write_json=None) -> MagicMock:
    """Build a CLIRunner double returning the given envelopes."""
    runner = MagicMock()
    runner.run_json = AsyncMock(return_value=run_json)
    runner.run_write_json = AsyncMock(return_value=write_json)
    return runner


@pytest.fixture(autouse=True)
def _isolated_router_state():
    """Each test starts with no outstanding proofs and leaves no overrides."""
    maintenance.clear_dry_run_proofs()
    yield
    app.dependency_overrides.clear()
    maintenance.clear_dry_run_proofs()


def override_runner(runner: MagicMock) -> None:
    app.dependency_overrides[maintenance.get_cli_runner] = lambda: runner


def mint_proof(issue_id: str = ISSUE_ID) -> str:
    """Run the dry-run endpoint for *issue_id* and return the minted token."""
    override_runner(mock_runner(dry_run_success(issue_id)))
    response = client.get(f"/api/maintenance/repair/dry-run?issueId={issue_id}")
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert isinstance(payload["data"].get("dry_run_proof"), str)
    assert payload["data"]["dry_run_proof"]
    return payload["data"]["dry_run_proof"]


# ── Audit ───────────────────────────────────────────────────────────────────


def test_audit_returns_cli_payload():
    """GET /api/maintenance/audit returns the CLI envelope verbatim."""
    mock = mock_runner(
        {
            "schema_version": "m33.maintenance_audit.v0",
            "issues": [
                {
                    "issue_id": "layout.missing_generated_index:INDEX.md",
                    "domain": "layout",
                    "severity": "warning",
                }
            ],
        }
    )

    override_runner(mock)
    response = client.get("/api/maintenance/audit")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["schema_version"] == "m33.maintenance_audit.v0"
    assert len(payload["data"]["issues"]) == 1
    mock.run_json.assert_awaited_once_with(AUDIT_ARGS, timeout=None)


def test_audit_with_domain_filter():
    """GET /api/maintenance/audit?domain=layout,frontmatter passes domain."""
    mock = mock_runner(
        {
            "schema_version": "m33.maintenance_audit.v0",
            "summary": {"domain_counts": {"layout": 0, "frontmatter": 0}},
            "issues": [],
        }
    )

    override_runner(mock)
    response = client.get("/api/maintenance/audit?domain=layout,frontmatter")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["summary"]["domain_counts"] == {
        "layout": 0,
        "frontmatter": 0,
    }
    mock.run_json.assert_awaited_once_with(
        ["maintenance", "audit", "--domain", "layout,frontmatter", "--json"], timeout=None
    )


# ── Plan ────────────────────────────────────────────────────────────────────


def test_plan_returns_plan_payload():
    """GET /api/maintenance/plan?issueId=<id> returns plan payload."""
    mock = mock_runner(
        {
            "schema_version": "m33.maintenance_plan.v0",
            "issue_id": ISSUE_ID,
            "repairable": True,
            "touched_paths": ["INDEX.md"],
        }
    )

    override_runner(mock)
    response = client.get(f"/api/maintenance/plan?issueId={ISSUE_ID}")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["schema_version"] == "m33.maintenance_plan.v0"
    assert payload["data"]["issue_id"] == ISSUE_ID
    mock.run_json.assert_awaited_once_with(PLAN_ARGS, timeout=None)


# ── Repair dry-run: proof minting ───────────────────────────────────────────


def test_repair_dry_run_success_mints_proof_without_mutating_cli_payload():
    """A verified dry-run envelope returns a proof in a copied payload."""
    cli_payload = dry_run_success()
    mock = mock_runner(cli_payload)

    override_runner(mock)
    response = client.get(f"/api/maintenance/repair/dry-run?issueId={ISSUE_ID}")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["schema_version"] == "m33.maintenance_repair.v0"
    assert payload["data"]["dry_run"] is True
    assert payload["data"]["success"] is True
    assert payload["data"]["issue_id"] == ISSUE_ID
    assert isinstance(payload["data"]["dry_run_proof"], str)
    assert payload["data"]["dry_run_proof"]
    # The caller's dict is never mutated in place.
    assert "dry_run_proof" not in cli_payload
    mock.run_json.assert_awaited_once_with(DRY_RUN_ARGS, timeout=None)


def test_repair_dry_run_mints_a_fresh_token_per_call():
    """Two dry-runs yield two distinct tokens; each authorizes its own issue."""
    first = mint_proof()
    second = mint_proof()

    assert first != second


@pytest.mark.parametrize(
    "run_payload",
    [
        # Empty / non-object runner payloads degrade to the explicit failure
        # envelope before the whitelist — never an empty dict, never a proof.
        {},
        "",
        [],
        None,
    ],
)
def test_repair_dry_run_degrades_non_object_runner_payloads(run_payload):
    fallback = {"success": False, "error": "maintenance-repair-dry-run-unavailable"}
    mock = mock_runner(run_payload)

    override_runner(mock)
    response = client.get(f"/api/maintenance/repair/dry-run?issueId={ISSUE_ID}")

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["data"] == fallback
    assert "dry_run_proof" not in body["data"]
    with maintenance._DRY_RUN_PROOF_LOCK:
        assert maintenance._dry_run_proofs == {}


@pytest.mark.parametrize(
    "payload",
    [
        # Real CLI failure envelope: success=False + structured {code, message}.
        {
            "schema_version": "m33.maintenance_repair.v0",
            "issue_id": ISSUE_ID,
            "success": False,
            "dry_run": True,
            "applied": False,
            "planned_paths": [],
            "changed_paths": [],
            "error": {"code": "E0701", "message": "issue not found"},
        },
        # Runner fallback: success=False + string error, no structural fields.
        {"success": False, "error": "maintenance-repair-dry-run-unavailable"},
        # success=False with a bare string error inside a full envelope.
        {**dry_run_success(), "success": False, "error": "dry-run-failed"},
        # success=True but an error is still present.
        {**dry_run_success(), "error": {"code": "E0702", "message": "planning failed"}},
        # success=True, error=None, but dry_run is not True.
        {**dry_run_success(), "dry_run": False},
        # Legacy envelope without an explicit success flag.
        {
            "schema_version": "m33.maintenance_repair.v0",
            "issue_id": ISSUE_ID,
            "dry_run": True,
            "planned_paths": ["INDEX.md"],
        },
        # success for a different issue than the one requested.
        dry_run_success(OTHER_ISSUE_ID),
        # An envelope that omits issue_id is not bound to anything: no proof.
        {k: v for k, v in dry_run_success().items() if k != "issue_id"},
        # issue_id present but None.
        {**dry_run_success(), "issue_id": None},
        # A dry-run that claims it applied something is absurd: no proof.
        {**dry_run_success(), "applied": True},
        # error must be exactly None — {}, "" and 0 are all rejected.
        {**dry_run_success(), "error": {}},
        {**dry_run_success(), "error": ""},
        {**dry_run_success(), "error": 0},
        # success must be the boolean True, not 1.
        {**dry_run_success(), "success": 1},
        # dry_run must be exactly True.
        {**dry_run_success(), "dry_run": 1},
    ],
)
def test_repair_dry_run_failure_mints_no_proof(payload):
    """Any non-success dry-run outcome is returned without a proof."""
    mock = mock_runner(payload)

    override_runner(mock)
    response = client.get(f"/api/maintenance/repair/dry-run?issueId={ISSUE_ID}")

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["data"] == payload
    assert not (
        isinstance(body["data"], dict) and "dry_run_proof" in body["data"]
    )
    with maintenance._DRY_RUN_PROOF_LOCK:
        assert maintenance._dry_run_proofs == {}


def test_repair_dry_run_without_issue_id_mints_no_proof():
    """An envelope that omits issue_id cannot be bound to any issue: no proof."""
    cli_payload = dry_run_success()
    del cli_payload["issue_id"]
    override_runner(mock_runner(cli_payload))

    response = client.get(f"/api/maintenance/repair/dry-run?issueId={ISSUE_ID}")

    body = response.json()
    assert body["ok"] is True
    assert body["data"] == cli_payload
    assert "dry_run_proof" not in body["data"]
    with maintenance._DRY_RUN_PROOF_LOCK:
        assert maintenance._dry_run_proofs == {}


# ── Whitelist verification: direct matrices ─────────────────────────────────


@pytest.mark.parametrize(
    ("payload", "issue_id", "expected"),
    [
        (dry_run_success(), ISSUE_ID, True),
        (dry_run_success(OTHER_ISSUE_ID), ISSUE_ID, False),
        ({**dry_run_success(), "issue_id": None}, ISSUE_ID, False),
        ({**dry_run_success(), "success": 1}, ISSUE_ID, False),
        ({**dry_run_success(), "success": False}, ISSUE_ID, False),
        ({**dry_run_success(), "dry_run": 1}, ISSUE_ID, False),
        ({**dry_run_success(), "applied": True}, ISSUE_ID, False),
        ({**dry_run_success(), "error": {}}, ISSUE_ID, False),
        ({**dry_run_success(), "error": ""}, ISSUE_ID, False),
        ({**dry_run_success(), "error": 0}, ISSUE_ID, False),
        ({}, ISSUE_ID, False),
        ([], ISSUE_ID, False),
        (None, ISSUE_ID, False),
    ],
)
def test_is_verified_dry_run_is_a_strict_whitelist(payload, issue_id, expected):
    assert maintenance._is_verified_dry_run(payload, issue_id) is expected


@pytest.mark.parametrize(
    ("payload", "issue_id", "expected"),
    [
        (apply_success(), ISSUE_ID, True),
        # {} and non-dict payloads.
        ({}, ISSUE_ID, False),
        ([], ISSUE_ID, False),
        (None, ISSUE_ID, False),
        # applied must be exactly True.
        ({**apply_success(), "applied": False}, ISSUE_ID, False),
        ({**apply_success(), "applied": 1}, ISSUE_ID, False),
        # dry_run must be exactly False.
        ({**apply_success(), "dry_run": True}, ISSUE_ID, False),
        ({**apply_success(), "dry_run": 0}, ISSUE_ID, False),
        # success must be exactly True.
        ({**apply_success(), "success": 1}, ISSUE_ID, False),
        ({**apply_success(), "success": False}, ISSUE_ID, False),
        ({k: v for k, v in apply_success().items() if k != "success"}, ISSUE_ID, False),
        # error must be exactly None.
        ({**apply_success(), "error": {}}, ISSUE_ID, False),
        ({**apply_success(), "error": {"code": "E0702", "message": "x"}}, ISSUE_ID, False),
        ({**apply_success(), "error": "failed"}, ISSUE_ID, False),
        ({**apply_success(), "error": 0}, ISSUE_ID, False),
        ({**apply_success(), "error": ""}, ISSUE_ID, False),
        # issue_id must be exactly the requested one.
        (apply_success(OTHER_ISSUE_ID), ISSUE_ID, False),
        ({**apply_success(), "issue_id": None}, ISSUE_ID, False),
        ({k: v for k, v in apply_success().items() if k != "issue_id"}, ISSUE_ID, False),
    ],
)
def test_is_verified_apply_is_a_strict_whitelist(payload, issue_id, expected):
    assert maintenance._is_verified_apply(payload, issue_id) is expected


# ── Repair apply: confirmation gate ─────────────────────────────────────────


def test_repair_apply_rejected_without_confirmation():
    """POST /api/maintenance/repair/apply with confirmed=false does not call CLI."""
    mock = mock_runner(write_json=apply_success())

    override_runner(mock)
    response = client.post(
        APPLY_PATH,
        json={"issueId": "layout.broken", "confirmed": False},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "CONFIRMATION_REQUIRED"
    mock.run_write_json.assert_not_awaited()


def test_unconfirmed_apply_does_not_burn_a_valid_proof():
    """Confirmation is checked before the proof is consumed."""
    proof = mint_proof()
    mock = mock_runner(write_json=apply_success())
    override_runner(mock)

    rejected = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": False, "dryRunProof": proof},
    )
    assert rejected.json()["error"]["code"] == "CONFIRMATION_REQUIRED"
    mock.run_write_json.assert_not_awaited()

    accepted = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )
    assert accepted.json()["ok"] is True
    mock.run_write_json.assert_awaited_once_with(APPLY_ARGS)


# ── Repair apply: dry-run proof gate ────────────────────────────────────────


@pytest.mark.parametrize(
    "body",
    [
        {"issueId": ISSUE_ID, "confirmed": True},
        {"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": None},
        {"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": ""},
        {"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": "not-a-minted-token"},
    ],
)
def test_repair_apply_without_valid_proof_is_rejected(body):
    """Direct apply without a minted proof is rejected and never reaches the CLI."""
    mock = mock_runner(write_json=apply_success())

    override_runner(mock)
    response = client.post(APPLY_PATH, json=body)

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"
    assert (
        payload["error"]["message"]
        == "A verified successful dry-run proof for this issue is required before applying repair."
    )
    assert payload["data"] is None
    mock.run_write_json.assert_not_awaited()


def test_repair_apply_with_wrong_issue_proof_is_rejected():
    """A proof minted for another issue does not authorize this issue.

    Presenting it is still a use of that proof: it is burned, so the token
    cannot be replayed afterwards even for the issue it was minted for.
    """
    proof = mint_proof(OTHER_ISSUE_ID)
    mock = mock_runner(write_json=apply_success(OTHER_ISSUE_ID))
    override_runner(mock)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert response.json()["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"
    mock.run_write_json.assert_not_awaited()

    replay_for_bound_issue = client.post(
        APPLY_PATH,
        json={"issueId": OTHER_ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert replay_for_bound_issue.json()["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"
    mock.run_write_json.assert_not_awaited()


def test_repair_apply_with_expired_proof_is_rejected(monkeypatch):
    """A proof older than its TTL no longer authorizes apply."""
    monkeypatch.setattr(maintenance, "_DRY_RUN_PROOF_TTL_SECONDS", -1.0)
    expired_proof = mint_proof()
    monkeypatch.setattr(maintenance, "_DRY_RUN_PROOF_TTL_SECONDS", 300.0)
    mock = mock_runner(write_json=apply_success())
    override_runner(mock)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": expired_proof},
    )

    assert response.json()["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"
    mock.run_write_json.assert_not_awaited()
    with maintenance._DRY_RUN_PROOF_LOCK:
        assert expired_proof not in maintenance._dry_run_proofs


def test_dry_run_proof_is_single_use():
    """The same proof authorizes exactly one apply; the replay is rejected."""
    proof = mint_proof()
    mock = mock_runner(write_json=apply_success())
    override_runner(mock)

    first = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )
    assert first.json()["ok"] is True

    replay = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert replay.json()["ok"] is False
    assert replay.json()["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"
    mock.run_write_json.assert_awaited_once_with(APPLY_ARGS)


def test_failed_apply_still_consumes_its_proof():
    """A CLI failure after a valid proof still burns it: retry needs a new dry-run."""
    proof = mint_proof()
    mock = mock_runner(
        write_json={
            "schema_version": "m33.maintenance_repair.v0",
            "issue_id": ISSUE_ID,
            "success": False,
            "dry_run": False,
            "applied": False,
            "error": {"code": "E0701", "message": "target busy"},
        }
    )
    override_runner(mock)

    failed = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )
    assert failed.json()["ok"] is False

    replay = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert replay.json()["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"
    mock.run_write_json.assert_awaited_once_with(APPLY_ARGS)


# ── Repair apply: valid proof ───────────────────────────────────────────────


def test_repair_apply_with_valid_proof_calls_cli_once():
    """POST /api/maintenance/repair/apply with confirmed=true and a valid proof."""
    proof = mint_proof()
    mock = mock_runner(write_json=apply_success())
    override_runner(mock)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["error"] is None
    assert payload["data"]["schema_version"] == "m33.maintenance_repair.v0"
    assert payload["data"]["applied"] is True
    assert payload["data"]["issue_id"] == ISSUE_ID
    mock.run_write_json.assert_awaited_once_with(APPLY_ARGS)


def test_repair_apply_routes_through_cli_runner_write_channel():
    """The production dependency path executes apply via CLIRunner's timeout=None write spawn."""
    # This test scripts the apply spawn itself, so warm the shared
    # compatibility gate for the router's package-level runner command.
    mark_cli_compatible(config.CLI_COMMAND)
    proof = maintenance._mint_dry_run_proof(ISSUE_ID)
    envelope = apply_success(ISSUE_ID)
    spawn_calls: list[tuple[list[str], dict]] = []

    def fake_subprocess_run(cmd, **kwargs):
        spawn_calls.append((list(cmd), kwargs))
        return MagicMock(
            returncode=0,
            stdout=json.dumps(envelope).encode("utf-8"),
            stderr=b"",
        )

    with patch(
        "backend.core.cli_runner.subprocess.run", side_effect=fake_subprocess_run
    ):
        response = client.post(
            APPLY_PATH,
            json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
        )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["applied"] is True
    assert len(spawn_calls) == 1
    cmd, kwargs = spawn_calls[0]
    assert cmd == [
        *shlex.split(config.CLI_COMMAND),
        "maintenance",
        "repair",
        "--issue-id",
        ISSUE_ID,
        "--apply",
        "--json",
    ]
    assert kwargs["timeout"] is None
    assert kwargs["capture_output"] is True


# ── Apply: whitelist fail-closed ────────────────────────────────────────────


@pytest.mark.parametrize(
    "run_payload",
    [
        # Empty / non-object payloads (what a crash or empty stdout could yield)
        # never reach the whitelist: the shared helper already degraded them to
        # the explicit failure envelope — never an empty dict.
        [],
        None,
        {},
    ],
)
def test_repair_apply_degrades_non_object_runner_payloads_to_the_fallback(run_payload):
    proof = mint_proof()
    mock = mock_runner(write_json=run_payload)
    override_runner(mock)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["data"] is None
    assert body["error"]["code"] == "maintenance-repair-apply-unavailable"
    assert body["error"]["message"] == "Repair apply reported a failure."
    assert body["error"]["details"] == {
        "success": False,
        "error": "maintenance-repair-apply-unavailable",
    }
    mock.run_write_json.assert_awaited_once_with(APPLY_ARGS)


@pytest.mark.parametrize(
    "payload",
    [
        # Not applied.
        {**apply_success(), "applied": False},
        {k: v for k, v in apply_success().items() if k != "applied"},
        # Absurd: an apply that says it was a dry-run.
        {**apply_success(), "dry_run": True},
        # success missing / false / truthy non-boolean.
        {k: v for k, v in apply_success().items() if k != "success"},
        {**apply_success(), "success": False},
        {**apply_success(), "success": 1},
        # error present in any shape.
        {**apply_success(), "error": {}},
        {**apply_success(), "error": {"code": "E0702", "message": "target busy"}},
        {**apply_success(), "error": "apply-failed"},
        {**apply_success(), "error": 0},
        # issue_id missing / None / foreign.
        {k: v for k, v in apply_success().items() if k != "issue_id"},
        {**apply_success(), "issue_id": None},
        apply_success(OTHER_ISSUE_ID),
    ],
)
def test_repair_apply_returns_error_envelope_for_any_unverified_payload(payload):
    """Only the exact verified success envelope is a success; everything else is an error."""
    proof = mint_proof()
    mock = mock_runner(write_json=payload)
    override_runner(mock)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["data"] is None
    assert body["error"]["code"]
    assert body["error"]["message"]
    assert body["error"]["details"] == payload
    mock.run_write_json.assert_awaited_once_with(APPLY_ARGS)


def test_repair_apply_error_details_distinguish_failure_from_unverified():
    """A payload that signals failure and a malformed success use different wording."""
    assert maintenance._apply_failure_details(
        {**apply_success(), "success": False}
    ) == ("REPAIR_APPLY_FAILED", "Repair apply reported a failure.")
    assert maintenance._apply_failure_details(
        apply_success(OTHER_ISSUE_ID)
    ) == ("REPAIR_APPLY_FAILED", "Repair apply did not return a verified success for this issue.")
    assert maintenance._apply_failure_details({}) == (
        "REPAIR_APPLY_FAILED",
        "Repair apply did not return a verified success for this issue.",
    )


def test_repair_apply_unverified_payload_still_burns_the_proof():
    """A malformed result after a valid proof still consumes it: retry needs a new dry-run."""
    proof = mint_proof()
    override_runner(mock_runner(write_json={}))

    first = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )
    assert first.json()["ok"] is False

    replay = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )
    assert replay.json()["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"


# ── Input validation: blank issueId, strict confirmed ──────────────────────


BLANK_ISSUE_IDS = ["", "   ", "\t\n", "\u00a0"]


@pytest.mark.parametrize("issue_id", BLANK_ISSUE_IDS)
def test_plan_rejects_blank_issue_id_without_calling_cli(issue_id):
    mock = mock_runner({"schema_version": "m33.maintenance_plan.v0"})
    override_runner(mock)

    response = client.get("/api/maintenance/plan", params={"issueId": issue_id})

    assert response.status_code == 400
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "VALIDATION_ERROR"
    mock.run_json.assert_not_awaited()


@pytest.mark.parametrize("issue_id", BLANK_ISSUE_IDS)
def test_dry_run_rejects_blank_issue_id_without_calling_cli_or_minting(issue_id):
    mock = mock_runner(dry_run_success())
    override_runner(mock)

    response = client.get(
        "/api/maintenance/repair/dry-run", params={"issueId": issue_id}
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    mock.run_json.assert_not_awaited()
    with maintenance._DRY_RUN_PROOF_LOCK:
        assert maintenance._dry_run_proofs == {}


@pytest.mark.parametrize("issue_id", BLANK_ISSUE_IDS)
def test_apply_rejects_blank_issue_id_without_calling_cli_or_burning_proof(issue_id):
    proof = mint_proof()
    mock = mock_runner(write_json=apply_success())
    override_runner(mock)

    response = client.post(
        APPLY_PATH,
        json={"issueId": issue_id, "confirmed": True, "dryRunProof": proof},
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    mock.run_write_json.assert_not_awaited()
    # The proof was not presented for a real issue, so it is left intact.
    assert maintenance._consume_dry_run_proof(proof, ISSUE_ID) is True


@pytest.mark.parametrize("confirmed", [1, "true", "false", None, 0, [True], {}])
def test_apply_rejects_non_boolean_confirmed_without_calling_cli(confirmed):
    """StrictBool: only a JSON boolean is accepted — 1 / "true" are not coerced."""
    proof = mint_proof()
    mock = mock_runner(write_json=apply_success())
    override_runner(mock)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": confirmed, "dryRunProof": proof},
    )

    assert response.status_code == 422
    mock.run_write_json.assert_not_awaited()
    # Validation runs before the handler, so a malformed body never burns a proof.
    assert maintenance._consume_dry_run_proof(proof, ISSUE_ID) is True


def test_apply_accepts_a_real_json_boolean_confirmed():
    proof = mint_proof()
    mock = mock_runner(write_json=apply_success())
    override_runner(mock)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert response.json()["ok"] is True
    mock.run_write_json.assert_awaited_once_with(APPLY_ARGS)


@pytest.mark.parametrize(
    ("payload", "expected_code", "expected_message"),
    [
        (
            {
                "schema_version": "m33.maintenance_repair.v0",
                "issue_id": ISSUE_ID,
                "success": False,
                "dry_run": False,
                "applied": False,
                "error": {"code": "E0701", "message": "target busy"},
            },
            "E0701",
            "target busy",
        ),
        ({"success": False, "error": "maintenance-repair-apply-unavailable"},
         "maintenance-repair-apply-unavailable",
         "Repair apply reported a failure."),
        (
            {**apply_success(), "success": False, "error": "apply-failed"},
            "apply-failed",
            "Repair apply reported a failure.",
        ),
        (
            {**apply_success(), "success": False, "error": None},
            "REPAIR_APPLY_FAILED",
            "Repair apply reported a failure.",
        ),
        (
            {**apply_success(), "error": {"code": "", "message": ""}},
            "REPAIR_APPLY_FAILED",
            "Repair apply reported a failure.",
        ),
    ],
)
def test_repair_apply_reports_cli_failure_as_error_envelope(
    payload, expected_code, expected_message
):
    """A structured CLI failure is surfaced honestly, never as a success."""
    proof = mint_proof()
    override_runner(mock_runner(write_json=payload))

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["data"] is None
    assert body["error"]["code"] == expected_code
    assert body["error"]["message"] == expected_message
    assert body["error"]["details"] == payload


# ── Proof store invariants ──────────────────────────────────────────────────


def test_dry_run_proof_store_is_bounded():
    """Minting past the cap evicts the oldest entries instead of growing."""
    cap = maintenance._DRY_RUN_PROOF_MAX_ENTRIES
    tokens = [maintenance._mint_dry_run_proof(f"issue-{i}") for i in range(cap + 25)]

    with maintenance._DRY_RUN_PROOF_LOCK:
        assert len(maintenance._dry_run_proofs) == cap
        assert tokens[0] not in maintenance._dry_run_proofs
        assert tokens[-1] in maintenance._dry_run_proofs


def test_dry_run_proof_expires_by_ttl(monkeypatch):
    """Expiry is computed from the monotonic clock against the TTL constant."""
    monkeypatch.setattr(maintenance, "_DRY_RUN_PROOF_TTL_SECONDS", 0.0)
    token = maintenance._mint_dry_run_proof(ISSUE_ID)

    assert maintenance._consume_dry_run_proof(token, ISSUE_ID) is False


def test_dry_run_proof_concurrent_consumption_wins_exactly_once():
    """Sixteen threads racing on one proof: exactly one may consume it."""
    token = maintenance._mint_dry_run_proof(ISSUE_ID)

    with ThreadPoolExecutor(max_workers=16) as pool:
        outcomes = [
            pool.submit(maintenance._consume_dry_run_proof, token, ISSUE_ID)
            for _ in range(16)
        ]
        results = [future.result() for future in outcomes]

    assert results.count(True) == 1
    assert results.count(False) == 15


def test_dry_run_proof_concurrent_minting_loses_no_entries():
    """Sixteen threads minting concurrently leave exactly sixteen live proofs."""
    with ThreadPoolExecutor(max_workers=16) as pool:
        tokens = [
            future.result()
            for future in [
                pool.submit(maintenance._mint_dry_run_proof, f"issue-{i}")
                for i in range(16)
            ]
        ]

    assert len(set(tokens)) == 16
    with maintenance._DRY_RUN_PROOF_LOCK:
        assert len(maintenance._dry_run_proofs) == 16


# ── B1: shared CLI compatibility gate at the real HTTP boundary ────────────


def _incompatible_cli(version: str = "2.0.0"):
    """Route every CLI spawn through a fake that answers version probes with *version*.

    Returns ``(spawned_args, patcher)`` where ``spawned_args`` collects the
    argv of every spawn (without the executable prefix).
    """
    spawned: list[list[str]] = []

    def fake_subprocess_run(cmd, capture_output=False, env=None, timeout=None, **_kwargs):
        args = list(cmd)[len(shlex.split(config.CLI_COMMAND)):]
        spawned.append(args)
        if args[:2] == ["version", "--json"]:
            stdout = json.dumps(
                {"package_version": version, "bootstrap_manifest": {"repo_version": version}}
            ).encode("utf-8")
        else:
            stdout = b"{}"
        return MagicMock(returncode=0, stdout=stdout, stderr=b"")

    return spawned, patch(
        "backend.core.cli_runner.subprocess.run", side_effect=fake_subprocess_run
    )


def test_incompatible_cli_health_reports_incompatible():
    """GET /api/health reports a 2.0.0 CLI as incompatible (never ok)."""
    spawned, patcher = _incompatible_cli()
    with patcher:
        response = client.get("/api/health")

    assert response.status_code == 200
    payload = response.json()["data"]
    assert payload["status"] == "incompatible"
    assert payload["compatible"] is False
    assert payload["upgrade_required"] is True
    assert payload["error"]["code"] == "CLI_VERSION_UNSUPPORTED"
    assert spawned == [["version", "--json"]]


def test_incompatible_cli_dry_run_fails_closed_and_mints_no_proof():
    """GET /api/maintenance/repair/dry-run fails closed on a 2.0.0 CLI."""
    spawned, patcher = _incompatible_cli()
    with patcher:
        response = client.get("/api/maintenance/repair/dry-run?issueId=idx-1")

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is True
    assert body["data"] == {"success": False, "error": "maintenance-repair-dry-run-unavailable"}
    assert "dry_run_proof" not in body["data"]
    with maintenance._DRY_RUN_PROOF_LOCK:
        assert maintenance._dry_run_proofs == {}
    # Only the compatibility probe ran — the repair command never spawned.
    assert spawned == [["version", "--json"]]


def test_incompatible_cli_apply_refuses_with_zero_apply_spawns():
    """POST /api/maintenance/repair/apply never spawns ``maintenance repair --apply``."""
    proof = maintenance._mint_dry_run_proof(ISSUE_ID)
    spawned, patcher = _incompatible_cli()
    with patcher:
        response = client.post(
            APPLY_PATH,
            json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
        )

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"]
    # Zero apply subprocesses — the gate refused before the write channel.
    assert spawned == [["version", "--json"]]


def test_downgrade_handshake_revokes_cached_compatibility_before_apply():
    """An incompatible handshake in the same process revokes prior cached permission.

    Reproduces: 2.1.0 health (warms cache) -> dry-run (mints proof) -> CLI
    downgraded to 2.0.0 -> /api/health reports incompatible -> POST apply with
    the previously minted proof MUST refuse without spawning apply.
    """
    current_version = {"value": "2.1.0"}
    spawned: list[list[str]] = []

    def fake_subprocess_run(cmd, capture_output=False, env=None, timeout=None, **_kwargs):
        args = list(cmd)[len(shlex.split(config.CLI_COMMAND)):]
        spawned.append(args)
        if args[:2] == ["version", "--json"]:
            ver = current_version["value"]
            stdout = json.dumps(
                {"package_version": ver, "bootstrap_manifest": {"repo_version": ver}}
            ).encode("utf-8")
        elif args[:2] == ["health", "--json"]:
            stdout = json.dumps(
                {
                    "success": True,
                    "schema_version": "m16.health.v0",
                    "data": {"status": "healthy", "checks": []},
                }
            ).encode("utf-8")
        elif args[:2] == ["maintenance", "repair"] and "--dry-run" in args:
            stdout = json.dumps(dry_run_success(ISSUE_ID)).encode("utf-8")
        else:
            stdout = json.dumps(apply_success(ISSUE_ID)).encode("utf-8")
        return MagicMock(returncode=0, stdout=stdout, stderr=b"")

    with patch("backend.core.cli_runner.subprocess.run", side_effect=fake_subprocess_run):
        # 1. Compatible 2.1.0 handshake warms the positive cache.
        ok_health = client.get("/api/health")
        assert ok_health.status_code == 200
        assert ok_health.json()["data"]["compatible"] is True

        # 2. Dry-run succeeds and mints a valid single-use proof.
        dry_resp = client.get(f"/api/maintenance/repair/dry-run?issueId={ISSUE_ID}")
        assert dry_resp.status_code == 200
        proof = dry_resp.json()["data"]["dry_run_proof"]
        assert proof

        # 3. Same process observes CLI downgraded to 2.0.0 via /api/health.
        current_version["value"] = "2.0.0"
        bad_health = client.get("/api/health")
        assert bad_health.status_code == 200
        assert bad_health.json()["data"]["status"] == "incompatible"

        # 4. Apply with the previously minted proof must fail closed with zero apply spawns.
        spawned.clear()
        apply_resp = client.post(
            APPLY_PATH,
            json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
        )

    assert apply_resp.status_code == 200
    assert apply_resp.json()["ok"] is False
    assert spawned == [["version", "--json"]]
