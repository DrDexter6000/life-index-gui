import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import IndexDiagnostics from './IndexDiagnostics';

// Mock hooks
const mockUseIndexCheck = vi.fn();
const mockUseIndexVerify = vi.fn();
const mockUseIndexCacheDryRun = vi.fn();
const mockUseMaintenanceAudit = vi.fn();
const mockUseMaintenancePlan = vi.fn();
const mockUseMaintenanceDryRun = vi.fn();
const mockUseMaintenanceRepairApply = vi.fn();
const mockInvalidateQueries = vi.fn();
const mockMaintenanceAuditRefetch = vi.fn();
const mockPlanRefetch = vi.fn();
const mockDryRunRefetch = vi.fn();
const mockRepairApplyMutate = vi.fn();

vi.mock('@/hooks/useJournals', () => ({
  useIndexCheck: () => mockUseIndexCheck(),
  useIndexVerify: () => mockUseIndexVerify(),
  useIndexCacheDryRun: () => mockUseIndexCacheDryRun(),
  indexDiagnosticsKeys: { all: ['index-diagnostics'] },
}));

vi.mock('@/hooks/useMaintenanceRepair', () => ({
  useMaintenanceAudit: () => mockUseMaintenanceAudit(),
  useMaintenancePlan: (issueId?: string) => mockUseMaintenancePlan(issueId),
  useMaintenanceDryRun: (issueId?: string) => mockUseMaintenanceDryRun(issueId),
  useMaintenanceRepairApply: () => mockUseMaintenanceRepairApply(),
  maintenanceKeys: { all: ['maintenance'] },
}));

vi.mock('@tanstack/react-query', async () => {
  const actual = await vi.importActual('@tanstack/react-query');
  return {
    ...actual,
    useQueryClient: () => ({
      invalidateQueries: mockInvalidateQueries,
    }),
  };
});

function renderIndexDiagnostics() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // A fresh element tree per call: re-rendering the same element object lets
  // React bail out without rendering the children.
  const tree = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <IndexDiagnostics />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(tree());
  // Re-render as React Query's observer would after a fetch settles.
  const rerenderSame = () => view.rerender(tree());
  return { ...view, rerenderSame };
}

// ── Default healthy payloads ───────────────────────────────────────────────

const healthyCheck = {
  data: {
    healthy: true,
    fts_count: 50,
    vector_count: 50,
    file_count: 50,
    issues: [],
  },
  isLoading: false,
  isError: false,
  isFetching: false,
};

const unhealthyCheck = {
  data: {
    healthy: false,
    fts_count: 0,
    vector_count: 0,
    file_count: 50,
    issues: ['no_fts_index', 'no_vector_index'],
  },
  isLoading: false,
  isError: false,
  isFetching: false,
};

const cleanVerify = {
  data: {
    success: true,
    total_journals: 42,
    checks: [{ name: 'frontmatter', passed: true }],
    issues_count: 0,
    suggestion: null,
  },
  isLoading: false,
  isError: false,
};

const issuesVerify = {
  data: {
    success: true,
    total_journals: 42,
    issues_count: 2,
    suggestion: 'Review orphan references',
  },
  isLoading: false,
  isError: false,
};

const upToDateCache = {
  data: {
    success: true,
    dry_run: true,
    cache_version: { would_rebuild: false, reasons: [] },
  },
  isLoading: false,
  isError: false,
};

const rebuildNeededCache = {
  data: {
    success: true,
    dry_run: true,
    cache_version: { would_rebuild: true, reasons: ['no_existing_version'] },
  },
  isLoading: false,
  isError: false,
};

const maintenanceIssue = {
  issue_id: 'index.cache_stale:journal-index',
  domain: 'index',
  severity: 'warning',
  summary: 'Index cache is stale',
};

const otherMaintenanceIssue = {
  issue_id: 'layout.stale_index_b:.life-index/index-b',
  domain: 'layout',
  severity: 'error',
  summary: 'Index B is stale',
};

/** The real CLI ``m33.maintenance_audit.v0`` success envelope. */
function auditEnvelope(issues: unknown[] = [], overrides: Record<string, unknown> = {}) {
  return {
    schema_version: 'm33.maintenance_audit.v0',
    command: 'maintenance audit',
    success: true,
    error: null,
    issues,
    summary: { total_issues: issues.length, domain_counts: {}, detector_status: {}, truncated: false },
    ...overrides,
  };
}

/** A settled, successful TanStack Query refetch result carrying *data*. */
function refetchSuccess(data: unknown) {
  return { status: 'success', isError: false, error: null, data };
}

const maintenanceAuditWithIssue = {
  data: auditEnvelope([maintenanceIssue]),
  isLoading: false,
  isError: false,
  isFetching: false,
  refetch: mockMaintenanceAuditRefetch,
};

const maintenancePlan = {
  schema_version: 'm33.maintenance_plan.v0',
  issue_id: maintenanceIssue.issue_id,
  repairable: true,
  path: 'generated/index-cache.json',
};

const DRY_RUN_PROOF = 'proof-token-1';

/** The real CLI dry-run success envelope as the backend returns it with a proof. */
const maintenanceDryRun = {
  schema_version: 'm33.maintenance_repair.v0',
  issue_id: maintenanceIssue.issue_id,
  success: true,
  dry_run: true,
  planned_paths: ['generated/index-cache.json'],
  changed_paths: [],
  applied: false,
  error: null,
  dry_run_proof: DRY_RUN_PROOF,
};

const maintenanceApplyResult = {
  schema_version: 'm33.maintenance_repair.v0',
  issue_id: maintenanceIssue.issue_id,
  success: true,
  dry_run: false,
  planned_paths: ['generated/index-cache.json'],
  changed_paths: ['generated/index-cache.json'],
  applied: true,
  error: null,
};

const resolvedText = '后验检查未再发现该问题';
const stillPresentText = '后验检查仍发现该问题';
const checkFailedText = '后验检查失败，无法确认问题是否已解决';

/** An idle plan/dry-run query shape; tests override the fields they need. */
function queryState(overrides: Record<string, unknown> = {}, refetch = vi.fn()) {
  return {
    data: undefined,
    isLoading: false,
    isError: false,
    isFetching: false,
    error: null,
    refetch,
    ...overrides,
  };
}

/** Plan query shape bound to the shared plan refetch spy. */
function planState(overrides: Record<string, unknown> = {}) {
  return queryState(overrides, mockPlanRefetch);
}

/** Dry-run query shape bound to the shared dry-run refetch spy. */
function dryRunState(overrides: Record<string, unknown> = {}) {
  return queryState(overrides, mockDryRunRefetch);
}

/** Select the issue, generate the plan, run the dry-run. */
function reachDryRunResult() {
  renderIndexDiagnostics();
  fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
  fireEvent.click(screen.getByTestId('plan-button'));
  fireEvent.click(screen.getByTestId('dryrun-button'));
}

/** reachDryRunResult() + confirm + apply (default mock applies successfully). */
function reachApplied() {
  reachDryRunResult();
  fireEvent.click(screen.getByTestId('confirm-checkbox'));
  fireEvent.click(screen.getByTestId('apply-button'));
  expect(screen.getByTestId('apply-result-section')).toBeInTheDocument();
}

type ApplyCallbacks = {
  onSuccess?: (result: unknown) => void;
  onError?: (error: unknown) => void;
  onSettled?: () => void;
};

/** Invoke mutate-level callbacks the way React Query does: settle always follows. */
function applySucceeds(options: ApplyCallbacks | undefined, result: unknown) {
  options?.onSuccess?.(result);
  options?.onSettled?.();
}

function applyFails(options: ApplyCallbacks | undefined, error: unknown) {
  options?.onError?.(error);
  options?.onSettled?.();
}

/** Both issues listed by the audit, so issue B can be selected in a test. */
function listBothIssues() {
  mockUseMaintenanceAudit.mockReturnValue({
    ...maintenanceAuditWithIssue,
    data: auditEnvelope([maintenanceIssue, otherMaintenanceIssue]),
  });
}

function withoutKey<T extends object, K extends keyof T>(obj: T, key: K): Omit<T, K> {
  return Object.fromEntries(Object.entries(obj).filter(([entry]) => entry !== key)) as Omit<T, K>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseIndexCheck.mockReturnValue(healthyCheck);
  mockUseIndexVerify.mockReturnValue(cleanVerify);
  mockUseIndexCacheDryRun.mockReturnValue(upToDateCache);
  mockMaintenanceAuditRefetch.mockResolvedValue(refetchSuccess(auditEnvelope()));
  mockPlanRefetch.mockResolvedValue(undefined);
  mockDryRunRefetch.mockResolvedValue(undefined);
  mockUseMaintenanceAudit.mockReturnValue(maintenanceAuditWithIssue);
  mockUseMaintenancePlan.mockImplementation((issueId?: string) =>
    planState(issueId ? { data: maintenancePlan } : {}),
  );
  mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
    dryRunState(issueId ? { data: maintenanceDryRun } : {}),
  );
  mockRepairApplyMutate.mockImplementation((_req, options) => {
    applySucceeds(options, maintenanceApplyResult);
  });
  mockUseMaintenanceRepairApply.mockReturnValue({
    mutate: mockRepairApplyMutate,
    isPending: false,
    isError: false,
    error: null,
  });
});

describe('IndexDiagnostics', () => {
  // ── Index health card ──────────────────────────────────────────────────

  it('renders healthy index state with check_circle icon', () => {
    renderIndexDiagnostics();
    expect(screen.getByTestId('index-health-icon').textContent).toContain('check_circle');
    expect(screen.getByTestId('index-health-status').textContent).toContain('正常');
  });

  it('renders unhealthy index state with warning icon and issues', () => {
    mockUseIndexCheck.mockReturnValue(unhealthyCheck);
    renderIndexDiagnostics();
    expect(screen.getByTestId('index-health-icon').textContent).toContain('warning');
    expect(screen.getByTestId('index-health-status').textContent).toContain('需要关注');
    expect(screen.getByTestId('index-issues-list')).toBeInTheDocument();
    expect(screen.getByText('no_fts_index')).toBeInTheDocument();
  });

  it('keeps read-only diagnostic notes on L1 hairlines instead of nested boxes', () => {
    mockUseIndexCheck.mockReturnValue(unhealthyCheck);
    mockUseIndexVerify.mockReturnValue(issuesVerify);
    mockUseIndexCacheDryRun.mockReturnValue(rebuildNeededCache);
    renderIndexDiagnostics();

    const issueRow = screen.getByText('no_fts_index').closest('li');
    expect(issueRow).toHaveClass('border-l-2');
    expect(issueRow?.className).not.toMatch(/rounded|bg-/);

    const suggestion = screen.getByTestId('verify-suggestion');
    expect(suggestion).toHaveClass('border-l-2');
    expect(suggestion.className).not.toMatch(/rounded|bg-/);

    const reasons = screen.getByTestId('cache-reasons');
    expect(reasons.parentElement).toHaveClass('border-t', 'border-white/[0.06]');
  });

  it('renders index check error state', () => {
    mockUseIndexCheck.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      isFetching: false,
    });
    renderIndexDiagnostics();
    expect(screen.getByTestId('index-health-icon').textContent).toContain('error');
  });

  it('shows index counts when available', () => {
    renderIndexDiagnostics();
    expect(screen.getByTestId('index-counts')).toBeInTheDocument();
    expect(screen.getByText('可搜索条目（FTS）')).toBeInTheDocument();
    expect(screen.queryByText('Vector')).not.toBeInTheDocument();
  });

  // ── Verify card ────────────────────────────────────────────────────────

  it('renders clean verify state', () => {
    renderIndexDiagnostics();
    expect(screen.getByTestId('verify-status-icon').textContent).toContain('verified');
    expect(screen.getByTestId('verify-status').textContent).toContain('完整性校验通过');
  });

  it('renders verify issues with suggestion', () => {
    mockUseIndexVerify.mockReturnValue(issuesVerify);
    renderIndexDiagnostics();
    expect(screen.getByTestId('verify-status-icon').textContent).toContain('warning');
    expect(screen.getByTestId('verify-suggestion').textContent).toContain('Review orphan references');
  });

  it('renders verify error gracefully', () => {
    mockUseIndexVerify.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
    });
    renderIndexDiagnostics();
    expect(screen.getByTestId('verify-status-icon').textContent).toContain('error');
    expect(screen.getByTestId('verify-error')).toBeInTheDocument();
  });

  // ── Cache dry-run card ─────────────────────────────────────────────────

  it('renders up-to-date cache state', () => {
    renderIndexDiagnostics();
    expect(screen.getByTestId('cache-status-icon').textContent).toContain('cloud_done');
    expect(screen.getByTestId('cache-status').textContent).toContain('缓存最新');
  });

  it('renders cache rebuild needed with reasons', () => {
    mockUseIndexCacheDryRun.mockReturnValue(rebuildNeededCache);
    renderIndexDiagnostics();
    expect(screen.getByTestId('cache-status-icon').textContent).toContain('sync_problem');
    expect(screen.getByTestId('cache-status').textContent).toContain('缓存需要重建');
    expect(screen.getByTestId('cache-reasons')).toBeInTheDocument();
    expect(screen.getByText('no_existing_version')).toBeInTheDocument();
  });

  it('renders cache error gracefully', () => {
    mockUseIndexCacheDryRun.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
    });
    renderIndexDiagnostics();
    expect(screen.getByTestId('cache-status-icon').textContent).toContain('error');
    expect(screen.getByTestId('cache-error')).toBeInTheDocument();
  });

  // ── Data Doctor repair workbench ───────────────────────────────────────

  it('renders Data Doctor repair workbench from maintenance audit issues', () => {
    renderIndexDiagnostics();
    expect(screen.getByText('数据医生')).toBeInTheDocument();
    expect(screen.getByTestId('data-doctor-issues-list')).toBeInTheDocument();
    expect(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`)).toBeInTheDocument();
    expect(screen.queryByTestId('repair-blocked-card')).not.toBeInTheDocument();
  });

  it('requires explicit plan and dry-run actions after issue selection', () => {
    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));

    expect(screen.queryByTestId('data-doctor-plan-section')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('plan-button'));
    expect(screen.getByTestId('data-doctor-plan-section')).toBeInTheDocument();

    expect(screen.queryByTestId('data-doctor-dryrun-section')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dryrun-button'));
    expect(screen.getByTestId('data-doctor-dryrun-section')).toBeInTheDocument();
  });

  it('sends apply with the dry-run proof only after dry-run success and explicit confirmation', () => {
    reachDryRunResult();

    const applyButton = screen.getByTestId('apply-button');
    expect(applyButton).toBeDisabled();

    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    expect(screen.getByTestId('apply-button')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('apply-button'));

    expect(mockRepairApplyMutate).toHaveBeenCalledWith(
      { issueId: maintenanceIssue.issue_id, confirmed: true, dryRunProof: DRY_RUN_PROOF },
      expect.any(Object),
    );
  });

  it('does not expose confirmation or apply for an unrepairable plan', () => {
    mockUseMaintenancePlan.mockImplementation((issueId?: string) =>
      planState(issueId ? { data: { ...maintenancePlan, repairable: false } } : {}),
    );

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));

    expect(screen.getByTestId('plan-not-repairable-hint')).toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();
  });

  it('never binds a dry-run proof to a different issue than the selected one', () => {
    mockUseMaintenanceAudit.mockReturnValue({
      ...maintenanceAuditWithIssue,
      data: auditEnvelope([maintenanceIssue, otherMaintenanceIssue]),
    });

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));
    expect(screen.getByTestId('confirm-checkbox')).toBeInTheDocument();

    // Switching the issue must drop the previous issue's dry-run (and proof).
    fireEvent.click(screen.getByTestId(`issue-row-${otherMaintenanceIssue.issue_id}`));
    expect(screen.queryByTestId('data-doctor-dryrun-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('plan-button'));
    // The stale dry-run for the first issue is not reused for the second one.
    expect(screen.queryByTestId('data-doctor-dryrun-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
  });

  // ── Plan step: pending / error / recovery ──────────────────────────────

  it('shows the plan pending state instead of a plan trigger while fetching', () => {
    mockUseMaintenancePlan.mockImplementation((issueId?: string) =>
      planState(issueId ? { isFetching: true } : {}),
    );

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));

    expect(screen.getByTestId('plan-pending')).toBeInTheDocument();
    expect(screen.getByText('正在生成修复计划...')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
  });

  it('renders a plan query error and recovers by refetching the plan', () => {
    mockUseMaintenancePlan.mockImplementation((issueId?: string) =>
      planState(issueId ? { isError: true, error: { code: 'CLI_TIMEOUT', message: 'raw' } } : {}),
    );

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));

    expect(screen.getByTestId('plan-error')).toBeInTheDocument();
    expect(screen.getByTestId('plan-error-code')).toHaveTextContent('CLI_TIMEOUT');
    // A known code renders its localized text, never the raw message.
    expect(screen.getByTestId('plan-error-message')).toHaveTextContent('连接超时，请稍后重试');
    expect(screen.queryByText('raw')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('plan-retry-button'));
    expect(mockPlanRefetch).toHaveBeenCalledTimes(1);
  });

  it('treats a plan failure envelope (success: false) as a plan error', () => {
    mockUseMaintenancePlan.mockImplementation((issueId?: string) =>
      planState(
        issueId
          ? {
              data: {
                ...maintenancePlan,
                success: false,
                error: { code: 'E0601', message: 'unknown issue' },
              },
            }
          : {},
      ),
    );

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));

    expect(screen.getByTestId('plan-error-code')).toHaveTextContent('E0601');
    // Known m33 code → localized text, never the raw CLI message.
    expect(screen.getByTestId('plan-error-message')).toHaveTextContent(
      '这个问题已不存在或无法识别，请刷新审计结果后重试',
    );
    expect(screen.queryByText('unknown issue')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();
  });

  it('treats a plan payload with a non-null empty-object error as a plan error, not as a plan', () => {
    mockUseMaintenancePlan.mockImplementation((issueId?: string) =>
      planState(issueId ? { data: { ...maintenancePlan, error: {} } } : {}),
    );

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));

    expect(screen.getByTestId('plan-error-code')).toHaveTextContent('REPAIR_PLAN_FAILED');
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
  });

  // ── Dry-run step: strict success proof / error / recovery ──────────────

  it('keeps apply closed when the dry-run envelope lacks an explicit success flag', () => {
    const legacyDryRun: Record<string, unknown> = { ...maintenanceDryRun };
    delete legacyDryRun.success;
    delete legacyDryRun.dry_run_proof;
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(issueId ? { data: legacyDryRun } : {}),
    );

    reachDryRunResult();

    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(screen.getByTestId('dryrun-error-code')).toHaveTextContent('DRY_RUN_UNVERIFIED');
    expect(screen.getByTestId('dryrun-error-message')).toHaveTextContent('演练结果缺少成功证明，请重新演练');
  });

  it('keeps apply closed when a successful dry-run carries no backend proof', () => {
    const unprovenDryRun = { ...maintenanceDryRun, dry_run_proof: undefined };
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(issueId ? { data: unprovenDryRun } : {}),
    );

    reachDryRunResult();

    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(screen.getByTestId('dryrun-error-code')).toHaveTextContent('DRY_RUN_UNVERIFIED');
  });

  it('never reads a structured CLI dry-run failure as success', () => {
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(
        issueId
          ? {
              data: {
                ...maintenanceDryRun,
                success: false,
                dry_run_proof: undefined,
                error: { code: 'E0701', message: 'issue not found' },
              },
            }
          : {},
      ),
    );

    reachDryRunResult();

    // dry_run is true, but success is false: the gate must stay shut.
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(screen.getByTestId('dryrun-error-code')).toHaveTextContent('E0701');
    expect(screen.getByTestId('dryrun-error-message')).toHaveTextContent(
      '要修复的问题已不存在或无法识别，请刷新审计结果后重新演练',
    );
    expect(screen.queryByText('issue not found')).not.toBeInTheDocument();
    expect(mockRepairApplyMutate).not.toHaveBeenCalled();
  });

  it('surfaces an adapter string fallback from the dry-run by its code', () => {
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(
        issueId
          ? {
              isError: true,
              error: { code: 'maintenance-repair-dry-run-unavailable', message: '' },
            }
          : {},
      ),
    );

    reachDryRunResult();

    expect(screen.getByTestId('dryrun-error-code')).toHaveTextContent(
      'maintenance-repair-dry-run-unavailable',
    );
    expect(screen.getByTestId('dryrun-error-message')).not.toBeEmptyDOMElement();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
  });

  it('recovers from a failed dry-run by refetching it (fresh proof) and resetting confirmation', () => {
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(
        issueId
          ? {
              data: {
                ...maintenanceDryRun,
                success: false,
                dry_run_proof: undefined,
                error: { code: 'E0701', message: 'issue not found' },
              },
            }
          : {},
      ),
    );

    reachDryRunResult();

    fireEvent.click(screen.getByTestId('dryrun-retry-button'));
    expect(mockDryRunRefetch).toHaveBeenCalledTimes(1);
    expect(mockDryRunRefetch).toHaveBeenCalledWith();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
  });

  it('shows the dry-run pending state and hides its trigger and retry while fetching', () => {
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(issueId ? { isFetching: true } : {}),
    );

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));

    expect(screen.getByTestId('dryrun-pending')).toBeInTheDocument();
    expect(screen.getByText('正在演练...')).toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dryrun-retry-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
  });

  // ── Apply step: duplicate-submit protection / honest failure / recovery ─

  it('sends at most one apply while a previous apply is still in flight', () => {
    // The mutation never settles and `isPending` stays false in the mock, so
    // only the synchronous in-flight guard can stop the second click.
    mockRepairApplyMutate.mockImplementation(() => undefined);

    reachDryRunResult();
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));
    fireEvent.click(screen.getByTestId('apply-button'));
    fireEvent.click(screen.getByTestId('apply-button'));

    expect(mockRepairApplyMutate).toHaveBeenCalledTimes(1);
  });

  it('disables apply and shows a pending label while the mutation reports pending', () => {
    mockUseMaintenanceRepairApply.mockReturnValue({
      mutate: mockRepairApplyMutate,
      isPending: true,
      isError: false,
      error: null,
    });

    reachDryRunResult();
    fireEvent.click(screen.getByTestId('confirm-checkbox'));

    const applyButton = screen.getByTestId('apply-button');
    expect(applyButton).toBeDisabled();
    expect(applyButton).toHaveTextContent('正在执行修复...');
    fireEvent.click(applyButton);
    expect(mockRepairApplyMutate).not.toHaveBeenCalled();
  });

  it('renders a backend rejection (DRY_RUN_PROOF_REQUIRED) as a structured apply error with recovery', () => {
    mockRepairApplyMutate.mockImplementation((_req, options) => {
      applyFails(options, {
        code: 'DRY_RUN_PROOF_REQUIRED',
        message: 'A verified successful dry-run proof for this issue is required before applying repair.',
      });
    });

    reachDryRunResult();
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));

    expect(screen.queryByTestId('apply-result-section')).not.toBeInTheDocument();
    expect(screen.queryByText('修复已成功执行')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-error')).toBeInTheDocument();
    expect(screen.getByTestId('apply-error-code')).toHaveTextContent('DRY_RUN_PROOF_REQUIRED');
    expect(screen.getByTestId('apply-error-message')).toHaveTextContent('需要先完成一次成功的演练，才能执行修复');
    // The spent proof's preview and the stale confirmation/apply controls are gone.
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('data-doctor-dryrun-section')).not.toBeInTheDocument();

    // Recovery re-runs the dry-run: the observer is re-mounted for this issue
    // (the spent entry was removed), producing a fresh proof.
    fireEvent.click(screen.getByTestId('apply-retry-button'));
    expect(mockDryRunRefetch).not.toHaveBeenCalled();
    expect(mockUseMaintenanceDryRun).toHaveBeenLastCalledWith(maintenanceIssue.issue_id);
    expect(screen.queryByTestId('apply-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('data-doctor-dryrun-section')).toBeInTheDocument();
    expect(screen.getByTestId('confirm-checkbox')).not.toBeChecked();
  });

  it('releases the spent dry-run after a successful apply so no proof lingers on screen', () => {
    reachApplied();

    expect(screen.getByTestId('apply-result-section')).toBeInTheDocument();
    // The dry-run observer is released: the spent proof is no longer rendered.
    expect(mockUseMaintenanceDryRun).toHaveBeenLastCalledWith(undefined);
    expect(screen.queryByTestId('data-doctor-dryrun-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
  });

  it('treats an apply payload for another issue as a failure, never as a result', () => {
    mockRepairApplyMutate.mockImplementation((_req, options) => {
      applySucceeds(options, { ...maintenanceApplyResult, issue_id: otherMaintenanceIssue.issue_id });
    });

    reachDryRunResult();
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));

    expect(screen.queryByTestId('apply-result-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-error-code')).toHaveTextContent('REPAIR_NOT_APPLIED');
  });

  it('treats an apply payload that claims dry_run: true as a failure, never as a result', () => {
    mockRepairApplyMutate.mockImplementation((_req, options) => {
      applySucceeds(options, { ...maintenanceApplyResult, dry_run: true });
    });

    reachDryRunResult();
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));

    expect(screen.queryByTestId('apply-result-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('apply-error-code')).toHaveTextContent('REPAIR_NOT_APPLIED');
  });

  it('treats an apply payload without an explicit success flag as not applied', () => {
    mockRepairApplyMutate.mockImplementation((_req, options) => {
      applySucceeds(options, withoutKey(maintenanceApplyResult, 'success'));
    });

    reachDryRunResult();
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));

    expect(screen.queryByTestId('apply-result-section')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-error-code')).toHaveTextContent('REPAIR_NOT_APPLIED');
  });

  it('treats an apply payload with applied !== true as a failure, never as a result', () => {
    mockRepairApplyMutate.mockImplementation((_req, options) => {
      applySucceeds(options, {
        ...maintenanceApplyResult,
        success: false,
        applied: false,
        changed_paths: [],
        error: { code: 'E0702', message: 'target busy' },
      });
    });

    reachDryRunResult();
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));

    expect(screen.queryByTestId('apply-result-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('postcheck-button')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-error-code')).toHaveTextContent('E0702');
    // Known m33 code → localized text, never the raw CLI message.
    expect(screen.getByTestId('apply-error-message')).toHaveTextContent(
      '修复未能完成，目标可能正被占用，请稍后重新演练',
    );
    expect(screen.queryByText('target busy')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-retry-button')).toBeInTheDocument();
  });

  it('reports an apply payload without applied or an error as not applied', () => {
    mockRepairApplyMutate.mockImplementation((_req, options) => {
      applySucceeds(options, {
        schema_version: 'm33.maintenance_repair.v0',
        issue_id: maintenanceIssue.issue_id,
        dry_run: false,
        planned_paths: [],
        changed_paths: [],
        applied: false,
      });
    });

    reachDryRunResult();
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));

    expect(screen.queryByTestId('apply-result-section')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-error-code')).toHaveTextContent('REPAIR_NOT_APPLIED');
    expect(screen.getByTestId('apply-error-message')).toHaveTextContent('修复没有执行成功，请重新演练后再试');
  });

  // ── Post-check: zero false positives ───────────────────────────────────

  it('runs post-check from a refreshed maintenance audit after apply', async () => {
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() => expect(mockMaintenanceAuditRefetch).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(screen.getByText(resolvedText)).toBeInTheDocument();
    });
    expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'resolved');
  });

  it('reports still_present when the refreshed audit still lists the issue', async () => {
    mockMaintenanceAuditRefetch.mockResolvedValue(refetchSuccess(auditEnvelope([maintenanceIssue])));
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() => expect(screen.getByText(stillPresentText)).toBeInTheDocument());
    expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'still_present');
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();
  });

  it('never reports a verdict when the post-check refetch errors', async () => {
    mockMaintenanceAuditRefetch.mockResolvedValue({
      status: 'error',
      isError: true,
      error: { code: 'CLI_TIMEOUT', message: 'raw timeout detail' },
      data: undefined,
    });
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() =>
      expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'check_failed'),
    );
    expect(screen.getByTestId('postcheck-status')).toHaveTextContent(checkFailedText);
    // Machine code only: the raw timeout message is never rendered anywhere.
    expect(screen.getByTestId('postcheck-error-detail').textContent).not.toContain('raw timeout detail');
    expect(screen.getByTestId('postcheck-error-detail')).toHaveTextContent(/^CLI_TIMEOUT$/);
    expect(document.body.textContent).not.toContain('raw timeout detail');
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();
    expect(screen.queryByText(stillPresentText)).not.toBeInTheDocument();
    expect(screen.getByTestId('postcheck-retry-button')).toBeInTheDocument();
  });

  it('never reports a verdict when the refetch returns stale data alongside an error', async () => {
    // A failed refetch can still hand back the previously cached payload.
    mockMaintenanceAuditRefetch.mockResolvedValue({
      status: 'error',
      isError: true,
      error: { code: 'CLI_TIMEOUT', message: '' },
      data: auditEnvelope(),
    });
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() =>
      expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'check_failed'),
    );
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();
  });

  it('never reports a verdict when the refetch returns no data', async () => {
    mockMaintenanceAuditRefetch.mockResolvedValue(refetchSuccess(undefined));
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() =>
      expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'check_failed'),
    );
    expect(screen.getByTestId('postcheck-status')).toHaveTextContent(checkFailedText);
    expect(screen.getByTestId('postcheck-error-detail')).toHaveTextContent('POST_CHECK_FAILED');
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();
  });

  it('never reports a verdict when the refreshed audit is a failure envelope', async () => {
    // A full-schema failure envelope (issues: [] parses cleanly): absence of
    // the issue in a failed audit proves nothing.
    mockMaintenanceAuditRefetch.mockResolvedValue(
      refetchSuccess(auditEnvelope([], { success: false, error: { code: 'maintenance-audit-unavailable', message: '' } })),
    );
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() =>
      expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'check_failed'),
    );
    expect(screen.getByTestId('postcheck-error-detail')).toHaveTextContent('maintenance-audit-unavailable');
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();
  });

  it('never reports a verdict when the refetch rejects', async () => {
    mockMaintenanceAuditRefetch.mockRejectedValue(new Error('boom'));
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() =>
      expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'check_failed'),
    );
    expect(screen.getByTestId('postcheck-status')).toHaveTextContent(checkFailedText);
    expect(screen.getByTestId('postcheck-error-detail')).toHaveTextContent('POST_CHECK_FAILED');
    // The raw Error message is not surfaced.
    expect(document.body.textContent).not.toContain('boom');
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();
  });

  // ── Post-check: malformed / incomplete audits carry no verdict ─────────

  /**
   * Every case here would, under a lax check, read as "the issue is gone".
   * Each must land on check_failed — never on resolved or still_present.
   */
  it.each([
    ['missing success', withoutKey(auditEnvelope(), 'success')],
    ['success: false', auditEnvelope([], { success: false, error: null })],
    ['non-null error {}', auditEnvelope([], { error: {} })],
    ['non-null string error', auditEnvelope([], { error: 'maintenance-audit-unavailable' })],
    ['missing issues', { schema_version: 'm33.maintenance_audit.v0', success: true, error: null }],
    ['issues not an array', auditEnvelope([], { issues: null })],
    ['issues contains a non-object', auditEnvelope([null, 'x'])],
    ['truncated: true', auditEnvelope([], { summary: { total_issues: 0, truncated: true } })],
  ])('reports check_failed for a refreshed audit with %s', async (_label, data) => {
    mockMaintenanceAuditRefetch.mockResolvedValue(refetchSuccess(data));
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() =>
      expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'check_failed'),
    );
    expect(screen.getByTestId('postcheck-status')).toHaveTextContent(checkFailedText);
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();
    expect(screen.queryByText(stillPresentText)).not.toBeInTheDocument();
  });

  it.each([
    ['status: error with valid-looking data', { status: 'error', isError: true, error: null, data: auditEnvelope() }],
    ['status: pending with valid-looking data', { status: 'pending', isError: false, error: null, data: auditEnvelope() }],
    ['missing status with valid-looking data', { isError: false, error: null, data: auditEnvelope() }],
    ['isError with valid-looking data', { status: 'success', isError: true, error: null, data: auditEnvelope() }],
    ['error set with valid-looking data', { status: 'success', isError: false, error: { code: 'X' }, data: auditEnvelope() }],
  ])('reports check_failed when the refetch result has %s', async (_label, result) => {
    mockMaintenanceAuditRefetch.mockResolvedValue(result);
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() =>
      expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'check_failed'),
    );
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();
  });

  it('reports still_present from a truncated-free, explicitly successful audit that lists the issue', async () => {
    mockMaintenanceAuditRefetch.mockResolvedValue(refetchSuccess(auditEnvelope([maintenanceIssue])));
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() => expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'still_present'));
  });

  it('retries a failed post-check and reports the fresh verdict', async () => {
    mockMaintenanceAuditRefetch
      .mockResolvedValueOnce({ status: 'error', isError: true, error: { code: 'CLI_TIMEOUT', message: '' }, data: undefined })
      .mockResolvedValueOnce(refetchSuccess(auditEnvelope()));
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    await waitFor(() => expect(screen.getByTestId('postcheck-retry-button')).toBeInTheDocument());
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('postcheck-retry-button'));

    await waitFor(() => expect(mockMaintenanceAuditRefetch).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText(resolvedText)).toBeInTheDocument());
    expect(screen.queryByTestId('postcheck-retry-button')).not.toBeInTheDocument();
  });

  it('sends at most one refetch while a post-check is pending and shows the pending state', async () => {
    let resolveRefetch: (value: unknown) => void = () => undefined;
    mockMaintenanceAuditRefetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefetch = resolve;
        }),
    );
    reachApplied();

    const button = screen.getByTestId('postcheck-button');
    fireEvent.click(button);
    fireEvent.click(screen.getByTestId('postcheck-button'));

    expect(mockMaintenanceAuditRefetch).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('postcheck-button')).toBeDisabled();
    expect(screen.getByTestId('postcheck-button')).toHaveTextContent('正在检查...');
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();

    await act(async () => {
      resolveRefetch(refetchSuccess(auditEnvelope()));
    });

    await waitFor(() => expect(screen.getByText(resolvedText)).toBeInTheDocument());
  });

  // ── Cross-issue races: a late callback never pollutes the newly selected issue ──

  /** Plan / dry-run mocks whose data is bound to whichever issue is requested. */
  function issueBoundPlanAndDryRun() {
    mockUseMaintenancePlan.mockImplementation((issueId?: string) =>
      planState(issueId ? { data: { ...maintenancePlan, issue_id: issueId } } : {}),
    );
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(
        issueId
          ? { data: { ...maintenanceDryRun, issue_id: issueId, dry_run_proof: `proof-${issueId}` } }
          : {},
      ),
    );
  }

  it('ignores issue A\'s late apply success after the user switched to issue B', () => {
    listBothIssues();
    issueBoundPlanAndDryRun();
    let applyOptions: ApplyCallbacks | undefined;
    mockRepairApplyMutate.mockImplementation((_req, options) => {
      applyOptions = options;
    });

    // Issue A: dry-run, confirm, apply (never settles).
    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));
    expect(mockRepairApplyMutate).toHaveBeenCalledTimes(1);

    // Switch to issue B and start B's own flow while A's apply is still in flight.
    fireEvent.click(screen.getByTestId(`issue-row-${otherMaintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));

    // A's apply settles late with a *successful* result for A.
    act(() => {
      applySucceeds(applyOptions, maintenanceApplyResult);
    });

    expect(screen.queryByTestId('apply-result-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('postcheck-button')).not.toBeInTheDocument();
    expect(screen.queryByText('修复已成功执行')).not.toBeInTheDocument();
    // B's dry-run flow is untouched by A's late callback: its fresh proof and
    // confirmation controls are still there, and A's result card is not.
    expect(screen.getByTestId('data-doctor-dryrun-section')).toBeInTheDocument();
    expect(screen.getByTestId('confirm-checkbox')).toBeInTheDocument();
  });

  it('ignores issue A\'s late apply error after the user switched to issue B', () => {
    listBothIssues();
    issueBoundPlanAndDryRun();
    let applyOptions: ApplyCallbacks | undefined;
    mockRepairApplyMutate.mockImplementation((_req, options) => {
      applyOptions = options;
    });

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));

    fireEvent.click(screen.getByTestId(`issue-row-${otherMaintenanceIssue.issue_id}`));

    act(() => {
      applyFails(applyOptions, { code: 'REPAIR_APPLY_FAILED', message: 'late failure for A' });
    });

    expect(screen.queryByTestId('apply-error')).not.toBeInTheDocument();
    expect(screen.queryByText('late failure for A')).not.toBeInTheDocument();
    expect(screen.queryByText('修复没有执行成功，请重新演练后再试')).not.toBeInTheDocument();
  });

  it('lets issue B apply after switching away from issue A whose apply never settled', () => {
    listBothIssues();
    issueBoundPlanAndDryRun();
    const callbacksForIssue = new Map<string, ApplyCallbacks | undefined>();
    mockRepairApplyMutate.mockImplementation((req, options) => {
      callbacksForIssue.set(req.issueId, options);
    });
    const otherApplyResult = {
      ...maintenanceApplyResult,
      issue_id: otherMaintenanceIssue.issue_id,
      changed_paths: ['.life-index/index-b'],
    };

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));

    // Switch to B: A's in-flight slot must not block B.
    fireEvent.click(screen.getByTestId(`issue-row-${otherMaintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));

    expect(mockRepairApplyMutate).toHaveBeenCalledTimes(2);
    expect(mockRepairApplyMutate).toHaveBeenLastCalledWith(
      {
        issueId: otherMaintenanceIssue.issue_id,
        confirmed: true,
        dryRunProof: `proof-${otherMaintenanceIssue.issue_id}`,
      },
      expect.any(Object),
    );
    act(() => {
      applySucceeds(callbacksForIssue.get(otherMaintenanceIssue.issue_id), otherApplyResult);
    });
    expect(screen.getByTestId('apply-result-section')).toBeInTheDocument();

    // A settles last: B's result must remain, untouched.
    act(() => {
      applySucceeds(callbacksForIssue.get(maintenanceIssue.issue_id), maintenanceApplyResult);
    });
    expect(screen.getByTestId('apply-changed-paths')).toHaveTextContent('.life-index/index-b');
    expect(screen.getByTestId('apply-changed-paths')).not.toHaveTextContent('generated/index-cache.json');
  });

  it('ignores issue A\'s late post-check verdict after the user switched to issue B', async () => {
    listBothIssues();
    let resolveRefetch: (value: unknown) => void = () => undefined;
    mockMaintenanceAuditRefetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefetch = resolve;
        }),
    );
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    // Switch to B while A's post-check refetch is still pending.
    fireEvent.click(screen.getByTestId(`issue-row-${otherMaintenanceIssue.issue_id}`));

    await act(async () => {
      resolveRefetch(refetchSuccess(auditEnvelope()));
    });

    expect(screen.queryByTestId('postcheck-section')).not.toBeInTheDocument();
    expect(screen.queryByText(resolvedText)).not.toBeInTheDocument();
    // B is not stuck with A's pending post-check state or A's result either.
    expect(screen.queryByTestId('apply-result-section')).not.toBeInTheDocument();
    expect(screen.queryByTestId('postcheck-pending')).not.toBeInTheDocument();
  });

  it('ignores issue A\'s late post-check failure after switching to issue B and lets B run its own post-check', async () => {
    listBothIssues();
    issueBoundPlanAndDryRun();
    mockRepairApplyMutate.mockImplementation((req, options) => {
      applySucceeds(options, {
        ...maintenanceApplyResult,
        issue_id: req.issueId,
        changed_paths: [req.issueId],
      });
    });
    let resolveRefetchA: (value: unknown) => void = () => undefined;
    mockMaintenanceAuditRefetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefetchA = resolve;
        }),
    );
    reachApplied();
    fireEvent.click(screen.getByTestId('postcheck-button'));

    fireEvent.click(screen.getByTestId(`issue-row-${otherMaintenanceIssue.issue_id}`));
    // B: plan, dry-run, apply.
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));
    fireEvent.click(screen.getByTestId('confirm-checkbox'));
    fireEvent.click(screen.getByTestId('apply-button'));
    expect(screen.getByTestId('apply-result-section')).toBeInTheDocument();

    // A's refetch settles late as a failure.
    await act(async () => {
      resolveRefetchA({ status: 'error', isError: true, error: { code: 'CLI_TIMEOUT', message: '' }, data: undefined });
    });
    expect(screen.queryByTestId('postcheck-section')).not.toBeInTheDocument();

    // B's own post-check still runs (A's in-flight slot did not survive the
    // switch) and reports B's verdict.
    mockMaintenanceAuditRefetch.mockResolvedValue(refetchSuccess(auditEnvelope([otherMaintenanceIssue])));
    fireEvent.click(screen.getByTestId('postcheck-button'));
    await waitFor(() =>
      expect(screen.getByTestId('postcheck-section')).toHaveAttribute('data-status', 'still_present'),
    );
    expect(screen.queryByTestId('postcheck-error-detail')).not.toBeInTheDocument();
  });

  // ── Audit failure envelope on the diagnostics page ──────────────────────

  it('treats an audit failure envelope as an audit error, never as "no issues"', () => {
    mockUseMaintenanceAudit.mockReturnValue({
      ...maintenanceAuditWithIssue,
      data: auditEnvelope([], { success: false, error: { code: 'maintenance-audit-unavailable', message: '' } }),
    });

    renderIndexDiagnostics();

    expect(screen.getByTestId('data-doctor-error')).toBeInTheDocument();
    expect(screen.queryByTestId('data-doctor-empty')).not.toBeInTheDocument();
    expect(screen.queryByTestId('data-doctor-issues-list')).not.toBeInTheDocument();
    expect(screen.queryByText('未发现可修复问题')).not.toBeInTheDocument();
  });

  it('treats an audit payload with a non-null empty-object error as an audit error', () => {
    mockUseMaintenanceAudit.mockReturnValue({
      ...maintenanceAuditWithIssue,
      data: auditEnvelope([], { error: {} }),
    });

    renderIndexDiagnostics();

    expect(screen.getByTestId('data-doctor-error')).toBeInTheDocument();
    expect(screen.queryByTestId('data-doctor-empty')).not.toBeInTheDocument();
  });

  // ── Dry-run re-run after an earlier success ────────────────────────────

  it('keeps confirm and apply closed and shows pending while a verified dry-run is being re-fetched', () => {
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(issueId ? { data: maintenanceDryRun, isFetching: true } : {}),
    );

    reachDryRunResult();

    expect(screen.getByTestId('dryrun-pending')).toBeInTheDocument();
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(screen.queryByTestId('dryrun-error')).not.toBeInTheDocument();
    expect(screen.queryByText('正在演练...')).toBeInTheDocument();
  });

  it('keeps confirm and apply closed when a verified dry-run arrives together with a dry-run query error', () => {
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(
        issueId
          ? { data: maintenanceDryRun, isError: true, error: { code: 'maintenance-repair-dry-run-unavailable', message: '' } }
          : {},
      ),
    );

    reachDryRunResult();

    expect(screen.getByTestId('dryrun-error')).toBeInTheDocument();
    expect(screen.getByTestId('dryrun-error-code')).toHaveTextContent('maintenance-repair-dry-run-unavailable');
    expect(screen.queryByTestId('confirm-checkbox')).not.toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
    expect(mockRepairApplyMutate).not.toHaveBeenCalled();
  });

  // ── Double-click / foreign-fetch guards ────────────────────────────────

  it('re-runs a failed dry-run at most once for two clicks in the same frame', () => {
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(
        issueId
          ? { data: { ...maintenanceDryRun, success: false, dry_run_proof: undefined, error: { code: 'E0701', message: '' } } }
          : {},
      ),
    );

    reachDryRunResult();
    const retry = screen.getByTestId('dryrun-retry-button');
    // Two clicks before React re-renders: the hook mock never reports
    // isFetching, so only the synchronous in-flight slot can stop the second.
    act(() => {
      retry.click();
      retry.click();
    });

    expect(mockDryRunRefetch).toHaveBeenCalledTimes(1);
  });

  it('releases the dry-run slot once the re-run settles so a later retry works', async () => {
    let failNext = true;
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(
        issueId
          ? failNext
            ? { data: { ...maintenanceDryRun, success: false, dry_run_proof: undefined, error: { code: 'E0701', message: '' } } }
            : { data: maintenanceDryRun }
          : {},
      ),
    );

    /** Let the pending refetch promise settle and the observer re-render, like a real fetch. */
    const settleRefetch = async (rerenderSame: () => void) => {
      await act(async () => {
        await Promise.resolve();
      });
      rerenderSame();
    };

    const { rerenderSame } = renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));
    fireEvent.click(screen.getByTestId('dryrun-retry-button'));
    expect(mockDryRunRefetch).toHaveBeenCalledTimes(1);

    // The re-run settles (still failing) and the user retries again: allowed.
    await settleRefetch(rerenderSame);
    fireEvent.click(screen.getByTestId('dryrun-retry-button'));
    expect(mockDryRunRefetch).toHaveBeenCalledTimes(2);

    // This time it succeeds: the gate reopens with the fresh proof.
    await settleRefetch(rerenderSame);
    failNext = false;
    fireEvent.click(screen.getByTestId('dryrun-retry-button'));
    expect(mockDryRunRefetch).toHaveBeenCalledTimes(3);
    await settleRefetch(rerenderSame);
    expect(screen.queryByTestId('dryrun-error')).not.toBeInTheDocument();
    expect(screen.getByTestId('confirm-checkbox')).toBeInTheDocument();
    expect(screen.getByTestId('apply-button')).toBeDisabled();
  });

  it('starts a dry-run for the selected issue even while another issue\'s dry-run query is fetching', () => {
    listBothIssues();
    mockUseMaintenancePlan.mockImplementation((issueId?: string) =>
      planState(issueId ? { data: { ...maintenancePlan, issue_id: issueId } } : {}),
    );
    // Issue B's dry-run query reports "fetching" whenever it is bound.
    mockUseMaintenanceDryRun.mockImplementation((issueId?: string) =>
      dryRunState(
        issueId === otherMaintenanceIssue.issue_id
          ? { isFetching: true }
          : issueId
            ? { data: { ...maintenanceDryRun, issue_id: issueId } }
            : {},
      ),
    );

    renderIndexDiagnostics();
    // B: plan + dry-run (left pending in the background).
    fireEvent.click(screen.getByTestId(`issue-row-${otherMaintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));
    expect(screen.getByTestId('dryrun-pending')).toBeInTheDocument();

    // A: a foreign fetching query must not swallow A's dry-run click.
    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    fireEvent.click(screen.getByTestId('dryrun-button'));

    expect(screen.queryByTestId('dryrun-pending')).not.toBeInTheDocument();
    expect(screen.getByTestId('data-doctor-dryrun-section')).toBeInTheDocument();
    expect(screen.getByTestId('confirm-checkbox')).toBeInTheDocument();
  });

  it('starts a plan for the selected issue even while another issue\'s plan query is fetching', () => {
    listBothIssues();
    mockUseMaintenancePlan.mockImplementation((issueId?: string) =>
      planState(
        issueId === otherMaintenanceIssue.issue_id
          ? { isFetching: true }
          : issueId
            ? { data: { ...maintenancePlan, issue_id: issueId } }
            : {},
      ),
    );

    renderIndexDiagnostics();
    fireEvent.click(screen.getByTestId(`issue-row-${otherMaintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));
    expect(screen.getByTestId('plan-pending')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId(`issue-row-${maintenanceIssue.issue_id}`));
    fireEvent.click(screen.getByTestId('plan-button'));

    expect(screen.queryByTestId('plan-pending')).not.toBeInTheDocument();
    expect(screen.getByTestId('data-doctor-plan-section')).toBeInTheDocument();
    expect(screen.getByTestId('dryrun-button')).toBeInTheDocument();
  });

  it('does not expose direct rebuild controls on the repair surface', () => {
    renderIndexDiagnostics();
    expect(screen.queryByTestId('rebuild-blocked-item')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tree-rebuild-blocked-item')).not.toBeInTheDocument();
    expect(screen.queryByText('索引重建暂不可用')).not.toBeInTheDocument();
    expect(screen.queryByText('目录重建暂不可用')).not.toBeInTheDocument();
  });

  // ── Retry ──────────────────────────────────────────────────────────────

  it('retry button invalidates index diagnostics queries', () => {
    renderIndexDiagnostics();
    const retryBtn = screen.getByTestId('index-retry-button');
    fireEvent.click(retryBtn);
    expect(mockInvalidateQueries).toHaveBeenCalledWith({ queryKey: ['index-diagnostics'] });
  });

  it('links to the read-only index tree diagnostics route', () => {
    renderIndexDiagnostics();
    expect(screen.getByTestId('index-tree-nav-link')).toHaveAttribute(
      'href',
      '/maintenance/index-tree',
    );
  });

  // ── Loading state ──────────────────────────────────────────────────────

  it('renders loading state for index check', () => {
    mockUseIndexCheck.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
      isFetching: true,
    });
    renderIndexDiagnostics();
    // The loading card shows a loader, health icon is not present yet
    expect(screen.queryByTestId('index-health-icon')).not.toBeInTheDocument();
  });
});
