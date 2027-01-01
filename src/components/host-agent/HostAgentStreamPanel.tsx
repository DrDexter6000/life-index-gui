import { useEffect, useMemo, useState } from 'react';
import { MarkdownRenderer } from '@/components/journal/MarkdownRenderer';
import { useTranslation } from '@/hooks/useTranslation';
import { APIClientError, type HostAgentQueryResponse } from '@/lib/api-client';
import type { HostAgentStreamPhase, HostAgentStreamStatus } from '@/hooks/useHostAgent';

export interface HostAgentStreamPanelProps {
  status: HostAgentStreamStatus;
  phase: HostAgentStreamPhase;
  statusMessage?: string | null;
  startedAt?: number;
  evidencePreview: HostAgentQueryResponse['evidence'];
  evidenceCount: number;
  deltaText: string;
  error: Error | null;
  /** Present only when this turn can be asked again. */
  onRetry?: () => void;
}

const PHASE_LABEL_KEYS: Record<HostAgentStreamPhase, string> = {
  idle: 'hostAgentStreamStageStatus',
  connecting: 'hostAgentStreamStageStatus',
  planning: 'hostAgentStreamStageScaffold',
  calling_host_agent: 'hostAgentStreamStageCallingHostAgent',
  searching: 'hostAgentStreamStageEvidence',
  answering: 'hostAgentStreamStageAnswer',
  complete: 'hostAgentStreamFinalSummary',
  error: 'hostAgentStreamErrorTitle',
  cancelled: 'hostAgentStreamCancelledTitle',
};

export function HostAgentStreamPanel({
  status,
  phase,
  statusMessage,
  startedAt,
  evidenceCount,
  deltaText,
  error,
  onRetry,
}: HostAgentStreamPanelProps) {
  const { t, lang } = useTranslation();
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const streamActive = status === 'connecting' || status === 'streaming';

  useEffect(() => {
    if (!streamActive) {
      setElapsedSeconds(0);
      return undefined;
    }
    const origin = typeof startedAt === 'number' ? startedAt : Date.now();
    const tick = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - origin) / 1000)));
    };
    tick();
    const interval = window.setInterval(tick, 1000);
    return () => window.clearInterval(interval);
  }, [streamActive, startedAt]);

  const phaseLabel = t(PHASE_LABEL_KEYS[phase] ?? 'hostAgentStreamStageScaffold');
  const evidenceLabel = evidenceCount > 0
    ? t('hostAgentStreamEvidenceFound', { count: evidenceCount })
    : t('hostAgentStreamNoEvidence');
  const elapsedLabel = t('hostAgentStreamElapsed', { seconds: elapsedSeconds });
  const displayStatusMessage = useMemo(() => {
    const message = statusMessage?.trim() ?? '';
    // The companion narrates in Chinese; an English page falls back to its own label.
    return !message || (lang === 'en' && /[\u4e00-\u9fff]/.test(message)) ? phaseLabel : message;
  }, [lang, phaseLabel, statusMessage]);

  // Error frames inside a 200 stream carry a reader-facing reason. Transport and client
  // errors are English technical strings, so those fall back to the translated body.
  const hostReason = error instanceof APIClientError && error.status === 200 ? error.message : null;

  const retryButton = onRetry && (
    <button
      type="button"
      onClick={onRetry}
      className="mt-4 cursor-pointer rounded-full border border-[var(--color-gold)]/30 px-5 py-2 text-xs font-medium uppercase tracking-[0.08em] text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/60"
      style={{ fontFamily: 'var(--font-control)' }}
      data-testid="host-agent-stream-retry"
    >
      {t('retry')}
    </button>
  );

  if (status === 'error') {
    return (
      <div
        className="rounded-2xl p-5 text-center"
        data-testid="host-agent-stream-error"
        style={{ border: '1px solid rgba(255,180,166,0.18)', background: 'rgba(255,180,166,0.06)' }}
      >
        <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-coral)]">error_outline</span>
        <h4 className="mb-2 text-sm text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-order)' }}>
          {t('hostAgentStreamErrorTitle')}
        </h4>
        <p className="text-xs text-[var(--color-secondary)]">
          {hostReason || t('hostAgentStreamErrorBody')}
        </p>
        {retryButton}
      </div>
    );
  }

  if (status === 'cancelled') {
    return (
      <div
        className="rounded-2xl p-5 text-center"
        data-testid="host-agent-stream-cancelled"
        style={{ border: '1px solid var(--color-hairline)', background: 'var(--color-ether-panel)' }}
      >
        <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-muted)]">stop_circle</span>
        <h4 className="mb-2 text-sm text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-order)' }}>
          {t('hostAgentStreamCancelledTitle')}
        </h4>
        <p className="text-xs text-[var(--color-secondary)]">
          {t('hostAgentStreamCancelledBody')}
        </p>
        {retryButton}
      </div>
    );
  }

  const trimmedDelta = deltaText.trim();

  return (
    <div
      className="mb-5 rounded-2xl p-5"
      data-testid="host-agent-stream-panel"
      style={{ background: 'var(--color-ether-panel)', border: '1px solid var(--color-hairline)' }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span
            className="inline-block h-2 w-2 rounded-full bg-[var(--color-cyan)] animate-celestial-pulse"
            aria-hidden="true"
          />
          <p
            className="text-xs text-[var(--color-secondary)]"
            style={{ fontFamily: 'var(--font-order)', letterSpacing: '0.08em', textTransform: 'uppercase' }}
          >
            {status === 'connecting' ? t('hostAgentStreamWarming') : t('hostAgentStreamThinking')}
          </p>
        </div>
        <div
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--color-muted)]"
          data-testid="host-agent-stream-phase-rail"
          style={{ fontFamily: 'var(--font-order)' }}
        >
          <span className="text-[var(--color-cyan)]">{phaseLabel}</span>
          <span aria-hidden="true" className="opacity-45">·</span>
          <span>{evidenceLabel}</span>
          <span aria-hidden="true" className="opacity-45">·</span>
          <span>{elapsedLabel}</span>
        </div>
      </div>

      <div
        className="mt-3 border-t border-[var(--color-hairline)] pt-3"
        data-testid="host-agent-live-thinking"
      >
        {trimmedDelta ? (
          <div data-testid="host-agent-stream-delta">
            <MarkdownRenderer content={trimmedDelta} />
          </div>
        ) : (
          <p
            className="min-h-6 text-sm leading-relaxed text-[var(--color-secondary)]"
            data-testid="host-agent-stream-delta"
            style={{ fontFamily: 'var(--font-narrative)' }}
          >
            {displayStatusMessage}
          </p>
        )}
      </div>
    </div>
  );
}
