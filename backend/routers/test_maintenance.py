"""Tests for Maintenance Data Doctor router."""

import json
import shlex
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from backend.adapter.cli_adapter import CLIAdapter
from backend.main import app
from backend.routers import maintenance

client = TestClient(app)

ISSUE_ID = "layout.missing_generated_index:INDEX.md"
OTHER_ISSUE_ID = "frontmatter.missing_date:2024-01-01.md"

APPLY_PATH = "/api/maintenance/repair/apply"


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


def mock_cli(**methods: dict) -> MagicMock:
    """Build a CLIAdapter double whose *methods* return the given payloads."""
    adapter = MagicMock()
    for name, payload in methods.items():
        setattr(adapter, name, AsyncMock(return_value=payload))
    return adapter


@pytest.fixture(autouse=True)
def _isolated_router_state():
    """Each test starts with no outstanding proofs and leaves no overrides."""
    maintenance.clear_dry_run_proofs()
    yield
    app.dependency_overrides.clear()
    maintenance.clear_dry_run_proofs()


def override_cli(adapter: MagicMock) -> None:
    app.dependency_overrides[maintenance.get_cli] = lambda: adapter


def mint_proof(issue_id: str = ISSUE_ID) -> str:
    """Run the dry-run endpoint for *issue_id* and return the minted token."""
    override_cli(mock_cli(maintenance_repair_dry_run=dry_run_success(issue_id)))
    response = client.get(f"/api/maintenance/repair/dry-run?issueId={issue_id}")
    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert isinstance(payload["data"].get("dry_run_proof"), str)
    assert payload["data"]["dry_run_proof"]
    return payload["data"]["dry_run_proof"]


# ── Audit ───────────────────────────────────────────────────────────────────


def test_audit_returns_adapter_payload():
    """GET /api/maintenance/audit returns adapter payload."""
    mock_adapter = mock_cli(
        maintenance_audit={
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

    override_cli(mock_adapter)
    response = client.get("/api/maintenance/audit")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["schema_version"] == "m33.maintenance_audit.v0"
    assert len(payload["data"]["issues"]) == 1
    mock_adapter.maintenance_audit.assert_called_once_with(domain=None)


def test_audit_with_domain_filter():
    """GET /api/maintenance/audit?domain=layout,frontmatter passes domain."""
    mock_adapter = mock_cli(
        maintenance_audit={
            "schema_version": "m33.maintenance_audit.v0",
            "summary": {"domain_counts": {"layout": 0, "frontmatter": 0}},
            "issues": [],
        }
    )

    override_cli(mock_adapter)
    response = client.get("/api/maintenance/audit?domain=layout,frontmatter")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["summary"]["domain_counts"] == {
        "layout": 0,
        "frontmatter": 0,
    }
    mock_adapter.maintenance_audit.assert_called_once_with(domain="layout,frontmatter")


# ── Plan ────────────────────────────────────────────────────────────────────


def test_plan_returns_plan_payload():
    """GET /api/maintenance/plan?issueId=<id> returns plan payload."""
    mock_adapter = mock_cli(
        maintenance_plan={
            "schema_version": "m33.maintenance_plan.v0",
            "issue_id": ISSUE_ID,
            "repairable": True,
            "touched_paths": ["INDEX.md"],
        }
    )

    override_cli(mock_adapter)
    response = client.get(f"/api/maintenance/plan?issueId={ISSUE_ID}")

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is True
    assert payload["data"]["schema_version"] == "m33.maintenance_plan.v0"
    assert payload["data"]["issue_id"] == ISSUE_ID
    mock_adapter.maintenance_plan.assert_called_once_with(ISSUE_ID)


# ── Repair dry-run: proof minting ───────────────────────────────────────────


def test_repair_dry_run_success_mints_proof_without_mutating_adapter_payload():
    """A verified dry-run envelope returns a proof in a copied payload."""
    adapter_payload = dry_run_success()
    mock_adapter = mock_cli(maintenance_repair_dry_run=adapter_payload)

    override_cli(mock_adapter)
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
    assert "dry_run_proof" not in adapter_payload
    mock_adapter.maintenance_repair_dry_run.assert_called_once_with(ISSUE_ID)


def test_repair_dry_run_mints_a_fresh_token_per_call():
    """Two dry-runs yield two distinct tokens; each authorizes its own issue."""
    first = mint_proof()
    second = mint_proof()

    assert first != second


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
        # Adapter fallback: success=False + string error, no structural fields.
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
        # The adapter's empty-dict / non-object shapes.
        {},
        "",
        # Not a dict at all.
        [],
        None,
    ],
)
def test_repair_dry_run_failure_mints_no_proof(payload):
    """Any non-success dry-run outcome is returned without a proof."""
    mock_adapter = mock_cli(maintenance_repair_dry_run=payload)

    override_cli(mock_adapter)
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
    adapter_payload = dry_run_success()
    del adapter_payload["issue_id"]
    override_cli(mock_cli(maintenance_repair_dry_run=adapter_payload))

    response = client.get(f"/api/maintenance/repair/dry-run?issueId={ISSUE_ID}")

    body = response.json()
    assert body["ok"] is True
    assert body["data"] == adapter_payload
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
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success())

    override_cli(mock_adapter)
    response = client.post(
        APPLY_PATH,
        json={"issueId": "layout.broken", "confirmed": False},
    )

    assert response.status_code == 200
    payload = response.json()
    assert payload["ok"] is False
    assert payload["error"]["code"] == "CONFIRMATION_REQUIRED"
    mock_adapter.maintenance_repair_apply.assert_not_called()


def test_unconfirmed_apply_does_not_burn_a_valid_proof():
    """Confirmation is checked before the proof is consumed."""
    proof = mint_proof()
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success())
    override_cli(mock_adapter)

    rejected = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": False, "dryRunProof": proof},
    )
    assert rejected.json()["error"]["code"] == "CONFIRMATION_REQUIRED"
    mock_adapter.maintenance_repair_apply.assert_not_called()

    accepted = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )
    assert accepted.json()["ok"] is True
    mock_adapter.maintenance_repair_apply.assert_called_once_with(ISSUE_ID)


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
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success())

    override_cli(mock_adapter)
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
    mock_adapter.maintenance_repair_apply.assert_not_called()


def test_repair_apply_with_wrong_issue_proof_is_rejected():
    """A proof minted for another issue does not authorize this issue.

    Presenting it is still a use of that proof: it is burned, so the token
    cannot be replayed afterwards even for the issue it was minted for.
    """
    proof = mint_proof(OTHER_ISSUE_ID)
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success(OTHER_ISSUE_ID))
    override_cli(mock_adapter)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert response.json()["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"
    mock_adapter.maintenance_repair_apply.assert_not_called()

    replay_for_bound_issue = client.post(
        APPLY_PATH,
        json={"issueId": OTHER_ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert replay_for_bound_issue.json()["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"
    mock_adapter.maintenance_repair_apply.assert_not_called()


def test_repair_apply_with_expired_proof_is_rejected(monkeypatch):
    """A proof older than its TTL no longer authorizes apply."""
    monkeypatch.setattr(maintenance, "_DRY_RUN_PROOF_TTL_SECONDS", -1.0)
    expired_proof = mint_proof()
    monkeypatch.setattr(maintenance, "_DRY_RUN_PROOF_TTL_SECONDS", 300.0)
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success())
    override_cli(mock_adapter)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": expired_proof},
    )

    assert response.json()["error"]["code"] == "DRY_RUN_PROOF_REQUIRED"
    mock_adapter.maintenance_repair_apply.assert_not_called()
    with maintenance._DRY_RUN_PROOF_LOCK:
        assert expired_proof not in maintenance._dry_run_proofs


def test_dry_run_proof_is_single_use():
    """The same proof authorizes exactly one apply; the replay is rejected."""
    proof = mint_proof()
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success())
    override_cli(mock_adapter)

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
    mock_adapter.maintenance_repair_apply.assert_called_once_with(ISSUE_ID)


def test_failed_apply_still_consumes_its_proof():
    """A CLI failure after a valid proof still burns it: retry needs a new dry-run."""
    proof = mint_proof()
    mock_adapter = mock_cli(
        maintenance_repair_apply={
            "schema_version": "m33.maintenance_repair.v0",
            "issue_id": ISSUE_ID,
            "success": False,
            "dry_run": False,
            "applied": False,
            "error": {"code": "E0701", "message": "target busy"},
        }
    )
    override_cli(mock_adapter)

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
    mock_adapter.maintenance_repair_apply.assert_called_once_with(ISSUE_ID)


# ── Repair apply: valid proof ───────────────────────────────────────────────


def test_repair_apply_with_valid_proof_calls_cli_once():
    """POST /api/maintenance/repair/apply with confirmed=true and a valid proof."""
    proof = mint_proof()
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success())
    override_cli(mock_adapter)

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
    mock_adapter.maintenance_repair_apply.assert_called_once_with(ISSUE_ID)


def test_repair_apply_real_adapter_routes_through_cli_runner_write_channel():
    """The production dependency path executes apply via CLIRunner's timeout=None write spawn."""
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

    with patch.object(
        CLIAdapter, "_ensure_cli_compatible", AsyncMock(return_value=None)
    ), patch(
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
        *shlex.split(CLIAdapter()._command),
        "maintenance",
        "repair",
        "--issue-id",
        ISSUE_ID,
        "--apply",
        "--json",
    ]
    assert kwargs["timeout"] is None


# ── Apply: whitelist fail-closed ────────────────────────────────────────────


@pytest.mark.parametrize(
    "payload",
    [
        # Empty / non-object payloads (what a crash or empty stdout could yield).
        {},
        [],
        None,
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
    mock_adapter = mock_cli(maintenance_repair_apply=payload)
    override_cli(mock_adapter)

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
    # A None payload has nothing to attach as details (the key is omitted).
    assert body["error"].get("details") == payload
    mock_adapter.maintenance_repair_apply.assert_called_once_with(ISSUE_ID)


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
    override_cli(mock_cli(maintenance_repair_apply={}))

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
    mock_adapter = mock_cli(maintenance_plan={"schema_version": "m33.maintenance_plan.v0"})
    override_cli(mock_adapter)

    response = client.get("/api/maintenance/plan", params={"issueId": issue_id})

    assert response.status_code == 400
    body = response.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "VALIDATION_ERROR"
    mock_adapter.maintenance_plan.assert_not_called()


@pytest.mark.parametrize("issue_id", BLANK_ISSUE_IDS)
def test_dry_run_rejects_blank_issue_id_without_calling_cli_or_minting(issue_id):
    mock_adapter = mock_cli(maintenance_repair_dry_run=dry_run_success())
    override_cli(mock_adapter)

    response = client.get(
        "/api/maintenance/repair/dry-run", params={"issueId": issue_id}
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    mock_adapter.maintenance_repair_dry_run.assert_not_called()
    with maintenance._DRY_RUN_PROOF_LOCK:
        assert maintenance._dry_run_proofs == {}


@pytest.mark.parametrize("issue_id", BLANK_ISSUE_IDS)
def test_apply_rejects_blank_issue_id_without_calling_cli_or_burning_proof(issue_id):
    proof = mint_proof()
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success())
    override_cli(mock_adapter)

    response = client.post(
        APPLY_PATH,
        json={"issueId": issue_id, "confirmed": True, "dryRunProof": proof},
    )

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    mock_adapter.maintenance_repair_apply.assert_not_called()
    # The proof was not presented for a real issue, so it is left intact.
    assert maintenance._consume_dry_run_proof(proof, ISSUE_ID) is True


@pytest.mark.parametrize("confirmed", [1, "true", "false", None, 0, [True], {}])
def test_apply_rejects_non_boolean_confirmed_without_calling_cli(confirmed):
    """StrictBool: only a JSON boolean is accepted — 1 / "true" are not coerced."""
    proof = mint_proof()
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success())
    override_cli(mock_adapter)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": confirmed, "dryRunProof": proof},
    )

    assert response.status_code == 422
    mock_adapter.maintenance_repair_apply.assert_not_called()
    # Validation runs before the handler, so a malformed body never burns a proof.
    assert maintenance._consume_dry_run_proof(proof, ISSUE_ID) is True


def test_apply_accepts_a_real_json_boolean_confirmed():
    proof = mint_proof()
    mock_adapter = mock_cli(maintenance_repair_apply=apply_success())
    override_cli(mock_adapter)

    response = client.post(
        APPLY_PATH,
        json={"issueId": ISSUE_ID, "confirmed": True, "dryRunProof": proof},
    )

    assert response.json()["ok"] is True
    mock_adapter.maintenance_repair_apply.assert_called_once_with(ISSUE_ID)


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
    override_cli(mock_cli(maintenance_repair_apply=payload))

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
