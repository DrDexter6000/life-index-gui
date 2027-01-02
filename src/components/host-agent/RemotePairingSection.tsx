/** Remote band: channel capabilities, one-time pairing codes and session revocation. */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { RemoteChannelsData, RemotePairRequest } from '@/api';
import { handleSpotlightPointerMove, Band, RuledGrid, Slab } from '@/components/surface';
import {
  useCreateRemotePairMutation,
  useRefreshRemoteChannels,
  useRemoteChannelsQuery,
  useRevokeRemoteSessionsMutation,
} from '@/hooks/host-agent/useHostAgentConfig';
import { useTranslation } from '@/hooks/useTranslation';
import {
  ChannelBadge,
  describeApiError,
  DesktopOnlyNotice,
  ErrorBanner,
  FIELD_CLASS,
  HealthMetric,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
  validCustomOrigin,
  type CopyState,
} from './host-agent-guide-shared';

type PairChannel = RemotePairRequest['channel'];

const CODE_TTL_OPTIONS = [60, 120, 300, 600] as const;

/** The shared pairing state could not be used, so nothing was saved. */
const REMOTE_STATE_MESSAGE_KEYS: Record<string, string> = {
  REMOTE_STATE_READ_FAILED: 'hostAgentRemoteStateReadFailed',
  REMOTE_STATE_CORRUPT: 'hostAgentRemoteStateCorrupt',
  REMOTE_STATE_WRITE_FAILED: 'hostAgentRemoteStateWriteFailed',
  REMOTE_STATE_LOCK_TIMEOUT: 'hostAgentRemoteStateLockTimeout',
};

// Loading channels saves nothing, and may follow a pairing that did succeed.
const CHANNELS_ERROR_MESSAGE_KEYS: Record<string, string> = {
  REMOTE_STATE_READ_FAILED: 'hostAgentRemoteStateUnavailable',
  REMOTE_STATE_CORRUPT: 'hostAgentRemoteStateCorrupt',
  REMOTE_STATE_LOCK_TIMEOUT: 'hostAgentRemoteStateUnavailable',
};

const PAIR_ERROR_MESSAGE_KEYS: Record<string, string> = {
  ...REMOTE_STATE_MESSAGE_KEYS,
  TAILSCALE_UNAVAILABLE: 'hostAgentPairBlockedNoTailscale',
  TAILSCALE_SERVE_NOT_CONFIGURED: 'hostAgentPairBlockedServeOff',
  INVALID_ORIGIN: 'hostAgentCustomOriginInvalid',
};

export function RemotePairingSection() {
  const { t } = useTranslation();
  const channelsQuery = useRemoteChannelsQuery();
  const channels = channelsQuery.data?.channels ?? null;
  const channelsBlocked = channelsQuery.data?.blocked ?? false;

  return (
    <Band
      numeral="II"
      kicker={t('hostAgentRemoteBandKicker')}
      title={t('hostAgentRemoteBandTitle')}
      headingId="host-agent-remote-heading"
      testId="host-agent-remote-band"
    >
      <p
        className="text-sm leading-relaxed text-[var(--color-secondary)] font-narrative"
        data-testid="host-agent-remote-long-term-desc"
      >
        {t('hostAgentRemoteLongTermDesc')}
      </p>
      <p
        className="mt-2 text-sm leading-relaxed text-[var(--color-secondary)] font-narrative"
        data-testid="host-agent-remote-quick-link-note"
      >
        {t('hostAgentRemoteQuickLinkNote')}
      </p>
      {channels && <ChannelCapabilities channels={channels} />}
      {/* A failed refresh keeps the last known channels and raises the error beside them. */}
      {channelsQuery.error && (
        <ErrorBanner message={describeApiError(channelsQuery.error, CHANNELS_ERROR_MESSAGE_KEYS, t)} />
      )}

      <Slab intent="stage" className="mt-6 p-6 sm:p-8" testId="remote-pairing-slab">
        {channelsQuery.isPending ? (
          <p className="text-sm text-[var(--color-muted)] font-order">{t('hostAgentChannelsLoading')}</p>
        ) : channelsBlocked ? (
          <DesktopOnlyNotice testId="remote-pairing-blocked" />
        ) : channels ? (
          <RemotePairingWorkbench channels={channels} />
        ) : (
          <p className="text-sm text-[var(--color-secondary)] font-narrative">{t('hostAgentChannelsUnavailable')}</p>
        )}
      </Slab>
    </Band>
  );
}

/** A Tailscale domain answers, but `tailscale serve` is not forwarding yet. */
function isTailscaleServeOff(tailscale: RemoteChannelsData['tailscale_serve']): boolean {
  return Boolean(tailscale.https_url) && tailscale.serve_configured === false;
}

function ChannelCapabilities({ channels }: { channels: RemoteChannelsData }) {
  const { t } = useTranslation();
  const tailscale = channels.tailscale_serve;
  const serveOff = !tailscale.available && isTailscaleServeOff(tailscale);
  return (
    <RuledGrid layout="facets" ariaLabel={t('hostAgentChannelCapabilities')} testId="remote-channel-capabilities">
      <article className="li-facet min-w-0" onPointerMove={handleSpotlightPointerMove}>
        <div className="li-facet-head">
          <h3 className="li-facet-title">Tailscale Serve</h3>
          {tailscale.available ? (
            <span className="flex gap-2">
              <ChannelBadge tone="text-[var(--color-cyan)]">{t('hostAgentChannelReady')}</ChannelBadge>
              {tailscale.recommended && (
                <ChannelBadge tone="text-[var(--color-gold)]">{t('hostAgentChannelRecommended')}</ChannelBadge>
              )}
            </span>
          ) : serveOff ? (
            <ChannelBadge tone="text-[var(--color-amber)]">{t('hostAgentChannelServeOff')}</ChannelBadge>
          ) : (
            <ChannelBadge tone="text-[var(--color-muted)]">{t('hostAgentChannelNotDetected')}</ChannelBadge>
          )}
        </div>
        {serveOff ? (
          <p className="text-xs leading-relaxed text-[var(--color-amber)] font-narrative" data-testid="host-agent-tailscale-serve-hint">
            {t('hostAgentTailscaleServeNotConfigured')}
          </p>
        ) : (
          <p className="text-xs leading-relaxed text-[var(--color-secondary)] font-narrative">
            {tailscale.available ? t('hostAgentTailscaleAvailable') : t('hostAgentTailscaleUnavailable')}
          </p>
        )}
        {tailscale.https_url && <code className="mt-2 block overflow-x-auto whitespace-nowrap text-xs text-[var(--color-cyan)] font-order">{tailscale.https_url}</code>}
        <p className="mt-2 text-xs text-[var(--color-muted)] font-order">PWA · Orbit AI+</p>
      </article>
      <article className="li-facet min-w-0" onPointerMove={handleSpotlightPointerMove}>
        <div className="li-facet-head">
          <h3 className="li-facet-title">Custom HTTPS</h3>
          {channels.custom_https.available ? (
            <ChannelBadge tone="text-[var(--color-cyan)]">{t('hostAgentChannelAvailable')}</ChannelBadge>
          ) : (
            <ChannelBadge tone="text-[var(--color-muted)]">{t('hostAgentChannelUnavailable')}</ChannelBadge>
          )}
        </div>
        <p className="text-xs leading-relaxed text-[var(--color-secondary)] font-narrative">{t('hostAgentCustomHttpsDesc')}</p>
        <p className="mt-2 text-xs text-[var(--color-muted)] font-order">PWA · Orbit AI+</p>
      </article>
      <article className="li-facet min-w-0" onPointerMove={handleSpotlightPointerMove}>
        <div className="li-facet-head">
          <h3 className="li-facet-title">Cloudflare Quick Tunnel</h3>
          <ChannelBadge tone="text-[var(--color-gold)]">{t('hostAgentChannelTemporary')}</ChannelBadge>
        </div>
        <p className="text-xs leading-relaxed text-[var(--color-secondary)] font-narrative">{t('hostAgentQuickTunnelDesc')}</p>
        <p className="mt-2 text-xs text-[var(--color-coral)] font-order">{t('hostAgentQuickTunnelAiDisabled')}</p>
      </article>
    </RuledGrid>
  );
}

function RemotePairingWorkbench({ channels }: { channels: RemoteChannelsData }) {
  const { t, lang } = useTranslation();
  const refreshChannels = useRefreshRemoteChannels();
  const pair = useCreateRemotePairMutation();
  const revoke = useRevokeRemoteSessionsMutation();
  const tailscale = channels.tailscale_serve;
  // Mounted only once channels have loaded, so the initial pick is informed
  // and later refreshes never override the user's choice.
  const [channel, setChannel] = useState<PairChannel>(() =>
    tailscale.available === true ? 'tailscale_serve' : 'custom_https',
  );
  const [codeTtl, setCodeTtl] = useState<number>(120);
  const [customOrigin, setCustomOrigin] = useState('');
  const [originRejected, setOriginRejected] = useState(false);
  // Covers the channel refresh too, which the mutations do not.
  const [busy, setBusy] = useState<'pair' | 'revoke' | null>(null);
  const [pairExpired, setPairExpired] = useState(false);
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const copyResetTimerRef = useRef<number | null>(null);
  const [revokeConfirming, setRevokeConfirming] = useState(false);

  const pairResult = pair.data ?? null;
  const revokeResult = revoke.data ?? null;
  const pairError = originRejected
    ? t('hostAgentCustomOriginInvalid')
    : pair.error ? describeApiError(pair.error, PAIR_ERROR_MESSAGE_KEYS, t) : '';
  const revokeError = revoke.error ? describeApiError(revoke.error, REMOTE_STATE_MESSAGE_KEYS, t) : '';

  useEffect(() => {
    if (!pairResult) {
      setPairExpired(false);
      return;
    }
    const remainingMs = pairResult.expires_at * 1000 - Date.now();
    if (remainingMs <= 0) {
      setPairExpired(true);
      void refreshChannels();
      return;
    }
    setPairExpired(false);
    const timer = window.setTimeout(() => {
      setPairExpired(true);
      void refreshChannels();
    }, remainingMs);
    return () => window.clearTimeout(timer);
  }, [pairResult, refreshChannels]);

  useEffect(() => () => {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
    }
  }, []);

  const blockedKey =
    channel !== 'tailscale_serve' || tailscale.available
      ? null
      : isTailscaleServeOff(tailscale)
        ? 'hostAgentPairBlockedServeOff'
        : 'hostAgentPairBlockedNoTailscale';

  function clearPairError() {
    setOriginRejected(false);
    // A failed pairing holds no code, so resetting drops only the error.
    if (pair.isError) pair.reset();
  }

  async function handlePair(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blockedKey) return;
    const origin = customOrigin.trim();
    if (channel === 'custom_https' && !validCustomOrigin(origin)) {
      setOriginRejected(true);
      return;
    }
    setBusy('pair');
    setOriginRejected(false);
    setCopyState('idle');
    if (revoke.isSuccess) revoke.reset();
    try {
      await pair.mutateAsync({
        channel,
        custom_origin: channel === 'custom_https' ? origin : null,
        code_ttl_seconds: codeTtl,
      });
      await refreshChannels();
    } catch {
      // Shown from `pair.error`; a blocked listener replaces the workbench.
    } finally {
      setBusy(null);
    }
  }

  async function handleRevoke() {
    setBusy('revoke');
    try {
      await revoke.mutateAsync();
      if (pair.isSuccess) pair.reset();
      setCopyState('idle');
      await refreshChannels();
    } catch {
      // Shown from `revoke.error`; a blocked listener replaces the workbench.
    } finally {
      setRevokeConfirming(false);
      setBusy(null);
    }
  }

  function handleCopyPairingUrl(url: string) {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      setCopyState('error');
      return;
    }
    void navigator.clipboard.writeText(url).then(
      () => {
        setCopyState('copied');
        copyResetTimerRef.current = window.setTimeout(() => {
          setCopyState('idle');
          copyResetTimerRef.current = null;
        }, 2500);
      },
      () => setCopyState('error'),
    );
  }

  const labelClass = 'mb-2 block text-xs uppercase tracking-wider text-[var(--color-muted)]';
  const optionClass = 'bg-[var(--color-void)] text-[var(--color-primary)]';

  return (
    <div data-testid="remote-pairing-workbench">
      <RuledGrid
        layout="metrics"
        ariaLabel={t('hostAgentSessionSummaryLabel')}
        testId="remote-session-summary"
      >
        <HealthMetric
          label={t('hostAgentActiveCodesLabel')}
          value={String(channels.session_summary?.active_codes ?? '—')}
          testId="remote-active-codes"
        />
        <HealthMetric
          label={t('hostAgentActiveSessionsLabel')}
          value={String(channels.session_summary?.active_sessions ?? '—')}
          testId="remote-active-sessions"
        />
      </RuledGrid>

      <form onSubmit={(event) => void handlePair(event)} noValidate className="mt-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="remote-pair-channel" className={`${labelClass} font-order`}>
              {t('hostAgentChannelLabel')}
            </label>
            <select
              id="remote-pair-channel"
              value={channel}
              onChange={(event) => {
                setChannel(event.target.value as PairChannel);
                clearPairError();
              }}
              disabled={busy !== null}
              className={`${FIELD_CLASS} font-control`}
            >
              <option value="tailscale_serve" className={optionClass}>Tailscale Serve</option>
              <option value="custom_https" className={optionClass}>Custom HTTPS</option>
            </select>
          </div>
          <div>
            <label htmlFor="remote-code-ttl" className={`${labelClass} font-order`}>
              {t('hostAgentCodeTtlLabel')}
            </label>
            <select
              id="remote-code-ttl"
              value={codeTtl}
              onChange={(event) => setCodeTtl(Number(event.target.value))}
              disabled={busy !== null}
              className={`${FIELD_CLASS} font-control`}
            >
              {CODE_TTL_OPTIONS.map((seconds) => (
                <option key={seconds} value={seconds} className={optionClass}>
                  {t('hostAgentCodeTtlSeconds', { seconds })}
                </option>
              ))}
            </select>
          </div>
        </div>

        {channel === 'custom_https' && (
          <div className="mt-4">
            <label htmlFor="remote-custom-origin" className={`${labelClass} font-order`}>
              {t('hostAgentCustomOriginLabel')}
            </label>
            <input
              id="remote-custom-origin"
              type="url"
              inputMode="url"
              autoComplete="off"
              value={customOrigin}
              onChange={(event) => {
                setCustomOrigin(event.target.value);
                clearPairError();
              }}
              placeholder="https://journal.example.com"
              className={`${FIELD_CLASS} font-order`}
            />
          </div>
        )}

        {blockedKey && (
          <p className="mt-4 text-sm leading-relaxed text-[var(--color-amber)] font-narrative" data-testid="remote-tailscale-guard">
            {t(blockedKey)}
          </p>
        )}
        {pairError && <ErrorBanner message={pairError} />}

        <div className="mt-5 flex flex-wrap gap-3">
          <button
            type="submit"
            disabled={busy !== null || blockedKey !== null}
            className={`${PRIMARY_BUTTON} font-control`}
          >
            <span className="material-symbols-outlined text-base" aria-hidden="true">qr_code_2</span>
            {busy === 'pair' ? t('hostAgentPairGenerating') : t('hostAgentPairGenerate')}
          </button>
        </div>
      </form>

      {pairResult && (
        <div className="mt-6 grid gap-6 border-t border-[var(--color-hairline)] pt-6 md:grid-cols-[auto_1fr]" data-testid="remote-pair-result">
          {pairExpired ? (
            <div
              className="mx-auto flex h-48 w-48 flex-col items-center justify-center rounded-xl border border-[var(--color-amber)]/35 bg-[var(--color-ether-surface-ghost)] px-4 text-center"
              data-testid="remote-pair-expired"
              role="status"
            >
              <span className="material-symbols-outlined text-2xl text-[var(--color-amber)]" aria-hidden="true">
                schedule
              </span>
              <p className="mt-2 text-xs leading-relaxed text-[var(--color-amber)] font-narrative">
                {t('hostAgentPairExpired')}
              </p>
            </div>
          ) : (
            <img
              src={pairResult.qr_data_url}
              alt={t('hostAgentPairQrAlt')}
              className="mx-auto h-48 w-48 rounded-xl border border-[var(--color-hairline)]"
            />
          )}
          <div className="min-w-0">
            <p className="text-sm leading-relaxed text-[var(--color-secondary)] font-narrative">
              {pairExpired
                ? t('hostAgentPairExpired')
                : t(pairResult.channel === 'custom_https' ? 'hostAgentPairScanHintCustom' : 'hostAgentPairScanHint')}
            </p>
            <p className="li-panel-kicker mt-4">{t('hostAgentPairUrlLabel')}</p>
            <code
              className={`mt-1 block break-all text-xs ${pairExpired ? 'text-[var(--color-muted)] line-through' : 'text-[var(--color-cyan)]'} font-order`}
            >
              {pairResult.pairing_url}
            </code>
            {!pairExpired && (
              <button
                type="button"
                onClick={() => handleCopyPairingUrl(pairResult.pairing_url)}
                className={`${SECONDARY_BUTTON} mt-3 font-control`}
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">content_copy</span>
                {copyState === 'copied' ? t('hostAgentPairUrlCopied') : t('hostAgentPairUrlCopy')}
              </button>
            )}
            {copyState === 'error' && !pairExpired && <ErrorBanner message={t('hostAgentPairUrlCopyFailed')} />}
            <dl className="mt-4 grid gap-2 text-xs font-order">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="text-[var(--color-secondary)]">{t('hostAgentOneTimeCodeLabel')}</dt>
                <dd className="break-all text-[var(--color-primary)]" data-testid="remote-one-time-code">{pairResult.one_time_code}</dd>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="text-[var(--color-secondary)]">{t('hostAgentExpiresLabel')}</dt>
                <dd className="text-[var(--color-primary)]">
                  {new Date(pairResult.expires_at * 1000).toLocaleTimeString(lang === 'en' ? 'en-US' : 'zh-CN')}
                </dd>
              </div>
            </dl>
            <p className="mt-2 text-xs text-[var(--color-muted)] font-order">
              {t('hostAgentPairCodeLifetimeNote', { seconds: pairResult.code_ttl_seconds })}
            </p>
            <p className="mt-3 text-xs leading-relaxed text-[var(--color-amber)] font-narrative">
              {t('hostAgentPairListenerNote')}
            </p>
          </div>
        </div>
      )}

      <div className="mt-8 border-t border-[var(--color-hairline)] pt-6">
        <p className="text-xs leading-relaxed text-[var(--color-secondary)] font-narrative">
          {t('hostAgentRevokeDesc')}
        </p>
        {revokeError && <ErrorBanner message={revokeError} />}
        {revokeResult && (
          <p className="mt-4 text-sm text-[var(--color-gold)] font-order" role="status" data-testid="remote-codes-revoked">
            {t('hostAgentRevokeSuccess', {
              codes: revokeResult.revoked_codes,
              sessions: revokeResult.revoked_sessions,
            })}
          </p>
        )}
        <div className="mt-4 flex flex-wrap gap-3">
          {revokeConfirming ? (
            <>
              <button
                type="button"
                data-testid="confirm-remote-revoke-all"
                onClick={() => void handleRevoke()}
                disabled={busy !== null}
                className={`${SECONDARY_BUTTON} font-control`}
              >
                <span className="material-symbols-outlined text-base" aria-hidden="true">block</span>
                {busy === 'revoke' ? t('hostAgentRevoking') : t('hostAgentRevokeConfirm')}
              </button>
              <button
                type="button"
                data-testid="cancel-remote-revoke-all"
                onClick={() => setRevokeConfirming(false)}
                disabled={busy !== null}
                className={`${SECONDARY_BUTTON} font-control`}
              >
                {t('hostAgentRevokeCancel')}
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="remote-revoke-all"
              onClick={() => setRevokeConfirming(true)}
              disabled={busy !== null}
              className={`${SECONDARY_BUTTON} font-control`}
            >
              <span className="material-symbols-outlined text-base" aria-hidden="true">block</span>
              {t('hostAgentRevokeAll')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
