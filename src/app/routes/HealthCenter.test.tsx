import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import i18n from '@/i18n';
import { HealthCheckSchema } from '@/lib/schemas';
import HealthCenter, { localizeHealthMessage } from './HealthCenter';

// Mock hooks — configured per test
const mockUseHealthCheck = vi.fn();
const mockUseDataAudit = vi.fn();
const mockUseIndexCheck = vi.fn();
const mockUseIndexVerify = vi.fn();
const mockUseIndexCacheDryRun = vi.fn();
const mockIndexRebuildMutate = vi.fn();
const mockUseIndexRebuild = vi.fn(() => ({
  mutate: mockIndexRebuildMutate,
  isPending: false,
  isError: false,
  error: null as unknown,
  data: undefined as Record<string, unknown> | undefined,
}));
const mockUseMaintenanceAudit = vi.fn();
const mockUseHostAgentCapability = vi.fn();

vi.mock('@/hooks/useJournals', () => ({
  useHealthCheck: () => mockUseHealthCheck(),
  useDataAudit: () => mockUseDataAudit(),
  useIndexCheck: () => mockUseIndexCheck(),
  useIndexVerify: () => mockUseIndexVerify(),
  useIndexCacheDryRun: () => mockUseIndexCacheDryRun(),
  useIndexRebuild: () => mockUseIndexRebuild(),
}));

vi.mock('@/hooks/useMaintenanceRepair', () => ({
  useMaintenanceAudit: () => mockUseMaintenanceAudit(),
}));

vi.mock('@/hooks/useHostAgent', () => ({
  useHostAgentCapability: () => mockUseHostAgentCapability(),
}));

function renderHealthCenter() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <HealthCenter />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const healthyHealth = {
  data: {
    status: 'ok',
    cli_available: true,
    compatible: true,
    package_version: '1.2.1',
    repo_version: '1.2.1',
    health: { status: 'healthy', journal_count: 42 },
  },
  isLoading: false,
  isError: false,
  isFetching: false,
};

const degradedHealth = {
  data: {
    status: 'degraded',
    cli_available: true,
    compatible: true,
    package_version: '1.2.1',
    repo_version: '1.2.1',
    health: {
      status: 'degraded',
      warnings: ['stale_index_tree'],
      journal_count: 42,
    },
  },
  isLoading: false,
  isError: false,
  isFetching: false,
};

const entityProfilesStaleHealth = {
  data: {
    status: 'ok',
    cli_available: true,
    compatible: true,
    package_version: '1.4.1',
    repo_version: '1.4.1',
    health: {
      status: 'healthy',
      journal_count: 42,
      events: [
        {
          type: 'entity_profiles_stale',
          severity: 'info',
          message: 'Entity profile docs are stale.',
          suggested_command: 'life-index abstract --entities',
        },
      ],
      checks: [
        {
          name: 'entity_profiles_stale',
          status: 'warn',
          hint: 'life-index abstract --entities',
        },
      ],
    },
  },
  isLoading: false,
  isError: false,
  isFetching: false,
};

const entityProfilesStaleNestedDataHealth = {
  data: {
    status: 'ok',
    cli_available: true,
    compatible: true,
    package_version: '1.4.1',
    repo_version: '1.4.1',
    health: {
      status: 'healthy',
      journal_count: 42,
      data: {
        events: [
          {
            type: 'entity_profiles_stale',
            severity: 'info',
            message: 'Nested entity profile docs are stale.',
            suggested_command: 'life-index abstract --entities',
          },
        ],
      },
    },
  },
  isLoading: false,
  isError: false,
  isFetching: false,
};

const unavailableHealth = {
  data: {
    status: 'degraded',
    cli_available: false,
    compatible: false,
    package_version: null,
    repo_version: null,
    health: null,
    error: { returncode: -1, message: 'Command timed out' },
  },
  isLoading: false,
  isError: false,
  isFetching: false,
};

const cleanAudit = {
  data: {
    success: true,
    schema_version: 'm16.health.v0',
    data: { file_count: 100, anomalies: [], distribution: { normal: 100 } },
  },
  isLoading: false,
  isError: false,
};

const anomalyAudit = {
  data: {
    success: true,
    schema_version: 'm16.health.v0',
    data: {
      file_count: 100,
      anomalies: [
        { type: 'empty_file', path: '2026/01/example.md' },
        { type: 'missing_frontmatter', path: '2026/02/test.md' },
      ],
      distribution: { normal: 98, warning: 2 },
    },
  },
  isLoading: false,
  isError: false,
};

const failedAudit = {
  data: {
    success: false,
    error: 'data-audit-unavailable',
  },
  isLoading: false,
  isError: false,
};

const indexCheckWarning = {
  data: {
    healthy: false,
    fts_count: 12,
    vector_count: 10,
    file_count: 14,
    issues: ['manifest missing', 'vector index stale'],
  },
  isLoading: false,
  isError: false,
};

const indexVerifyWarning = {
  data: {
    success: false,
    total_journals: 14,
    checks: [{ name: 'journal_integrity', status: 'warn' }],
    issues_count: 1,
    suggestion: 'Run read-only diagnostics before repair.',
  },
  isLoading: false,
  isError: false,
};

const cacheDryRunWarning = {
  data: {
    success: true,
    dry_run: true,
    cache_version: {
      would_rebuild: true,
      reasons: ['no_existing_version'],
    },
  },
  isLoading: false,
  isError: false,
};

const cleanIndexCheck = {
  data: {
    healthy: true,
    fts_count: 14,
    vector_count: 14,
    file_count: 14,
    issues: [],
  },
  isLoading: false,
  isError: false,
};

const cleanIndexVerify = {
  data: {
    success: true,
    total_journals: 14,
    checks: [],
    issues_count: 0,
  },
  isLoading: false,
  isError: false,
};

const cleanCacheDryRun = {
  data: {
    success: true,
    dry_run: true,
    cache_version: {
      would_rebuild: false,
      reasons: [],
    },
  },
  isLoading: false,
  isError: false,
};

const hostAgentOffline = {
  status: 'unavailable',
  canSendEvidence: false,
  reason: 'health-check-failed',
  features: {
    groundedQuery: {
      status: 'unavailable',
      ready: false,
      enabled: true,
      available: false,
      reason: 'health-check-failed',
    },
    smartMetadata: {
      status: 'unavailable',
      ready: false,
      enabled: true,
      available: false,
      reason: 'health-check-failed',
    },
  },
};

const hostAgentOnline = {
  status: 'ready',
  canSendEvidence: true,
  reason: 'ready',
  features: {
    groundedQuery: {
      status: 'ready',
      ready: true,
      enabled: true,
      available: true,
      reason: 'ready',
    },
    smartMetadata: {
      status: 'ready',
      ready: true,
      enabled: true,
      available: true,
      reason: 'ready',
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockUseHealthCheck.mockReturnValue(healthyHealth);
  mockUseDataAudit.mockReturnValue(cleanAudit);
  mockUseIndexCheck.mockReturnValue(cleanIndexCheck);
  mockUseIndexVerify.mockReturnValue(cleanIndexVerify);
  mockUseIndexCacheDryRun.mockReturnValue(cleanCacheDryRun);
  mockUseMaintenanceAudit.mockReturnValue({ data: undefined, isLoading: false, isError: false });
  mockUseHostAgentCapability.mockReturnValue(hostAgentOffline);
});

describe('HealthCenter', () => {
  it('renders healthy state with check_circle icon', () => {
    renderHealthCenter();
    expect(screen.getByTestId('health-status-icon').textContent).toContain('check_circle');
    expect(screen.getByTestId('health-status-title').textContent).toContain('一切正常');
  });

  it('does not say all is well while a check is still running, but shows a found problem at once', () => {
    mockUseMaintenanceAudit.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    const { unmount } = renderHealthCenter();
    expect(screen.queryByText('一切正常')).not.toBeInTheDocument();
    expect(screen.queryByTestId('audit-clean')).not.toBeInTheDocument();
    unmount();

    mockUseIndexCheck.mockReturnValue(indexCheckWarning);
    renderHealthCenter();
    expect(screen.getByTestId('health-status-icon')).not.toHaveTextContent('hourglass');
    expect(screen.getByTestId('health-status-title')).not.toHaveTextContent('正在加载');
  });

  it('states the healthy verdict in plain diary language without promising every feature', () => {
    renderHealthCenter();

    expect(screen.getByText(/日记档案一切正常，不需要你做任何事/)).toBeInTheDocument();
    expect(screen.queryByText(/所有功能可用|All features are available/)).not.toBeInTheDocument();
  });

  it('shows live verification progress while secondary checks finish, without claiming healthy', () => {
    // Primary health and 4 other checks are back; maintenance audit is still running → 5/6 done.
    mockUseMaintenanceAudit.mockReturnValue({ data: undefined, isLoading: true, isError: false });
    renderHealthCenter();

    expect(screen.getByTestId('health-verifying-details')).toHaveTextContent('5/6');
    expect(screen.getByTestId('health-status-title').textContent).not.toContain('一切正常');
  });

  it('renders host-agent AI+ as a neutral disconnected capability state', () => {
    renderHealthCenter();

    const card = screen.getByTestId('ai-plus-status-card');
    expect(card).toHaveTextContent('星轨 AI+ 连接');
    expect(card).toHaveTextContent('未连接');
    expect(card).toHaveTextContent('智能元数据');
    expect(card).toHaveTextContent('关键词搜索');
    expect(within(card).getByRole('link', { name: /连接你的 AI 伴侣/i })).toHaveAttribute('href', '/maintenance/host-agent');
  });

  it('renders host-agent AI+ as connected from the shared capability state', () => {
    mockUseHostAgentCapability.mockReturnValue(hostAgentOnline);

    renderHealthCenter();

    const card = screen.getByTestId('ai-plus-status-card');
    expect(card).toHaveTextContent('星轨 AI+ 连接');
    expect(card).toHaveTextContent('已连接');
  });

  it('does not show an unqualified healthy headline when index diagnostics need attention', () => {
    mockUseIndexCheck.mockReturnValue(indexCheckWarning);
    mockUseIndexVerify.mockReturnValue(indexVerifyWarning);
    mockUseIndexCacheDryRun.mockReturnValue(cacheDryRunWarning);

    renderHealthCenter();

    expect(screen.getByTestId('index-health-state').textContent).toContain('需要关注');
    expect(screen.getByTestId('health-status-title').textContent).toContain('需要关注');
    expect(screen.getByTestId('health-status-title').textContent).not.toContain('一切正常');
  });

  it('renders degraded state with warning icon and localized warnings list', () => {
    mockUseHealthCheck.mockReturnValue(degradedHealth);
    renderHealthCenter();
    expect(screen.getByTestId('health-status-icon').textContent).toContain('warning');
    expect(screen.getByTestId('health-status-title').textContent).toContain('状态降级');
    expect(screen.getByText('搜索或目录索引尚未更新，可在下方索引诊断中重建索引')).toBeInTheDocument();
    expect(screen.queryByText('stale_index_tree')).not.toBeInTheDocument();
  });

  // Real `life-index health` shape: issues live under health.data, not health.
  function degradedWith(data: Record<string, unknown>) {
    return {
      ...degradedHealth,
      data: {
        ...degradedHealth.data,
        health: { success: true, schema_version: 'm16.health.v0', data: { status: 'degraded', ...data } },
      },
    };
  }

  it('says why the CLI is degraded, separating problems from non-urgent reminders', () => {
    const indexIssue = 'Search index is unreadable or corrupt. Run: life-index index --rebuild';
    const entityIssue = 'Entity graph error: invalid entity graph YAML';
    mockUseHealthCheck.mockReturnValue(degradedWith({
      checks: [
        { name: 'search_index', status: 'warning', issue: indexIssue, issue_class: 'actionable' },
        { name: 'entity_graph', status: 'warning', issue: entityIssue, issue_class: 'chronic_debt' },
      ],
      issues: [indexIssue, entityIssue],
      actionable_issues: [indexIssue],
      chronic_debt: [entityIssue],
    }));
    renderHealthCenter();

    const problems = screen.getByTestId('health-issues-actionable');
    expect(problems).toHaveTextContent('搜索索引');
    expect(problems).toHaveTextContent('搜索索引无法读取或已损坏');
    expect(problems.textContent).not.toContain(indexIssue);
    expect(problems).not.toHaveTextContent(entityIssue);
    const reminders = screen.getByTestId('health-issues-reminders');
    expect(reminders).toHaveTextContent('实体图谱');
    expect(reminders).toHaveTextContent(entityIssue);
    // A broken index must not sit under a promise that search still works.
    expect(screen.queryByText(/写作和搜索仍可正常使用/)).not.toBeInTheDocument();
  });

  it('shows only reminders when nothing needs action, and keeps issues the CLI did not classify', () => {
    mockUseHealthCheck.mockReturnValue(degradedWith({ issues: ['Reminder A'], chronic_debt: ['Reminder A'], actionable_issues: [] }));
    const { unmount } = renderHealthCenter();
    expect(screen.getByTestId('health-issues-reminders')).toHaveTextContent('Reminder A');
    expect(screen.queryByTestId('health-issues-actionable')).not.toBeInTheDocument();
    expect(screen.getByText(/写作和搜索仍可正常使用/)).toBeInTheDocument();
    unmount();

    mockUseHealthCheck.mockReturnValue(degradedWith({ issues: ['Unclassified B'] }));
    renderHealthCenter();
    expect(screen.getByTestId('health-issues-actionable')).toHaveTextContent('Unclassified B');
  });

  it('shows the CLI error when the health command itself failed', () => {
    mockUseHealthCheck.mockReturnValue({
      ...degradedHealth,
      data: { ...degradedHealth.data, health: null, error: { returncode: 1, message: 'health command crashed' } },
    });
    renderHealthCenter();
    expect(screen.getByText('health command crashed')).toBeInTheDocument();
    expect(screen.queryByText(/写作和搜索仍可正常使用/)).not.toBeInTheDocument();
  });

  it('renders entity profile stale maintenance hint as informational command', () => {
    mockUseHealthCheck.mockReturnValue(entityProfilesStaleHealth);
    renderHealthCenter();

    expect(screen.getByTestId('entity-profiles-stale-hint')).toHaveTextContent('实体档案需要重建');
    expect(screen.getByTestId('entity-profiles-stale-hint')).toHaveTextContent('life-index abstract --entities');
    expect(screen.getByTestId('health-status-icon').textContent).toContain('check_circle');
    expect(screen.queryByText('entity_profiles_stale')).not.toBeInTheDocument();
  });

  it('prefers localized entityProfilesStaleDesc over English hint message in Chinese UI', () => {
    mockUseHealthCheck.mockReturnValue(entityProfilesStaleNestedDataHealth);
    renderHealthCenter();

    const hint = screen.getByTestId('entity-profiles-stale-hint');
    expect(hint).toHaveTextContent('实体档案需要重建');
    expect(hint).toHaveTextContent('life-index abstract --entities');
    expect(hint).toHaveTextContent('可在准备好后重建派生的实体档案文档。');
    expect(hint).not.toHaveTextContent('Nested entity profile docs are stale.');
  });

  it('keeps Chinese entity stale messages verbatim in Chinese UI', () => {
    mockUseHealthCheck.mockReturnValue({
      ...entityProfilesStaleHealth,
      data: {
        ...entityProfilesStaleHealth.data,
        health: {
          ...entityProfilesStaleHealth.data.health,
          events: [{
            type: 'entity_profiles_stale',
            message: '实体档案文档尚未更新，可在空闲时重建。',
            suggested_command: 'life-index abstract --entities',
          }],
        },
      },
    });
    renderHealthCenter();
    expect(screen.getByTestId('entity-profiles-stale-hint')).toHaveTextContent('实体档案文档尚未更新，可在空闲时重建。');
  });

  it('does not render entity profile stale maintenance hint when health has no stale event', () => {
    renderHealthCenter();

    expect(screen.queryByTestId('entity-profiles-stale-hint')).not.toBeInTheDocument();
  });

  it('renders CLI unavailable state with cloud_off icon', () => {
    mockUseHealthCheck.mockReturnValue(unavailableHealth);
    renderHealthCenter();
    expect(screen.getByTestId('health-status-icon').textContent).toContain('cloud_off');
    expect(screen.getByTestId('health-status-title').textContent).toContain('CLI 不可达');
  });

  it('renders loading state', () => {
    mockUseHealthCheck.mockReturnValue({
      data: undefined,
      isLoading: true,
      isError: false,
      isFetching: true,
    });
    renderHealthCenter();
    expect(screen.getByTestId('health-status-icon').textContent).toContain('hourglass_empty');
  });

  it('renders error state', () => {
    mockUseHealthCheck.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      isFetching: false,
    });
    renderHealthCenter();
    expect(screen.getByTestId('health-status-icon').textContent).toContain('error');
    expect(screen.getByTestId('health-status-title').textContent).toContain('加载失败');
  });

  it('shows clean data audit with no anomalies', () => {
    renderHealthCenter();
    expect(screen.getByTestId('audit-anomaly-count').textContent).toContain('0');
    expect(screen.getByTestId('audit-clean')).toBeInTheDocument();
  });

  it('shows data audit anomalies when present', () => {
    mockUseDataAudit.mockReturnValue(anomalyAudit);
    renderHealthCenter();
    expect(screen.getByTestId('audit-anomaly-count').textContent).toContain('2');
    expect(screen.getByTestId('audit-anomaly-warning')).toBeInTheDocument();
  });

  it('handles audit failure gracefully without claiming everything is healthy', () => {
    mockUseDataAudit.mockReturnValue(failedAudit);
    renderHealthCenter();
    expect(screen.getByTestId('audit-error-notice')).toHaveTextContent('无法获取健康状态，请稍后重试。');
    expect(screen.getByTestId('health-status-title').textContent).toContain('需要关注');
    expect(screen.getByTestId('health-status-title').textContent).not.toContain('一切正常');
  });

  it('switches overall verdict to needs attention when maintenance audit errors', () => {
    mockUseMaintenanceAudit.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    renderHealthCenter();
    expect(screen.getByTestId('health-status-title').textContent).toContain('需要关注');
    expect(screen.getByTestId('health-status-title').textContent).not.toContain('一切正常');
    expect(screen.getByTestId('audit-error-notice')).toBeInTheDocument();
    expect(screen.queryByTestId('audit-clean')).not.toBeInTheDocument();
  });

  // ── Audit failure envelope: defense in depth behind the api-client guard ──

  it.each([
    [
      'success: false with a structured error and issues: []',
      { schema_version: 'm33.maintenance_audit.v0', issues: [], success: false, error: { code: 'maintenance-audit-unavailable', message: '' } },
    ],
    [
      'success: false with a string error',
      { schema_version: 'm33.maintenance_audit.v0', issues: [], success: false, error: 'maintenance-audit-unavailable' },
    ],
    [
      'success: false with a null error',
      { schema_version: 'm33.maintenance_audit.v0', issues: [], success: false, error: null },
    ],
    [
      'an empty-object error beside success: true',
      { schema_version: 'm33.maintenance_audit.v0', issues: [], success: true, error: {} },
    ],
  ])(
    'never renders "all good / 0 anomalies" for a maintenance audit failure envelope (%s)',
    (_label, data) => {
      // Regression: this exact payload parsed cleanly and the page said all is well.
      mockUseMaintenanceAudit.mockReturnValue({ data, isLoading: false, isError: false });
      renderHealthCenter();

      expect(screen.getByTestId('health-status-title').textContent).toContain('需要关注');
      expect(screen.getByTestId('health-status-title').textContent).not.toContain('一切正常');
      expect(screen.getByTestId('audit-error-notice')).toHaveTextContent('无法获取健康状态，请稍后重试。');
      expect(screen.queryByTestId('audit-clean')).not.toBeInTheDocument();
      expect(screen.queryByText('未发现异常')).not.toBeInTheDocument();
      expect(screen.getByText('无法获取索引诊断，请稍后重试。')).toBeInTheDocument();
    },
  );

  it('still renders a clean, explicitly successful maintenance audit as healthy', () => {
    mockUseMaintenanceAudit.mockReturnValue({
      data: { schema_version: 'm33.maintenance_audit.v0', issues: [], success: true, error: null },
      isLoading: false,
      isError: false,
    });
    renderHealthCenter();

    expect(screen.getByTestId('health-status-title').textContent).toContain('一切正常');
    expect(screen.getByTestId('audit-clean')).toBeInTheDocument();
    expect(screen.getByTestId('maintenance-audit-issue-count')).toHaveTextContent('0');
  });

  it('leaves re-checking to the diagnostic center header instead of a second button at the page bottom', () => {
    const { container } = renderHealthCenter();

    expect(screen.queryByTestId('health-retry-button')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '重新检查' })).not.toBeInTheDocument();
    expect(screen.queryByText('重新检查')).not.toBeInTheDocument();
    expect(screen.queryByText('正在重新检查...')).not.toBeInTheDocument();
    // Nothing follows the index diagnostics card any more — the retry row is gone.
    expect(container.lastElementChild).toBe(screen.getByTestId('index-diagnostics-card'));
  });

  it('shows version when CLI is available', () => {
    renderHealthCenter();
    expect(screen.getByText('1.2.1')).toBeInTheDocument();
  });

  it('does not block rendering when health is degraded — independent queries', () => {
    // Health is degraded but data audit still loads independently
    mockUseHealthCheck.mockReturnValue(degradedHealth);
    mockUseDataAudit.mockReturnValue(cleanAudit);
    renderHealthCenter();

    // Both health and audit sections render independently
    expect(screen.getByTestId('health-status-title').textContent).toContain('状态降级');
    expect(screen.getByTestId('audit-anomaly-count')).toBeInTheDocument();
  });

  it('renders index diagnostics from CLI-mediated payloads', () => {
    mockUseIndexCheck.mockReturnValue(indexCheckWarning);
    mockUseIndexVerify.mockReturnValue(indexVerifyWarning);
    mockUseIndexCacheDryRun.mockReturnValue(cacheDryRunWarning);

    renderHealthCenter();

    expect(screen.getByTestId('index-diagnostics-card')).toBeInTheDocument();
    expect(screen.getByTestId('index-health-state').textContent).toContain('需要关注');
    expect(screen.getByText('manifest missing')).toBeInTheDocument();
    expect(screen.getByText('vector index stale')).toBeInTheDocument();
    expect(screen.queryByText('Vector: 10')).not.toBeInTheDocument();
    expect(screen.getByTestId('maintenance-audit-issue-count')).toHaveTextContent('0');
  });

  it('keeps raw index telemetry localized and tucked behind a collapsible details block', () => {
    mockUseIndexCheck.mockReturnValue(indexCheckWarning);
    mockUseIndexVerify.mockReturnValue(indexVerifyWarning);
    mockUseIndexCacheDryRun.mockReturnValue(cacheDryRunWarning);

    renderHealthCenter();

    const details = screen.getByTestId('health-technical-details');
    expect(screen.getByText('展开技术细节')).toBeInTheDocument();
    expect(details).toHaveTextContent('全文搜索条目数（FTS）：12');
    expect(details).toHaveTextContent('完整性校验待处理项：1');
    expect(details).toHaveTextContent('缓存演练：需要重建');
    // The old hardcoded English telemetry lines are gone from the calm view.
    expect(screen.queryByText('FTS: 12')).not.toBeInTheDocument();
    expect(screen.queryByText(/Verify issues:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Cache dry-run:/)).not.toBeInTheDocument();
  });

  it('exposes desktop index rebuild action and retires legacy blocked placeholders', () => {
    mockIndexRebuildMutate.mockClear();
    mockUseIndexRebuild.mockReturnValue({
      mutate: mockIndexRebuildMutate,
      isPending: false,
      isError: false,
      error: null,
      data: {
        success: true,
        rebuild: true,
        fts: { success: true, total: 42, error: null },
        index_b: { success: true, fresh: true },
        warnings: [],
        duration_seconds: 0.48,
      },
    });
    renderHealthCenter();

    expect(screen.queryByText('CLI-REQ-2026-05-28-006')).not.toBeInTheDocument();
    expect(screen.queryByTestId('index-rebuild-blocked')).not.toBeInTheDocument();
    expect(screen.queryByTestId('index-tree-rebuild-blocked')).not.toBeInTheDocument();

    const rebuildBtn = screen.getByTestId('index-rebuild-button');
    expect(rebuildBtn).toBeEnabled();
    fireEvent.click(rebuildBtn);
    expect(mockIndexRebuildMutate).toHaveBeenCalledWith(true, expect.anything());

    const outcome = screen.getByTestId('index-rebuild-outcome');
    expect(outcome).toHaveTextContent('全文搜索索引：正常（42 篇）');
    expect(outcome).toHaveTextContent('目录索引：正常');
  });

  it('shows the maintenance-audit issue count so a clean audit never hides index problems', () => {
    // Regression: /maintenance/index reported 17 issues while the health page
    // showed "异常项 0" — the health page never fetched the maintenance audit.
    mockUseMaintenanceAudit.mockReturnValue({
      data: {
        schema_version: 'gui.maintenance.audit.v1',
        issues: Array.from({ length: 17 }, (_, i) => ({
          issue_id: `issue-${i + 1}`,
          domain: 'index',
          severity: 'warning',
          summary: `stale derived artifact ${i + 1}`,
        })),
      },
      isLoading: false,
      isError: false,
    });

    renderHealthCenter();

    expect(screen.getByTestId('maintenance-audit-issue-count')).toHaveTextContent('17');
    // The overall state must not claim 一切正常 while index issues exist.
    expect(screen.getByTestId('health-status-title').textContent).toContain('需要关注');
    expect(screen.getByTestId('health-status-title').textContent).not.toContain('一切正常');
  });

  it('labels the audit card anomalies explicitly as data-audit anomalies', () => {
    renderHealthCenter();

    expect(screen.getByText('数据审计异常')).toBeInTheDocument();
  });

  it('files a backup issue under the data audit, not under index problems', () => {
    mockUseMaintenanceAudit.mockReturnValue({
      data: {
        schema_version: 'gui.maintenance.audit.v1',
        issues: [{
          issue_id: 'backup.backup_manifest_missing:x',
          domain: 'backup',
          severity: 'warning',
          message: 'Backup readiness manifest is missing.',
        }],
      },
      isLoading: false,
      isError: false,
    });

    renderHealthCenter();

    expect(screen.getByTestId('audit-anomaly-count')).toHaveTextContent('1');
    expect(screen.getByText('尚未初始化备份就绪清单，不影响日常读写')).toBeInTheDocument();
    expect(screen.queryByTestId('audit-clean')).not.toBeInTheDocument();
    expect(screen.getByTestId('maintenance-audit-issue-count')).toHaveTextContent('0');
  });

  it('localizes known CLI diagnostic hints into plain Chinese while preserving unknown text and anomaly paths', async () => {
    const venvRaw = "Not running inside a virtual environment. Recommended: create venv with 'python -m venv .venv' in skill directory.";
    const entityRaw = 'Entity graph has pending maintenance — run life-index entity --review';
    const backupRaw = 'Backup readiness manifest is missing.';
    const orphanRaw = 'Attachment is not referenced by Markdown fixtures.';
    const unknownRaw = 'Custom unmapped diagnostic detail #42';
    const previousLanguage = i18n.language;
    await i18n.changeLanguage('zh');

    try {
      mockUseHealthCheck.mockReturnValue(degradedWith({
        checks: [
          { name: 'virtual_env', status: 'warning', issue: venvRaw },
          { name: 'entity_graph', status: 'warning', issue: entityRaw },
        ],
        issues: [venvRaw, entityRaw, unknownRaw],
        actionable_issues: [venvRaw, entityRaw, unknownRaw],
        chronic_debt: [],
      }));
      mockUseMaintenanceAudit.mockReturnValue({
        data: {
          schema_version: 'gui.maintenance.audit.v1',
          issues: [
            {
              issue_id: 'backup.backup_manifest_missing:x',
              domain: 'backup',
              severity: 'warning',
              message: backupRaw,
            },
            {
              issue_id: 'attachment.orphan:y',
              domain: 'attachment',
              severity: 'warning',
              message: orphanRaw,
              path: 'attachments/2026/01/orphan.jpg',
            },
          ],
        },
        isLoading: false,
        isError: false,
      });

      renderHealthCenter();

      const issues = screen.getByTestId('health-issues-actionable');
      expect(issues).toHaveTextContent('当前使用系统 Python 运行，不影响日常写日记与搜索');
      expect(issues).toHaveTextContent('人物与实体图谱有待整理项，稍后可按需复核');
      expect(issues).toHaveTextContent(unknownRaw);
      expect(issues.textContent).not.toContain(venvRaw);
      expect(issues.textContent).not.toContain(entityRaw);

      expect(screen.getByText('尚未初始化备份就绪清单，不影响日常读写')).toBeInTheDocument();
      expect(screen.getByText('磁盘保留了未被日记引用的附件原文件（例如移除附件后保留的原图）')).toBeInTheDocument();
      expect(screen.getByText('attachments/2026/01/orphan.jpg')).toBeInTheDocument();
      expect(screen.queryByText(orphanRaw)).not.toBeInTheDocument();
      expect(screen.getByTestId('health-status-title')).not.toHaveTextContent('一切正常');
      expect(localizeHealthMessage('unmapped text', i18n.t)).toBe('unmapped text');
    } finally {
      await i18n.changeLanguage(previousLanguage);
    }
  });

  it('localizes index codes, case-insensitively matches hints, and passes unknown text through', async () => {
    const previousLanguage = i18n.language;
    await i18n.changeLanguage('zh');
    try {
      expect(localizeHealthMessage('STALE_INDEX_TREE', i18n.t)).toBe('搜索或目录索引尚未更新，可在下方索引诊断中重建索引');
      expect(localizeHealthMessage("INDEX_STALE: 3 fragment(s) need reindexing", i18n.t)).toBe('搜索或目录索引尚未更新，可在下方索引诊断中重建索引');
      expect(localizeHealthMessage('Index B index is stale', i18n.t)).toBe('搜索或目录索引尚未更新，可在下方索引诊断中重建索引');
      expect(localizeHealthMessage('Index B 目录索引过期', i18n.t)).toBe('搜索或目录索引尚未更新，可在下方索引诊断中重建索引');
      expect(localizeHealthMessage('SEARCH INDEX IS UNREADABLE OR CORRUPT. Run: ...', i18n.t)).toBe('搜索索引无法读取或已损坏，可在下方索引诊断中重建索引恢复');
      expect(localizeHealthMessage('empty_file', i18n.t)).toBe('存在内容为空的日记文件');
      expect(localizeHealthMessage('MISSING_FRONTMATTER', i18n.t)).toBe('有日记文件缺少头部元数据（frontmatter）');
      expect(localizeHealthMessage('orphan_attachment', i18n.t)).toBe('磁盘保留了未被日记引用的附件原文件（例如移除附件后保留的原图）');
      expect(localizeHealthMessage('NOT RUNNING INSIDE A VIRTUAL ENVIRONMENT', i18n.t)).toBe('当前使用系统 Python 运行，不影响日常写日记与搜索');
      expect(localizeHealthMessage('Unmapped custom CLI warning', i18n.t)).toBe('Unmapped custom CLI warning');
    } finally {
      await i18n.changeLanguage(previousLanguage);
    }
  });

  it('localizes index diagnostics issues list and leaves unmapped issues verbatim', () => {
    mockUseIndexCheck.mockReturnValue({
      data: {
        ...indexCheckWarning.data,
        issues: ['index_stale: manifest behind', 'manifest missing'],
      },
    });
    renderHealthCenter();

    const card = screen.getByTestId('index-diagnostics-card');
    expect(card).toHaveTextContent('搜索或目录索引尚未更新，可在下方索引诊断中重建索引');
    expect(card).toHaveTextContent('manifest missing');
    expect(card.textContent).not.toContain('index_stale:');
  });

  it('falls back to evidence item path when anomaly top-level path is missing and localizes anomaly codes', () => {
    mockUseDataAudit.mockReturnValue({
      data: {
        success: true,
        schema_version: 'm16.health.v0',
        data: {
          file_count: 10,
          anomalies: [
            { type: 'empty_file', evidence: [{ detail: '0 bytes' }, { path: 'Journals/2026/03/empty.md' }] },
            { type: 'missing_frontmatter', path: 'Journals/2026/03/direct.md', evidence: [{ path: 'ignored.md' }] },
            { type: 'orphan_attachment' },
          ],
        },
      },
      isLoading: false,
      isError: false,
    });
    renderHealthCenter();

    expect(screen.getByText('存在内容为空的日记文件')).toBeInTheDocument();
    expect(screen.getByText('Journals/2026/03/empty.md')).toBeInTheDocument();
    expect(screen.getByText('有日记文件缺少头部元数据（frontmatter）')).toBeInTheDocument();
    expect(screen.getByText('Journals/2026/03/direct.md')).toBeInTheDocument();
    expect(screen.queryByText('ignored.md')).not.toBeInTheDocument();
    expect(screen.getByText('磁盘保留了未被日记引用的附件原文件（例如移除附件后保留的原图）')).toBeInTheDocument();
    expect(screen.queryByText('empty_file')).not.toBeInTheDocument();
    expect(screen.queryByText('missing_frontmatter')).not.toBeInTheDocument();
  });

  it('starts a single rebuild on a double click', () => {
    mockIndexRebuildMutate.mockClear();
    renderHealthCenter();
    const button = screen.getByTestId('index-rebuild-button');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(mockIndexRebuildMutate).toHaveBeenCalledTimes(1);
  });

  it('lightens nested read-only diagnostics to L1 hairlines while keeping status, details, and rebuild intact', () => {
    mockUseHealthCheck.mockReturnValue(entityProfilesStaleHealth);
    mockUseDataAudit.mockReturnValue(anomalyAudit);
    mockUseIndexCheck.mockReturnValue(indexCheckWarning);
    mockUseIndexVerify.mockReturnValue(indexVerifyWarning);
    mockUseIndexCacheDryRun.mockReturnValue(cacheDryRunWarning);
    mockUseIndexRebuild.mockReturnValue({
      mutate: mockIndexRebuildMutate,
      isPending: false,
      isError: false,
      error: null,
      data: {
        success: true,
        rebuild: true,
        fts: { success: true, total: 42, error: null },
        index_b: { success: true, fresh: true },
        warnings: [],
        duration_seconds: 0.48,
      },
    });

    renderHealthCenter();

    const staleHint = screen.getByTestId('entity-profiles-stale-hint');
    expect(staleHint).toHaveClass('border-t', 'border-white/[0.06]');
    expect(staleHint.className).not.toMatch(/rounded|bg-/);
    expect(staleHint.textContent).toContain('life-index abstract --entities');

    const anomalyRow = screen.getByText('存在内容为空的日记文件').closest('li');
    expect(anomalyRow).toHaveClass('border-l-2');
    expect(anomalyRow?.className).not.toMatch(/rounded|bg-/);

    const issueRow = screen.getByText('manifest missing').closest('li');
    expect(issueRow).toHaveClass('border-l-2');
    expect(issueRow?.className).not.toMatch(/rounded|bg-/);

    expect(screen.getByTestId('health-technical-details')).toBeInTheDocument();
    expect(screen.getByTestId('index-rebuild-button')).toBeEnabled();
    const outcome = screen.getByTestId('index-rebuild-outcome');
    expect(outcome).toHaveClass('border-l-2');
    expect(outcome.className).not.toMatch(/rounded|bg-/);
    expect(screen.getByTestId('index-health-state')).toHaveTextContent('需要关注');
  });
});

// ── Real run_handshake payload shapes (backend/core/handshake.py) ─────────

const incompatibleHandshake = {
  status: 'incompatible',
  cli_available: true,
  compatible: false,
  upgrade_required: true,
  package_version: '2.0.0',
  repo_version: '2.0.0',
  onboarding_schema_version: null,
  minimum_repo_version: '2.1.0',
  health_status: null,
  checks: [],
  health: null,
  error: {
    code: 'CLI_VERSION_UNSUPPORTED',
    message: 'Life Index CLI 版本过低（2.0.0），GUI 需要 CLI 2.1.0 或更新版本，请先升级 CLI。',
  },
};

const healthSchemaInvalidHandshake = {
  status: 'degraded',
  cli_available: true,
  compatible: true,
  upgrade_required: false,
  package_version: '2.1.0',
  repo_version: '2.1.0',
  onboarding_schema_version: '2.0',
  minimum_repo_version: '2.1.0',
  health_status: null,
  checks: [],
  health: null,
  error: {
    code: 'CLI_HEALTH_INVALID',
    message: 'CLI 健康检查载荷不符合 m16.health.v0 契约。',
    detail: "CLI payload schema_version mismatch: expected 'm16.health.v0', got '<redacted-path>'",
  },
};

const unavailableHandshake = {
  status: 'unavailable',
  cli_available: false,
  compatible: false,
  upgrade_required: false,
  package_version: null,
  repo_version: null,
  onboarding_schema_version: null,
  minimum_repo_version: '2.1.0',
  health_status: null,
  checks: [],
  health: null,
  error: {
    code: 'CLI_UNAVAILABLE',
    message: '无法启动 Life Index CLI，请确认 CLI 已安装并在 PATH 中。',
    returncode: -3,
  },
};

const unhealthyHandshake = {
  status: 'unhealthy',
  cli_available: true,
  compatible: true,
  upgrade_required: false,
  package_version: '2.1.0',
  repo_version: '2.1.0',
  onboarding_schema_version: '2.0',
  minimum_repo_version: '2.1.0',
  health_status: 'unhealthy',
  checks: [{ name: 'archive_link', status: 'error' }],
  health: {
    success: true,
    schema_version: 'm16.health.v0',
    data: { status: 'unhealthy', checks: [{ name: 'archive_link', status: 'error' }] },
  },
  error: null,
};

const degradedHandshake = {
  status: 'degraded',
  cli_available: true,
  compatible: true,
  upgrade_required: false,
  package_version: '2.1.0',
  repo_version: '2.1.0',
  onboarding_schema_version: '2.0',
  minimum_repo_version: '2.1.0',
  health_status: 'degraded',
  checks: [],
  health: {
    success: true,
    schema_version: 'm16.health.v0',
    data: { status: 'degraded', warnings: ['stale_index_tree'] },
  },
  error: { code: 'CLI_HEALTH_UNAVAILABLE', message: 'CLI 已兼容但健康检查失败，功能可能受限。', returncode: -1 },
};

const okHandshake = {
  status: 'ok',
  cli_available: true,
  compatible: true,
  upgrade_required: false,
  package_version: '2.1.0',
  repo_version: '2.1.0',
  onboarding_schema_version: '2.0',
  minimum_repo_version: '2.1.0',
  health_status: 'healthy',
  checks: [{ name: 'data_directory', status: 'ok' }],
  health: {
    success: true,
    schema_version: 'm16.health.v0',
    data: { status: 'healthy', journal_count: 42 },
  },
  error: null,
};

describe('HealthCheckSchema', () => {
  it.each([
    ['incompatible (code, no returncode)', incompatibleHandshake],
    ['CLI_HEALTH_INVALID (code + detail, no returncode)', healthSchemaInvalidHandshake],
    ['unavailable (code + returncode)', unavailableHandshake],
    ['unhealthy (error: null)', unhealthyHandshake],
    ['degraded', degradedHandshake],
    ['ok', okHandshake],
  ])('accepts the real run_handshake %s shape', (_label, payload) => {
    const result = HealthCheckSchema.safeParse(payload);
    expect(result.success).toBe(true);
  });

  it('passes through additive handshake and error fields untouched', () => {
    const result = HealthCheckSchema.safeParse({
      ...okHandshake,
      future_envelope_field: { nested: [1, 2] },
      error: { code: 'E0001', message: 'm', future_error_field: { anything: true } },
    });
    expect(result.success).toBe(true);
  });

  it('still rejects a non-string error message', () => {
    const result = HealthCheckSchema.safeParse({ ...okHandshake, error: { code: 'X', message: 42 } });
    expect(result.success).toBe(false);
  });
});

describe('HealthCenter fail-closed handshake verdicts', () => {
  it.each([
    ['status: unhealthy', unhealthyHandshake, '状态降级', 'warning'],
    ['status: incompatible (compatible: false)', incompatibleHandshake, '状态降级', 'warning'],
    ['status: unavailable', unavailableHandshake, 'CLI 不可达', 'cloud_off'],
  ])('never shows all-good when the handshake is %s', (_label, payload, expectedTitle, expectedIcon) => {
    mockUseHealthCheck.mockReturnValue({
      data: payload,
      isLoading: false,
      isError: false,
      isFetching: false,
    });
    renderHealthCenter();

    const title = screen.getByTestId('health-status-title').textContent ?? '';
    expect(title).toContain(expectedTitle);
    expect(title).not.toContain('一切正常');
    const icon = screen.getByTestId('health-status-icon').textContent ?? '';
    expect(icon).toContain(expectedIcon);
    expect(icon).not.toContain('check_circle');
  });

  it('surfaces the incompatible upgrade error message on the degraded verdict', () => {
    mockUseHealthCheck.mockReturnValue({
      data: incompatibleHandshake,
      isLoading: false,
      isError: false,
      isFetching: false,
    });
    renderHealthCenter();

    expect(screen.getByText(/GUI 需要 CLI 2\.1\.0 或更新版本/)).toBeInTheDocument();
    expect(screen.getByTestId('health-status-title').textContent).not.toContain('一切正常');
  });
});
