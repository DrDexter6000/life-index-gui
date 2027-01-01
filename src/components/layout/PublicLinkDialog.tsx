import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { publicLinkAPI, type PublicLinkStatus } from '@/lib/api-client';
import { useTranslation } from '@/hooks/useTranslation';

interface PublicLinkDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

const PHASE_MESSAGE_KEYS: Record<string, string> = {
  queued: 'publicLinkPhaseQueued',
  launching: 'publicLinkPhaseLaunching',
  waiting_for_tunnel: 'publicLinkPhaseWaitingForTunnel',
  ready: 'publicLinkPhaseReady',
  failed: 'publicLinkPhaseFailed',
};

const ERROR_MESSAGE_KEYS: Record<string, string> = {
  PUBLIC_LINK_START_TIMEOUT: 'publicLinkErrorTimeout',
  PUBLIC_LINK_CLOUDFLARED_MISSING: 'publicLinkErrorCloudflaredMissing',
  PUBLIC_LINK_SCRIPT_MISSING: 'publicLinkErrorScriptMissing',
  PUBLIC_LINK_POWERSHELL_MISSING: 'publicLinkErrorPowershellMissing',
  PUBLIC_LINK_OUTPUT_INVALID: 'publicLinkErrorOutputInvalid',
  PUBLIC_LINK_OPS_DISABLED: 'publicLinkErrorOpsDisabled',
  PUBLIC_LINK_START_FAILED: 'publicLinkErrorStartFailed',
};

const EMPTY_STATUS: PublicLinkStatus = {
  running: false,
  tunnelUrl: null,
  oneTimeUrl: null,
  qrDataUrl: null,
  frontendUrl: null,
  logDir: null,
  processes: [],
  startedAt: null,
  warnings: [],
  starting: false,
  startJobId: null,
  phase: null,
  message: null,
  error: null,
};

export function PublicLinkDialog({ isOpen, onClose }: PublicLinkDialogProps) {
  const { t } = useTranslation();
  const [acknowledged, setAcknowledged] = useState(false);
  const [status, setStatus] = useState<PublicLinkStatus>(EMPTY_STATUS);
  const [loading, setLoading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eventsControllerRef = useRef<AbortController | null>(null);
  const startEpochRef = useRef(0);

  const stopEventsStream = useCallback(() => {
    eventsControllerRef.current?.abort();
    eventsControllerRef.current = null;
  }, []);

  const errorTextFor = useCallback((errorInfo: PublicLinkStatus['error'] | null | undefined): string => {
    const key = errorInfo?.code ? ERROR_MESSAGE_KEYS[errorInfo.code] : undefined;
    if (key) return t(key);
    return errorInfo?.message || t('publicLinkStartFailed');
  }, [t]);

  const subscribeToEvents = useCallback(async (epoch: number) => {
    stopEventsStream();
    const controller = new AbortController();
    eventsControllerRef.current = controller;
    try {
      for await (const event of publicLinkAPI.events({ signal: controller.signal })) {
        if (startEpochRef.current !== epoch) break;
        setStatus(event.data);
        if (event.type === 'error' || event.data.error) {
          setError(errorTextFor(event.data.error));
          break;
        }
        if (event.type === 'ready' || event.data.running || !event.data.starting) {
          break;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const code = typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
      const mappedKey = ERROR_MESSAGE_KEYS[code];
      setError(mappedKey ? t(mappedKey) : err instanceof Error ? err.message : t('publicLinkStartFailed'));
    } finally {
      if (eventsControllerRef.current === controller) {
        eventsControllerRef.current = null;
      }
    }
  }, [errorTextFor, stopEventsStream, t]);

  useEffect(() => {
    if (!isOpen) return;

    let cancelled = false;
    const epoch = startEpochRef.current;
    setError(null);
    publicLinkAPI.getStatus()
      .then((nextStatus) => {
        if (cancelled) return;
        setStatus((current) => (current.running ? current : nextStatus));
        if (nextStatus.starting && !nextStatus.running && startEpochRef.current === epoch) {
          void subscribeToEvents(epoch);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : t('publicLinkStatusFailed');
        setError(message);
      });

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      cancelled = true;
      document.removeEventListener('keydown', handleKeyDown);
      stopEventsStream();
    };
  }, [isOpen, onClose, stopEventsStream, subscribeToEvents, t]);

  if (!isOpen) return null;

  const oneTimeCode = status.oneTimeCode ?? status.one_time_code ?? null;
  const expiresAt = status.expiresAt ?? status.expires_at ?? null;
  const generating = status.starting || (loading && !status.running);
  const phaseKey = status.phase ? PHASE_MESSAGE_KEYS[status.phase] : undefined;
  const progressText = phaseKey ? t(phaseKey) : t('publicLinkProgressWaiting');
  const statusErrorKey = status.error?.code ? ERROR_MESSAGE_KEYS[status.error.code] : undefined;
  const statusErrorText = status.error
    ? (statusErrorKey ? t(statusErrorKey) : status.error.message)
    : null;
  const errorText = error ?? statusErrorText;

  async function handleStart() {
    if (!acknowledged) return;
    stopEventsStream();
    const epoch = ++startEpochRef.current;
    setLoading(true);
    setError(null);
    try {
      const nextStatus = await publicLinkAPI.start({ acceptRisk: true });
      if (startEpochRef.current !== epoch) {
        if (nextStatus.starting || nextStatus.running) {
          try {
            const stopped = await publicLinkAPI.stop();
            setStatus(stopped);
          } catch (stopErr) {
            setStatus(nextStatus);
            setError(stopErr instanceof Error ? stopErr.message : t('publicLinkStopFailed'));
          }
        }
        return;
      }
      setStatus(nextStatus);
      if (!nextStatus.starting) {
        if (nextStatus.error) setError(errorTextFor(nextStatus.error));
        return;
      }
      await subscribeToEvents(epoch);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const code = typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
      const mappedKey = ERROR_MESSAGE_KEYS[code];
      setError(mappedKey ? t(mappedKey) : err instanceof Error ? err.message : t('publicLinkStartFailed'));
    } finally {
      setLoading(false);
    }
  }

  async function handleStop() {
    if (stopping) return;
    startEpochRef.current += 1;
    stopEventsStream();
    setStopping(true);
    setError(null);
    try {
      const nextStatus = await publicLinkAPI.stop();
      setStatus(nextStatus);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('publicLinkStopFailed'));
    } finally {
      setStopping(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[180] flex items-center justify-center px-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/60"
        aria-label={t('publicLinkClose')}
        onClick={onClose}
      />
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t('publicLinkTitle')}
        className="relative z-[181] max-h-[90dvh] w-full max-w-[480px] overflow-y-auto rounded-2xl border border-white/[0.1] bg-[var(--color-ether-panel)] p-6 shadow-[0_22px_80px_rgba(0,0,0,0.55)] backdrop-blur-md"
      >
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-[var(--color-primary)]">
              {t('publicLinkTitle')}
            </h2>
            <p className="mt-1 text-sm text-[var(--color-secondary)]">
              {t('publicLinkSubtitle')}
            </p>
          </div>
          <button
            type="button"
            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full text-[var(--color-secondary)] transition-colors hover:bg-white/[0.06] hover:text-[var(--color-primary)]"
            aria-label={t('publicLinkClose')}
            onClick={onClose}
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <div className="space-y-3 border-y border-white/[0.08] py-4">
          <p className="border-l-2 border-[var(--color-amber)]/65 pl-3 text-sm leading-relaxed text-[var(--color-primary)]">
            {t('publicLinkRiskBody')}
          </p>
          <p className="text-xs leading-relaxed text-[var(--color-secondary)]">
            {t('publicLinkPrerequisites')}
          </p>
        </div>

        <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm text-[var(--color-secondary)]">
          <input
            type="checkbox"
            className="li-gold-checkbox mt-0.5 shrink-0 cursor-pointer"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.currentTarget.checked)}
          />
          <span>{t('publicLinkRiskAck')}</span>
        </label>

        {/* This dialog is the quick temporary entry; point at the long-term pairing page. */}
        <Link
          to="/maintenance/host-agent"
          onClick={onClose}
          data-testid="public-link-long-term-link"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] px-3 py-2.5 text-sm text-[var(--color-secondary)] transition-colors hover:border-[var(--color-cyan)]/30 hover:text-[var(--color-primary)]"
        >
          <span>{t('publicLinkLongTermHint')}</span>
          <span className="material-symbols-outlined text-[16px]" aria-hidden="true">chevron_right</span>
        </Link>

        {status.tunnelUrl && (
          <div className="mt-4 border-t border-[var(--color-green)]/25 pt-4">
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--color-green)]">
              {t('publicLinkReady')}
            </p>
            {status.oneTimeUrl && (
              <a
                href={status.oneTimeUrl}
                target="_blank"
                rel="noreferrer"
                className="mt-2 block break-all text-sm text-[var(--color-primary)] underline decoration-[var(--color-green)]/50 underline-offset-4"
              >
                {status.oneTimeUrl}
              </a>
            )}
            {status.qrDataUrl && (
              <img
                src={status.qrDataUrl}
                alt={t('publicLinkQrAlt')}
                className="mx-auto mt-3 h-48 w-48 rounded-xl border border-[var(--color-green)]/20"
              />
            )}
            {(oneTimeCode || expiresAt) && (
              <dl className="mt-3 grid gap-2 border-t border-white/[0.06] pt-3 text-xs">
                {oneTimeCode && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <dt className="text-[var(--color-secondary)]">{t('publicLinkOneTimeCode')}</dt>
                    <dd className="font-mono text-[var(--color-primary)]">{oneTimeCode}</dd>
                  </div>
                )}
                {expiresAt && (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <dt className="text-[var(--color-secondary)]">{t('publicLinkExpiresAt')}</dt>
                    <dd className="font-mono text-[var(--color-primary)]">{expiresAt}</dd>
                  </div>
                )}
              </dl>
            )}
          </div>
        )}

        {generating && (
          <div className="mt-4 border-t border-[var(--color-cyan)]/25 pt-4">
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--color-cyan)]">
              {t('publicLinkProgressTitle')}
            </p>
            <p className="mt-2 text-sm text-[var(--color-primary)]" data-testid="public-link-progress-text">
              {progressText}
            </p>
          </div>
        )}

        {errorText && (
          <p className="mt-4 border-l-2 border-[var(--color-coral)]/70 pl-3 text-sm text-[var(--color-coral)]" data-testid="public-link-error">
            {errorText}
          </p>
        )}

        <div className="mt-5 flex flex-wrap justify-end gap-3">
          <button
            type="button"
            className="rounded-full px-4 py-2 text-sm text-[var(--color-secondary)] transition hover:bg-white/[0.06] hover:text-[var(--color-primary)]"
            onClick={onClose}
          >
            {t('hostAgentDismiss')}
          </button>
          {status.running ? (
            <button
              type="button"
              className="rounded-full border border-[var(--color-coral)]/35 px-4 py-2 text-sm font-medium text-[var(--color-coral)] transition hover:bg-[var(--color-coral)]/10 disabled:opacity-50"
              onClick={handleStop}
              disabled={stopping}
            >
              {stopping ? t('publicLinkStopping') : t('publicLinkStop')}
            </button>
          ) : generating ? (
            <button
              type="button"
              data-testid="public-link-cancel-generating"
              className="rounded-full border border-[var(--color-coral)]/35 px-4 py-2 text-sm font-medium text-[var(--color-coral)] transition hover:bg-[var(--color-coral)]/10 disabled:opacity-50"
              onClick={handleStop}
              disabled={stopping}
            >
              {stopping ? t('publicLinkStopping') : t('publicLinkCancelGenerating')}
            </button>
          ) : (
            <button
              type="button"
              className="rounded-full border border-[var(--color-gold)]/35 bg-[var(--color-gold)]/10 px-4 py-2 text-sm font-medium text-[var(--color-gold)] transition hover:bg-[var(--color-gold)]/15 disabled:cursor-not-allowed disabled:opacity-50"
              onClick={handleStart}
              disabled={!acknowledged || loading || stopping || status.starting}
            >
              {t('publicLinkGenerate')}
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
