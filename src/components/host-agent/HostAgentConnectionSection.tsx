/** Connection band: runtime health readout and the saved `host_agent_url`. */
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useIsMutating } from '@tanstack/react-query';
import { Band, RuledGrid, Slab } from '@/components/surface';
import {
  hostAgentConfigKeys,
  useAskHealthQuery,
  useSaveHostAgentUrlMutation,
  useSystemConfigQuery,
} from '@/hooks/host-agent/useHostAgentConfig';
import { useTranslation } from '@/hooks/useTranslation';
import {
  DesktopOnlyNotice,
  ErrorBanner,
  errorMessage,
  FIELD_CLASS,
  HealthMetric,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  validHostAgentUrl,
} from './host-agent-guide-shared';

const DEFAULT_BUILTIN_ORBIT_URL = 'http://127.0.0.1:8791';

/** `children` render inside the config slab, below the address form. */
export function HostAgentConnectionSection({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  const healthQuery = useAskHealthQuery();
  const configQuery = useSystemConfigQuery();
  const health = healthQuery.data;
  const healthLoading = healthQuery.isFetching;
  const healthError = !healthLoading && healthQuery.error ? errorMessage(healthQuery.error) : '';
  const probedAt = healthQuery.dataUpdatedAt;
  const config = configQuery.data;
  const configLoading = configQuery.isPending;
  const configBlocked = config === null;

  // null until the user types or a save lands; the loaded address shows meanwhile.
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [configNotice, setConfigNotice] = useState<'saved' | 'cleared' | 'builtin_unreachable' | null>(null);
  const [clearConfirming, setClearConfirming] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const save = useSaveHostAgentUrlMutation((stored) => setUrlDraft(stored.host_agent_url ?? ''));
  const isOrbitMutating = useIsMutating({ mutationKey: hostAgentConfigKeys.orbitMutation() }) > 0;

  const hostAgentUrl = urlDraft ?? config?.host_agent_url ?? '';
  const configSaving = !save.isPending
    ? null
    : save.variables.hostAgentUrl === null
      ? 'clear'
      : save.variables.builtinReconnect ? 'builtin' : 'save';
  const controlsLocked = configSaving !== null || isOrbitMutating;
  const configError = configSaving
    ? ''
    : submitError || (configQuery.error ? errorMessage(configQuery.error) : '');

  // "Built-in Orbit is unreachable" is over as soon as any probe finds it ready.
  useEffect(() => {
    if (health?.ready) {
      setConfigNotice((current) => (current === 'builtin_unreachable' ? null : current));
    }
  }, [health?.ready, probedAt]);

  async function updateHostAgentUrl(
    clear: boolean,
    options: { url?: string; builtinReconnect?: boolean } = {},
  ) {
    if (controlsLocked) return;
    const nextUrl = clear ? '' : (options.url ?? hostAgentUrl).trim();
    if (!clear && !validHostAgentUrl(nextUrl)) {
      setSubmitError(t('hostAgentConfigInvalidUrl'));
      setConfigNotice(null);
      return;
    }

    if (!clear) setClearConfirming(false);
    setSubmitError('');
    setConfigNotice(null);
    try {
      const { health: probed } = await save.mutateAsync({
        hostAgentUrl: clear ? null : nextUrl,
        builtinReconnect: options.builtinReconnect,
      });
      if (clear) {
        setConfigNotice('cleared');
      } else if (options.builtinReconnect && !probed?.ready) {
        setConfigNotice('builtin_unreachable');
      } else {
        setConfigNotice('saved');
      }
    } catch (error) {
      // A blocked listener swaps this form for the desktop-only notice instead.
      setSubmitError(errorMessage(error));
    } finally {
      if (clear) setClearConfirming(false);
    }
  }

  function handleConfigSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void updateHostAgentUrl(false);
  }

  return (
    <Band
      numeral="I"
      kicker={t('hostAgentConnectionBandKicker')}
      title={t('hostAgentConnectionBandTitle')}
      headingId="host-agent-connection-heading"
      testId="host-agent-connection-band"
      action={(
        <button
          type="button"
          onClick={() => void healthQuery.refetch()}
          disabled={healthLoading}
          className={`${SECONDARY_BUTTON} font-control`}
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
        <p className="mt-4 text-sm leading-relaxed text-[var(--color-secondary)] font-narrative" data-testid="host-agent-health-description">
          {t(`hostAgentHealthDesc_${health.state}`)}
        </p>
      )}
      {healthError && <ErrorBanner message={healthError} />}

      <Slab intent="stage" className="mt-6 p-6 sm:p-8" testId="host-agent-config-slab">
        {configLoading ? (
          <p className="text-sm text-[var(--color-muted)] font-order">{t('hostAgentConfigLoading')}</p>
        ) : configBlocked ? (
          <DesktopOnlyNotice testId="host-agent-config-blocked" />
        ) : (
          <form onSubmit={handleConfigSubmit}>
            <label htmlFor="host-agent-url" className="mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)] font-order">
              {t('hostAgentUrlLabel')}
            </label>
            <input
              id="host-agent-url"
              type="url"
              inputMode="url"
              autoComplete="url"
              value={hostAgentUrl}
              onChange={(event) => {
                setUrlDraft(event.target.value);
                setConfigNotice(null);
              }}
              placeholder={t('hostAgentUrlPlaceholder')}
              className={`${FIELD_CLASS} font-order`}
              aria-describedby="host-agent-url-hint"
            />
            <p id="host-agent-url-hint" className="mt-2 text-xs leading-relaxed text-[var(--color-secondary)] font-narrative">
              {t('hostAgentUrlHint')}
            </p>
            {configError && <ErrorBanner message={configError} />}
            {configNotice && (
              <p
                className={`mt-4 text-sm ${configNotice === 'builtin_unreachable' ? 'text-[var(--color-amber)]' : 'text-[var(--color-gold)]'} font-order`}
                role="status"
                data-testid="host-agent-config-notice"
              >
                {configNotice === 'builtin_unreachable'
                  ? t('hostAgentBuiltinOrbitUnreachable')
                  : t(configNotice === 'saved' ? 'hostAgentConfigSaved' : 'hostAgentConfigCleared')}
              </p>
            )}
            <div className="mt-5 flex flex-wrap gap-3">
              <button type="submit" disabled={controlsLocked} className={`${PRIMARY_BUTTON} font-control`}>
                <span className="material-symbols-outlined text-base" aria-hidden="true">save</span>
                {configSaving === 'save' ? t('hostAgentConfigSaving') : t('hostAgentSaveUrlAction')}
              </button>
              <button
                type="button"
                data-testid="fill-builtin-orbit-url"
                onClick={() => {
                  setUrlDraft(DEFAULT_BUILTIN_ORBIT_URL);
                  void updateHostAgentUrl(false, {
                    url: DEFAULT_BUILTIN_ORBIT_URL,
                    builtinReconnect: true,
                  });
                }}
                disabled={controlsLocked}
                className={`${SECONDARY_BUTTON} font-control`}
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
                      disabled={controlsLocked}
                      className={`${SECONDARY_BUTTON} font-control`}
                    >
                      <span className="material-symbols-outlined text-base" aria-hidden="true">link_off</span>
                      {configSaving === 'clear' ? t('hostAgentConfigClearing') : t('hostAgentConfigClearConfirm')}
                    </button>
                    <button
                      type="button"
                      data-testid="cancel-clear-host-agent-config"
                      onClick={() => setClearConfirming(false)}
                      disabled={controlsLocked}
                      className={`${SECONDARY_BUTTON} font-control`}
                    >
                      {t('hostAgentConfigClearCancel')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    data-testid="clear-host-agent-config"
                    onClick={() => setClearConfirming(true)}
                    disabled={controlsLocked}
                    className={`${SECONDARY_BUTTON} font-control`}
                  >
                    <span className="material-symbols-outlined text-base" aria-hidden="true">link_off</span>
                    {t('hostAgentConfigClear')}
                  </button>
                )
              )}
            </div>
          </form>
        )}

        {children}
      </Slab>
    </Band>
  );
}
