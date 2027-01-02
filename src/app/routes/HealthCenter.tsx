import { useRef } from 'react';
import { Link } from 'react-router';
import { GlassCard } from '@/components/celestial/GlassCard';
import { CelestialLoader } from '@/components/celestial/CelestialLoader';
import { useTranslation } from '@/hooks/useTranslation';
import { useHostAgentCapability } from '@/hooks/useHostAgent';
import { useMaintenanceAudit } from '@/hooks/useMaintenanceRepair';
import {
  useHealthCheck,
  useDataAudit,
  useIndexCheck,
  useIndexVerify,
  useIndexCacheDryRun,
  useIndexRebuild,
} from '@/hooks/useJournals';
import type {
  HealthResponse,
  IndexCheckResponse,
  VerifyDiagnosticsResponse,
  CacheDryRunResponse,
} from '@/lib/api-client';
import {
  getOrbitConnectionState,
  type HostAgentCapability,
  type OrbitConnectionState,
} from '@/lib/health-status';
import { normalizeDiagnosticIssues } from '@/lib/formatters';
import { isValidMaintenanceAudit } from '@/lib/schemas';

type HealthState = 'healthy' | 'attention' | 'degraded' | 'unavailable' | 'loading' | 'error';

/**
 * Whitelist classifier: only an explicit healthy handshake may read as
 * healthy. Anything unknown, incompatible, unhealthy or unavailable degrades
 * loudly — the page must never show "all good" on a fail-closed payload.
 */
function classifyHealth(data: HealthResponse | undefined, isError: boolean): HealthState {
  if (isError) return 'error';
  if (!data) return 'loading';
  if (!data.cli_available || data.status === 'unavailable') return 'unavailable';
  if (data.compatible === false || data.status === 'incompatible') return 'degraded';
  if (data.status === 'ok' || data.status === 'healthy') return 'healthy';
  return 'degraded';
}

const STATUS_ICON: Record<HealthState, string> = {
  healthy: 'check_circle',
  attention: 'warning',
  degraded: 'warning',
  unavailable: 'cloud_off',
  loading: 'hourglass_empty',
  error: 'error',
};

const STATUS_COLOR: Record<HealthState, string> = {
  healthy: 'var(--color-green)',
  attention: 'var(--color-amber)',
  degraded: 'var(--color-amber)',
  unavailable: 'var(--color-coral)',
  loading: 'var(--color-muted)',
  error: 'var(--color-coral)',
};

const ENTITY_PROFILES_REBUILD_COMMAND = 'life-index abstract --entities';

type EntityProfilesStaleHint = {
  message?: string;
  command: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

const HEALTH_CHECK_LABELS: Record<string, string> = {
  virtual_env: 'healthCheckVirtualEnv',
  data_directory: 'healthCheckDataDirectory',
  search_index: 'healthCheckSearchIndex',
  entity_graph: 'diagnosticNavEntities',
  index_tree: 'diagnosticNavIndexTree',
};

type HealthIssue = { text: string; labelKey?: string };

export function localizeHealthMessage(
  rawText: string,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const lower = rawText.toLowerCase();
  const trimmed = lower.trim();
  if (lower.includes('not running inside a virtual environment')) {
    return t('healthMsgVirtualEnv');
  }
  if (lower.includes('entity graph has pending maintenance')) {
    return t('healthMsgEntityGraphPending');
  }
  if (lower.includes('backup readiness manifest is missing')) {
    return t('healthMsgBackupManifestMissing');
  }
  if (lower.includes('attachment is not referenced by markdown fixtures')) {
    return t('healthMsgOrphanAttachment');
  }
  if (
    lower.includes('index_stale')
    || lower.includes('stale_index_tree')
    || lower.includes('index_b_stale')
    || lower.includes('search index not built')
    || (lower.includes('index b') && (lower.includes('stale') || rawText.includes('过期')))
  ) {
    return t('healthMsgIndexStale');
  }
  if (lower.includes('search index is unreadable or corrupt')) {
    return t('healthMsgSearchIndexUnreadable');
  }
  if (trimmed === 'empty_file' || trimmed.startsWith('empty_file:')) {
    return t('healthMsgEmptyFile');
  }
  if (
    trimmed === 'missing_frontmatter'
    || trimmed.startsWith('missing_frontmatter:')
    || lower.includes('frontmatter is not valid yaml')
  ) {
    return t('healthMsgMissingFrontmatter');
  }
  if (trimmed === 'orphan_attachment' || trimmed.startsWith('orphan_attachment:')) {
    return t('healthMsgOrphanAttachment');
  }
  return rawText;
}

function extractAnomalyPath(anomaly: Record<string, unknown>): string | null {
  const direct = stringField(anomaly, 'path');
  if (direct) return direct;
  if (Array.isArray(anomaly.evidence)) {
    for (const item of anomaly.evidence) {
      if (isRecord(item)) {
        const evidencePath = stringField(item, 'path');
        if (evidencePath) return evidencePath;
      }
    }
  }
  return null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    : [];
}

/**
 * Why the CLI calls itself degraded. The CLI nests its lists under `health.data`
 * and classifies them itself; anything it left unclassified counts as actionable.
 */
function extractHealthIssues(data: HealthResponse | undefined): {
  actionable: HealthIssue[];
  reminders: HealthIssue[];
} {
  const health = isRecord(data?.health) ? data.health : {};
  const nested = isRecord(health.data) ? health.data : {};
  const checks = Array.isArray(nested.checks) ? nested.checks.filter(isRecord) : [];
  const reminders = new Set(stringList(nested.chronic_debt));
  const actionable = new Set(
    [...stringList(nested.actionable_issues), ...stringList(nested.issues), ...stringList(health.issues)]
      .filter((text) => !reminders.has(text)),
  );
  const describe = (text: string): HealthIssue => ({
    text,
    labelKey: HEALTH_CHECK_LABELS[String(checks.find((check) => check.issue === text)?.name)],
  });
  return { actionable: [...actionable].map(describe), reminders: [...reminders].map(describe) };
}

/** Domains the index card owns; every other maintenance issue is about the data. */
const INDEX_ISSUE_DOMAINS: ReadonlySet<unknown> = new Set(['index', 'search_index', 'layout']);

function isIndexIssue(issue: Record<string, unknown>): boolean {
  return INDEX_ISSUE_DOMAINS.has(issue.domain);
}

function hasEntityProfilesStaleName(record: Record<string, unknown>): boolean {
  return ['type', 'name', 'check', 'id'].some((key) => stringField(record, key) === 'entity_profiles_stale');
}

function extractEntityProfilesStaleHint(data: HealthResponse | undefined): EntityProfilesStaleHint | null {
  const health = data?.health;
  if (!isRecord(health)) return null;
  const nestedData = isRecord(health.data) ? health.data : null;
  const groups = [health.events, health.checks, nestedData?.events, nestedData?.checks];
  for (const group of groups) {
    if (!Array.isArray(group)) continue;
    for (const item of group) {
      if (!isRecord(item) || !hasEntityProfilesStaleName(item)) continue;
      const command = stringField(item, 'suggested_command')
        ?? stringField(item, 'command')
        ?? (stringField(item, 'hint')?.includes(ENTITY_PROFILES_REBUILD_COMMAND)
          ? ENTITY_PROFILES_REBUILD_COMMAND
          : undefined)
        ?? ENTITY_PROFILES_REBUILD_COMMAND;
      return {
        command,
        message: stringField(item, 'message') ?? stringField(item, 'reason') ?? stringField(item, 'hint'),
      };
    }
  }
  return null;
}

function hasIndexDiagnosticsAttention({
  indexCheck,
  verify,
  cacheDryRun,
  maintenanceIssues,
  error,
}: {
  indexCheck: IndexCheckResponse | undefined;
  verify: VerifyDiagnosticsResponse | undefined;
  cacheDryRun: CacheDryRunResponse | undefined;
  maintenanceIssues: number;
  error: boolean;
}): boolean {
  const issues = normalizeDiagnosticIssues(indexCheck?.issues);
  const verifyIssues = verify?.issues_count ?? 0;
  const cacheWouldRebuild = cacheDryRun?.cache_version?.would_rebuild === true;
  return (
    error
    || indexCheck?.healthy === false
    || issues.length > 0
    || verifyIssues > 0
    || cacheWouldRebuild
    || maintenanceIssues > 0
  );
}

function aggregateHealthState(baseState: HealthState, needsAttention: boolean): HealthState {
  if (baseState === 'healthy' && needsAttention) return 'attention';
  return baseState;
}

/**
 * HealthCenter — user-facing maintenance/health diagnostics surface.
 *
 * Shows healthy, degraded, CLI unavailable, data-audit warning,
 * loading, and error states without hiding degraded health
 * and without blocking ordinary M1 write/search flows. Re-checking lives
 * once in the DiagnosticCenterLayout header, for every diagnostic tab.
 */
export default function HealthCenter() {
  const { t, lang } = useTranslation();

  const {
    data: healthData,
    isLoading: healthLoading,
    isError: healthError,
  } = useHealthCheck();

  const {
    data: auditData,
    isLoading: dataAuditLoading,
    isError: auditError,
  } = useDataAudit();

  const {
    data: indexCheckData,
    isLoading: indexCheckLoading,
    isError: indexCheckError,
  } = useIndexCheck();

  const {
    data: verifyData,
    isLoading: verifyLoading,
    isError: verifyError,
  } = useIndexVerify();

  const {
    data: cacheDryRunData,
    isLoading: cacheDryRunLoading,
    isError: cacheDryRunError,
  } = useIndexCacheDryRun();

  // Same source /maintenance/index reads: without it the health page could
  // report "数据审计异常 0" while the index page lists repairable issues.
  const {
    data: maintenanceAuditData,
    isLoading: maintenanceAuditLoading,
    isError: maintenanceAuditError,
  } = useMaintenanceAudit();
  const auditLoading = dataAuditLoading || maintenanceAuditLoading;
  const indexLoading = indexCheckLoading || verifyLoading || cacheDryRunLoading || maintenanceAuditLoading;

  // Live progress for the "still verifying" phase across all 6 checks.
  const checksTotal = 6;
  const checksDone = [
    !healthLoading,
    !dataAuditLoading,
    !indexCheckLoading,
    !verifyLoading,
    !cacheDryRunLoading,
    !maintenanceAuditLoading,
  ].filter(Boolean).length;

  const hostCapability = useHostAgentCapability();

  const maintenanceIssues = Array.isArray(maintenanceAuditData?.issues)
    ? maintenanceAuditData.issues
    : [];
  // Defense in depth behind the api-client guard: an audit payload that
  // carries a failure envelope (`success: false` or any non-null `error`,
  // including `{}`) is a failed audit — never "no issues".
  const maintenanceAuditFailed =
    maintenanceAuditError ||
    (!!maintenanceAuditData && !isValidMaintenanceAudit(maintenanceAuditData));
  const dataIssues = [
    ...(auditData?.data?.anomalies ?? []),
    ...maintenanceIssues.filter((issue) => !isIndexIssue(issue)),
  ];
  const auditAnomalyCount = dataIssues.length;
  const auditFailed = auditError || auditData?.success === false || maintenanceAuditFailed;
  const auditHasAnomalies = auditData?.success === true && auditAnomalyCount > 0;
  const entityProfilesStaleHint = extractEntityProfilesStaleHint(healthData);
  const entityProfilesStaleMessage = entityProfilesStaleHint
    ? (lang === 'zh' && /[a-zA-Z]/.test(entityProfilesStaleHint.message ?? '')
      ? t('entityProfilesStaleDesc')
      : (entityProfilesStaleHint.message ?? t('entityProfilesStaleDesc')))
    : '';
  const healthIssues = extractHealthIssues(healthData);
  const maintenanceIssueCount = maintenanceIssues.filter(isIndexIssue).length;
  const indexDiagnosticsNeedsAttention = hasIndexDiagnosticsAttention({
    indexCheck: indexCheckData,
    verify: verifyData,
    cacheDryRun: cacheDryRunData,
    maintenanceIssues: maintenanceIssueCount,
    error: indexCheckError || verifyError || cacheDryRunError || maintenanceAuditFailed,
  });
  const baseState = healthLoading ? 'loading' : classifyHealth(healthData, healthError);
  const knownState = aggregateHealthState(
    baseState,
    auditHasAnomalies || auditFailed || indexDiagnosticsNeedsAttention,
  );
  // All clear is only said once every check is back.
  const state = knownState === 'healthy' && (auditLoading || indexLoading) ? 'loading' : knownState;

  return (
    <>
      {/* Main Status Card */}
      <GlassCard className="p-6 mb-6">
        <div className="flex items-start gap-4">
          <span
            className="material-symbols-outlined text-[32px] flex-shrink-0"
            style={{ color: STATUS_COLOR[state] }}
            data-testid="health-status-icon"
          >
            {STATUS_ICON[state]}
          </span>
          <div className="flex-1 min-w-0">
            <StatusTitle state={state} t={t} />
            <StatusDescription
              state={state}
              t={t}
              data={healthData}
              needsAction={healthIssues.actionable.length > 0}
              verifying={state === 'loading' && knownState === 'healthy'}
              checks={{ done: checksDone, total: checksTotal }}
            />
          </div>
        </div>

        {/* Version info */}
        {healthData?.cli_available && healthData.package_version && (
          <div className="mt-4 pt-4 border-t border-white/[0.06]">
            <div className="flex items-center gap-2 text-sm text-[var(--color-secondary)]">
              <span className="material-symbols-outlined text-base">tag</span>
              <span>{t('healthVersion')}:</span>
              <span className="font-mono text-[var(--color-primary)]">
                {healthData.package_version}
              </span>
              {healthData.compatible ? (
                <span className="ml-1 text-xs text-[var(--color-green)]">✓</span>
              ) : (
                <span className="ml-1 text-xs text-[var(--color-coral)]">✗</span>
              )}
            </div>
          </div>
        )}

        {/* Warnings / Issues */}
        {healthData?.health?.warnings && Array.isArray(healthData.health.warnings) && healthData.health.warnings.length > 0 && (
          <div className="mt-4 pt-4 border-t border-white/[0.06]">
            <h3 className="text-sm font-medium text-[var(--color-amber)] mb-2 flex items-center gap-1.5">
              <span className="material-symbols-outlined text-base">warning</span>
              {t('healthWarnings')}
            </h3>
            <ul className="space-y-1">
              {(healthData.health.warnings as unknown[]).map((w, i) => (
                <li key={i} className="text-sm text-[var(--color-secondary)] pl-6">
                  {localizeHealthMessage(String(w), t)}
                </li>
              ))}
            </ul>
          </div>
        )}

        <HealthIssueList
          title={t('healthIssuesActionable')}
          issues={healthIssues.actionable}
          tone="var(--color-coral)"
          icon="error"
          testId="health-issues-actionable"
          t={t}
        />
        <HealthIssueList
          title={t('healthIssuesReminders')}
          issues={healthIssues.reminders}
          tone="var(--color-secondary)"
          icon="info"
          testId="health-issues-reminders"
          t={t}
        />

        {entityProfilesStaleHint && (
          <div
            className="mt-4 border-t border-white/[0.06] pt-4"
            data-testid="entity-profiles-stale-hint"
          >
            <div className="mb-2 flex items-center gap-2 text-sm font-medium text-[var(--color-amber)]">
              <span className="material-symbols-outlined text-base">info</span>
              {t('entityProfilesStaleTitle')}
            </div>
            <p className="mb-3 text-sm text-[var(--color-secondary)]">
              {entityProfilesStaleMessage}
            </p>
            <code className="block border-l-2 border-l-[var(--color-amber)]/45 pl-3 py-1 text-xs text-[var(--color-primary)]">
              {entityProfilesStaleHint.command}
            </code>
          </div>
        )}
      </GlassCard>

      <AiPlusConnectionCard capability={hostCapability} t={t} />

      {/* Data Audit Card */}
      {!auditLoading && (
        <GlassCard className="p-6 mb-6">
          <div className="flex items-center gap-2 mb-4">
            <span
              className="material-symbols-outlined text-lg"
              style={{ color: auditHasAnomalies || auditFailed ? 'var(--color-amber)' : 'var(--color-gold)' }}
              data-testid="audit-status-icon"
            >
              {auditHasAnomalies || auditFailed ? 'folder_off' : 'verified'}
            </span>
            <h2 className="text-base font-semibold text-[var(--color-primary)]">
              {t('healthDataAudit')}
            </h2>
          </div>
          <p className="text-sm text-[var(--color-secondary)] mb-4">
            {t('healthDataAuditDesc')}
          </p>

          {auditFailed && (
            <div className="text-sm text-[var(--color-muted)] mb-3" data-testid="audit-error-notice">
              {t('healthErrorHint')}
            </div>
          )}

          {auditData?.success === true && auditData.data && (
            <>
              {/* Summary row */}
              <div className="grid grid-cols-2 gap-4 mb-4">
                <div>
                  <div className="text-xs text-[var(--color-muted)] uppercase tracking-wider mb-1">
                    {t('healthDataAuditFileCount')}
                  </div>
                  <div className="text-lg text-[var(--color-primary)]">
                    {auditData.data.file_count ?? indexCheckData?.file_count ?? '—'}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-[var(--color-muted)] uppercase tracking-wider mb-1">
                    {t('healthDataAuditAnomalies')}
                  </div>
                  <div
                    className="text-lg"
                    style={{ color: auditHasAnomalies ? 'var(--color-amber)' : 'var(--color-gold)' }}
                    data-testid="audit-anomaly-count"
                  >
                    {auditAnomalyCount}
                  </div>
                </div>
              </div>

              {/* Anomaly detail */}
              {auditHasAnomalies && (
                <div className="pt-4 border-t border-white/[0.06]">
                  <div className="text-sm text-[var(--color-amber)] mb-2" data-testid="audit-anomaly-warning">
                    {t('healthDataAuditWarning')}
                  </div>
                  <ul className="space-y-2">
                    {dataIssues.map((anomaly, i) => {
                      const anomalyPath = extractAnomalyPath(anomaly);
                      return (
                        <li
                          key={i}
                          className="border-l-2 border-l-[var(--color-amber)]/45 pl-3 text-sm text-[var(--color-secondary)]"
                        >
                          <span className="text-[var(--color-amber)] font-medium">
                            {localizeHealthMessage(String(anomaly.message ?? anomaly.type ?? 'unknown'), t)}
                          </span>
                          {anomalyPath && (
                            <span className="ml-2 font-mono text-xs text-[var(--color-muted)]">
                              {anomalyPath}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {!auditHasAnomalies && !auditFailed && (
                <div className="text-sm text-[var(--color-gold)]" data-testid="audit-clean">
                  {t('healthDataAuditClean')}
                </div>
              )}
            </>
          )}
        </GlassCard>
      )}

      {/* Audit loading state */}
      {auditLoading && (
        <GlassCard className="p-6 mb-6">
          <div className="flex items-center justify-center gap-2 text-[var(--color-muted)]">
            <CelestialLoader size="sm" />
            <span className="text-sm">{t('healthLoading')}</span>
          </div>
        </GlassCard>
      )}

      <IndexDiagnosticsCard
        t={t}
        indexCheck={indexCheckData}
        verify={verifyData}
        cacheDryRun={cacheDryRunData}
        maintenanceIssueCount={maintenanceIssueCount}
        loading={indexLoading}
        error={indexCheckError || verifyError || cacheDryRunError || maintenanceAuditFailed}
      />
    </>
  );
}

function AiPlusConnectionCard({
  capability,
  t,
}: {
  capability: HostAgentCapability;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  const state = getOrbitConnectionState(capability);
  const isConnected = state === 'online';
  const isChecking = state === 'checking';
  const statusKey = isConnected
    ? 'aiPlusConnectionConnected'
    : isChecking
      ? 'aiPlusConnectionChecking'
      : 'aiPlusConnectionDisconnected';
  const descriptionKey = isConnected
    ? 'aiPlusConnectionConnectedDesc'
    : isChecking
      ? 'aiPlusConnectionCheckingDesc'
      : 'aiPlusConnectionDisconnectedDesc';

  return (
    <div data-testid="ai-plus-status-card">
      <GlassCard className="p-6 mb-6">
        <div className="flex items-start gap-4">
          <span
            className="material-symbols-outlined text-3xl flex-shrink-0"
            style={{ color: getAiPlusStatusColor(state) }}
            aria-hidden="true"
          >
            {isConnected ? 'hub' : isChecking ? 'hourglass_empty' : 'radio_button_unchecked'}
          </span>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-[var(--color-primary)]">
                {t('aiPlusConnectionTitle')}
              </h2>
              <span
                className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-[0.08em]"
                style={{ color: getAiPlusStatusColor(state) }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: getAiPlusStatusColor(state) }}
                  aria-hidden="true"
                />
                {t(statusKey)}
              </span>
            </div>
            <p className="mt-2 text-sm leading-relaxed text-[var(--color-secondary)]">
              {t(descriptionKey)}
            </p>
            {!isConnected && (
              <Link
                to="/maintenance/host-agent"
                className="mt-3 inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-[0.08em] text-[var(--color-cyan)] hover:text-[var(--color-primary)]"
              >
                {t('orbitConnectGuideLink')}
                <span className="material-symbols-outlined text-sm" aria-hidden="true">chevron_right</span>
              </Link>
            )}
          </div>
        </div>
      </GlassCard>
    </div>
  );
}

function getAiPlusStatusColor(state: OrbitConnectionState): string {
  if (state === 'online') return 'var(--color-green)';
  if (state === 'checking') return 'var(--color-muted)';
  return 'var(--color-secondary)';
}

function IndexDiagnosticsCard({
  t,
  indexCheck,
  verify,
  cacheDryRun,
  maintenanceIssueCount,
  loading,
  error,
}: {
  t: (key: string, options?: Record<string, unknown>) => string;
  indexCheck: IndexCheckResponse | undefined;
  verify: VerifyDiagnosticsResponse | undefined;
  cacheDryRun: CacheDryRunResponse | undefined;
  maintenanceIssueCount: number;
  loading: boolean;
  error: boolean;
}) {
  const issues = normalizeDiagnosticIssues(indexCheck?.issues);
  const verifyIssues = verify?.issues_count ?? 0;
  const cacheWouldRebuild = cacheDryRun?.cache_version?.would_rebuild === true;
  const needsAttention = hasIndexDiagnosticsAttention({
    indexCheck,
    verify,
    cacheDryRun,
    maintenanceIssues: maintenanceIssueCount,
    error,
  });

  return (
    <div data-testid="index-diagnostics-card">
    <GlassCard className="p-6 mb-6">
      <div className="flex items-center gap-2 mb-4">
        <span
          className="material-symbols-outlined text-lg"
          style={{ color: needsAttention ? 'var(--color-amber)' : 'var(--color-gold)' }}
        >
          {needsAttention ? 'manage_search' : 'verified'}
        </span>
        <h2 className="text-base font-semibold text-[var(--color-primary)]">
          {t('indexDiagnostics')}
        </h2>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-sm text-[var(--color-muted)]">
          <CelestialLoader size="sm" />
          <span>{t('healthLoading')}</span>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-4">
            <div>
              <div className="text-xs text-[var(--color-muted)] uppercase tracking-wider mb-1">
                {t('indexHealth')}
              </div>
              <div
                className="text-lg"
                style={{ color: needsAttention ? 'var(--color-amber)' : 'var(--color-gold)' }}
                data-testid="index-health-state"
              >
                {needsAttention ? t('indexNeedsAttention') : t('indexHealthy')}
              </div>
            </div>
            <div
              className="self-end text-sm text-[var(--color-secondary)]"
              data-testid="maintenance-audit-issue-count"
              style={{ color: maintenanceIssueCount > 0 ? 'var(--color-amber)' : undefined }}
            >
              {t('indexDiagnosticsIssueCount', { count: maintenanceIssueCount })}
            </div>
          </div>

          {error && (
            <div className="text-sm text-[var(--color-muted)] mb-4">
              {t('indexDiagnosticsUnavailable')}
            </div>
          )}

          {issues.length > 0 && (
            <div className="pt-4 border-t border-white/[0.06] mb-4">
              <div className="text-sm text-[var(--color-amber)] mb-2">
                {t('indexIssues')}
              </div>
              <ul className="space-y-2">
                {issues.map((issue, index) => (
                  <li
                    key={`${issue}-${index}`}
                    className="border-l-2 border-l-[var(--color-amber)]/45 pl-3 text-sm text-[var(--color-secondary)]"
                  >
                    {localizeHealthMessage(issue, t)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Raw telemetry stays one click away instead of staring at the user. */}
          <details className="mb-4 border-t border-white/[0.06] pt-3" data-testid="health-technical-details">
            <summary className="cursor-pointer select-none text-xs uppercase tracking-wider text-[var(--color-muted)] transition-colors hover:text-[var(--color-secondary)]">
              {t('healthTechnicalDetailsToggle')}
            </summary>
            <div className="mt-3 grid grid-cols-1 gap-2 text-sm text-[var(--color-secondary)] sm:grid-cols-2">
              <div>
                {t('healthTelemetryFts', { value: indexCheck?.fts_count ?? '-' })}
              </div>
              <div>
                {t('healthTelemetryVerifyIssues', { value: verifyIssues })}
              </div>
              <div>
                {t('healthTelemetryCacheDryRun', {
                  state: cacheWouldRebuild
                    ? t('healthTelemetryCacheWouldRebuild')
                    : t('healthTelemetryCacheNoRebuild'),
                })}
              </div>
            </div>
          </details>

          <IndexRebuildSection />
        </>
      )}
    </GlassCard>
    </div>
  );
}

function IndexRebuildSection() {
  const { t } = useTranslation();
  const rebuildMutation = useIndexRebuild();
  // `isPending` only disables the button after a render; a double click beats it.
  const inFlightRef = useRef(false);
  const handleRebuild = () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    rebuildMutation.mutate(true, {
      onSettled: () => {
        inFlightRef.current = false;
      },
    });
  };
  const outcome = rebuildMutation.data;
  const ftsOk = outcome?.fts?.success;
  const indexBOk = outcome?.index_b?.success;
  const warnings = outcome?.warnings ?? [];

  return (
    <div className="pt-4 border-t border-white/[0.06]" data-testid="index-rebuild-section">
      <p className="text-sm text-[var(--color-secondary)] mb-3">
        {t('indexRebuildHint')}
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={rebuildMutation.isPending}
          onClick={handleRebuild}
          data-testid="index-rebuild-button"
          data-action-state={rebuildMutation.isPending ? 'pending' : outcome?.success ? 'success' : 'idle'}
          className="li-action-btn cursor-pointer rounded-lg border border-[var(--color-gold)]/35 bg-[var(--color-gold-10)] px-4 py-2 text-sm text-[var(--color-gold)] hover:border-[var(--color-gold)]/60 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {rebuildMutation.isPending ? t('indexRebuildRunning') : t('indexRebuildAction')}
        </button>
      </div>
      {rebuildMutation.isError && (
        <p className="mt-3 text-xs text-[var(--color-coral)]" data-testid="index-rebuild-error">
          {t('indexRebuildFailed')}:{' '}
          {rebuildMutation.error instanceof Error ? rebuildMutation.error.message : String(rebuildMutation.error)}
        </p>
      )}
      {outcome && (
        <div
          className="mt-3 space-y-1 border-l-2 border-l-white/[0.12] pl-3 text-xs text-[var(--color-secondary)]"
          data-testid="index-rebuild-outcome"
        >
          <div className={outcome.success ? 'text-[var(--color-green)]' : 'text-[var(--color-coral)]'}>
            {outcome.success ? t('indexRebuildSuccess') : t('indexRebuildFailed')}
            {typeof outcome.duration_seconds === 'number' ? ` · ${outcome.duration_seconds.toFixed(2)}s` : ''}
          </div>
          <div>
            {ftsOk === true
              ? t('indexRebuildFtsOk', { count: outcome.fts?.total ?? 0 })
              : ftsOk === false
                ? t('indexRebuildFtsFailed', { reason: outcome.fts?.error ?? t('indexRebuildFailed') })
                : t('indexRebuildFtsUnknown')}
            {' · '}
            {indexBOk === true
              ? t('indexRebuildIndexBOk')
              : indexBOk === false
                ? t('indexRebuildIndexBFailed')
                : t('indexRebuildIndexBUnknown')}
          </div>
          {warnings.length > 0 && (
            <div className="text-[var(--color-amber)]" data-testid="index-rebuild-warnings">
              {warnings.join(' · ')}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function HealthIssueList({
  title,
  issues,
  tone,
  icon,
  testId,
  t,
}: {
  title: string;
  issues: HealthIssue[];
  tone: string;
  icon: string;
  testId: string;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  if (issues.length === 0) return null;
  return (
    <div className="mt-4 pt-4 border-t border-white/[0.06]" data-testid={testId}>
      <h3 className="text-sm font-medium mb-2 flex items-center gap-1.5" style={{ color: tone }}>
        <span className="material-symbols-outlined text-base">{icon}</span>
        {title}
      </h3>
      <ul className="space-y-1">
        {issues.map(({ text, labelKey }) => (
          <li key={text} className="text-sm text-[var(--color-secondary)] pl-6 break-words">
            {labelKey && <span className="mr-2 text-[var(--color-primary)]">{t(labelKey)}</span>}
            {localizeHealthMessage(text, t)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function StatusTitle({
  state,
  t,
}: {
  state: HealthState;
  t: (key: string, options?: Record<string, unknown>) => string;
}) {
  const titleKey: Record<HealthState, string> = {
    healthy: 'healthHealthy',
    attention: 'healthNeedsAttentionTitle',
    degraded: 'healthDegradedTitle',
    unavailable: 'healthUnavailable',
    loading: 'healthLoading',
    error: 'healthError',
  };
  return (
    <h2 className="text-lg font-semibold text-[var(--color-primary)]" data-testid="health-status-title">
      {t(titleKey[state])}
    </h2>
  );
}

function StatusDescription({
  state,
  t,
  data,
  needsAction,
  verifying = false,
  checks,
}: {
  state: HealthState;
  t: (key: string, options?: Record<string, unknown>) => string;
  data: HealthResponse | undefined;
  needsAction: boolean;
  /** Primary health is back but secondary checks are still running. */
  verifying?: boolean;
  checks?: { done: number; total: number };
}) {
  const descKey: Record<HealthState, string> = {
    healthy: 'healthHealthyDesc',
    attention: 'healthNeedsAttentionDesc',
    degraded: needsAction || data?.error ? 'healthDegradedActionDesc' : 'healthDegradedDesc',
    unavailable: 'healthUnavailableDesc',
    loading: 'healthLoading',
    error: 'healthErrorHint',
  };
  const isVerifying = state === 'loading' && verifying;

  return (
    <p className="text-sm text-[var(--color-secondary)] mt-1" data-testid={isVerifying ? 'health-verifying-details' : undefined}>
      {isVerifying && checks
        ? t('healthVerifyingDetails', { done: checks.done, total: checks.total })
        : t(descKey[state])}
      {(state === 'unavailable' || state === 'degraded') && data?.error && (
        <span className="block mt-1 text-xs text-[var(--color-muted)] font-mono">
          {String(data.error.message ?? '')}
        </span>
      )}
    </p>
  );
}
