"""Maintenance Data Doctor router - audit, plan, and repair endpoints.

M33 contract consumption for CLI v1.2.4 maintenance commands.
Repair apply is a derived-artifact write and requires BOTH explicit
confirmation and a single-use dry-run proof minted by this backend for the
same issue; ``confirmed: true`` alone never authorizes a write.

Every CLI outcome is judged by a symmetric **whitelist**: a dry-run mints a
proof, and an apply is reported as a success, only when the envelope
explicitly says so for the very issue that was requested. Anything else — a
missing flag, a non-boolean, an ``error`` that is not ``None``, a foreign or
absent ``issue_id`` — fails closed.
"""

import secrets
import threading
import time

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, StrictBool

from backend.core.cli_runner import CLIRunner
from backend.core.security import RoutePosture, apply_router_posture, route_posture
from backend.features.maintenance.diagnostics import (
    maintenance_unavailable,
    run_diagnostic_json,
    run_maintenance_apply_json,
)
from backend.models.response import APIResponse

router = APIRouter(tags=["maintenance"])

# ── Dry-run proof store ─────────────────────────────────────────────────────
# In-memory, thread-safe, bounded, TTL-expiring map of opaque token ->
# (issue_id, expires_at). Only a CLI dry-run that explicitly reports
# ``success is True``, ``dry_run is True`` and ``error is None`` for the requested
# issue mints a proof; apply consumes it atomically (single use). The store is
# process-local by design: the GUI backend is one local process, and a restart
# simply invalidates outstanding proofs.
_DRY_RUN_PROOF_TTL_SECONDS = 300.0
_DRY_RUN_PROOF_MAX_ENTRIES = 128
_DRY_RUN_PROOF_LOCK = threading.Lock()
_dry_run_proofs: dict[str, tuple[str, float]] = {}

#: Message for an apply whose payload carries a CLI failure.
_APPLY_FAILED_MESSAGE = "Repair apply reported a failure."
#: Message for an apply whose payload is neither a failure nor a verified success.
_APPLY_UNVERIFIED_MESSAGE = "Repair apply did not return a verified success for this issue."

_runner = CLIRunner()


def clear_dry_run_proofs() -> None:
    """Drop every outstanding dry-run proof (test helper)."""
    with _DRY_RUN_PROOF_LOCK:
        _dry_run_proofs.clear()


def _prune_expired_dry_run_proofs(now: float) -> None:
    """Remove expired proofs. The caller must hold ``_DRY_RUN_PROOF_LOCK``."""
    expired = [
        token for token, (_, expires_at) in _dry_run_proofs.items() if expires_at <= now
    ]
    for token in expired:
        del _dry_run_proofs[token]


def _mint_dry_run_proof(issue_id: str) -> str:
    """Record a verified dry-run for *issue_id* and return its opaque token."""
    token = secrets.token_urlsafe(24)
    now = time.monotonic()
    with _DRY_RUN_PROOF_LOCK:
        _prune_expired_dry_run_proofs(now)
        while len(_dry_run_proofs) >= _DRY_RUN_PROOF_MAX_ENTRIES:
            oldest = min(_dry_run_proofs, key=lambda item: _dry_run_proofs[item][1])
            del _dry_run_proofs[oldest]
        _dry_run_proofs[token] = (issue_id, now + _DRY_RUN_PROOF_TTL_SECONDS)
    return token


def _consume_dry_run_proof(token: str, issue_id: str) -> bool:
    """Atomically pop *token*; True only if unexpired and bound to *issue_id*.

    The token is consumed on any presentation (including a mismatched issue),
    so a proof can be presented at most once.
    """
    now = time.monotonic()
    with _DRY_RUN_PROOF_LOCK:
        entry = _dry_run_proofs.pop(token, None)
        _prune_expired_dry_run_proofs(now)
    if entry is None:
        return False
    bound_issue_id, expires_at = entry
    return bound_issue_id == issue_id and expires_at > now


# ── Whitelist verification (symmetric for dry-run and apply) ───────────────


def _is_verified_dry_run(payload: object, issue_id: str) -> bool:
    """True only for a CLI dry-run that explicitly reports success for *issue_id*.

    Every field is judged strictly: a missing or non-``True`` ``success``, a
    ``dry_run`` other than ``True``, a dry-run that claims ``applied``, an
    ``error`` that is not exactly ``None`` (``{}``, ``""``, ``0`` all fail), or
    an ``issue_id`` that is missing or belongs to another issue all fail closed.
    """
    if not isinstance(payload, dict):
        return False
    return (
        payload.get("success") is True
        and payload.get("dry_run") is True
        and payload.get("applied") is not True
        and payload.get("error") is None
        and payload.get("issue_id") == issue_id
    )


def _is_verified_apply(payload: object, issue_id: str) -> bool:
    """True only for a CLI apply that explicitly reports success for *issue_id*.

    Symmetric with :func:`_is_verified_dry_run`: the whitelist demands an
    object whose ``success`` is ``True``, ``dry_run`` is ``False``, ``applied``
    is ``True``, ``error`` is exactly ``None`` and ``issue_id`` is the one that
    was requested. ``{}``, a non-dict, ``applied: False``, ``dry_run: True``,
    ``success: 1``/missing/``False``, an ``error`` of any other shape, or a
    foreign / missing ``issue_id`` are all rejected.
    """
    if not isinstance(payload, dict):
        return False
    return (
        payload.get("success") is True
        and payload.get("dry_run") is False
        and payload.get("applied") is True
        and payload.get("error") is None
        and payload.get("issue_id") == issue_id
    )


def _apply_failure_details(payload: object) -> tuple[str, str]:
    """Map an already-rejected apply payload to ``(code, message)``.

    This is not a gate — :func:`_is_verified_apply` already decided the payload
    is not a success. A structured CLI error keeps its own code and message; a
    string error becomes the code. A payload that signals a failure (``success``
    is ``False`` or an ``error`` is present) gets the "reported a failure"
    wording; anything else — a malformed success, a foreign or missing
    ``issue_id`` — is described as unverified. The code is the same either way.
    """
    if isinstance(payload, dict):
        error = payload.get("error")
        if isinstance(error, dict):
            code = error.get("code")
            message = error.get("message")
            if isinstance(code, str) and code:
                return code, message if isinstance(message, str) and message else _APPLY_FAILED_MESSAGE
        if isinstance(error, str) and error:
            return error, _APPLY_FAILED_MESSAGE
        if payload.get("success") is False or error is not None:
            return "REPAIR_APPLY_FAILED", _APPLY_FAILED_MESSAGE
    return "REPAIR_APPLY_FAILED", _APPLY_UNVERIFIED_MESSAGE


def _reject_blank_issue_id(issue_id: str) -> JSONResponse | None:
    """400 ``VALIDATION_ERROR`` for a blank / whitespace ``issueId``, else None.

    Returned before any CLI call (and before any proof is touched) so an empty
    identifier can never reach the CLI or be mistaken for an issue.
    """
    if issue_id and issue_id.strip():
        return None
    return JSONResponse(
        status_code=400,
        content=APIResponse.error_response(
            "VALIDATION_ERROR", "issueId must be a non-empty string"
        ).model_dump(),
    )


def get_cli_runner() -> CLIRunner:
    return _runner


class RepairApplyRequest(BaseModel):
    issueId: str
    # Strict: only a JSON boolean is accepted; 1 / "true" are rejected by the
    # validator instead of being coerced into a write authorization.
    confirmed: StrictBool
    dryRunProof: str | None = None


@router.get("/maintenance/audit")
async def maintenance_audit(
    domain: str | None = None,
    runner: CLIRunner = Depends(get_cli_runner),
) -> APIResponse:
    """Return CLI ``maintenance audit --json`` diagnostics."""
    args = ["maintenance", "audit"]
    if domain:
        args.extend(["--domain", domain])
    args.append("--json")
    payload = await run_diagnostic_json(
        runner, args, maintenance_unavailable("maintenance-audit-unavailable")
    )
    return APIResponse.success(payload)


# The three issue-scoped endpoints may answer a blank ``issueId`` with a 400
# JSONResponse. ``response_model=APIResponse`` is pinned explicitly so the
# OpenAPI response schema stays the APIResponse envelope rather than being
# inferred from the ``APIResponse | JSONResponse`` union.
@router.get("/maintenance/plan", response_model=APIResponse)
async def maintenance_plan(
    issueId: str,
    runner: CLIRunner = Depends(get_cli_runner),
) -> APIResponse | JSONResponse:
    """Return CLI ``maintenance plan --issue-id <id> --json`` repair plan."""
    rejected = _reject_blank_issue_id(issueId)
    if rejected is not None:
        return rejected
    payload = await run_diagnostic_json(
        runner,
        ["maintenance", "plan", "--issue-id", issueId, "--json"],
        maintenance_unavailable("maintenance-plan-unavailable"),
    )
    return APIResponse.success(payload)


@router.get("/maintenance/repair/dry-run", response_model=APIResponse)
async def maintenance_repair_dry_run(
    issueId: str,
    runner: CLIRunner = Depends(get_cli_runner),
) -> APIResponse | JSONResponse:
    """Return CLI ``maintenance repair --dry-run --json`` preview.

    Only a verified successful dry-run for *issueId* carries a
    ``dry_run_proof`` token; every other outcome is returned as-is so the
    caller can never mistake a failure for an authorization.
    """
    rejected = _reject_blank_issue_id(issueId)
    if rejected is not None:
        return rejected
    payload = await run_diagnostic_json(
        runner,
        ["maintenance", "repair", "--issue-id", issueId, "--dry-run", "--json"],
        maintenance_unavailable("maintenance-repair-dry-run-unavailable"),
    )
    if _is_verified_dry_run(payload, issueId):
        payload = {**payload, "dry_run_proof": _mint_dry_run_proof(issueId)}
    return APIResponse.success(payload)


@router.post("/maintenance/repair/apply", response_model=APIResponse)
@route_posture(RoutePosture.LOCAL_ONLY_CONTROL)
async def maintenance_repair_apply(
    body: RepairApplyRequest,
    runner: CLIRunner = Depends(get_cli_runner),
) -> APIResponse | JSONResponse:
    """Run confirmed CLI ``maintenance repair --apply --json``.

    Authorization is the single-use dry-run proof bound to ``body.issueId``;
    ``confirmed`` is only the user's second explicit consent. The CLI outcome
    is judged by whitelist: only a verified success envelope for this very
    issue is returned as a success; everything else is an error envelope.
    """
    rejected = _reject_blank_issue_id(body.issueId)
    if rejected is not None:
        return rejected

    if not body.confirmed:
        return APIResponse.error_response(
            "CONFIRMATION_REQUIRED",
            "Repair apply requires explicit confirmation.",
        )

    if not body.dryRunProof or not _consume_dry_run_proof(
        body.dryRunProof, body.issueId
    ):
        return APIResponse.error_response(
            "DRY_RUN_PROOF_REQUIRED",
            "A verified successful dry-run proof for this issue is required before applying repair.",
        )

    payload = await run_maintenance_apply_json(runner, body.issueId)
    if _is_verified_apply(payload, body.issueId):
        return APIResponse.success(payload)
    code, message = _apply_failure_details(payload)
    return APIResponse.error_response(code, message, details=payload)


apply_router_posture(router, RoutePosture.REMOTE_DATA)
