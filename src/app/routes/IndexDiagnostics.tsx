import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { GlassCard } from '@/components/celestial/GlassCard';
import { CelestialLoader } from '@/components/celestial/CelestialLoader';
import {
  DataDoctorRepairPanel,
  isActionablePlan,
  isVerifiedDryRun,
  type ApplyResult,
  type AuditIssue,
  type DryRunResult,
  type RepairError,
  type RepairPlan,
  type PostCheckResult,
} from '@/components/maintenance/DataDoctorRepairPanel';
import { useTranslation } from '@/hooks/useTranslation';
import { useIndexCheck, useIndexVerify, useIndexCacheDryRun, indexDiagnosticsKeys } from '@/hooks/useJournals';
import {
  maintenanceKeys,
  useMaintenanceAudit,
  useMaintenanceDryRun,
  useMaintenancePlan,
  useMaintenanceRepairApply,
} from '@/hooks/useMaintenanceRepair';
import type { MaintenancePlanResponse, MaintenanceRepairResponse } from '@/lib/api-client';
import { toStructuredError } from '@/lib/error-messages';
import { normalizeDiagnosticIssues } from '@/lib/formatters';
import { isValidMaintenanceAudit } from '@/lib/schemas';

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Shape of a maintenance-audit refetch result (TanStack Query observer result).
 * Declared structurally so the predicate stays testable without the library.
 */
interface AuditRefetchResult {
  status?: string;
  isError?: boolean;
  error?: unknown;
  data?: { success?: boolean; error?: unknown; issues?: unknown; summary?: unknown };
}

/**
 * The `issues` of a post-check refetch, only when it is a fresh, complete,
 * explicitly successful audit; `null` otherwise. A failed or still-pending
 * refetch, stale data handed back alongside an error, a missing `success`, a
 * non-null `error`, a truncated summary, or a malformed `issues` list carry
 * no verdict and must be reported as "check failed", never as "resolved".
 */
function verdictBearingIssues(result: AuditRefetchResult): UnknownRecord[] | null {
  const data = result.data;
  if (
    result.status !== 'success' ||
    result.isError ||
    !!result.error ||
    !data ||
    !isValidMaintenanceAudit(data) ||
    data.success !== true ||
    !Array.isArray(data.issues) ||
    !data.issues.every(isRecord)
  ) {
    return null;
  }
  // A truncated audit only saw part of the archive: absence proves nothing.
  if (isRecord(data.summary) && data.summary.truncated === true) {
    return null;
  }
  return data.issues;
}

/**
 * Symmetric with the backend whitelist: a payload is an applied result only
 * when it explicitly reports a successful, non-dry-run apply for this issue.
 */
function isVerifiedApplyResult(
  result: MaintenanceRepairResponse,
  issueId: string,
): boolean {
  return (
    result.applied === true &&
    result.success === true &&
    result.dry_run === false &&
    (result.error === null || result.error === undefined) &&
    result.issue_id === issueId
  );
}

function stringField(record: UnknownRecord, keys: string[], fallback = '') {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim().length > 0) {
      return value;
    }
  }

  return fallback;
}

function stringArrayField(record: UnknownRecord, keys: string[]) {
  const values: string[] = [];

  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) {
      values.push(...value.map((item) => String(item)).filter((item) => item.length > 0));
    } else if (typeof value === 'string' && value.trim().length > 0) {
      values.push(value);
    }
  }

  return Array.from(new Set(values));
}

function normalizeAuditIssues(rawIssues: unknown[]): AuditIssue[] {
  const issues: AuditIssue[] = [];

  rawIssues.forEach((rawIssue, index) => {
    if (!isRecord(rawIssue)) {
      return;
    }

    const issueId = stringField(rawIssue, ['issue_id', 'id', 'code'], `issue-${index + 1}`);
    issues.push({
      issue_id: issueId,
      domain: stringField(rawIssue, ['domain', 'scope'], 'maintenance'),
      severity: stringField(rawIssue, ['severity', 'level'], 'info').toLowerCase(),
      summary: stringField(rawIssue, ['summary', 'description', 'message'], issueId),
    });
  });

  return issues;
}

function normalizePlan(plan: MaintenancePlanResponse | undefined): RepairPlan | null {
  if (!plan) {
    return null;
  }

  const record = plan as unknown as UnknownRecord;
  const touchedPaths = stringArrayField(record, ['touched_paths', 'planned_paths', 'changed_paths']);
  if (typeof plan.path === 'string' && plan.path.trim().length > 0) {
    touchedPaths.push(plan.path);
  }

  return {
    schema_version: plan.schema_version,
    issue_id: plan.issue_id,
    repairable: plan.repairable,
    touched_paths: Array.from(new Set(touchedPaths)),
  };
}

function normalizeDryRun(result: MaintenanceRepairResponse | undefined): DryRunResult | null {
  if (!result) {
    return null;
  }

  const error = toStructuredError(result.error, 'DRY_RUN_FAILED');

  return {
    schema_version: result.schema_version,
    issue_id: result.issue_id,
    dry_run: result.dry_run,
    planned_paths: result.planned_paths,
    success: result.success,
    dry_run_proof: result.dry_run_proof,
    ...(error ? { error } : {}),
  };
}

/**
 * Structured failure for a repair step: the query error (network / API
 * envelope rejection), else the payload's CLI failure envelope
 * (`success === false` or an `error`), else null.
 */
function stepError(
  queryError: unknown,
  data: { success?: boolean; error?: unknown } | undefined,
  fallbackCode: string,
): RepairError | null {
  const opaque: RepairError = { code: fallbackCode, message: '' };
  if (queryError) {
    return toStructuredError(queryError, fallbackCode) ?? opaque;
  }
  if (!data || (data.success !== false && !data.error)) {
    return null;
  }
  return toStructuredError(data.error, fallbackCode) ?? opaque;
}

function normalizeApplyResult(result: MaintenanceRepairResponse): ApplyResult {
  return {
    schema_version: result.schema_version,
    issue_id: result.issue_id,
    dry_run: result.dry_run,
    applied: result.applied,
    changed_paths: result.changed_paths,
  };
}

/**
 * IndexDiagnostics — user-facing index health, integrity, and cache surface.
 *
 * S3 falsifiable exit:
 * - Index diagnostics are rendered from CLI-mediated payloads, or explicitly
 *   blocked when no GUI-safe payload exists.
 * - Repair controls are disabled with a capability request reference because
 *   the CLI has no preview/confirm/post-check contract for index rebuild.
 * - No direct SQLite/index import, directory scan, file read, or filesystem
 *   existence probe is used — all data comes through CLI adapter.
 */
export default function IndexDiagnostics() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const {
    data: checkData,
    isLoading: checkLoading,
    isError: checkError,
    isFetching: checkFetching,
  } = useIndexCheck();

  const {
    data: verifyData,
    isLoading: verifyLoading,
    isError: verifyError,
  } = useIndexVerify();

  const {
    data: cacheData,
    isLoading: cacheLoading,
    isError: cacheError,
  } = useIndexCacheDryRun();

  const maintenanceAudit = useMaintenanceAudit();
  const [selectedIssue, setSelectedIssue] = useState<AuditIssue | null>(null);
  const [planIssueId, setPlanIssueId] = useState<string | undefined>();
  const [dryRunIssueId, setDryRunIssueId] = useState<string | undefined>();
  const [confirmed, setConfirmed] = useState(false);
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);
  const [applyError, setApplyError] = useState<RepairError | null>(null);
  const [postCheck, setPostCheck] = useState<PostCheckResult | null>(null);
  const [postCheckPending, setPostCheckPending] = useState(false);
  // Monotonic flow generation. Every flow reset (select an issue, plan,
  // dry-run) bumps it: an async callback captured under an older epoch belongs
  // to a flow the user already left, so its late state writes are ignored and
  // can never pollute the issue now selected.
  const flowEpochRef = useRef(0);
  // Synchronous in-flight slots, each bound to the epoch that started it.
  // `isPending` / pending state only update on the next render, so two clicks
  // in one frame would both slip past them. A slot is released only by the
  // operation that owns it and is cleared on every flow reset, so switching to
  // another issue is never blocked by a leftover in-flight operation.
  const applyInFlight = useRef<number | null>(null);
  const postCheckInFlight = useRef<number | null>(null);
  // Plan / dry-run requests have no settle callback of their own: their slots
  // record the committed render they started in and are released at the next
  // handler entry once a later render saw this issue's own query settled. Two
  // clicks in one frame still see the same render, so the second stays blocked.
  // The counter advances in an effect after every commit; React flushes pending
  // effects before the next event handler runs, so handlers always read the
  // id of the latest committed render.
  const renderIdRef = useRef(0);
  useEffect(() => {
    renderIdRef.current += 1;
  });
  const planInFlight = useRef<number | null>(null);
  const dryRunInFlight = useRef<number | null>(null);

  const planQuery = useMaintenancePlan(planIssueId);
  const dryRunQuery = useMaintenanceDryRun(dryRunIssueId);
  const repairApply = useMaintenanceRepairApply();

  const maintenanceIssues = useMemo(
    () => normalizeAuditIssues(maintenanceAudit.data?.issues ?? []),
    [maintenanceAudit.data],
  );
  // Defense in depth behind the api-client guard: a payload that carries a
  // failure envelope is an audit error, never an empty issue list.
  const auditError =
    maintenanceAudit.isError ||
    (!!maintenanceAudit.data && !isValidMaintenanceAudit(maintenanceAudit.data));

  const planActive = !!selectedIssue && selectedIssue.issue_id === planIssueId;
  const dryRunActive = !!selectedIssue && selectedIssue.issue_id === dryRunIssueId;

  const plan = planActive ? normalizePlan(planQuery.data) : null;
  const planPending = planActive && planQuery.isFetching;
  const planError = planActive
    ? stepError(planQuery.error, planQuery.data, 'REPAIR_PLAN_FAILED')
    : null;

  const dryRun = dryRunActive ? normalizeDryRun(dryRunQuery.data) : null;
  const dryRunPending = dryRunActive && dryRunQuery.isFetching;
  const dryRunQueryError = dryRunActive
    ? stepError(dryRunQuery.error, dryRunQuery.data, 'DRY_RUN_FAILED')
    : null;
  const dryRunVerified = isVerifiedDryRun(selectedIssue?.issue_id, plan, dryRun, {
    planError,
    planPending,
    dryRunError: dryRunQueryError,
    dryRunPending,
  });
  // Any dry-run outcome that is not a verified success is surfaced as an error
  // (with a recovery action) so a missing `success` or proof is never silent.
  // While a (re-)run is in flight the pending state is shown instead.
  const dryRunError = dryRunQueryError ??
    (dryRunActive &&
    dryRun &&
    !dryRunPending &&
    !planPending &&
    !planError &&
    !dryRunVerified
      ? { code: 'DRY_RUN_UNVERIFIED', message: '' }
      : null);

  function handleRetry() {
    queryClient.invalidateQueries({ queryKey: indexDiagnosticsKeys.all });
    queryClient.invalidateQueries({ queryKey: maintenanceKeys.all });
  }

  /** Start a new flow: drop every result and in-flight slot of the previous one. */
  function resetRepairFlow() {
    flowEpochRef.current += 1;
    applyInFlight.current = null;
    postCheckInFlight.current = null;
    planInFlight.current = null;
    dryRunInFlight.current = null;
    setConfirmed(false);
    setApplyResult(null);
    setApplyError(null);
    setPostCheck(null);
    setPostCheckPending(false);
  }

  function handleSelectIssue(issue: AuditIssue) {
    setSelectedIssue(issue);
    setPlanIssueId(undefined);
    setDryRunIssueId(undefined);
    resetRepairFlow();
  }

  function handlePlan(issueId: string) {
    // Release the slot once a later render saw this issue's own plan settled:
    // a plan still fetching for another issue must never swallow this click,
    // and two clicks in one frame still see the same render.
    if (
      planInFlight.current !== null &&
      planInFlight.current !== renderIdRef.current &&
      !planQuery.isFetching
    ) {
      planInFlight.current = null;
    }
    if (planInFlight.current !== null) {
      return;
    }

    resetRepairFlow();
    planInFlight.current = renderIdRef.current;
    setPlanIssueId(issueId);
    setDryRunIssueId(undefined);
  }

  function handleRetryPlan() {
    if (!planIssueId || planQuery.isFetching) {
      return;
    }

    void planQuery.refetch();
  }

  function handleDryRun(issueId: string) {
    // Release the slot once a later render saw nothing fetching for the bound
    // dry-run key (the request settled, or the apply released the observer).
    // A dry-run still fetching for another issue never holds this slot, and
    // two clicks in one frame still see the same render.
    if (
      dryRunInFlight.current !== null &&
      dryRunInFlight.current !== renderIdRef.current &&
      !dryRunQuery.isFetching
    ) {
      dryRunInFlight.current = null;
    }
    if (
      dryRunInFlight.current !== null ||
      (dryRunActive && dryRunQuery.isFetching) ||
      !isActionablePlan(plan, planError, selectedIssue?.issue_id) ||
      issueId !== selectedIssue?.issue_id
    ) {
      return;
    }

    resetRepairFlow();
    const requestId = renderIdRef.current;
    dryRunInFlight.current = requestId;
    if (dryRunIssueId === issueId) {
      // Re-running mints a fresh backend proof (the previous one may be
      // spent). The slot is released exactly when this refetch settles, and
      // only if the slot is still this request's (a flow reset clears it).
      const release = () => {
        if (dryRunInFlight.current === requestId) {
          dryRunInFlight.current = null;
        }
      };
      void dryRunQuery.refetch().then(release, release);
    } else {
      setDryRunIssueId(issueId);
    }
  }

  function handleApply(issueId: string) {
    const dryRunProof = dryRun?.issue_id === issueId ? dryRun.dry_run_proof : undefined;
    if (
      applyInFlight.current !== null ||
      repairApply.isPending ||
      !confirmed ||
      !isActionablePlan(plan, planError, selectedIssue?.issue_id) ||
      !dryRunVerified ||
      dryRunQuery.isError ||
      dryRunQuery.isFetching ||
      !dryRunProof
    ) {
      return;
    }

    const epoch = flowEpochRef.current;
    applyInFlight.current = epoch;
    setApplyError(null);
    repairApply.mutate(
      { issueId, confirmed: true, dryRunProof },
      {
        onSuccess: (result) => {
          if (flowEpochRef.current !== epoch) {
            return;
          }
          if (!isVerifiedApplyResult(result, issueId)) {
            // A payload that is not a verified apply is a failure, never a result card.
            setApplyError(
              toStructuredError(result.error, 'REPAIR_NOT_APPLIED') ?? {
                code: 'REPAIR_NOT_APPLIED',
                message: '',
              },
            );
            setConfirmed(false);
            return;
          }
          setApplyResult(normalizeApplyResult(result));
          setPostCheck(null);
        },
        onError: (error) => {
          if (flowEpochRef.current !== epoch) {
            return;
          }
          // Backend rejection (e.g. DRY_RUN_PROOF_REQUIRED) or CLI failure.
          // Confirmation is reset so the user re-runs the dry-run for a fresh proof.
          setApplyError(
            toStructuredError(error, 'REPAIR_APPLY_FAILED') ?? {
              code: 'REPAIR_APPLY_FAILED',
              message: '',
            },
          );
          setConfirmed(false);
        },
        onSettled: () => {
          if (flowEpochRef.current !== epoch) {
            return;
          }
          applyInFlight.current = null;
          // The proof is spent and the preview is stale: release the dry-run
          // observer so neither lingers; recovery explicitly re-runs the dry-run.
          setDryRunIssueId(undefined);
          setConfirmed(false);
        },
      },
    );
  }

  function failPostCheck(issueId: string, error: unknown) {
    const detail = toStructuredError(error, 'POST_CHECK_FAILED') ?? {
      code: 'POST_CHECK_FAILED',
      message: '',
    };
    // Machine code only: a raw CLI / network message may carry host paths or
    // technical text and is never rendered.
    setPostCheck({
      issue_id: issueId,
      status: 'check_failed',
      passed: false,
      message: t('dataDoctorPostCheckFailed'),
      errorDetail: detail.code,
    });
  }

  async function handlePostCheck() {
    const issueId = applyResult?.issue_id;
    if (!issueId || postCheckInFlight.current !== null) {
      return;
    }

    const epoch = flowEpochRef.current;
    postCheckInFlight.current = epoch;
    setPostCheckPending(true);
    try {
      // The verdict must come from a fresh, complete, explicitly successful
      // audit response; anything else is reported as "check failed".
      const result = await maintenanceAudit.refetch();
      if (flowEpochRef.current !== epoch) {
        return;
      }
      const refreshedIssuesRaw = verdictBearingIssues(result);
      if (refreshedIssuesRaw === null) {
        failPostCheck(issueId, result.error ?? result.data?.error);
        return;
      }

      const refreshedIssues = normalizeAuditIssues(refreshedIssuesRaw);
      const issueStillPresent = refreshedIssues.some((issue) => issue.issue_id === issueId);

      setPostCheck({
        issue_id: issueId,
        status: issueStillPresent ? 'still_present' : 'resolved',
        passed: !issueStillPresent,
        message: t(
          issueStillPresent
            ? 'dataDoctorPostCheckIssueStillPresent'
            : 'dataDoctorPostCheckIssueResolved',
        ),
      });
    } catch (error) {
      if (flowEpochRef.current !== epoch) {
        return;
      }
      failPostCheck(issueId, error);
    } finally {
      if (postCheckInFlight.current === epoch) {
        postCheckInFlight.current = null;
        setPostCheckPending(false);
      }
    }
  }

  const isHealthy = checkData?.healthy === true;
  const checkIssues = normalizeDiagnosticIssues(checkData?.issues);
  const verifyIssues = verifyData?.issues_count ?? 0;
  const cacheRebuild = cacheData?.cache_version?.would_rebuild === true;

  return (
    <div className="w-full">
      {/* Section Header (H2 inside DiagnosticCenterLayout's single H1) */}
      <section className="mb-6 text-center" aria-label={t('indexDiagnostics')}>
        <h2
          className="mb-1.5 text-lg font-normal tracking-[0.06em] text-[var(--color-primary)]"
          style={{ fontFamily: 'var(--font-divine)' }}
        >
          {t('indexDiagnostics')}
        </h2>
        <p className="text-sm text-[var(--color-secondary)]">
          {t('indexDiagnosticsSubtitle')}
        </p>
      </section>

      {/* Index Health Card */}
      <IndexHealthCard
        loading={checkLoading}
        error={checkError}
        healthy={isHealthy}
        issues={checkIssues}
        ftsCount={checkData?.fts_count}
        fileCount={checkData?.file_count}
        t={t}
      />

      {/* Verify / Integrity Card */}
      <VerifyCard
        loading={verifyLoading}
        error={verifyError}
        data={verifyData}
        issueCount={verifyIssues}
        t={t}
      />

      {/* Cache Dry-Run Card */}
      <CacheCard
        loading={cacheLoading}
        error={cacheError}
        data={cacheData}
        rebuildNeeded={cacheRebuild}
        t={t}
      />

      <DataDoctorRepairPanel
        auditLoading={maintenanceAudit.isLoading}
        auditError={auditError}
        issues={maintenanceIssues}
        selectedIssue={selectedIssue}
        plan={plan}
        planPending={planPending}
        planError={planError}
        dryRun={dryRun}
        dryRunPending={dryRunPending}
        dryRunError={dryRunError}
        confirmed={confirmed}
        applyPending={repairApply.isPending}
        applyError={applyError}
        applyResult={applyResult}
        postCheck={postCheck}
        postCheckPending={postCheckPending}
        onSelectIssue={handleSelectIssue}
        onPlan={handlePlan}
        onRetryPlan={handleRetryPlan}
        onDryRun={handleDryRun}
        onRetryDryRun={() => selectedIssue && handleDryRun(selectedIssue.issue_id)}
        onConfirmationToggle={setConfirmed}
        onApply={handleApply}
        onRetry={handleRetry}
        onPostCheck={handlePostCheck}
      />

      {/* Navigation link to index tree diagnostics */}
      <div className="flex justify-center mb-6">
        <Link
          to="/maintenance/index-tree"
          className="px-6 py-2.5 rounded-xl text-sm font-medium transition-colors duration-300
            bg-[var(--color-ether-surface-ghost)] text-[var(--color-secondary)] border border-white/[0.08]
            hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)]"
          data-testid="index-tree-nav-link"
        >
          {t('indexTreeDiagnostics')}
        </Link>
      </div>

      {/* Retry button */}
      <div className="flex justify-center">
        <button
          type="button"
          onClick={handleRetry}
          disabled={checkFetching}
          className="px-6 py-2.5 rounded-xl text-sm font-medium transition-colors duration-300
            bg-[var(--color-ether-surface-ghost)] text-[var(--color-secondary)] border border-white/[0.08]
            hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)]
            disabled:opacity-50 disabled:cursor-not-allowed"
          data-testid="index-retry-button"
        >
          {checkFetching ? t('indexRetrying') : t('indexRetry')}
        </button>
      </div>
    </div>
  );
}

// ── Sub-components ─────────────────────────────────────────────────────────

function IndexHealthCard({
  loading,
  error,
  healthy,
  issues,
  ftsCount,
  fileCount,
  t,
}: {
  loading: boolean;
  error: boolean;
  healthy: boolean;
  issues: string[];
  ftsCount?: number;
  fileCount?: number;
  t: (key: string) => string;
}) {
  if (loading) {
    return (
      <GlassCard className="p-6 mb-6">
        <div className="flex items-center justify-center gap-2 text-[var(--color-muted)]">
          <CelestialLoader size="sm" />
          <span className="text-sm">{t('indexDiagnostics')}</span>
        </div>
      </GlassCard>
    );
  }

  return (
    <GlassCard className="p-6 mb-6">
      <div className="flex items-center gap-2 mb-4">
        <span
          className="material-symbols-outlined text-lg"
          style={{ color: error ? 'var(--color-coral)' : !healthy ? 'var(--color-amber)' : 'var(--color-green)' }}
          data-testid="index-health-icon"
        >
          {error ? 'error' : healthy ? 'check_circle' : 'warning'}
        </span>
        <h2 className="text-base font-semibold text-[var(--color-primary)]">
          {t('indexHealth')}
        </h2>
        <span
          className="ml-auto text-sm"
          style={{ color: error ? 'var(--color-coral)' : !healthy ? 'var(--color-amber)' : 'var(--color-green)' }}
          data-testid="index-health-status"
        >
          {error ? t('indexDiagnosticsUnavailable') : healthy ? t('indexHealthy') : t('indexNeedsAttention')}
        </span>
      </div>
      <p className="text-sm text-[var(--color-secondary)] mb-4">
        {t('indexCheckDesc')}
      </p>

      {/* Count summary */}
      {(ftsCount !== undefined || fileCount !== undefined) && (
        <div className="grid grid-cols-2 gap-4 mb-4" data-testid="index-counts">
          {ftsCount !== undefined && (
            <div>
              <div className="text-xs text-[var(--color-muted)] uppercase tracking-wider mb-1">
                {t('indexFtsCountLabel')}
              </div>
              <div className="text-lg text-[var(--color-primary)]">{ftsCount}</div>
            </div>
          )}
          {fileCount !== undefined && (
            <div>
              <div className="text-xs text-[var(--color-muted)] uppercase tracking-wider mb-1">{t('indexCounts')}</div>
              <div className="text-lg text-[var(--color-primary)]">{fileCount}</div>
            </div>
          )}
        </div>
      )}

      {/* Issues list */}
      {issues.length > 0 && (
        <div className="pt-4 border-t border-white/[0.06]" data-testid="index-issues-list">
          <h3 className="text-sm font-medium text-[var(--color-amber)] mb-2">{t('indexIssues')}</h3>
          <ul className="space-y-1">
            {issues.map((issue, i) => (
              <li
                key={i}
                className="border-l-2 border-l-[var(--color-amber)]/45 pl-3 text-sm text-[var(--color-secondary)]"
              >
                {issue}
              </li>
            ))}
          </ul>
        </div>
      )}
    </GlassCard>
  );
}

function VerifyCard({
  loading,
  error,
  data,
  issueCount,
  t,
}: {
  loading: boolean;
  error: boolean;
  data: { success?: boolean; suggestion?: string; checks?: Array<Record<string, unknown>> } | undefined;
  issueCount: number;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  if (loading) return null;

  return (
    <GlassCard className="p-6 mb-6">
      <div className="flex items-center gap-2 mb-4">
        <span
          className="material-symbols-outlined text-lg"
          style={{ color: error ? 'var(--color-coral)' : issueCount > 0 ? 'var(--color-amber)' : 'var(--color-green)' }}
          data-testid="verify-status-icon"
        >
          {error ? 'error' : issueCount > 0 ? 'warning' : 'verified'}
        </span>
        <h2 className="text-base font-semibold text-[var(--color-primary)]">
          {t('indexVerify')}
        </h2>
      </div>
      <p className="text-sm text-[var(--color-secondary)] mb-4">
        {t('indexVerifyDesc')}
      </p>

      {error && (
        <div className="text-sm text-[var(--color-muted)]" data-testid="verify-error">
          {t('indexDiagnosticsUnavailable')}
        </div>
      )}

      {!error && data && (
        <>
          <div className="text-sm" data-testid="verify-status" style={{ color: issueCount > 0 ? 'var(--color-amber)' : 'var(--color-green)' }}>
            {issueCount > 0 ? t('indexVerifyIssues', { count: issueCount }) : t('indexVerifyClean')}
          </div>
          {data.suggestion && (
            <div className="mt-3 border-l-2 border-l-[var(--color-amber)]/50 pl-3 text-sm text-[var(--color-secondary)]" data-testid="verify-suggestion">
              {data.suggestion}
            </div>
          )}
        </>
      )}
    </GlassCard>
  );
}

function CacheCard({
  loading,
  error,
  data,
  rebuildNeeded,
  t,
}: {
  loading: boolean;
  error: boolean;
  data: { success?: boolean; cache_version?: { would_rebuild?: boolean; reasons?: string[] } } | undefined;
  rebuildNeeded: boolean;
  t: (key: string) => string;
}) {
  if (loading) return null;

  return (
    <GlassCard className="p-6 mb-6">
      <div className="flex items-center gap-2 mb-4">
        <span
          className="material-symbols-outlined text-lg"
          style={{ color: error ? 'var(--color-coral)' : rebuildNeeded ? 'var(--color-amber)' : 'var(--color-green)' }}
          data-testid="cache-status-icon"
        >
          {error ? 'error' : rebuildNeeded ? 'sync_problem' : 'cloud_done'}
        </span>
        <h2 className="text-base font-semibold text-[var(--color-primary)]">
          {t('indexCacheDryRun')}
        </h2>
      </div>
      <p className="text-sm text-[var(--color-secondary)] mb-4">
        {t('indexCacheDryRunDesc')}
      </p>

      {error && (
        <div className="text-sm text-[var(--color-muted)]" data-testid="cache-error">
          {t('indexDiagnosticsUnavailable')}
        </div>
      )}

      {!error && data && (
        <div className="text-sm" data-testid="cache-status" style={{ color: rebuildNeeded ? 'var(--color-amber)' : 'var(--color-green)' }}>
          {rebuildNeeded ? t('indexCacheRebuildNeeded') : t('indexCacheUpToDate')}
        </div>
      )}

      {!error && data?.cache_version?.reasons && data.cache_version.reasons.length > 0 && (
        <div className="mt-3 pt-3 border-t border-white/[0.06]">
          <ul className="space-y-1" data-testid="cache-reasons">
            {data.cache_version.reasons.map((reason, i) => (
              <li key={i} className="text-sm text-[var(--color-muted)] pl-4">{reason}</li>
            ))}
          </ul>
        </div>
      )}
    </GlassCard>
  );
}
