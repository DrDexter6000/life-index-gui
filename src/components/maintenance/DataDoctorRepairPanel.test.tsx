import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ComponentProps } from 'react';
import {
  DataDoctorRepairPanel,
  isActionablePlan,
  isVerifiedDryRun,
  type DryRunResult,
  type RepairFlowState,
  type RepairPlan,
} from './DataDoctorRepairPanel';

// ── Fixtures ───────────────────────────────────────────────────────────────

const mockIssue = {
  issue_id: 'layout.missing_generated_index:INDEX.md',
  domain: 'layout',
  severity: 'warning' as const,
  summary: 'Missing generated index file',
};

const mockIssueCritical = {
  issue_id: 'frontmatter.missing_date:2024-01-01.md',
  domain: 'frontmatter',
  severity: 'error' as const,
  summary: 'Missing date in frontmatter',
};

const mockPlan = {
  schema_version: 'm33.maintenance_plan.v0',
  issue_id: mockIssue.issue_id,
  repairable: true,
  touched_paths: ['INDEX.md'],
};

/** A verified dry-run: explicit success + backend proof for this very issue. */
const mockDryRunVerified = {
  schema_version: 'm33.maintenance_repair.v0',
  issue_id: mockIssue.issue_id,
  dry_run: true,
  planned_paths: ['INDEX.md'],
  success: true,
  dry_run_proof: 'proof-token-1',
};

const mockApplyResult = {
  schema_version: 'm33.maintenance_repair.v0',
  issue_id: mockIssue.issue_id,
  dry_run: false,
  applied: true,
  changed_paths: ['INDEX.md'],
};

type PanelProps = ComponentProps<typeof DataDoctorRepairPanel>;

const idleStep = { pending: false, error: null } as const;

const baseProps = {
  auditLoading: false,
  auditError: false,
  issues: [mockIssue],
  selectedIssue: mockIssue,
  plan: null,
  planPending: idleStep.pending,
  planError: idleStep.error,
  dryRun: null,
  dryRunPending: idleStep.pending,
  dryRunError: idleStep.error,
  confirmed: false,
  applyPending: false,
  applyError: null,
  applyResult: null,
  postCheck: null,
  postCheckPending: false,
};

function renderPanel(overrides: Partial<PanelProps> = {}) {
  // Fresh callbacks per render so call counts never leak across tests.
  const callbacks = {
    onSelectIssue: vi.fn(),
    onPlan: vi.fn(),
    onRetryPlan: vi.fn(),
    onDryRun: vi.fn(),
    onRetryDryRun: vi.fn(),
    onConfirmationToggle: vi.fn(),
    onApply: vi.fn(),
    onRetry: vi.fn(),
    onPostCheck: vi.fn(),
  };
  const props: PanelProps = { ...baseProps, ...callbacks, ...overrides };
  const view = render(<DataDoctorRepairPanel {...props} />);
  return { ...view, props };
}

function withoutKey<T extends object, K extends keyof T>(obj: T, key: K): Omit<T, K> {
  return Object.fromEntries(
    Object.entries(obj).filter(([entry]) => entry !== key),
  ) as Omit<T, K>;
}

/** Props that reach the confirmation + apply controls with a verified dry-run. */
const readyToConfirm = {
  plan: mockPlan,
  dryRun: mockDryRunVerified,
};

// ── Tests ──────────────────────────────────────────────────────────────────

describe('DataDoctorRepairPanel', () => {
  // ── Audit loading state ────────────────────────────────────────────────

  it('renders audit loading state', () => {
    renderPanel({ auditLoading: true, issues: [], selectedIssue: null });

    expect(screen.getByTestId('data-doctor-loading')).toBeInTheDocument();
    expect(screen.getByText('正在加载审计数据...')).toBeInTheDocument();
  });

  // ── Audit empty state ──────────────────────────────────────────────────

  it('renders empty state when no issues found', () => {
    renderPanel({ issues: [], selectedIssue: null });

    expect(screen.getByTestId('data-doctor-empty')).toBeInTheDocument();
    expect(screen.getByText('未发现可修复问题')).toBeInTheDocument();
  });

  // ── Audit error state ──────────────────────────────────────────────────

  it('renders error state when audit fails', () => {
    renderPanel({ auditError: true, issues: [], selectedIssue: null });

    expect(screen.getByTestId('data-doctor-error')).toBeInTheDocument();
    expect(screen.getByText('审计数据加载失败')).toBeInTheDocument();
  });

  // ── Issues list ────────────────────────────────────────────────────────

  it('renders issue rows with severity, domain, issue id, and summary', () => {
    renderPanel({ issues: [mockIssue, mockIssueCritical] });

    expect(screen.getByTestId('data-doctor-issues-list')).toBeInTheDocument();
    expect(screen.getByTestId(`issue-row-${mockIssue.issue_id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`issue-row-${mockIssueCritical.issue_id}`)).toBeInTheDocument();

    // Severity badges
    expect(screen.getByTestId(`issue-severity-${mockIssue.issue_id}`)).toHaveTextContent('warning');
    expect(screen.getByTestId(`issue-severity-${mockIssueCritical.issue_id}`)).toHaveTextContent('error');

    // Domain
    expect(screen.getByTestId(`issue-domain-${mockIssue.issue_id}`)).toHaveTextContent('layout');

    // Issue ID
    expect(screen.getByTestId(`issue-id-${mockIssue.issue_id}`)).toHaveTextContent(mockIssue.issue_id);

    // Summary
    expect(screen.getByTestId(`issue-summary-${mockIssue.issue_id}`)).toHaveTextContent(mockIssue.summary);
  });

  it('calls onSelectIssue when an issue row is clicked', () => {
    const { props } = renderPanel();

    fireEvent.click(screen.getByTestId(`issue-row-${mockIssue.issue_id}`));
    expect(props.onSelectIssue).toHaveBeenCalledWith(mockIssue);
  });

  it('highlights the selected issue row', () => {
    renderPanel();

    const selectedRow = screen.getByTestId(`issue-row-${mockIssue.issue_id}`);
    expect(selectedRow.getAttribute('data-selected')).toBe('true');
  });

  // ── Plan section ───────────────────────────────────────────────────────

  it('renders plan section when plan is provided', () => {
    renderPanel({ plan: mockPlan });

    expect(screen.getByTestId('data-doctor-plan-section')).toBeInTheDocument();
    expect(screen.getByTestId('plan-repairable')).toHaveTextContent('可修复');
    expect(screen.getByTestId('plan-touched-paths')).toHaveTextContent('INDEX.md');
  });

  it('says plainly that an issue cannot be repaired and offers no repair steps', () => {
    renderPanel({ plan: { ...mockPlan, repairable: false } });

    expect(screen.getByTestId('plan-not-repairable-hint')).toHaveTextContent('没有改动任何内容');
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
  });

  it('keeps an unrepairable plan closed even if a verified dry-run is somehow present', () => {
    renderPanel({ ...readyToConfirm, plan: { ...mockPlan, repairable: false }, confirmed: true });

    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();
  });

  it('calls onPlan when plan button is clicked', () => {
    const { props } = renderPanel();

    fireEvent.click(screen.getByTestId('plan-button'));
    expect(props.onPlan).toHaveBeenCalledWith(mockIssue.issue_id);
  });

  it('shows a pending state for the plan and hides the plan trigger while fetching', () => {
    renderPanel({ planPending: true });

    expect(screen.getByTestId('plan-pending')).toBeInTheDocument();
    expect(screen.getByText('正在生成修复计划...')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
  });

  it('renders a structured plan error with a plan-specific retry action', () => {
    const { props } = renderPanel({
      planError: { code: 'REPAIR_PLAN_FAILED', message: '' },
    });

    expect(screen.getByTestId('plan-error')).toBeInTheDocument();
    expect(screen.getByTestId('plan-error-message')).toHaveTextContent('无法生成修复计划，请重试');
    expect(screen.getByTestId('plan-error-code')).toHaveTextContent('REPAIR_PLAN_FAILED');
    expect(screen.queryByTestId('plan-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('plan-retry-button'));
    expect(props.onRetryPlan).toHaveBeenCalledTimes(1);
    expect(props.onPlan).not.toHaveBeenCalled();
    expect(props.onDryRun).not.toHaveBeenCalled();
  });

  it('surfaces a CLI plan failure code and message', () => {
    renderPanel({
      planError: { code: 'maintenance-plan-unavailable', message: '' },
    });

    expect(screen.getByTestId('plan-error-code')).toHaveTextContent('maintenance-plan-unavailable');
  });

  it('does not offer dry-run or apply while the plan step is in error', () => {
    renderPanel({
      plan: mockPlan,
      planError: { code: 'E0601', message: 'unknown issue' },
      dryRun: mockDryRunVerified,
      confirmed: true,
    });

    expect(screen.getByTestId('plan-error')).toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();
  });

  it('hides the plan error behind the pending state while a retry is in flight', () => {
    renderPanel({ planPending: true, planError: { code: 'REPAIR_PLAN_FAILED', message: '' } });

    expect(screen.getByTestId('plan-pending')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-error')).not.toBeInTheDocument();
  });

  // ── Dry-run section ────────────────────────────────────────────────────

  it('renders dry-run section when a verified dryRun is provided', () => {
    renderPanel({ plan: mockPlan, dryRun: mockDryRunVerified });

    expect(screen.getByTestId('data-doctor-dryrun-section')).toBeInTheDocument();
    expect(screen.getByTestId('dryrun-preview-label')).toBeInTheDocument();
    expect(screen.getByTestId('dryrun-planned-paths')).toHaveTextContent('INDEX.md');
    expect(screen.queryByTestId('dryrun-error')).not.toBeInTheDocument();
  });

  it('calls onDryRun when dry-run button is clicked', () => {
    const { props } = renderPanel({ plan: mockPlan });

    fireEvent.click(screen.getByTestId('dryrun-button'));
    expect(props.onDryRun).toHaveBeenCalledWith(mockIssue.issue_id);
  });

  it('distinguishes dry-run preview from apply in copy', () => {
    renderPanel({ ...readyToConfirm });

    expect(screen.getByTestId('dryrun-preview-label')).toHaveTextContent('演练预览');
    expect(screen.getByTestId('apply-button')).toHaveTextContent('执行修复');
  });

  it('shows a pending state for the dry-run and hides its trigger while fetching', () => {
    renderPanel({ plan: mockPlan, dryRunPending: true });

    expect(screen.getByTestId('dryrun-pending')).toBeInTheDocument();
    expect(screen.getByText('正在演练...')).toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-retry-button')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
  });

  it('always shows the pending state while a re-run is in flight, even after a verified run, and closes apply', () => {
    // Regression: a previously-verified dry-run used to hide the pending state,
    // which let a spent proof keep looking valid while it was being replaced.
    renderPanel({ ...readyToConfirm, confirmed: true, dryRunPending: true });

    expect(screen.getByTestId('dryrun-pending')).toBeInTheDocument();
    expect(screen.getByText('正在演练...')).toBeInTheDocument();
    expect(screen.getByTestId('dryrun-preview-label')).toHaveStyle({ color: 'var(--color-muted)' });
    expect(screen.getByTestId('dryrun-preview-label')).not.toHaveStyle({ color: 'var(--color-coral)' });
    // The stale preview is not presented as a current result while refreshing.
    expect(screen.queryByTestId('dryrun-planned-paths')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(screen.queryByTestId('dryrun-error')).not.toBeInTheDocument();
  });

  it('keeps confirm and apply closed while a re-run is pending with no error, and shows a non-coral badge', () => {
    const { props } = renderPanel({ ...readyToConfirm, confirmed: true, dryRunPending: true });

    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('apply-button'));
    expect(props.onApply).not.toHaveBeenCalled();
  });

  it('keeps confirm and apply closed when a verified dry-run is accompanied by a dry-run error', () => {
    // Re-run failed after an earlier success: the (stale) verified data must not
    // reopen the gate while the error is shown.
    const { props } = renderPanel({
      ...readyToConfirm,
      confirmed: true,
      dryRunError: { code: 'maintenance-repair-dry-run-unavailable', message: '' },
    });

    expect(screen.getByTestId('dryrun-error')).toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
    fireEvent.click(screen.getByTestId('apply-button'));
    expect(props.onApply).not.toHaveBeenCalled();
    expect(screen.getByTestId('apply-button')).toHaveTextContent('执行修复');
  });

  it('keeps confirm and apply closed while the plan step is pending, even with a verified dry-run', () => {
    renderPanel({ ...readyToConfirm, confirmed: true, planPending: true });

    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
  });

  it('offers no confirm or apply while the plan step is in error, even with a verified dry-run', () => {
    // A plan error replaces the whole confirmation block (existing behaviour);
    // the gate must not reopen it because a verified dry-run is still present.
    renderPanel({ ...readyToConfirm, confirmed: true, planError: { code: 'E0601', message: '' } });

    expect(screen.getByTestId('plan-error')).toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();
  });

  it('renders a failed dry-run as a structured error with a re-run recovery action', () => {
    const { props } = renderPanel({
      plan: mockPlan,
      dryRun: {
        ...mockDryRunVerified,
        success: false,
        dry_run_proof: undefined,
        error: { code: 'E0701', message: 'issue not found' },
      },
      dryRunError: { code: 'E0701', message: 'issue not found' },
      confirmed: true,
    });

    expect(screen.getByTestId('dryrun-error')).toBeInTheDocument();
    // Known m33 code → localized text, never the raw CLI message.
    expect(screen.getByTestId('dryrun-error-message')).toHaveTextContent(
      '要修复的问题已不存在或无法识别，请刷新审计结果后重新演练',
    );
    expect(screen.queryByText('issue not found')).not.toBeInTheDocument();
    expect(screen.getByTestId('dryrun-error-code')).toHaveTextContent('E0701');
    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('dryrun-retry-button'));
    expect(props.onRetryDryRun).toHaveBeenCalledTimes(1);
    expect(props.onDryRun).not.toHaveBeenCalled();
  });

  it('renders a dry-run without a backend proof as unverified and keeps apply closed', () => {
    renderPanel({
      plan: mockPlan,
      dryRun: { ...mockDryRunVerified, dry_run_proof: undefined },
      dryRunError: { code: 'DRY_RUN_UNVERIFIED', message: '' },
      confirmed: true,
    });

    expect(screen.getByTestId('dryrun-error-code')).toHaveTextContent('DRY_RUN_UNVERIFIED');
    expect(screen.getByTestId('dryrun-error-message')).toHaveTextContent('演练结果缺少成功证明，请重新演练');
    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
  });

  it('renders an adapter string fallback for the dry-run by its code', () => {
    renderPanel({
      plan: mockPlan,
      dryRunError: { code: 'maintenance-repair-dry-run-unavailable', message: '' },
    });

    expect(screen.getByTestId('dryrun-error-code')).toHaveTextContent(
      'maintenance-repair-dry-run-unavailable',
    );
    // Mapped adapter fallback → localized text; never a blank, never raw.
    expect(screen.getByTestId('dryrun-error-message')).toHaveTextContent('演练没有完成，请稍后重新演练');
  });

  it('never renders a raw CLI message for an unmapped code', () => {
    renderPanel({
      plan: mockPlan,
      dryRunError: { code: 'E9999', message: 'C:\\Users\\me\\journals\\2024\\x.md is locked' },
    });

    expect(screen.getByTestId('dryrun-error-code')).toHaveTextContent('E9999');
    expect(screen.getByTestId('dryrun-error-message')).toHaveTextContent('遇到了一点小插曲，请稍后再试');
    expect(screen.queryByText(/C:\\\\Users/)).not.toBeInTheDocument();
  });

  it('hides the dry-run error behind the pending state while a re-run is in flight', () => {
    renderPanel({ plan: mockPlan, dryRunPending: true, dryRunError: { code: 'DRY_RUN_FAILED', message: '' } });

    expect(screen.getByTestId('dryrun-pending')).toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-error')).not.toBeInTheDocument();
    // With an error present the badge is not muted.
    expect(screen.getByTestId('dryrun-preview-label')).not.toHaveStyle({ color: 'var(--color-muted)' });
  });

  // ── Strict confirm/apply gate ──────────────────────────────────────────

  describe('isVerifiedDryRun (strict apply gate)', () => {
    const clear = { planError: null, planPending: false, dryRunError: null, dryRunPending: false };

    const gate = (
      dryRun: Partial<DryRunResult>,
      plan: Partial<typeof mockPlan> = {},
      flow: Partial<RepairFlowState> = {},
    ) =>
      isVerifiedDryRun(
        mockIssue.issue_id,
        { ...mockPlan, ...plan } as RepairPlan,
        dryRun as DryRunResult,
        { ...clear, ...flow },
      );

    it('opens only for repairable plan + success + dry_run + no error + proof for this issue', () => {
      expect(gate(mockDryRunVerified)).toBe(true);
    });

    it('stays closed when success is missing, false, or dry_run is false', () => {
      expect(gate(withoutKey(mockDryRunVerified, 'success'))).toBe(false);
      expect(gate({ ...mockDryRunVerified, success: false })).toBe(false);
      expect(gate({ ...mockDryRunVerified, dry_run: false })).toBe(false);
    });

    it('stays closed when any error is present', () => {
      expect(gate({ ...mockDryRunVerified, error: { code: 'E0701', message: 'x' } })).toBe(false);
    });

    it('stays closed without a non-empty proof', () => {
      expect(gate(withoutKey(mockDryRunVerified, 'dry_run_proof'))).toBe(false);
      expect(gate({ ...mockDryRunVerified, dry_run_proof: '' })).toBe(false);
    });

    it('stays closed for a proof issued for another issue or an unrepairable plan', () => {
      expect(gate({ ...mockDryRunVerified, issue_id: 'other.issue:id' })).toBe(false);
      expect(gate(mockDryRunVerified, { repairable: false })).toBe(false);
    });

    it('stays closed when the plan belongs to another issue', () => {
      expect(gate(mockDryRunVerified, { issue_id: 'other.issue:id' })).toBe(false);
    });

    it('stays closed when nothing is selected', () => {
      expect(isVerifiedDryRun(undefined, mockPlan, mockDryRunVerified, clear)).toBe(false);
    });

    it('stays closed while the dry-run or the plan is pending, even with verified data', () => {
      expect(gate(mockDryRunVerified, {}, { dryRunPending: true })).toBe(false);
      expect(gate(mockDryRunVerified, {}, { planPending: true })).toBe(false);
    });

    it('stays closed when a dry-run or plan error accompanies verified data', () => {
      expect(
        gate(mockDryRunVerified, {}, { dryRunError: { code: 'maintenance-repair-dry-run-unavailable', message: '' } }),
      ).toBe(false);
      expect(gate(mockDryRunVerified, {}, { planError: { code: 'E0601', message: '' } })).toBe(false);
    });

    it('isActionablePlan binds the plan to the selected issue', () => {
      expect(isActionablePlan(mockPlan, null, mockIssue.issue_id)).toBe(true);
      expect(isActionablePlan(mockPlan, null, 'other.issue:id')).toBe(false);
      expect(isActionablePlan(mockPlan, null, undefined)).toBe(false);
      expect(isActionablePlan(mockPlan, { code: 'E0601', message: '' }, mockIssue.issue_id)).toBe(false);
      expect(isActionablePlan({ ...mockPlan, repairable: false }, null, mockIssue.issue_id)).toBe(false);
    });
  });

  it('disables apply button when dry-run has not succeeded', () => {
    renderPanel({ plan: mockPlan });

    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(screen.getByText('请先执行演练。')).toBeInTheDocument();
  });

  it('disables apply button when dry-run succeeded but not confirmed', () => {
    renderPanel({ ...readyToConfirm });

    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(screen.getByText('请先确认修复操作。')).toBeInTheDocument();
  });

  it('enables apply button when dry-run succeeded and confirmed', () => {
    renderPanel({ ...readyToConfirm, confirmed: true });

    expect(screen.getByTestId('apply-button')).not.toBeDisabled();
  });

  it('shows the confirmation checkbox only while the dry-run is verified', () => {
    const beforeDryRun = renderPanel({ plan: mockPlan });
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    beforeDryRun.unmount();

    renderPanel({
      plan: mockPlan,
      dryRun: { ...mockDryRunVerified, success: false, dry_run_proof: undefined },
      dryRunError: { code: 'DRY_RUN_FAILED', message: '' },
      confirmed: true,
    });
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
  });

  it('calls onApply when apply button is clicked', () => {
    const { props } = renderPanel({ ...readyToConfirm, confirmed: true });

    fireEvent.click(screen.getByTestId('apply-button'));
    expect(props.onApply).toHaveBeenCalledWith(mockIssue.issue_id);
  });

  it('calls onConfirmationToggle when confirmation checkbox is toggled', () => {
    const { props } = renderPanel({ ...readyToConfirm });

    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    expect(props.onConfirmationToggle).toHaveBeenCalledWith(true);
  });

  it('disables apply and the checkbox while an apply is in flight', () => {
    const { props } = renderPanel({ ...readyToConfirm, confirmed: true, applyPending: true });

    const applyButton = screen.getByTestId('apply-button');
    expect(applyButton).toBeDisabled();
    expect(applyButton).toHaveAttribute('aria-busy', 'true');
    expect(applyButton).toHaveTextContent('正在执行修复...');
    expect(screen.getByTestId('confirm-checkbox')).toBeDisabled();

    fireEvent.click(applyButton);
    expect(props.onApply).not.toHaveBeenCalled();
  });

  it('renders an apply failure as a structured error whose recovery re-runs the dry-run', () => {
    const { props } = renderPanel({
      ...readyToConfirm,
      confirmed: true,
      applyError: { code: 'DRY_RUN_PROOF_REQUIRED', message: 'A verified successful dry-run proof for this issue is required before applying repair.' },
    });

    expect(screen.getByTestId('apply-error')).toBeInTheDocument();
    expect(screen.getByTestId('apply-error-code')).toHaveTextContent('DRY_RUN_PROOF_REQUIRED');
    expect(screen.getByTestId('apply-error-message')).toHaveTextContent('需要先完成一次成功的演练，才能执行修复');
    expect(screen.getByText('请重新演练，拿到新的演练结果后再确认执行。')).toBeInTheDocument();
    // The stale confirmation + apply controls are replaced by the recovery action.
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('apply-retry-button'));
    expect(props.onRetryDryRun).toHaveBeenCalledTimes(1);
    expect(props.onApply).not.toHaveBeenCalled();
  });

  it('surfaces a CLI apply failure by its localized code text, not the raw CLI message', () => {
    renderPanel({
      ...readyToConfirm,
      applyError: { code: 'E0702', message: 'target busy' },
    });

    expect(screen.getByTestId('apply-error-code')).toHaveTextContent('E0702');
    expect(screen.getByTestId('apply-error-message')).toHaveTextContent(
      '修复未能完成，目标可能正被占用，请稍后重新演练',
    );
    expect(screen.queryByText('target busy')).not.toBeInTheDocument();
  });

  // ── Callbacks without auto-invocation ──────────────────────────────────

  it('does not auto-invoke any callbacks on mount', () => {
    const { props } = renderPanel({ ...readyToConfirm, confirmed: true });

    expect(props.onSelectIssue).not.toHaveBeenCalled();
    expect(props.onPlan).not.toHaveBeenCalled();
    expect(props.onRetryPlan).not.toHaveBeenCalled();
    expect(props.onDryRun).not.toHaveBeenCalled();
    expect(props.onRetryDryRun).not.toHaveBeenCalled();
    expect(props.onConfirmationToggle).not.toHaveBeenCalled();
    expect(props.onApply).not.toHaveBeenCalled();
    expect(props.onRetry).not.toHaveBeenCalled();
    expect(props.onPostCheck).not.toHaveBeenCalled();
  });

  // ── Retry / post-check callbacks ───────────────────────────────────────

  it('calls onRetry when retry button is clicked', () => {
    const { props } = renderPanel({ auditError: true, issues: [], selectedIssue: null });

    fireEvent.click(screen.getByTestId('retry-button'));
    expect(props.onRetry).toHaveBeenCalledTimes(1);
  });

  it('calls onPostCheck when post-check button is clicked', () => {
    const { props } = renderPanel({ ...readyToConfirm, applyResult: mockApplyResult });

    fireEvent.click(screen.getByTestId('postcheck-button'));
    expect(props.onPostCheck).toHaveBeenCalledTimes(1);
  });

  it('disables the post-check trigger and shows a pending label while checking', () => {
    const { props } = renderPanel({ ...readyToConfirm, applyResult: mockApplyResult, postCheckPending: true });

    const button = screen.getByTestId('postcheck-button');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveTextContent('正在检查...');

    fireEvent.click(button);
    expect(props.onPostCheck).not.toHaveBeenCalled();
  });

  // ── Apply result display ───────────────────────────────────────────────

  it('renders apply result when provided', () => {
    renderPanel({ ...readyToConfirm, confirmed: true, applyResult: mockApplyResult });

    expect(screen.getByTestId('apply-result-section')).toBeInTheDocument();
    expect(screen.getByTestId('apply-changed-paths')).toHaveTextContent('INDEX.md');
  });

  it('never renders an apply result or post-check that belongs to another issue', () => {
    const foreignApplyResult = { ...mockApplyResult, issue_id: mockIssueCritical.issue_id };
    const { props } = renderPanel({
      ...readyToConfirm,
      confirmed: true,
      applyResult: foreignApplyResult,
      postCheck: { issue_id: mockIssueCritical.issue_id, status: 'resolved', passed: true, message: 'other issue resolved' },
    });

    // Issue A is selected; a late result/verdict for issue B must not show up.
    expect(screen.queryByTestId('apply-result-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('postcheck-section')).not.toBeInTheDocument();
    expect(screen.queryByText('other issue resolved')).not.toBeInTheDocument();
    // The repair controls for the selected issue are not hidden by the foreign result.
    expect(screen.getByTestId('confirm-checkbox')).toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('apply-button'));
    expect(props.onApply).toHaveBeenCalledWith(mockIssue.issue_id);
  });

  it('renders only the post-check of the selected issue when a foreign verdict is present', () => {
    renderPanel({
      ...readyToConfirm,
      applyResult: mockApplyResult,
      postCheck: { issue_id: mockIssue.issue_id, status: 'resolved', passed: true, message: 'resolved for A' },
    });

    expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'resolved');
  });

  it('hides the post-check trigger while a verdict for the selected issue is displayed', () => {
    renderPanel({
      ...readyToConfirm,
      applyResult: mockApplyResult,
      postCheck: { issue_id: mockIssue.issue_id, status: 'check_failed', passed: false, message: 'failed' },
    });

    expect(screen.queryByTestId('postcheck-button')).not.toBeInTheDocument();
    expect(screen.getByTestId('postcheck-retry-button')).toBeInTheDocument();
  });

  // ── Post-check display ─────────────────────────────────────────────────

  it('renders post-check result when provided', () => {
    renderPanel({
      ...readyToConfirm,
      applyResult: mockApplyResult,
      postCheck: { issue_id: mockIssue.issue_id, passed: true, message: 'Post-check passed' },
    });

    expect(screen.getByTestId('postcheck-section')).toBeInTheDocument();
    expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'resolved');
    expect(screen.getByText('Post-check passed')).toBeInTheDocument();
    expect(screen.queryByTestId('postcheck-retry-button')).not.toBeInTheDocument();
  });

  it('labels a legacy failed verdict as still_present', () => {
    renderPanel({
      ...readyToConfirm,
      applyResult: mockApplyResult,
      postCheck: { issue_id: mockIssue.issue_id, passed: false, message: 'still there' },
    });

    expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'still_present');
    expect(screen.queryByTestId('postcheck-retry-button')).not.toBeInTheDocument();
  });

  it('renders a failed post-check as an explicit failure with a retry, never as a verdict', () => {
    const { props } = renderPanel({
      ...readyToConfirm,
      applyResult: mockApplyResult,
      postCheck: {
        issue_id: mockIssue.issue_id,
        status: 'check_failed',
        passed: false,
        message: '后验检查失败，无法确认问题是否已解决',
        errorDetail: 'CLI_TIMEOUT',
      },
    });

    const section = screen.getByTestId('postcheck-section');
    expect(section).toHaveAttribute('data-status', 'check_failed');
    expect(screen.getByTestId('postcheck-status')).toHaveTextContent('后验检查失败，无法确认问题是否已解决');
    expect(screen.getByTestId('postcheck-error-detail')).toHaveTextContent('CLI_TIMEOUT');
    expect(screen.queryByText('后验检查未再发现该问题')).not.toBeInTheDocument();
    expect(screen.queryByText('后验检查仍发现该问题')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('postcheck-retry-button'));
    expect(props.onPostCheck).toHaveBeenCalledTimes(1);
  });

  it('shows a pending state instead of the retry while a failed post-check is re-running', () => {
    renderPanel({
      ...readyToConfirm,
      applyResult: mockApplyResult,
      postCheckPending: true,
      postCheck: { issue_id: mockIssue.issue_id, status: 'check_failed', passed: false, message: '后验检查失败，无法确认问题是否已解决' },
    });

    expect(screen.getByTestId('postcheck-pending')).toBeInTheDocument();
    expect(screen.queryByTestId('postcheck-retry-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('postcheck-button')).not.toBeInTheDocument();
  });

  // ── Safety: no direct rebuild controls ─────────────────────────────────

  it('does not render any direct rebuild controls', () => {
    renderPanel({ ...readyToConfirm, confirmed: true });

    expect(screen.queryByTestId('rebuild-button')).not.toBeInTheDocument();
    expect(screen.queryByText(/rebuild/i)).not.toBeInTheDocument();
  });

  // ── Mobile text overflow prevention ────────────────────────────────────

  it('uses break-words or overflow-hidden classes to prevent text overflow', () => {
    const { container } = renderPanel();

    const issueRows = container.querySelectorAll('[data-testid^="issue-row-"]');
    issueRows.forEach((row) => {
      const el = row as HTMLElement;
      const classes = el.className;
      const hasOverflowProtection =
        classes.includes('break-words') ||
        classes.includes('overflow-hidden') ||
        classes.includes('min-w-0') ||
        classes.includes('truncate');
      expect(hasOverflowProtection).toBe(true);
    });
  });
});
