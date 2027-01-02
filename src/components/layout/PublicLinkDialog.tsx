import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { usePublicLinkSession } from '@/hooks/usePublicLinkSession';
import { useTranslation } from '@/hooks/useTranslation';

interface PublicLinkDialogProps {
  isOpen: boolean;
  onClose: () => void;
}

export function PublicLinkDialog({ isOpen, onClose }: PublicLinkDialogProps) {
  const { t } = useTranslation();
  const [acknowledged, setAcknowledged] = useState(false);
  const dialogRef = useRef<HTMLElement | null>(null);
  const {
    status,
    loading,
    stopping,
    generating,
    progressText,
    errorText,
    oneTimeCode,
    expiresAt,
    start,
    stop,
  } = usePublicLinkSession({ isOpen });

  useEffect(() => {
    if (!isOpen) {
      setAcknowledged(false);
      return;
    }

    dialogRef.current?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[180] flex items-center justify-center px-4">
      <button
        type="button"
        className="absolute inset-0 bg-black/60"
        aria-label={t('publicLinkClose')}
        onClick={onClose}
      />
      <section
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={t('publicLinkTitle')}
        className="relative z-[181] max-h-[90dvh] w-full max-w-[480px] overflow-y-auto rounded-2xl border border-white/[0.1] bg-[var(--color-ether-panel)] p-6 shadow-[0_22px_80px_rgba(0,0,0,0.55)] outline-none backdrop-blur-md"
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
          to="/maintenance/host-agent#host-agent-remote-heading"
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
              onClick={() => void stop()}
              disabled={stopping}
            >
              {stopping ? t('publicLinkStopping') : t('publicLinkStop')}
            </button>
          ) : generating ? (
            <button
              type="button"
              data-testid="public-link-cancel-generating"
              className="rounded-full border border-[var(--color-coral)]/35 px-4 py-2 text-sm font-medium text-[var(--color-coral)] transition hover:bg-[var(--color-coral)]/10 disabled:opacity-50"
              onClick={() => void stop()}
              disabled={stopping}
            >
              {stopping ? t('publicLinkStopping') : t('publicLinkCancelGenerating')}
            </button>
          ) : (
            <button
              type="button"
              className="rounded-full border border-[var(--color-gold)]/35 bg-[var(--color-gold)]/10 px-4 py-2 text-sm font-medium text-[var(--color-gold)] transition hover:bg-[var(--color-gold)]/15 disabled:cursor-not-allowed disabled:opacity-50"
              onClick={() => {
                if (acknowledged) void start();
              }}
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
