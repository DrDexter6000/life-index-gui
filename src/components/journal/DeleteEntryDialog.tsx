import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { JournalDeleteAttachmentKept, JournalDeleteData } from '@/api';
import { useDeleteJournal, usePreviewDeleteJournal } from '@/hooks/useJournals';
import { useTranslation } from '@/hooks/useTranslation';
import { getErrorMessage } from '@/lib/error-messages';
import { CelestialLoader } from '@/components/celestial/CelestialLoader';

/** Long enough to prevent accidental taps; crisp enough to feel tactile. */
export const DELETE_HOLD_DURATION_MS = 1200;
const HOLD_TICK_MS = 24;
/** Any single timer tick larger than this implies tab throttling or OS sleep; abort hold. */
const MAX_ACTIVE_TICK_DELTA_MS = 250;
const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface DeleteEntryDialogProps {
  open: boolean;
  entryId: string;
  entryTitle: string;
  entryDate?: string;
  entryKind?: string;
  onClose: () => void;
  onDeleted: (result: JournalDeleteData) => void;
  onAlreadyDeleted: (details?: Record<string, unknown>) => void;
}

function readErrorMeta(error: unknown): { code: string; details?: Record<string, unknown> } {
  if (error instanceof Error) {
    const code = 'code' in error ? String((error as { code?: unknown }).code ?? '') : '';
    const details =
      'details' in error
      && typeof (error as { details?: unknown }).details === 'object'
      && (error as { details?: unknown }).details !== null
        ? ((error as { details?: Record<string, unknown> }).details)
        : undefined;
    return { code, details };
  }
  return { code: '' };
}

function basenameOf(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/');
  return normalized.split('/').pop() || normalized;
}

function keptReasonText(
  item: JournalDeleteAttachmentKept,
  t: (key: string, opts?: Record<string, unknown>) => string,
): string {
  switch (item.reason) {
    case 'shared':
      return t('deleteAttachmentKeptShared', { count: item.used_by?.length ?? 1 });
    case 'missing':
      return t('deleteAttachmentKeptMissing');
    case 'scan_incomplete':
      return t('deleteAttachmentKeptScanIncomplete');
    case 'busy':
      return t('deleteAttachmentKeptBusy');
    default:
      return t('deleteAttachmentKeptOther');
  }
}

/**
 * High-trust human confirmation dialog for moving a journal or fragment into
 * recoverable Deleted Entries.
 *
 * Flow (CLI §4.6):
 * 1. Opens with a strictly read-only `--dry-run` preview showing exact impact
 *    (entry identity, moving vs kept attachments, referencing entries).
 * 2. Requires a continuous, foreground 1.2s tactile press-and-hold ("Unweave thread")
 *    compatible with mouse, touch, and Space/Enter keyboard hold. Any window blur,
 *    tab hide, pointer release, or background timer sleep-jump cancels immediately.
 * 3. Sends `--apply --expected-sha256 <preview.file_sha256>`.
 *    `JOURNAL_CONTENT_CHANGED` invalidates the preview and asks the user to
 *    re-check before holding again (never auto-retried).
 */
export function DeleteEntryDialog({
  open,
  entryId,
  entryTitle,
  entryDate,
  entryKind,
  onClose,
  onDeleted,
  onAlreadyDeleted,
}: DeleteEntryDialogProps) {
  const { t, lang } = useTranslation();
  const previewMutation = usePreviewDeleteJournal();
  const deleteMutation = useDeleteJournal();

  const [preview, setPreview] = useState<JournalDeleteData | null>(null);
  const [isPreviewLoading, setIsPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [contentChanged, setContentChanged] = useState(false);
  const [isApplying, setIsApplying] = useState(false);

  const [holdProgress, setHoldProgress] = useState(0);
  const [isHolding, setIsHolding] = useState(false);
  const [releasedEarly, setReleasedEarly] = useState(false);

  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const holdTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const holdCleanupListenersRef = useRef<(() => void) | null>(null);
  const holdActiveRef = useRef(false);
  const holdElapsedRef = useRef(0);
  const holdLastTickRef = useRef<number | null>(null);
  const holdCompletedRef = useRef(false);
  const applyInFlightRef = useRef(false);
  const sessionSeqRef = useRef(0);
  const isMountedRef = useRef(true);
  const openRef = useRef(open);
  const entryIdRef = useRef(entryId);
  const prefersReducedMotionRef = useRef(false);

  useLayoutEffect(() => {
    openRef.current = open;
    entryIdRef.current = entryId;
  }, [entryId, open]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const syncMotion = () => {
      prefersReducedMotionRef.current = mq.matches;
    };
    syncMotion();
    mq.addEventListener?.('change', syncMotion);
    return () => mq.removeEventListener?.('change', syncMotion);
  }, []);

  const stopHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      clearInterval(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    if (holdCleanupListenersRef.current) {
      holdCleanupListenersRef.current();
      holdCleanupListenersRef.current = null;
    }
    holdActiveRef.current = false;
    holdElapsedRef.current = 0;
    holdLastTickRef.current = null;
  }, []);

  const resetHold = useCallback(
    (showEarlyHint: boolean) => {
      stopHoldTimer();
      setIsHolding(false);
      setHoldProgress(0);
      if (showEarlyHint && !holdCompletedRef.current) {
        setReleasedEarly(true);
      }
    },
    [stopHoldTimer],
  );

  const loadPreview = useCallback(async () => {
    const requestSeq = ++sessionSeqRef.current;
    const targetEntryId = entryId;
    stopHoldTimer();
    holdCompletedRef.current = false;
    setPreview(null);
    setIsPreviewLoading(true);
    setPreviewError(null);
    setApplyError(null);
    setContentChanged(false);
    setIsHolding(false);
    setHoldProgress(0);
    setReleasedEarly(false);

    try {
      const data = await previewMutation.mutateAsync(targetEntryId);
      if (
        !isMountedRef.current
        || !openRef.current
        || sessionSeqRef.current !== requestSeq
        || entryIdRef.current !== targetEntryId
      ) {
        return;
      }
      setPreview(data);
      setIsPreviewLoading(false);
    } catch (err) {
      if (
        !isMountedRef.current
        || !openRef.current
        || sessionSeqRef.current !== requestSeq
        || entryIdRef.current !== targetEntryId
      ) {
        return;
      }
      setIsPreviewLoading(false);
      const { code, details } = readErrorMeta(err);
      if (code === 'JOURNAL_ALREADY_DELETED') {
        onAlreadyDeleted(details);
        return;
      }
      setPreviewError(code ? getErrorMessage({ code }, lang) : t('deletePreviewFailed'));
    }
  }, [entryId, lang, onAlreadyDeleted, previewMutation, stopHoldTimer, t]);

  useEffect(() => {
    if (!open) {
      sessionSeqRef.current += 1;
      stopHoldTimer();
      setIsPreviewLoading(false);
      setIsHolding(false);
      setHoldProgress(0);
      return;
    }
    void loadPreview();
    // Only run fresh preview when dialog opens or entryId changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, entryId]);

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTarget = cancelButtonRef.current ?? dialogRef.current;
    focusTarget?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (!applyInFlightRef.current && !deleteMutation.isPending) {
          event.preventDefault();
          onClose();
        }
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        );
        if (focusables.length === 0) {
          event.preventDefault();
          dialogRef.current.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (event.shiftKey) {
          if (active === first || !dialogRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = originalOverflow;
      document.removeEventListener('keydown', onKeyDown);
      if (previousFocusRef.current?.isConnected) {
        previousFocusRef.current.focus();
      }
      previousFocusRef.current = null;
    };
  }, [deleteMutation.isPending, onClose, open]);

  useEffect(() => () => stopHoldTimer(), [stopHoldTimer]);

  const isBusyApplying = isApplying || deleteMutation.isPending;

  const executeDelete = useCallback(
    async (expectedSeq: number) => {
      const sha = preview?.file_sha256;
      const targetEntryId = entryId;
      if (!sha || applyInFlightRef.current || deleteMutation.isPending) return;
      applyInFlightRef.current = true;
      setIsApplying(true);
      setApplyError(null);
      setReleasedEarly(false);
      try {
        const result = await deleteMutation.mutateAsync({
          id: targetEntryId,
          expectedSha256: sha,
        });
        if (
          !isMountedRef.current
          || !openRef.current
          || sessionSeqRef.current !== expectedSeq
          || entryIdRef.current !== targetEntryId
        ) {
          return;
        }
        onDeleted(result);
      } catch (err) {
        if (
          !isMountedRef.current
          || !openRef.current
          || sessionSeqRef.current !== expectedSeq
          || entryIdRef.current !== targetEntryId
        ) {
          return;
        }
        holdCompletedRef.current = false;
        setIsHolding(false);
        setHoldProgress(0);
        const { code, details } = readErrorMeta(err);
        if (code === 'JOURNAL_ALREADY_DELETED') {
          onAlreadyDeleted(details);
          return;
        }
        if (code === 'JOURNAL_CONTENT_CHANGED') {
          setContentChanged(true);
          setApplyError(getErrorMessage({ code }, lang));
          return;
        }
        setApplyError(code ? getErrorMessage({ code }, lang) : t('deleteApplyFailed'));
      } finally {
        applyInFlightRef.current = false;
        if (isMountedRef.current) {
          setIsApplying(false);
        }
      }
    },
    [deleteMutation, entryId, lang, onAlreadyDeleted, onDeleted, preview?.file_sha256, t],
  );

  const canHold = Boolean(
    preview
    && preview.file_sha256
    && !isPreviewLoading
    && !isBusyApplying
    && !contentChanged,
  );

  const beginHold = useCallback(() => {
    if (
      !canHold
      || holdActiveRef.current
      || holdCompletedRef.current
      || applyInFlightRef.current
    ) {
      return;
    }
    stopHoldTimer();
    const expectedSeq = sessionSeqRef.current;
    holdActiveRef.current = true;
    holdElapsedRef.current = 0;
    holdLastTickRef.current = Date.now();
    setReleasedEarly(false);
    setApplyError(null);
    setIsHolding(true);
    setHoldProgress(0);

    const handleGlobalInterrupt = () => {
      if (holdActiveRef.current) resetHold(true);
    };
    const handleVisibilityChange = () => {
      if (document.hidden && holdActiveRef.current) resetHold(true);
    };

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      window.addEventListener('blur', handleGlobalInterrupt);
      window.addEventListener('pagehide', handleGlobalInterrupt);
      window.addEventListener('pointerup', handleGlobalInterrupt);
      window.addEventListener('pointercancel', handleGlobalInterrupt);
      document.addEventListener('visibilitychange', handleVisibilityChange);
      holdCleanupListenersRef.current = () => {
        window.removeEventListener('blur', handleGlobalInterrupt);
        window.removeEventListener('pagehide', handleGlobalInterrupt);
        window.removeEventListener('pointerup', handleGlobalInterrupt);
        window.removeEventListener('pointercancel', handleGlobalInterrupt);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      };
    }

    holdTimerRef.current = setInterval(() => {
      if (!holdActiveRef.current || holdLastTickRef.current === null) return;
      if (typeof document !== 'undefined' && document.hidden) {
        resetHold(true);
        return;
      }
      const now = Date.now();
      const delta = now - holdLastTickRef.current;
      holdLastTickRef.current = now;
      if (delta <= 0 || delta > MAX_ACTIVE_TICK_DELTA_MS) {
        resetHold(true);
        return;
      }
      holdElapsedRef.current += delta;
      const ratio = Math.min(1, holdElapsedRef.current / DELETE_HOLD_DURATION_MS);
      const displayRatio = prefersReducedMotionRef.current
        ? ratio >= 1
          ? 1
          : Math.floor(ratio * 4) / 4
        : ratio;
      setHoldProgress(displayRatio);
      if (ratio >= 1) {
        holdCompletedRef.current = true;
        stopHoldTimer();
        setIsHolding(false);
        void executeDelete(expectedSeq);
      }
    }, HOLD_TICK_MS);
  }, [canHold, executeDelete, resetHold, stopHoldTimer]);

  const cancelHold = useCallback(() => {
    if (!holdActiveRef.current) return;
    resetHold(true);
  }, [resetHold]);

  if (!open || typeof document === 'undefined') return null;

  const movingAttachments = preview?.attachments?.moves ?? [];
  const keptAttachments = preview?.attachments?.kept ?? [];
  const referencedBy = preview?.referenced_by ?? [];
  const unreadablePaths = preview?.unreadable_paths ?? [];
  const resolvedKind = preview?.entry_kind || entryKind || 'journal';
  const resolvedTitle = preview?.display_label || preview?.title || entryTitle;
  const resolvedDate = preview?.date || entryDate || '';
  const ringOffset = RING_CIRCUMFERENCE * (1 - holdProgress);
  const percent = Math.round(holdProgress * 100);

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-entry-dialog-title"
      data-testid="delete-entry-dialog"
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm sm:p-6"
      onClick={() => {
        if (!applyInFlightRef.current && !isBusyApplying) onClose();
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="flex max-h-[88dvh] w-full max-w-[540px] flex-col overflow-hidden rounded-2xl border border-[var(--color-gold)]/25 bg-[var(--color-ether-panel)] shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-white/[0.08] px-6 py-4">
          <div className="min-w-0">
            <p
              className="mb-1 text-xs uppercase tracking-widest text-[var(--color-coral)]"
              style={{ fontFamily: 'var(--font-order)' }}
            >
              {t('deleteDialogKicker')}
            </p>
            <h2
              id="delete-entry-dialog-title"
              className="text-lg font-normal text-[var(--color-primary)]"
              style={{ fontFamily: 'var(--font-divine)' }}
            >
              {t('deleteDialogTitle')}
            </h2>
          </div>
          <button
            ref={cancelButtonRef}
            type="button"
            disabled={isBusyApplying}
            onClick={onClose}
            aria-label={t('cancelEdit')}
            className="shrink-0 cursor-pointer rounded-full border border-white/[0.12] px-3 py-1.5 text-xs text-[var(--color-muted)] transition-colors hover:border-white/[0.25] hover:text-[var(--color-primary)] disabled:opacity-40"
            style={{ fontFamily: 'var(--font-control)' }}
          >
            {t('cancelEdit')}
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
          {/* Entry identity summary */}
          <div className="rounded-xl border border-white/[0.08] bg-[var(--color-ether-surface-ghost)] px-4 py-3">
            <div className="mb-1 flex items-center gap-2 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
              <span className="text-[var(--color-gold)]">
                {resolvedKind === 'fragment' ? t('entryKindBadgeFragment') : t('entryKindBadgeJournal')}
              </span>
              {resolvedDate && (
                <>
                  <span>·</span>
                  <span>{resolvedDate}</span>
                </>
              )}
            </div>
            <p className="text-sm font-medium text-[var(--color-primary)]">{resolvedTitle}</p>
          </div>

          {isPreviewLoading && (
            <div data-testid="delete-preview-loading" className="flex flex-col items-center gap-3 py-6 text-center">
              <CelestialLoader />
              <p className="text-xs text-[var(--color-secondary)]">{t('deletePreviewLoading')}</p>
            </div>
          )}

          {previewError && !isPreviewLoading && (
            <div role="alert" className="space-y-3 rounded-xl border border-[var(--color-coral)]/35 bg-[var(--color-coral)]/10 px-4 py-3 text-sm text-[var(--color-coral)]">
              <p>{previewError}</p>
              <button
                type="button"
                onClick={() => void loadPreview()}
                className="cursor-pointer rounded-full border border-[var(--color-coral)]/45 px-3.5 py-1 text-xs text-[var(--color-primary)] transition-colors hover:border-[var(--color-gold)]/55"
              >
                {t('retry')}
              </button>
            </div>
          )}

          {preview && !isPreviewLoading && (
            <>
              {/* Recoverability promise (CLI §4.6) */}
              <p
                data-testid="delete-recoverable-note"
                className="text-xs leading-relaxed text-[var(--color-secondary)]"
              >
                {t('deleteRecoverableNote')}
              </p>

              {/* Honest impact ledger */}
              <dl data-testid="delete-impact-ledger" className="divide-y divide-white/[0.07] border-y border-white/[0.07] text-xs">
                <div className="py-3">
                  <dt className="mb-1 text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                    {t('deleteImpactAttachmentsLabel')}
                  </dt>
                  <dd className="space-y-1.5 text-[var(--color-primary)]">
                    {movingAttachments.length === 0 && keptAttachments.length === 0 ? (
                      <p className="text-[var(--color-secondary)]">{t('deleteImpactNoAttachments')}</p>
                    ) : (
                      <>
                        {movingAttachments.length > 0 && (
                          <div>
                            <p>{t('deleteImpactMovingAttachments', { count: movingAttachments.length })}</p>
                            <p className="mt-0.5 truncate text-[var(--color-secondary)]">
                              {movingAttachments.map(basenameOf).join(' · ')}
                            </p>
                          </div>
                        )}
                        {keptAttachments.length > 0 && (
                          <ul className="space-y-1 text-[var(--color-secondary)]">
                            {keptAttachments.map((item) => (
                              <li key={`${item.rel_path}:${item.reason}`}>
                                {basenameOf(item.rel_path)} — {keptReasonText(item, t)}
                              </li>
                            ))}
                          </ul>
                        )}
                      </>
                    )}
                  </dd>
                </div>

                <div className="py-3">
                  <dt className="mb-1 text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                    {t('deleteImpactReferencesLabel')}
                  </dt>
                  <dd className="space-y-1 text-[var(--color-primary)]">
                    {referencedBy.length === 0 ? (
                      <p className="text-[var(--color-secondary)]">{t('deleteImpactNoReferences')}</p>
                    ) : (
                      <>
                        <p>{t('deleteImpactReferencesCount', { count: referencedBy.length })}</p>
                        <p className="text-[var(--color-secondary)]">{t('deleteImpactReferencesNote')}</p>
                      </>
                    )}
                    {unreadablePaths.length > 0 && (
                      <p className="text-[var(--color-amber)]">
                        {t('deleteImpactScanIncomplete', { count: unreadablePaths.length })}
                      </p>
                    )}
                  </dd>
                </div>
              </dl>
            </>
          )}

          {applyError && (
            <div role="alert" className="space-y-2.5 rounded-xl border border-[var(--color-coral)]/40 bg-[var(--color-coral)]/10 px-4 py-3 text-xs text-[var(--color-coral)]">
              <p>{applyError}</p>
              {contentChanged && (
                <button
                  type="button"
                  data-testid="delete-repreview-button"
                  onClick={() => void loadPreview()}
                  className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-3.5 py-1.5 text-xs text-[var(--color-gold)] transition-colors hover:bg-[var(--color-gold-20)]"
                >
                  {t('deleteRepreviewAction')}
                </button>
              )}
            </div>
          )}
        </div>

        {/* Tactile hold-to-unweave footer */}
        <footer className="shrink-0 space-y-2.5 border-t border-white/[0.08] px-6 py-4">
          <button
            type="button"
            data-testid="delete-hold-confirm-button"
            disabled={!canHold}
            aria-label={t('deleteHoldButtonAria')}
            style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}
            onContextMenu={(event) => event.preventDefault()}
            onPointerDown={(event) => {
              if (event.button !== 0 && event.pointerType === 'mouse') return;
              if (
                typeof event.currentTarget.setPointerCapture === 'function'
                && typeof event.pointerId === 'number'
              ) {
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  // Synthetic test events or unsupported pointerIds may reject capture.
                }
              }
              beginHold();
            }}
            onPointerUp={(event) => {
              if (
                typeof event.currentTarget.releasePointerCapture === 'function'
                && typeof event.pointerId === 'number'
              ) {
                try {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                } catch {
                  // Ignore if pointer was not captured.
                }
              }
              cancelHold();
            }}
            onPointerLeave={cancelHold}
            onPointerCancel={cancelHold}
            onKeyDown={(event) => {
              if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                if (!event.repeat) beginHold();
              }
            }}
            onKeyUp={(event) => {
              if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault();
                cancelHold();
              }
            }}
            onBlur={cancelHold}
            className="relative flex w-full select-none touch-none items-center justify-center gap-3 overflow-hidden rounded-full border border-[var(--color-coral)]/45 bg-[var(--color-ether-surface-ghost)] px-5 py-3 text-sm font-medium text-[var(--color-primary)] transition-colors hover:border-[var(--color-coral)]/75 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {/* Compositor-only progress sweep */}
            <span
              aria-hidden="true"
              data-testid="delete-hold-progress-bar"
              className={`pointer-events-none absolute inset-0 origin-left bg-[var(--color-coral)]/25 ${
                !isHolding ? 'transition-transform duration-200' : ''
              }`}
              style={{ transform: `scaleX(${holdProgress})` }}
            />

            {/* Celestial unspooling ring seal */}
            <svg
              aria-hidden="true"
              width="22"
              height="22"
              viewBox="0 0 22 22"
              className="relative z-10 shrink-0 -rotate-90"
            >
              <circle
                cx="11"
                cy="11"
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                className="opacity-20"
              />
              <circle
                cx="11"
                cy="11"
                r={RING_RADIUS}
                fill="none"
                stroke={holdProgress > 0.65 ? 'var(--color-coral)' : 'var(--color-gold)'}
                strokeWidth="2"
                strokeLinecap="round"
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={ringOffset}
              />
              <polygon
                points="11,7.5 13.5,11 11,14.5 8.5,11"
                fill={holdProgress > 0.65 ? 'var(--color-coral)' : 'var(--color-gold)'}
              />
            </svg>

            <span className="relative z-10">
              {isBusyApplying
                ? t('deleteApplying')
                : isHolding
                  ? t('deleteHoldingProgress', { percent })
                  : t('deleteHoldPrompt')}
            </span>
          </button>

          <p
            role="status"
            aria-live="polite"
            className="min-h-[1rem] text-center text-xs text-[var(--color-muted)]"
          >
            {releasedEarly
              ? t('deleteHoldReleasedEarly')
              : canHold
                ? t('deleteHoldHint')
                : '\u00A0'}
          </p>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
