import type { RefObject } from 'react';
import { Link, useNavigate } from 'react-router';
import { useTranslation } from '@/hooks/useTranslation';
import type { CaptureSubmissionSnapshot } from '@/lib/journal-draft-cache';

interface WriteStatusNoticesProps {
  statusRef: RefObject<HTMLDivElement | null>;
  isWriteBusy: boolean;
  saveError: string | null;
  captureNotice: { message: string; linkTo?: string } | null;
  onDismissCaptureNotice: () => void;
  captureSnapshot: CaptureSubmissionSnapshot | null;
  attachmentsCount: number;
  dedupeConflictExisting: string | null;
  onRetrySave: () => void;
  onUnlockRetrySnapshot: () => void;
  onResendUnappliedPhotos: () => void;
  onSubmitAsFreshFragment: () => void;
  showFragmentModeHint: boolean;
  isEtherDissolve: boolean;
}

export function WriteStatusNotices({
  statusRef,
  isWriteBusy,
  saveError,
  captureNotice,
  onDismissCaptureNotice,
  captureSnapshot,
  attachmentsCount,
  dedupeConflictExisting,
  onRetrySave,
  onUnlockRetrySnapshot,
  onResendUnappliedPhotos,
  onSubmitAsFreshFragment,
  showFragmentModeHint,
  isEtherDissolve,
}: WriteStatusNoticesProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  return (
    <>
      {/* Save errors and CLI v2.0.0 idempotency / zero-photo-loss recovery. Below the card in
          normal flow: inside the docked tray they grew upward over the word count. */}
      <span role="status" className="sr-only">{isWriteBusy ? t('saving') : ''}</span>
      <div ref={statusRef} data-testid="write-save-status" className="scroll-mt-24 px-2">
        {saveError && (
          <div className="mt-3 text-sm text-[var(--color-coral)]" aria-live="polite">
            {saveError}
          </div>
        )}

        {captureNotice && (
          <div
            role="status"
            aria-live="polite"
            data-testid="capture-deleted-notice"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-gold)]/20 pt-3 text-xs text-[var(--color-secondary)] font-order"
          >
            <span>{captureNotice.message}</span>
            <div className="flex items-center gap-3">
              {captureNotice.linkTo && (
                <Link
                  to={captureNotice.linkTo}
                  className="text-[var(--color-gold)] underline-offset-4 hover:underline"
                >
                  {t('deleteViewDeletedList')}
                </Link>
              )}
              <button
                type="button"
                onClick={onDismissCaptureNotice}
                className="cursor-pointer text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
              >
                {t('dismiss')}
              </button>
            </div>
          </div>
        )}

        {captureSnapshot?.state === 'unknown' && (
          <div
            data-testid="capture-retry-locked-banner"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/[0.06] pt-3 text-xs text-[var(--color-gold)] font-order"
          >
            <span>{t('captureRetryLockedNotice')}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="capture-safe-retry-button"
                disabled={isWriteBusy}
                onClick={onRetrySave}
                className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 px-3 py-1 text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/75"
              >
                {t('captureRetryButton')}
              </button>
              <button
                type="button"
                data-testid="capture-unlock-retry-button"
                disabled={isWriteBusy}
                onClick={onUnlockRetrySnapshot}
                className="cursor-pointer text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-primary)]"
              >
                {t('captureResetRetryButton')}
              </button>
            </div>
          </div>
        )}

        {captureSnapshot?.state === 'partial_attachments' && (
          <div
            data-testid="capture-partial-attachments-banner"
            className="mt-3 space-y-2 border-t border-[var(--color-amber)]/30 pt-3 text-xs text-[var(--color-primary)] font-order"
          >
            <p className="font-medium text-[var(--color-gold)]">
              {t('capturePartialAttachmentsTitle', {
                count: captureSnapshot.unappliedAttachmentsCount ?? attachmentsCount,
              })}
            </p>
            <p className="text-[var(--color-secondary)]">
              {captureSnapshot.unappliedWarning || t('capturePartialAttachmentsFallback')}
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                data-testid="capture-resend-photos-button"
                disabled={isWriteBusy}
                onClick={onResendUnappliedPhotos}
                className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-3.5 py-1.5 text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/75"
              >
                {t('captureResendPhotosAsNew')}
              </button>
              {captureSnapshot.storedRelPath && (
                <button
                  type="button"
                  data-testid="capture-open-stored-entry-button"
                  onClick={() => navigate(`/journal/${captureSnapshot.storedRelPath}`)}
                  className="cursor-pointer rounded-full border border-white/15 px-3.5 py-1.5 text-[var(--color-secondary)] transition-colors duration-300 hover:text-[var(--color-primary)]"
                >
                  {t('captureOpenStoredEntry')}
                </button>
              )}
            </div>
          </div>
        )}

        {dedupeConflictExisting && (
          <div
            data-testid="capture-dedupe-conflict-banner"
            className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--color-coral)]/30 pt-3 text-xs text-[var(--color-secondary)] font-order"
          >
            <span className="text-[var(--color-coral)]">{t('captureDedupeConflictTitle')}</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="capture-fresh-key-submit-button"
                disabled={isWriteBusy}
                data-action-state={isWriteBusy ? 'pending' : 'idle'}
                onClick={onSubmitAsFreshFragment}
                className="li-action-btn cursor-pointer rounded-full border border-[var(--color-gold)]/45 px-3 py-1 text-[var(--color-gold)] hover:border-[var(--color-gold)]/75"
              >
                {t('captureSubmitAsFreshFragment')}
              </button>
              {dedupeConflictExisting !== '__conflict__' && (
                <button
                  type="button"
                  data-testid="capture-conflict-open-existing-button"
                  onClick={() => navigate(`/journal/${dedupeConflictExisting}`)}
                  className="cursor-pointer rounded-full border border-white/15 px-3 py-1 text-[var(--color-primary)] transition-colors duration-300 hover:border-[var(--color-gold)]/45"
                >
                  {t('captureOpenStoredEntry')}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Quiet pre-save clarity for fragment immutability (B10) lives in normal flow
          below the fixed-height editor card so it never expands .ether-action-tray
          into the word-count footer on desktop or narrow mobile viewports. */}
      {showFragmentModeHint && (
        <p
          data-testid="capture-fragment-mode-hint"
          className={`mt-2.5 border-l-2 border-l-[var(--color-cyan)]/55 pl-2.5 text-xs text-[var(--color-cyan)]/85 transition-opacity duration-500 ${
            isEtherDissolve ? 'pointer-events-none opacity-0' : 'opacity-100'
          } font-order`}
        >
          {t('captureFragmentModeHint')}
        </p>
      )}
    </>
  );
}
