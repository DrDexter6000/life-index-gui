import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  ApiClientError,
  getAskHealth,
  getOrbitCompanionConfig,
  getSystemConfig,
  getV1RemoteChannels,
  putOrbitCompanionConfig,
  putSystemConfig,
  resetOrbitConversations,
  type AskHealthData,
  type OrbitCompanionConfig,
  type OrbitReasoningEffort,
  type RemoteChannelsData,
  type SystemConfigData,
} from '@/api';
import { Band, handleSpotlightPointerMove, RuledGrid, Slab } from '@/components/surface';
import { useTranslation } from '@/hooks/useTranslation';

type CopyState = 'idle' | 'copied' | 'error';

const PRIMARY_BUTTON =
  'li-action-btn inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full border border-[var(--color-gold)]/30 bg-[var(--color-gold-10)] px-5 py-2.5 text-xs font-medium uppercase tracking-wider text-[var(--color-gold)] hover:border-[var(--color-gold)]/50 hover:text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50';
const SECONDARY_BUTTON =
  'inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full border border-[var(--color-hairline)] bg-[var(--color-ether-surface-ghost)] px-5 py-2.5 text-xs font-medium uppercase tracking-wider text-[var(--color-secondary)] transition-colors duration-300 hover:border-[var(--color-gold)]/30 hover:text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50';
const FIELD_CLASS =
  'li-ether-input w-full rounded-xl px-4 py-3 text-sm text-[var(--color-primary)] outline-none placeholder:italic placeholder:text-[var(--color-secondary)]';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isPublicLinkAuthBlocked(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.status === 403 &&
    error.code === 'PUBLIC_LINK_AUTH_BLOCKED'
  );
}

const DEFAULT_BUILTIN_ORBIT_URL = 'http://127.0.0.1:8791';

interface OrbitProviderPreset {
  id: string;
  label: string;
  provider: 'openai' | 'anthropic';
  model: string;
  baseUrl: string;
}

const ORBIT_PROVIDER_PRESETS: OrbitProviderPreset[] = [
  { id: 'deepseek', label: 'DeepSeek', provider: 'openai', model: 'deepseek-chat', baseUrl: 'https://api.deepseek.com' },
  { id: 'openai', label: 'OpenAI', provider: 'openai', model: 'gpt-4o-mini', baseUrl: '' },
  { id: 'anthropic', label: 'Anthropic', provider: 'anthropic', model: 'claude-3-5-sonnet-latest', baseUrl: '' },
  { id: 'ollama', label: 'Ollama (Local)', provider: 'openai', model: 'qwen2.5:7b', baseUrl: 'http://127.0.0.1:11434/v1' },
];

function buildExternalHarnessOnboardingPrompt(lang: string): string {
  if (lang === 'en') {
    return [
      'Please connect yourself (as an external Host Agent harness) to my local Life Index GUI (Orbit AI+).',
      '',
      '1. Read `docs/HOST_AGENT_HANDOFF.md` in the Life Index GUI repository and implement a local HTTP daemon on `http://127.0.0.1:8791` (or tell me the loopback port you bind) with exactly 2 endpoints:',
      '   - `GET /health` -> JSON `gui.host_agent.health.v1` (`running: true`, `ready: true`, `degraded: false`, `mode: "READY"`, `runtime: { kind, interface_version: "v1" }`). Never call an LLM inside `/health`.',
      '   - `POST /query/stream` -> `text/event-stream` SSE emitting `status`, `evidence`, `delta`, and `final` (`gui.host_agent.query_response.v1`, where `mode === answer.mode` and `UNGROUNDED` carries empty `evidence`).',
      '2. Data boundary (non-negotiable): NEVER read or write `Journals/`, `attachments/`, `entity_graph.yaml`, or SQLite indexes directly. Retrieve archive evidence strictly through read-only `life-index` CLI (`search --compact`, `journal get`, `brief`) or persistent `life-index` MCP (`python -m tools.mcp_projection`, excluding `fragment_add`).',
      '3. Verify `curl http://127.0.0.1:8791/health` returns `ready: true`, then tell me the URL so I can save it in `/maintenance/host-agent` (or set `LIFE_INDEX_HOST_AGENT_URL`).',
    ].join('\n');
  }
  return [
    '请把你自身（外部宿主 Agent Harness）自动配置并接入到我本机的 Life Index GUI（Orbit AI+）：',
    '',
    '1. 阅读 Life Index GUI 仓库中的 `docs/HOST_AGENT_HANDOFF.md`，在本机回环地址（默认 `http://127.0.0.1:8791`）起一个常驻 HTTP/SSE 伴生接口，严格实现 2 个端点：',
    '   - `GET /health` → 返回 `gui.host_agent.health.v1` JSON（`running: true`, `ready: true`, `degraded: false`, `mode: "READY"`, `runtime: { kind, interface_version: "v1" }`）；`/health` 严禁调用大模型。',
    '   - `POST /query/stream` → 返回 `text/event-stream` SSE，依次输出 `status`、`evidence`、`delta` 与 `final`（`gui.host_agent.query_response.v1`，保证顶层 `mode === answer.mode`，无证据时为 `UNGROUNDED` 且 `evidence` 为空）。',
    '2. 数据安全红线：严禁直接读写 `Journals/`、`attachments/`、`entity_graph.yaml` 或 SQLite 索引；所有检索必须走只读 `life-index` CLI（`search --compact` / `journal get` / `brief`）或持久 MCP（`python -m tools.mcp_projection`，严禁向搜索暴露可写的 `fragment_add`）。',
    '3. 启动后自检 `GET /health` 返回 `ready: true`，并把地址发给我，我会在 GUI 的 `/maintenance/host-agent` 中保存连接（或设置 `LIFE_INDEX_HOST_AGENT_URL`）。',
  ].join('\n');
}

function validHostAgentUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.host);
  } catch {
    return false;
  }
}

export default function HostAgentGuide() {
  const { t, lang } = useTranslation();
  const [health, setHealth] = useState<AskHealthData | null>(null);
  const [healthLoading, setHealthLoading] = useState(true);
  const [healthError, setHealthError] = useState('');
  const [config, setConfig] = useState<SystemConfigData | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configBlocked, setConfigBlocked] = useState(false);
  const [configError, setConfigError] = useState('');
  const [hostAgentUrl, setHostAgentUrl] = useState('');
  const [configSaving, setConfigSaving] = useState<'save' | 'builtin' | 'clear' | null>(null);
  const [configNotice, setConfigNotice] = useState<'saved' | 'cleared' | 'builtin_unreachable' | null>(null);
  const [clearConfirming, setClearConfirming] = useState(false);
  const [orbitConfig, setOrbitConfig] = useState<OrbitCompanionConfig | null>(null);
  const [orbitProvider, setOrbitProvider] = useState<'openai' | 'anthropic'>('openai');
  const [orbitModel, setOrbitModel] = useState('deepseek-chat');
  const [orbitBaseUrl, setOrbitBaseUrl] = useState('https://api.deepseek.com');
  const [orbitApiKey, setOrbitApiKey] = useState('');
  const [orbitReasoningEffort, setOrbitReasoningEffort] = useState<OrbitReasoningEffort>('default');
  const [orbitSaving, setOrbitSaving] = useState(false);
  const [orbitResetting, setOrbitResetting] = useState(false);
  const [orbitResetNotice, setOrbitResetNotice] = useState(false);
  const [orbitError, setOrbitError] = useState('');
  const [orbitSaved, setOrbitSaved] = useState(false);
  const [promptCopyState, setPromptCopyState] = useState<CopyState>('idle');
  const [channels, setChannels] = useState<RemoteChannelsData | null>(null);
  const [channelsLoading, setChannelsLoading] = useState(true);
  const [channelsBlocked, setChannelsBlocked] = useState(false);
  const [channelsError, setChannelsError] = useState('');

  const probeHealth = useCallback(async (): Promise<AskHealthData | null> => {
    setHealthLoading(true);
    setHealthError('');
    try {
      const nextHealth = await getAskHealth();
      setHealth(nextHealth);
      if (nextHealth.ready) {
        setConfigNotice((current) => (current === 'builtin_unreachable' ? null : current));
      }
      return nextHealth;
    } catch (error) {
      setHealthError(errorMessage(error));
      return null;
    } finally {
      setHealthLoading(false);
    }
  }, []);

  const loadOrbitConfig = useCallback(async () => {
    try {
      const cfg = await getOrbitCompanionConfig();
      setOrbitConfig(cfg);
      setOrbitProvider(cfg.provider === 'anthropic' ? 'anthropic' : 'openai');
      setOrbitModel(cfg.model || 'deepseek-chat');
      setOrbitBaseUrl(cfg.base_url || '');
      const rawEffort = (cfg.reasoning_effort || 'default').toLowerCase();
      setOrbitReasoningEffort(
        rawEffort === 'low' || rawEffort === 'medium' || rawEffort === 'high' || rawEffort === 'max'
          ? rawEffort
          : 'default',
      );
      setOrbitError('');
    } catch {
      // External third-party harnesses do not expose /config — hide the built-in form quietly.
      setOrbitConfig(null);
    }
  }, []);

  useEffect(() => {
    void probeHealth();
  }, [probeHealth]);

  useEffect(() => {
    if (config?.host_agent_configured && !configBlocked) {
      void loadOrbitConfig();
    } else {
      setOrbitConfig(null);
    }
  }, [config?.host_agent_configured, config?.host_agent_url, configBlocked, loadOrbitConfig]);

  useEffect(() => {
    let active = true;
    getSystemConfig()
      .then((result) => {
        if (!active) return;
        setConfig(result);
        setHostAgentUrl(result.host_agent_url ?? '');
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (isPublicLinkAuthBlocked(error)) setConfigBlocked(true);
        else setConfigError(errorMessage(error));
      })
      .finally(() => {
        if (active) setConfigLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    getV1RemoteChannels()
      .then((result) => {
        if (active) setChannels(result);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (isPublicLinkAuthBlocked(error)) setChannelsBlocked(true);
        else setChannelsError(errorMessage(error));
      })
      .finally(() => {
        if (active) setChannelsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function updateHostAgentUrl(
    clear: boolean,
    options: { url?: string; builtinReconnect?: boolean } = {},
  ) {
    const nextUrl = clear ? '' : (options.url ?? hostAgentUrl).trim();
    if (!clear && !validHostAgentUrl(nextUrl)) {
      setConfigError(t('hostAgentConfigInvalidUrl'));
      setConfigNotice(null);
      return;
    }

    if (!clear) setClearConfirming(false);
    setConfigSaving(clear ? 'clear' : options.builtinReconnect ? 'builtin' : 'save');
    setConfigError('');
    setConfigNotice(null);
    try {
      const result = await putSystemConfig({ host_agent_url: clear ? null : nextUrl });
      setConfig(result);
      setHostAgentUrl(result.host_agent_url ?? '');
      const probed = await probeHealth();
      if (clear) {
        setConfigNotice('cleared');
      } else if (options.builtinReconnect && (!probed || !probed.ready)) {
        setConfigNotice('builtin_unreachable');
      } else {
        setConfigNotice('saved');
      }
      if (!clear && result.host_agent_configured) {
        await loadOrbitConfig();
      } else {
        setOrbitConfig(null);
      }
    } catch (error) {
      if (isPublicLinkAuthBlocked(error)) {
        setConfigBlocked(true);
        setConfig(null);
      } else {
        setConfigError(errorMessage(error));
      }
    } finally {
      if (clear) setClearConfirming(false);
      setConfigSaving(null);
    }
  }

  function handleConfigSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void updateHostAgentUrl(false);
  }

  async function handleOrbitConfigSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedModel = orbitModel.trim();
    if (!trimmedModel) {
      setOrbitError(t('hostAgentOrbitModelRequired'));
      setOrbitSaved(false);
      return;
    }
    setOrbitSaving(true);
    setOrbitError('');
    setOrbitSaved(false);
    try {
      const updated = await putOrbitCompanionConfig({
        provider: orbitProvider,
        model: trimmedModel,
        base_url: orbitBaseUrl.trim(),
        reasoning_effort: orbitReasoningEffort,
        ...(orbitApiKey.trim() ? { api_key: orbitApiKey.trim() } : {}),
      });
      setOrbitConfig(updated);
      setOrbitProvider(updated.provider === 'anthropic' ? 'anthropic' : 'openai');
      setOrbitModel(updated.model);
      setOrbitBaseUrl(updated.base_url);
      const nextEffort = (updated.reasoning_effort || 'default').toLowerCase();
      setOrbitReasoningEffort(
        nextEffort === 'low' || nextEffort === 'medium' || nextEffort === 'high' || nextEffort === 'max'
          ? nextEffort
          : 'default',
      );
      setOrbitApiKey('');
      setOrbitSaved(true);
      setOrbitResetNotice(false);
      await probeHealth();
    } catch (error) {
      setOrbitError(errorMessage(error));
    } finally {
      setOrbitSaving(false);
    }
  }

  async function handleOrbitResetConversations() {
    setOrbitResetting(true);
    setOrbitError('');
    setOrbitResetNotice(false);
    try {
      await resetOrbitConversations();
      setOrbitResetNotice(true);
    } catch (error) {
      setOrbitError(errorMessage(error));
    } finally {
      setOrbitResetting(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="host-agent-control-plane">
      <p className="text-sm leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>
        {t('hostAgentGuideDesc')}
      </p>

      <Band
        numeral="I"
        kicker={t('hostAgentConnectionBandKicker')}
        title={t('hostAgentConnectionBandTitle')}
        headingId="host-agent-connection-heading"
        testId="host-agent-connection-band"
        action={(
          <button
            type="button"
            onClick={() => void probeHealth()}
            disabled={healthLoading}
            className={SECONDARY_BUTTON}
            style={{ fontFamily: 'var(--font-control)' }}
          >
            <span className="material-symbols-outlined text-base" aria-hidden="true">refresh</span>
            {healthLoading ? t('hostAgentHealthRechecking') : t('hostAgentRecheck')}
          </button>
        )}
      >
        <RuledGrid layout="metrics" ariaLabel={t('hostAgentHealthLabel')} testId="host-agent-health-readout">
          <HealthMetric label={t('hostAgentHealthLabel')} value={healthLoading && !health ? t('hostAgentHealthChecking') : health ? t(`hostAgentHealthState_${health.state}`) : '—'} testId="host-agent-health-state" />
          <HealthMetric label={t('hostAgentConfiguredLabel')} value={health ? t(health.configured ? 'hostAgentConfiguredYes' : 'hostAgentConfiguredNo') : '—'} />
          <HealthMetric label={t('hostAgentReadyLabel')} value={health ? t(health.ready ? 'hostAgentConfiguredYes' : 'hostAgentConfiguredNo') : '—'} />
          <HealthMetric label={t('hostAgentListenerLabel')} value={config ? t(`hostAgentListener_${config.listener_mode}`) : '—'} />
        </RuledGrid>

        {health && (
          <p className="mt-4 text-sm leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }} data-testid="host-agent-health-description">
            {t(`hostAgentHealthDesc_${health.state}`)}
          </p>
        )}
        {healthError && <ErrorBanner message={healthError} />}

        <Slab intent="stage" className="mt-6 p-6 sm:p-8" testId="host-agent-config-slab">
          {configLoading ? (
            <p className="text-sm text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>{t('hostAgentConfigLoading')}</p>
          ) : configBlocked ? (
            <DesktopOnlyNotice testId="host-agent-config-blocked" />
          ) : (
            <form onSubmit={handleConfigSubmit}>
              <label htmlFor="host-agent-url" className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                {t('hostAgentUrlLabel')}
              </label>
              <input
                id="host-agent-url"
                type="url"
                inputMode="url"
                autoComplete="url"
                value={hostAgentUrl}
                onChange={(event) => {
                  setHostAgentUrl(event.target.value);
                  setConfigNotice(null);
                }}
                placeholder={t('hostAgentUrlPlaceholder')}
                className={FIELD_CLASS}
                style={{ fontFamily: 'var(--font-order)' }}
                aria-describedby="host-agent-url-hint"
              />
              <p id="host-agent-url-hint" className="mt-2 text-xs leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>
                {t('hostAgentUrlHint')}
              </p>
              {configError && <ErrorBanner message={configError} />}
              {configNotice && (
                <p
                  className={`mt-4 text-sm ${configNotice === 'builtin_unreachable' ? 'text-[var(--color-amber)]' : 'text-[var(--color-gold)]'}`}
                  role="status"
                  data-testid="host-agent-config-notice"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  {configNotice === 'builtin_unreachable'
                    ? t('hostAgentBuiltinOrbitUnreachable')
                    : t(configNotice === 'saved' ? 'hostAgentConfigSaved' : 'hostAgentConfigCleared')}
                </p>
              )}
              <div className="mt-5 flex flex-wrap gap-3">
                <button type="submit" disabled={configSaving !== null} className={PRIMARY_BUTTON} style={{ fontFamily: 'var(--font-control)' }}>
                  <span className="material-symbols-outlined text-base" aria-hidden="true">save</span>
                  {configSaving === 'save' ? t('hostAgentConfigSaving') : t('hostAgentSaveUrlAction')}
                </button>
                <button
                  type="button"
                  data-testid="fill-builtin-orbit-url"
                  onClick={() => {
                    setHostAgentUrl(DEFAULT_BUILTIN_ORBIT_URL);
                    void updateHostAgentUrl(false, {
                      url: DEFAULT_BUILTIN_ORBIT_URL,
                      builtinReconnect: true,
                    });
                  }}
                  disabled={configSaving !== null}
                  className={SECONDARY_BUTTON}
                  style={{ fontFamily: 'var(--font-control)' }}
                >
                  <span className="material-symbols-outlined text-base" aria-hidden="true">auto_awesome</span>
                  {configSaving === 'builtin' ? t('hostAgentConfigSaving') : t('hostAgentUseBuiltinOrbit')}
                </button>
                {config?.host_agent_configured && (
                  clearConfirming ? (
                    <>
                      <button
                        type="button"
                        data-testid="confirm-clear-host-agent-config"
                        onClick={() => void updateHostAgentUrl(true)}
                        disabled={configSaving !== null}
                        className={SECONDARY_BUTTON}
                        style={{ fontFamily: 'var(--font-control)' }}
                      >
                        <span className="material-symbols-outlined text-base" aria-hidden="true">link_off</span>
                        {configSaving === 'clear' ? t('hostAgentConfigClearing') : t('hostAgentConfigClearConfirm')}
                      </button>
                      <button
                        type="button"
                        data-testid="cancel-clear-host-agent-config"
                        onClick={() => setClearConfirming(false)}
                        disabled={configSaving !== null}
                        className={SECONDARY_BUTTON}
                        style={{ fontFamily: 'var(--font-control)' }}
                      >
                        {t('hostAgentConfigClearCancel')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid="clear-host-agent-config"
                      onClick={() => setClearConfirming(true)}
                      disabled={configSaving !== null}
                      className={SECONDARY_BUTTON}
                      style={{ fontFamily: 'var(--font-control)' }}
                    >
                      <span className="material-symbols-outlined text-base" aria-hidden="true">link_off</span>
                      {t('hostAgentConfigClear')}
                    </button>
                  )
                )}
              </div>
            </form>
          )}

          {!configLoading && !configBlocked && orbitConfig && (
            <form
              onSubmit={(event) => void handleOrbitConfigSubmit(event)}
              data-testid="builtin-orbit-model-form"
              className="mt-8 border-t border-[var(--color-hairline)] pt-6"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="li-panel-kicker text-[var(--color-gold)]">
                  {t('hostAgentOrbitQuickSetupKicker')}
                </p>
                <span
                  className={`text-xs ${orbitConfig.api_key_set ? 'text-[var(--color-cyan)]' : 'text-[var(--color-muted)]'}`}
                  style={{ fontFamily: 'var(--font-order)' }}
                  data-testid="orbit-api-key-status"
                >
                  {orbitConfig.api_key_set
                    ? t('hostAgentOrbitKeySavedBadge')
                    : t('hostAgentOrbitKeyMissingBadge')}
                </span>
              </div>
              <p
                className="mt-2 text-xs leading-relaxed text-[var(--color-secondary)]"
                style={{ fontFamily: 'var(--font-narrative)' }}
              >
                {t('hostAgentOrbitQuickSetupDesc')}
              </p>

              <div className="mt-4 flex flex-wrap gap-2">
                {ORBIT_PROVIDER_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`orbit-preset-${preset.id}`}
                    onClick={() => {
                      setOrbitProvider(preset.provider);
                      setOrbitModel(preset.model);
                      setOrbitBaseUrl(preset.baseUrl);
                      setOrbitSaved(false);
                      setOrbitError('');
                    }}
                    className={SECONDARY_BUTTON}
                    style={{ fontFamily: 'var(--font-control)' }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>

              <div className="mt-5 grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="orbit-model-name"
                    className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)]"
                    style={{ fontFamily: 'var(--font-order)' }}
                  >
                    {t('hostAgentOrbitModelLabel')}
                  </label>
                  <input
                    id="orbit-model-name"
                    type="text"
                    value={orbitModel}
                    onChange={(event) => {
                      setOrbitModel(event.target.value);
                      setOrbitSaved(false);
                    }}
                    placeholder="deepseek-chat"
                    className={FIELD_CLASS}
                    style={{ fontFamily: 'var(--font-order)' }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="orbit-base-url"
                    className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)]"
                    style={{ fontFamily: 'var(--font-order)' }}
                  >
                    {t('hostAgentOrbitBaseUrlLabel')}
                  </label>
                  <input
                    id="orbit-base-url"
                    type="url"
                    inputMode="url"
                    value={orbitBaseUrl}
                    onChange={(event) => {
                      setOrbitBaseUrl(event.target.value);
                      setOrbitSaved(false);
                    }}
                    placeholder="https://api.deepseek.com"
                    className={FIELD_CLASS}
                    style={{ fontFamily: 'var(--font-order)' }}
                  />
                </div>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="orbit-api-key"
                    className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)]"
                    style={{ fontFamily: 'var(--font-order)' }}
                  >
                    {t('hostAgentOrbitApiKeyLabel')}
                  </label>
                  <input
                    id="orbit-api-key"
                    type="password"
                    autoComplete="off"
                    value={orbitApiKey}
                    onChange={(event) => {
                      setOrbitApiKey(event.target.value);
                      setOrbitSaved(false);
                    }}
                    placeholder={
                      orbitConfig.api_key_set
                        ? t('hostAgentOrbitApiKeyKeepPlaceholder')
                        : t('hostAgentOrbitApiKeyPlaceholder')
                    }
                    className={FIELD_CLASS}
                    style={{ fontFamily: 'var(--font-order)' }}
                  />
                </div>
                <div>
                  <label
                    htmlFor="orbit-reasoning-effort"
                    className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)]"
                    style={{ fontFamily: 'var(--font-order)' }}
                  >
                    {t('hostAgentOrbitReasoningLabel')}
                  </label>
                  <select
                    id="orbit-reasoning-effort"
                    data-testid="orbit-reasoning-effort-select"
                    value={orbitReasoningEffort}
                    onChange={(event) => {
                      setOrbitReasoningEffort(event.target.value as OrbitReasoningEffort);
                      setOrbitSaved(false);
                    }}
                    className={FIELD_CLASS}
                    style={{ fontFamily: 'var(--font-control)' }}
                  >
                    <option value="default" className="bg-[var(--color-void)] text-[var(--color-primary)]">
                      {t('hostAgentOrbitReasoningDefault')}
                    </option>
                    <option value="low" className="bg-[var(--color-void)] text-[var(--color-primary)]">
                      {t('hostAgentOrbitReasoningLow')}
                    </option>
                    <option value="medium" className="bg-[var(--color-void)] text-[var(--color-primary)]">
                      {t('hostAgentOrbitReasoningMedium')}
                    </option>
                    <option value="high" className="bg-[var(--color-void)] text-[var(--color-primary)]">
                      {t('hostAgentOrbitReasoningHigh')}
                    </option>
                    <option value="max" className="bg-[var(--color-void)] text-[var(--color-primary)]">
                      {t('hostAgentOrbitReasoningMax')}
                    </option>
                  </select>
                  <p className="mt-1.5 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                    {t('hostAgentOrbitReasoningHint')}
                  </p>
                </div>
              </div>

              {orbitError && <ErrorBanner message={orbitError} />}
              {orbitSaved && (
                <p
                  className="mt-4 text-sm text-[var(--color-gold)]"
                  role="status"
                  data-testid="orbit-config-saved"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  {t('hostAgentOrbitSavedNotice')}
                </p>
              )}
              {orbitResetNotice && (
                <p
                  className="mt-4 text-sm text-[var(--color-cyan)]"
                  role="status"
                  data-testid="orbit-conversations-reset"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  {t('hostAgentOrbitResetDone')}
                </p>
              )}

              <div className="mt-5 flex flex-wrap gap-3">
                <button
                  type="submit"
                  disabled={orbitSaving || orbitResetting}
                  data-action-state={orbitSaving ? 'pending' : orbitSaved ? 'success' : 'idle'}
                  className={PRIMARY_BUTTON}
                  style={{ fontFamily: 'var(--font-control)' }}
                >
                  <span className="material-symbols-outlined text-base" aria-hidden="true">
                    auto_awesome
                  </span>
                  {orbitSaving ? t('hostAgentConfigSaving') : t('hostAgentSaveModelAction')}
                </button>
                <button
                  type="button"
                  data-testid="orbit-reset-conversations-button"
                  disabled={orbitSaving || orbitResetting}
                  onClick={() => void handleOrbitResetConversations()}
                  className={SECONDARY_BUTTON}
                  style={{ fontFamily: 'var(--font-control)' }}
                >
                  <span className="material-symbols-outlined text-base" aria-hidden="true">
                    restart_alt
                  </span>
                  {orbitResetting ? t('hostAgentOrbitResetting') : t('hostAgentOrbitResetButton')}
                </button>
              </div>
            </form>
          )}
        </Slab>
      </Band>

      <Band
        numeral="II"
        kicker={t('hostAgentRemoteBandKicker')}
        title={t('hostAgentRemoteBandTitle')}
        headingId="host-agent-remote-heading"
        testId="host-agent-remote-band"
      >
        <p
          className="text-sm leading-relaxed text-[var(--color-secondary)]"
          style={{ fontFamily: 'var(--font-narrative)' }}
          data-testid="host-agent-remote-long-term-desc"
        >
          {t('hostAgentRemoteLongTermDesc')}
        </p>
        <p
          className="mt-2 text-sm leading-relaxed text-[var(--color-secondary)]"
          style={{ fontFamily: 'var(--font-narrative)' }}
          data-testid="host-agent-remote-quick-link-note"
        >
          {t('hostAgentRemoteQuickLinkNote')}
        </p>
        {channels && <ChannelCapabilities channels={channels} />}
        {channelsError && <ErrorBanner message={channelsError} />}

        <Slab intent="stage" className="mt-6 p-6 sm:p-8" testId="remote-pairing-slab" moduleStatus="planned">
          {channelsLoading ? (
            <p className="text-sm text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>{t('hostAgentChannelsLoading')}</p>
          ) : channelsBlocked ? (
            <DesktopOnlyNotice testId="remote-pairing-blocked" />
          ) : channels ? (
            <div data-testid="remote-pairing-planned">
              <p className="li-panel-kicker text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                {t('hostAgentPlannedV11Badge')}
              </p>
              <p className="mt-3 text-sm leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>
                {t('hostAgentPairingPlannedBody')}
              </p>
            </div>
          ) : (
            <p className="text-sm text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>{t('hostAgentChannelsUnavailable')}</p>
          )}
        </Slab>
      </Band>

      <Band
        numeral="III"
        kicker={t('hostAgentSetupBandKicker')}
        title={t('hostAgentSetupBandTitle')}
        headingId="host-agent-setup-heading"
        testId="host-agent-setup-band"
      >
        <RuledGrid layout="exhibits" ariaLabel={t('hostAgentSetupBandTitle')}>
          <GuideStep number="01" title={t('hostAgentGuideStepRuntimeTitle')} body={t('hostAgentGuideStepRuntimeBody')} />
          <GuideStep number="02" title={t('hostAgentGuideStepUrlTitle')} body={t('hostAgentGuideStepUrlBody')} />
          <GuideStep number="03" title={t('hostAgentGuideStepCheckTitle')} body={t('hostAgentGuideStepCheckBody')} />
        </RuledGrid>

        <Slab intent="stage" className="mt-6 p-6 sm:p-8" testId="host-agent-onboarding-slab">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div>
              <p className="li-panel-kicker text-[var(--color-gold)]">{t('hostAgentBuiltinOrbitKicker')}</p>
              <h3 className="mt-2 text-base text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-divine)' }}>
                {t('hostAgentBuiltinOrbitTitle')}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>
                {t('hostAgentBuiltinOrbitDesc')}
              </p>
              <pre
                className="mt-3 overflow-x-auto rounded-xl border border-[var(--color-hairline)] bg-[var(--color-ether-surface-ghost)] p-3 text-xs leading-relaxed text-[var(--color-primary)]"
                style={{ fontFamily: 'var(--font-order)' }}
              >
                {`# One-command launch (GUI + Backend + Built-in Orbit)\nnpm run start   # Windows: double-click Start-LifeIndex.bat`}
              </pre>
            </div>

            <div className="md:border-l md:border-[var(--color-hairline)] md:pl-6">
              <p className="li-panel-kicker text-[var(--color-cyan)]">{t('hostAgentExternalHarnessKicker')}</p>
              <h3 className="mt-2 text-base text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-divine)' }}>
                {t('hostAgentExternalHarnessTitle')}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>
                {t('hostAgentExternalHarnessDesc')}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  data-testid="copy-agent-onboarding-prompt"
                  onClick={() => {
                    const text = buildExternalHarnessOnboardingPrompt(lang);
                    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
                      setPromptCopyState('error');
                      return;
                    }
                    void navigator.clipboard.writeText(text).then(
                      () => setPromptCopyState('copied'),
                      () => setPromptCopyState('error'),
                    );
                  }}
                  className={SECONDARY_BUTTON}
                  style={{ fontFamily: 'var(--font-control)' }}
                >
                  <span className="material-symbols-outlined text-base" aria-hidden="true">content_copy</span>
                  {promptCopyState === 'copied'
                    ? t('hostAgentCopyPromptSuccess')
                    : promptCopyState === 'error'
                      ? t('hostAgentCopyPromptFailed')
                      : t('hostAgentCopyPromptButton')}
                </button>
              </div>
            </div>
          </div>
        </Slab>

        <div className="mt-8 border-t border-[var(--color-hairline)] pt-5">
          <p className="text-sm leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>
            {t('hostAgentGuideContractDesc')}
          </p>
          <code className="mt-2 block text-xs text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-order)' }}>
            docs/HOST_AGENT_HANDOFF.md
          </code>
          <Link to="/maintenance/health" className="li-text-link mt-6">
            {t('hostAgentGuideBackToHealth')}
            <span className="li-text-link-arrow" aria-hidden="true">→</span>
          </Link>
        </div>
      </Band>
    </div>
  );
}

function HealthMetric({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="li-metric min-w-0" onPointerMove={handleSpotlightPointerMove}>
      <dt className="li-panel-kicker">{label}</dt>
      <dd className="mt-3 break-words text-sm leading-relaxed text-[var(--color-primary)]" data-testid={testId} style={{ fontFamily: 'var(--font-order)' }}>
        {value}
      </dd>
    </div>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="mt-4 border-l border-[var(--color-coral)] pl-3 text-sm leading-relaxed text-[var(--color-coral)]" role="alert" style={{ fontFamily: 'var(--font-narrative)' }}>
      {message}
    </div>
  );
}

function DesktopOnlyNotice({ testId }: { testId: string }) {
  const { t } = useTranslation();
  return (
    <div data-testid={testId} role="status">
      <div className="flex items-start gap-3">
        <span className="material-symbols-outlined mt-0.5 text-xl text-[var(--color-cyan)]" aria-hidden="true">desktop_windows</span>
        <div>
          <h3 className="text-base text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-divine)' }}>{t('hostAgentDesktopOnlyTitle')}</h3>
          <p className="mt-2 text-sm leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>{t('hostAgentDesktopOnlyDesc')}</p>
        </div>
      </div>
    </div>
  );
}

function ChannelCapabilities({ channels }: { channels: RemoteChannelsData }) {
  const { t } = useTranslation();
  const tailscale = channels.tailscale_serve;
  // v1.0: the probe stays read-only. `available` is honestly false for both
  // long-term channels until the v1.1 RemoteSession ships, so the copy keys
  // off the probe itself (domain detected? serve enabled?) instead.
  const serveOff = Boolean(tailscale.https_url) && tailscale.serve_configured === false;
  return (
    <RuledGrid layout="facets" ariaLabel={t('hostAgentChannelCapabilities')} testId="remote-channel-capabilities">
      <article className="li-facet min-w-0" onPointerMove={handleSpotlightPointerMove}>
        <div className="li-facet-head">
          <h3 className="li-facet-title">Tailscale Serve</h3>
          <span className="text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>{t('hostAgentPlannedV11Badge')}</span>
        </div>
        {serveOff ? (
          <p className="text-xs leading-relaxed text-[var(--color-amber)]" style={{ fontFamily: 'var(--font-narrative)' }} data-testid="host-agent-tailscale-serve-hint">
            {t('hostAgentTailscaleServeNotConfigured')}
          </p>
        ) : (
          <p className="text-xs leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>
            {tailscale.https_url ? t('hostAgentTailscaleAvailable') : t('hostAgentTailscaleUnavailable')}
          </p>
        )}
        {tailscale.https_url && <code className="mt-2 block overflow-x-auto whitespace-nowrap text-xs text-[var(--color-cyan)]" style={{ fontFamily: 'var(--font-order)' }}>{tailscale.https_url}</code>}
        <p className="mt-2 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>PWA · Orbit AI+</p>
      </article>
      <article className="li-facet min-w-0" onPointerMove={handleSpotlightPointerMove}>
        <div className="li-facet-head">
          <h3 className="li-facet-title">Custom HTTPS</h3>
          <span className="text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>{t('hostAgentPlannedV11Badge')}</span>
        </div>
        <p className="text-xs leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>{t('hostAgentCustomHttpsDesc')}</p>
        <p className="mt-2 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>PWA · Orbit AI+</p>
      </article>
      <article className="li-facet min-w-0" onPointerMove={handleSpotlightPointerMove}>
        <div className="li-facet-head">
          <h3 className="li-facet-title">Cloudflare Quick Tunnel</h3>
          <span className="text-xs text-[var(--color-gold)]" style={{ fontFamily: 'var(--font-order)' }}>{t('hostAgentChannelV1Available')}</span>
        </div>
        <p className="text-xs leading-relaxed text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-narrative)' }}>{t('hostAgentQuickTunnelDesc')}</p>
        <p className="mt-2 text-xs text-[var(--color-coral)]" style={{ fontFamily: 'var(--font-order)' }}>{t('hostAgentQuickTunnelAiDisabled')}</p>
      </article>
    </RuledGrid>
  );
}

function GuideStep({ number, title, body }: { number: string; title: string; body: string }) {
  return (
    <article className="li-exhibit" onPointerMove={handleSpotlightPointerMove}>
      <span className="li-exhibit-no" aria-hidden="true">{number}</span>
      <h3 className="li-exhibit-title">{title}</h3>
      <p className="li-exhibit-copy">{body}</p>
    </article>
  );
}
