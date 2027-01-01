import { GlassCard } from '@/components/celestial/GlassCard';
import { CelestialLoader } from '@/components/celestial/CelestialLoader';
import { useTranslation } from '@/hooks/useTranslation';
import { getStructuredErrorMessage, type StructuredError } from '@/lib/error-messages';

export type RepairError = StructuredError;

export interface AuditIssue {
  issue_id: string;
  domain: string;
  severity: string;
  summary?: string;
}

export interface RepairPlan {
  schema_version: string;
  issue_id: string;
  repairable: boolean;
  touched_paths: string[];
}

export interface DryRunResult {
  schema_version: string;
  issue_id: string;
  dry_run: boolean;
  planned_paths: string[];
  /** Explicit CLI success flag; only `true` can ever authorize apply. */
  success?: boolean;
  error?: RepairError;
  /** Opaque single-use token the backend minted for this issue's dry-run. */
  dry_run_proof?: string;
}

export interface ApplyResult {
  schema_version: string;
  issue_id: string;
  dry_run: boolean;
  applied: boolean;
  changed_paths: string[];
}

export type PostCheckStatus = 'resolved' | 'still_present' | 'check_failed';

export interface PostCheckResult {
  /** The issue this verdict is about; a verdict for another issue is never rendered. */
  issue_id: string;
  status?: PostCheckStatus;
  passed: boolean;
  message: string;
  /** Machine error code only — never a raw CLI / network message. */
  errorDetail?: string;
}

/**
 * The strict apply gate. True only when the plan is repairable and bound to
 * *issueId*, nothing in the plan or dry-run step is pending or in error, and
 * the dry-run explicitly reports `success === true`, `dry_run === true`, no
 * error, and a non-empty backend proof for exactly this issue. Anything else —
 * a missing `success`, a structured failure, a stale/foreign proof, a re-run
 * still in flight after an earlier success — keeps apply closed.
 */
export function isVerifiedDryRun(
  issueId: string | undefined,
  plan: RepairPlan | null,
  dryRun: DryRunResult | null,
  flow: RepairFlowState,
): boolean {
  return (
    isActionablePlan(plan, flow.planError, issueId) &&
    !flow.planPending &&
    !flow.dryRunPending &&
    !flow.dryRunError &&
    dryRun?.success === true &&
    dryRun.dry_run === true &&
    !dryRun.error &&
    dryRun.issue_id === issueId &&
    typeof dryRun.dry_run_proof === 'string' &&
    dryRun.dry_run_proof.length > 0
  );
}

/** In-flight / error state of the plan and dry-run steps, consumed by the strict gate. */
export interface RepairFlowState {
  planError: RepairError | null;
  planPending: boolean;
  dryRunError: RepairError | null;
  dryRunPending: boolean;
}

/**
 * True when the plan is repairable, carried no failure, and belongs to the
 * selected *issueId* — a plan for another issue is never actionable here.
 */
export function isActionablePlan(
  plan: RepairPlan | null,
  planError: RepairError | null,
  issueId: string | undefined,
): boolean {
  return plan?.repairable === true && !planError && !!issueId && plan.issue_id === issueId;
}

export interface DataDoctorRepairPanelProps {
  auditLoading: boolean;
  auditError: boolean;
  issues: AuditIssue[];
  selectedIssue: AuditIssue | null;
  plan: RepairPlan | null;
  /** A plan request is in flight. */
  planPending: boolean;
  /** Plan query error or a CLI plan failure envelope. */
  planError: RepairError | null;
  dryRun: DryRunResult | null;
  /** A dry-run request is in flight. */
  dryRunPending: boolean;
  /** Dry-run query error or a dry-run that is not a verified success. */
  dryRunError: RepairError | null;
  confirmed: boolean;
  /** An apply request is in flight. */
  applyPending: boolean;
  /** Backend rejection or CLI apply failure. */
  applyError: RepairError | null;
  applyResult: ApplyResult | null;
  postCheck: PostCheckResult | null;
  /** A post-check refetch is in flight. */
  postCheckPending: boolean;
  onSelectIssue: (issue: AuditIssue) => void;
  onPlan: (issueId: string) => void;
  onRetryPlan: () => void;
  onDryRun: (issueId: string) => void;
  onRetryDryRun: () => void;
  onConfirmationToggle: (value: boolean) => void;
  onApply: (issueId: string) => void;
  onRetry: () => void;
  onPostCheck: () => void;
}

const SEVERITY_ICON: Record<string, string> = {
  error: 'error',
  warning: 'warning',
  info: 'info',
};

const SEVERITY_COLOR: Record<string, string> = {
  error: 'var(--color-coral)',
  warning: 'var(--color-amber)',
  info: 'var(--color-muted)',
};

function StepPending({ label, testId }: { label: string; testId: string }) {
  return (
    <div
      data-testid={testId}
      role="status"
      aria-live="polite"
      className="flex items-center gap-3 text-[var(--color-muted)]"
    >
      <CelestialLoader size="sm" />
      <span className="text-sm">{label}</span>
    </div>
  );
}

function StepError({
  testId,
  title,
  error,
  recovery,
  actionLabel,
  onAction,
}: {
  testId: string;
  title: string;
  error: RepairError;
  recovery?: string;
  actionLabel: string;
  onAction: () => void;
}) {
  const { t, lang } = useTranslation();

  return (
    <div data-testid={`${testId}-error`} role="alert" className="flex items-start gap-4">
      <span
        className="material-symbols-outlined text-[24px] flex-shrink-0"
        style={{ color: 'var(--color-coral)' }}
      >
        error
      </span>
      <div className="flex-1 min-w-0">
        <h3 className="text-base font-semibold text-[var(--color-primary)]">{title}</h3>
        <p
          className="text-sm text-[var(--color-secondary)] mt-1 break-words"
          data-testid={`${testId}-error-message`}
        >
          {getStructuredErrorMessage(error, lang)}
        </p>
        <p
          className="font-mono text-xs text-[var(--color-muted)] mt-1 break-words"
          data-testid={`${testId}-error-code`}
        >
          {t('dataDoctorErrorCode')}: {error.code}
        </p>
        {recovery && (
          <p className="text-xs text-[var(--color-muted)] mt-2">{recovery}</p>
        )}
        <button
          type="button"
          onClick={onAction}
          className="mt-3 px-4 py-2 rounded-lg text-sm border border-white/[0.08] text-[var(--color-secondary)] bg-[var(--color-ether-surface-ghost)] hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)] transition-colors duration-300"
          data-testid={`${testId}-retry-button`}
        >
          {actionLabel}
        </button>
      </div>
    </div>
  );
}

/**
 * DataDoctorRepairPanel — standalone Data Doctor repair panel UI.
 *
 * UI-only component with mocked props. Does not call real API hooks.
 * Renders audit loading, empty, error, and issues states.
 * Supports plan preview, dry-run, confirmation, apply, and post-check flow,
 * each with an explicit pending state, structured error + recovery action,
 * and in-flight duplicate protection.
 *
 * Safety rules:
 * - No direct rebuild controls.
 * - The confirmation checkbox only appears, and Apply stays enabled, while
 *   `isVerifiedDryRun` holds: a repairable plan for this very issue, nothing
 *   pending or in error, and an explicit dry-run success with a backend proof
 *   for this very issue. A dry-run re-run in flight closes the gate and always
 *   shows its pending state, even when the previous run was verified.
 * - Copy clearly distinguishes dry-run preview from apply.
 * - A post-check whose refetch failed shows "check failed", never a verdict.
 * - An apply result or post-check verdict is rendered only for the selected
 *   issue; results belonging to another issue are never shown.
 */
export function DataDoctorRepairPanel({
  auditLoading,
  auditError,
  issues,
  selectedIssue,
  plan,
  planPending,
  planError,
  dryRun,
  dryRunPending,
  dryRunError,
  confirmed,
  applyPending,
  applyError,
  applyResult,
  postCheck,
  postCheckPending,
  onSelectIssue,
  onPlan,
  onRetryPlan,
  onDryRun,
  onRetryDryRun,
  onConfirmationToggle,
  onApply,
  onRetry,
  onPostCheck,
}: DataDoctorRepairPanelProps) {
  const { t } = useTranslation();

  const planVerified = isActionablePlan(plan, planError, selectedIssue?.issue_id);
  const dryRunVerified = isVerifiedDryRun(selectedIssue?.issue_id, plan, dryRun, {
    planError,
    planPending,
    dryRunError,
    dryRunPending,
  });

  // A result or verdict belongs to the selected issue only: anything left over
  // from another issue (a late callback, a stale state) is never rendered and
  // never blocks the selected issue's controls.
  const visibleApplyResult =
    selectedIssue && applyResult?.issue_id === selectedIssue.issue_id ? applyResult : null;
  const visiblePostCheck =
    selectedIssue && postCheck?.issue_id === selectedIssue.issue_id ? postCheck : null;

  const applyEnabled =
    dryRunVerified && confirmed && !visibleApplyResult && !applyError && !applyPending;

  const postCheckStatus: PostCheckStatus | null = visiblePostCheck
    ? visiblePostCheck.status ?? (visiblePostCheck.passed ? 'resolved' : 'still_present')
    : null;
  const postCheckFailed = postCheckStatus === 'check_failed';
  // While a re-run is in flight the previous preview is not a current result:
  // the badge is muted (not "failed") and no error is shown for it.
  const dryRunPreviewColor = dryRunVerified
    ? 'var(--color-gold)'
    : dryRunPending && !dryRunError
      ? 'var(--color-muted)'
      : 'var(--color-coral)';

  return (
    <section className="mb-6" aria-label={t('dataDoctorPanel')}>
      <GlassCard className="p-6 mb-6">
        <div className="flex items-start gap-4">
          <span
            className="material-symbols-outlined text-[24px] flex-shrink-0"
            style={{ color: 'var(--color-gold)' }}
          >
            medical_services
          </span>
          <div className="flex-1 min-w-0">
            <h2 className="text-base font-semibold text-[var(--color-primary)]">
              {t('dataDoctorPanel')}
            </h2>
            <p className="text-sm text-[var(--color-secondary)] mt-1">
              {t('dataDoctorSubtitle')}
            </p>
          </div>
        </div>
      </GlassCard>

      {/* Audit loading */}
      {auditLoading && (
        <GlassCard className="p-6 mb-6">
          <div data-testid="data-doctor-loading" className="flex items-center justify-center gap-2 text-[var(--color-muted)]">
            <CelestialLoader size="sm" />
            <span className="text-sm">{t('dataDoctorAuditLoading')}</span>
          </div>
        </GlassCard>
      )}

      {/* Audit error */}
      {!auditLoading && auditError && (
        <GlassCard className="p-6 mb-6">
          <div data-testid="data-doctor-error" className="flex items-start gap-4">
            <span
              className="material-symbols-outlined text-[24px] flex-shrink-0"
              style={{ color: 'var(--color-coral)' }}
            >
              error
            </span>
            <div className="flex-1 min-w-0">
              <h2 className="text-base font-semibold text-[var(--color-primary)]">
                {t('dataDoctorAuditError')}
              </h2>
              <p className="text-sm text-[var(--color-secondary)] mt-1">
                {t('dataDoctorAuditErrorDesc')}
              </p>
              <button
                type="button"
                onClick={onRetry}
                className="mt-3 px-4 py-2 rounded-lg text-sm border border-white/[0.08] text-[var(--color-secondary)] bg-[var(--color-ether-surface-ghost)] hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)] transition-colors duration-300"
                data-testid="error-retry-button"
              >
                {t('dataDoctorRetry')}
              </button>
            </div>
          </div>
        </GlassCard>
      )}

      {/* Empty state */}
      {!auditLoading && !auditError && issues.length === 0 && (
        <GlassCard className="p-6 mb-6">
          <div data-testid="data-doctor-empty" className="flex items-center gap-2">
            <span
              className="material-symbols-outlined text-lg"
              style={{ color: 'var(--color-gold)' }}
            >
              check_circle
            </span>
            <span className="text-sm text-[var(--color-secondary)]">
              {t('dataDoctorNoIssues')}
            </span>
          </div>
        </GlassCard>
      )}

      {/* Issues list */}
      {!auditLoading && !auditError && issues.length > 0 && (
        <GlassCard className="p-6 mb-6">
          <div data-testid="data-doctor-issues-list">
            <div className="flex items-center gap-2 mb-4">
            <span
              className="material-symbols-outlined text-lg"
              style={{ color: 'var(--color-amber)' }}
            >
              manage_search
            </span>
            <h2 className="text-base font-semibold text-[var(--color-primary)]">
              {t('dataDoctorIssues')}
            </h2>
            <span className="ml-auto text-xs text-[var(--color-muted)]">
              {issues.length}
            </span>
          </div>

          <ul className="space-y-2">
            {issues.map((issue) => {
              const isSelected = selectedIssue?.issue_id === issue.issue_id;
              const severity = issue.severity ?? 'info';
              const icon = SEVERITY_ICON[severity] ?? 'info';
              const color = SEVERITY_COLOR[severity] ?? 'var(--color-muted)';

              return (
                <li key={issue.issue_id}>
                  <button
                    type="button"
                    data-testid={`issue-row-${issue.issue_id}`}
                    data-selected={isSelected ? 'true' : 'false'}
                    aria-pressed={isSelected}
                    className={`w-full rounded-xl p-3 text-left cursor-pointer transition-colors duration-200 min-w-0 break-words ${
                      isSelected
                        ? 'bg-[var(--color-ether-control)] border border-white/[0.12]'
                        : 'bg-[var(--color-ether-surface-ghost)] border border-transparent hover:border-white/[0.08]'
                    }`}
                    onClick={() => onSelectIssue(issue)}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <span
                        className="material-symbols-outlined text-base flex-shrink-0 mt-0.5"
                        style={{ color }}
                        data-testid={`issue-severity-${issue.issue_id}`}
                      >
                        {icon}
                      </span>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className="text-xs px-2 py-0.5 rounded-md bg-[var(--color-ether-surface-ghost)] text-[var(--color-muted)]"
                            data-testid={`issue-domain-${issue.issue_id}`}
                          >
                            {issue.domain}
                          </span>
                          <span
                            className="text-xs font-mono text-[var(--color-muted)] truncate"
                            data-testid={`issue-id-${issue.issue_id}`}
                          >
                            {issue.issue_id}
                          </span>
                        </div>
                        {issue.summary && (
                          <p
                            className="text-sm text-[var(--color-secondary)] mt-1 break-words"
                            data-testid={`issue-summary-${issue.issue_id}`}
                          >
                            {issue.summary}
                          </p>
                        )}
                      </div>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
          </div>
        </GlassCard>
      )}

      {/* Plan section */}
      {selectedIssue && (plan || planPending || planError) && (
        <GlassCard className="p-6 mb-6">
          <div data-testid="data-doctor-plan-section">
          <div className="flex items-center gap-2 mb-4">
            <span className="material-symbols-outlined text-lg text-[var(--color-muted)]">
              assignment
            </span>
            <h2 className="text-base font-semibold text-[var(--color-primary)]">
              {t('dataDoctorPlanTitle')}
            </h2>
          </div>

          {planPending && !plan && (
            <StepPending label={t('dataDoctorPlanPending')} testId="plan-pending" />
          )}

          {!planPending && planError && (
            <StepError
              testId="plan"
              title={t('dataDoctorPlanFailed')}
              error={planError}
              actionLabel={t('dataDoctorRetryPlan')}
              onAction={onRetryPlan}
            />
          )}

          {plan && (
            <>
          <div className="text-sm text-[var(--color-secondary)] mb-3">
            <span
              className="font-medium"
              data-testid="plan-repairable"
              style={{
                color: plan.repairable ? 'var(--color-gold)' : 'var(--color-coral)',
              }}
            >
              {plan.repairable ? t('dataDoctorRepairable') : t('dataDoctorNotRepairable')}
            </span>
            {!plan.repairable && (
              <p className="mt-2" data-testid="plan-not-repairable-hint">
                {t('dataDoctorNotRepairableHint')}
              </p>
            )}
          </div>

          {plan.touched_paths.length > 0 && (
            <div className="text-sm text-[var(--color-secondary)] mb-4">
              <div className="text-xs text-[var(--color-muted)] uppercase tracking-wider mb-1">
                {t('dataDoctorTouchedPaths')}
              </div>
              <ul className="space-y-1" data-testid="plan-touched-paths">
                {plan.touched_paths.map((path, i) => (
                  <li key={i} className="font-mono text-xs text-[var(--color-muted)]">
                    {path}
                  </li>
                ))}
              </ul>
            </div>
          )}
            </>
          )}
          </div>
        </GlassCard>
      )}

      {/* Dry-run section */}
      {selectedIssue && (dryRun || dryRunPending || dryRunError) && (
        <GlassCard className="p-6 mb-6">
          <div data-testid="data-doctor-dryrun-section">
          <div className="flex items-center gap-2 mb-4">
            <span className="material-symbols-outlined text-lg text-[var(--color-muted)]">
              preview
            </span>
            <h2 className="text-base font-semibold text-[var(--color-primary)]">
              {t('dataDoctorDryRunTitle')}
            </h2>
            <span
              className="ml-auto text-xs px-2 py-0.5 rounded-md bg-[var(--color-ether-surface-ghost)]"
              data-testid="dryrun-preview-label"
              style={{ color: dryRunPreviewColor }}
            >
              {t('dataDoctorDryRunPreview')}
            </span>
          </div>

          {/* Always shown while fetching — even when a previous run was verified:
              the gate is closed for the duration, so the earlier proof is spent. */}
          {dryRunPending && (
            <StepPending label={t('dataDoctorDryRunPending')} testId="dryrun-pending" />
          )}

          {!dryRunPending && dryRunError && (
            <StepError
              testId="dryrun"
              title={t('dataDoctorDryRunFailed')}
              error={dryRunError}
              actionLabel={t('dataDoctorRetryDryRun')}
              onAction={onRetryDryRun}
            />
          )}

          {!dryRunPending && dryRun && !dryRunError && dryRun.planned_paths.length > 0 && (
            <div className="text-sm text-[var(--color-secondary)] mb-4">
              <div className="text-xs text-[var(--color-muted)] uppercase tracking-wider mb-1">
                {t('dataDoctorPlannedPaths')}
              </div>
              <ul className="space-y-1" data-testid="dryrun-planned-paths">
                {dryRun.planned_paths.map((path, i) => (
                  <li key={i} className="font-mono text-xs text-[var(--color-muted)]">
                    {path}
                  </li>
                ))}
              </ul>
            </div>
          )}
          </div>
        </GlassCard>
      )}

      {/* Apply result (only for the selected issue) */}
      {visibleApplyResult && (
        <GlassCard className="p-6 mb-6">
          <div data-testid="apply-result-section">
          <div className="flex items-center gap-2 mb-4">
            <span
              className="material-symbols-outlined text-lg"
              style={{ color: visibleApplyResult.applied ? 'var(--color-gold)' : 'var(--color-coral)' }}
            >
              {visibleApplyResult.applied ? 'check_circle' : 'error'}
            </span>
            <h2 className="text-base font-semibold text-[var(--color-primary)]">
              {t('dataDoctorApplyTitle')}
            </h2>
          </div>

          <div
            className="text-sm mb-3"
            style={{ color: visibleApplyResult.applied ? 'var(--color-gold)' : 'var(--color-coral)' }}
          >
            {visibleApplyResult.applied ? t('dataDoctorApplySuccess') : t('dataDoctorApplyFailed')}
          </div>

          {visibleApplyResult.changed_paths.length > 0 && (
            <div className="text-sm text-[var(--color-secondary)]">
              <div className="text-xs text-[var(--color-muted)] uppercase tracking-wider mb-1">
                {t('dataDoctorChangedPaths')}
              </div>
              <ul className="space-y-1" data-testid="apply-changed-paths">
                {visibleApplyResult.changed_paths.map((path, i) => (
                  <li key={i} className="font-mono text-xs text-[var(--color-muted)]">
                    {path}
                  </li>
                ))}
              </ul>
            </div>
          )}
          </div>
        </GlassCard>
      )}

      {/* Post-check (only the verdict for the selected issue) */}
      {visiblePostCheck && (
        <GlassCard className="p-6 mb-6">
          <div data-testid="postcheck-section" data-status={postCheckStatus ?? undefined}>
          <div className="flex items-center gap-2 mb-4">
            <span
              className="material-symbols-outlined text-lg"
              style={{ color: postCheckStatus === 'resolved' ? 'var(--color-gold)' : 'var(--color-coral)' }}
            >
              {postCheckStatus === 'resolved' ? 'verified' : postCheckFailed ? 'sync_problem' : 'error'}
            </span>
            <h2 className="text-base font-semibold text-[var(--color-primary)]">
              {t('dataDoctorPostCheck')}
            </h2>
          </div>
          <p
            className="text-sm break-words"
            data-testid="postcheck-status"
            style={{ color: postCheckStatus === 'resolved' ? 'var(--color-gold)' : 'var(--color-coral)' }}
          >
            {visiblePostCheck.message}
          </p>
          {postCheckFailed && visiblePostCheck.errorDetail && (
            <p
              className="font-mono text-xs text-[var(--color-muted)] mt-1 break-words"
              data-testid="postcheck-error-detail"
            >
              {visiblePostCheck.errorDetail}
            </p>
          )}
          {postCheckFailed && (
            postCheckPending ? (
              <div className="mt-3">
                <StepPending label={t('dataDoctorPostCheckPending')} testId="postcheck-pending" />
              </div>
            ) : (
              <button
                type="button"
                onClick={onPostCheck}
                className="mt-3 px-4 py-2 rounded-lg text-sm border border-white/[0.08] text-[var(--color-secondary)] bg-[var(--color-ether-surface-ghost)] hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)] transition-colors duration-300"
                data-testid="postcheck-retry-button"
              >
                {t('dataDoctorRetryPostCheck')}
              </button>
            )
          )}
          </div>
        </GlassCard>
      )}

      {/* Action controls */}
      {selectedIssue && !visibleApplyResult && (!plan || plan.repairable === true) && (
        <GlassCard className="p-6 mb-6" hoverable={false}>
          <div className="flex flex-col gap-4">
            {/* Plan / Dry-run buttons */}
            <div className="flex flex-wrap gap-3">
              {!plan && !planPending && !planError && (
                <button
                  type="button"
                  onClick={() => onPlan(selectedIssue.issue_id)}
                  className="px-4 py-2 rounded-lg text-sm border border-white/[0.08] text-[var(--color-secondary)] bg-[var(--color-ether-surface-ghost)] hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)] transition-colors duration-300"
                  data-testid="plan-button"
                >
                  {t('dataDoctorPlan')}
                </button>
              )}

              {planVerified && !dryRun && !dryRunPending && !dryRunError && (
                <button
                  type="button"
                  onClick={() => onDryRun(selectedIssue.issue_id)}
                  className="px-4 py-2 rounded-lg text-sm border border-white/[0.08] text-[var(--color-secondary)] bg-[var(--color-ether-surface-ghost)] hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)] transition-colors duration-300"
                  data-testid="dryrun-button"
                >
                  {t('dataDoctorDryRun')}
                </button>
              )}
            </div>

            {/* Confirmation + Apply */}
            {planVerified && (
              <div className="pt-4 border-t border-white/[0.06]">
                {applyError ? (
                  <StepError
                    testId="apply"
                    title={t('dataDoctorApplyErrorTitle')}
                    error={applyError}
                    recovery={t('dataDoctorApplyErrorRecovery')}
                    actionLabel={t('dataDoctorRetryDryRun')}
                    onAction={onRetryDryRun}
                  />
                ) : (
                  <>
                    {dryRunVerified && (
                      <label className="flex items-start gap-3 cursor-pointer mb-4">
                        <input
                          type="checkbox"
                          checked={confirmed}
                          disabled={applyPending || dryRunPending}
                          onChange={(e) => onConfirmationToggle(e.target.checked)}
                          className="li-gold-checkbox mt-0.5 shrink-0 cursor-pointer"
                          data-testid="confirm-checkbox"
                        />
                        <span className="text-sm text-[var(--color-secondary)]">
                          {t('dataDoctorConfirmApply')}
                        </span>
                      </label>
                    )}

                    <button
                      type="button"
                      onClick={() => onApply(selectedIssue.issue_id)}
                      disabled={!applyEnabled || applyPending}
                      aria-busy={applyPending}
                      className="px-6 py-2.5 rounded-xl text-sm font-medium transition-colors duration-300
                        bg-[var(--color-ether-surface-ghost)] text-[var(--color-secondary)] border border-white/[0.08]
                        hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)]
                        disabled:opacity-50 disabled:cursor-not-allowed"
                      data-testid="apply-button"
                    >
                      {applyPending ? t('dataDoctorApplying') : t('dataDoctorApply')}
                    </button>

                    {!applyEnabled && !dryRunVerified && (
                      <p className="text-xs text-[var(--color-muted)] mt-2">
                        {t('dataDoctorApplyNeedDryRun')}
                      </p>
                    )}

                    {!applyEnabled && dryRunVerified && !confirmed && (
                      <p className="text-xs text-[var(--color-muted)] mt-2">
                        {t('dataDoctorApplyNeedConfirm')}
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        </GlassCard>
      )}

      {/* Post-check button after apply */}
      {visibleApplyResult && !visiblePostCheck && (
        <div className="flex justify-center items-center gap-3 mb-6">
          {postCheckPending && <CelestialLoader size="sm" />}
          <button
            type="button"
            onClick={onPostCheck}
            disabled={postCheckPending}
            aria-busy={postCheckPending}
            className="px-6 py-2.5 rounded-xl text-sm font-medium transition-colors duration-300
              bg-[var(--color-ether-surface-ghost)] text-[var(--color-secondary)] border border-white/[0.08]
              hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)]
              disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid="postcheck-button"
          >
            {postCheckPending ? t('dataDoctorPostCheckPending') : t('dataDoctorPostCheck')}
          </button>
        </div>
      )}

      {/* Retry button (always available when not loading) */}
      {!auditLoading && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={onRetry}
            className="px-6 py-2.5 rounded-xl text-sm font-medium transition-colors duration-300
              bg-[var(--color-ether-surface-ghost)] text-[var(--color-secondary)] border border-white/[0.08]
              hover:bg-[var(--color-ether-control)] hover:text-[var(--color-primary)]"
            data-testid="retry-button"
          >
            {t('dataDoctorRetry')}
          </button>
        </div>
      )}
    </section>
  );
}
