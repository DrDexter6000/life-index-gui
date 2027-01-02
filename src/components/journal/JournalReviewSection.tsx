import { Slab } from '@/components/surface';
import type { JournalRouteState } from '@/components/journal/journal-detail-helpers';
import type { JournalPreviewTarget } from '@/components/journal/JournalPreviewModal';
import { useTranslation } from '@/hooks/useTranslation';
import type { RelatedCandidate } from '@/lib/api-client';

/** Both finish buttons do the same thing, so they say the same thing. */
function useFinishReviewLabel(candidateCount: number, selectedCount: number): string {
  const { t } = useTranslation();
  if (candidateCount === 0) return t('reviewConfirmAndLock');
  return selectedCount > 0
    ? t('reviewApplyLinksAndFinish', { count: selectedCount })
    : t('reviewSkipLinksAndFinish');
}

interface JournalReviewBannerProps {
  saveFirst: JournalRouteState['saveFirst'] | null;
  candidateCount: number;
  selectedCount: number;
  confirmError: string | null;
  isConfirming: boolean;
  onJumpToCandidates: () => void;
  onEdit: () => void;
  onConfirm: () => void;
}

/** Magazine Review & Confirm Stage (?review=1 for Save-First Journals). */
export function JournalReviewBanner({
  saveFirst,
  candidateCount,
  selectedCount,
  confirmError,
  isConfirming,
  onJumpToCandidates,
  onEdit,
  onConfirm,
}: JournalReviewBannerProps) {
  const { t } = useTranslation();
  const finishReviewLabel = useFinishReviewLabel(candidateCount, selectedCount);
  return (
    <Slab intent="stage" className="p-5 sm:p-6" testId="magazine-review-banner">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <p className="li-panel-kicker text-[var(--color-gold)]">
            {t('reviewModeBannerKicker')}
          </p>
          <h2 className="text-base font-medium text-[var(--color-primary)]">
            {t('reviewModeBannerTitle')}
          </h2>
          <p className="text-xs leading-relaxed text-[var(--color-secondary)]">
            {t('reviewModeBannerDesc')}
          </p>
          {(saveFirst?.attachmentsFailedCount ?? 0) > 0 && (
            <p className="text-xs text-[var(--color-coral)]">
              {t('reviewAttachmentsFailedNotice', { count: saveFirst?.attachmentsFailedCount })}
            </p>
          )}
          {saveFirst?.indexStatus === 'degraded' && (
            <p className="text-xs text-[var(--color-amber)]">
              {t('reviewIndexDegradedNotice')}
            </p>
          )}
          {candidateCount > 0 && (
            <button
              type="button"
              onClick={onJumpToCandidates}
              className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[var(--color-gold)] transition-opacity hover:opacity-80 font-order"
            >
              <span>
                {t('reviewJumpToCandidates', {
                  count: candidateCount,
                  selected: selectedCount,
                })}
              </span>
              <span aria-hidden="true">↓</span>
            </button>
          )}
          {confirmError && (
            <p role="alert" className="text-xs text-[var(--color-coral)]">
              {confirmError}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2.5">
          <button
            type="button"
            data-testid="review-edit-button"
            onClick={onEdit}
            className="cursor-pointer rounded-full border border-white/15 px-4 py-2 text-xs uppercase tracking-wider text-[var(--color-primary)] transition-colors duration-300 hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)] font-control"
          >
            {t('reviewClickToEdit')}
          </button>
          <button
            type="button"
            data-testid="review-confirm-button"
            disabled={isConfirming}
            onClick={onConfirm}
            className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-5 py-2 text-xs uppercase tracking-wider text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/70 hover:bg-[var(--color-gold-20)] disabled:opacity-50 font-control"
          >
            {finishReviewLabel}
          </button>
        </div>
      </div>
    </Slab>
  );
}

interface JournalReviewCandidatesProps {
  candidates: RelatedCandidate[];
  selected: string[];
  confirmError: string | null;
  isConfirming: boolean;
  onToggle: (relPath: string) => void;
  onPreview: (target: JournalPreviewTarget) => void;
  onConfirm: () => void;
}

/** Pending candidate related entries (separate from resolved incoming backlinks). */
export function JournalReviewCandidates({
  candidates,
  selected,
  confirmError,
  isConfirming,
  onToggle,
  onPreview,
  onConfirm,
}: JournalReviewCandidatesProps) {
  const { t } = useTranslation();
  const finishReviewLabel = useFinishReviewLabel(candidates.length, selected.length);
  return (
    <Slab intent="stage" className="p-5 sm:p-6" testId="review-related-candidates">
      <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="li-panel-kicker text-[var(--color-gold)]">
            {t('reviewRelatedCandidatesKicker')}
          </p>
          <h2 className="mt-1 text-base font-normal text-[var(--color-primary)] font-divine">
            {t('reviewRelatedCandidatesTitle')}
          </h2>
        </div>
        <span className="text-xs text-[var(--color-muted)] font-order">
          {t('reviewSelectedCount', {
            selected: selected.length,
            total: candidates.length,
          })}
        </span>
      </header>
      <ul className="divide-y divide-white/[0.06]">
        {candidates.map((cand) => {
          const checked = selected.includes(cand.rel_path);
          const hint = cand.reason || cand.abstract || cand.snippet || '';
          const preview = () => onPreview({
            relPath: cand.rel_path,
            title: cand.title,
            date: cand.date,
            reason: hint || undefined,
          });
          return (
            <li key={cand.rel_path} className="flex items-start justify-between gap-3 py-2.5 first:pt-1">
              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <input
                  type="checkbox"
                  aria-label={cand.title || cand.rel_path}
                  checked={checked}
                  onChange={() => onToggle(cand.rel_path)}
                  className="li-gold-checkbox mt-1 shrink-0 cursor-pointer"
                />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={preview}
                    className="block max-w-full cursor-pointer truncate text-left text-sm text-[var(--color-primary)] transition-colors hover:text-[var(--color-gold)]"
                  >
                    {cand.title || cand.rel_path}
                  </button>
                  {hint && (
                    <p className="mt-0.5 line-clamp-2 text-xs text-[var(--color-secondary)]">
                      {hint}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2.5">
                {cand.date && (
                  <span className="text-xs text-[var(--color-muted)] font-order">
                    {cand.date}
                  </span>
                )}
                <button
                  type="button"
                  onClick={preview}
                  className="cursor-pointer rounded-full border border-white/[0.12] px-2.5 py-0.5 text-xs text-[var(--color-cyan)] transition-colors hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)] font-order"
                >
                  {t('reviewPreviewButton')}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-4 flex flex-wrap items-center justify-end gap-3 border-t border-white/[0.08] pt-4">
        {confirmError && (
          <p role="alert" className="mr-auto text-xs text-[var(--color-coral)]">
            {confirmError}
          </p>
        )}
        <button
          type="button"
          data-testid="review-candidates-apply-button"
          disabled={isConfirming}
          onClick={onConfirm}
          className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-5 py-2 text-xs uppercase tracking-wider text-[var(--color-gold)] transition-colors duration-300 hover:border-[var(--color-gold)]/70 hover:bg-[var(--color-gold-20)] disabled:opacity-50 font-control"
        >
          {finishReviewLabel}
        </button>
      </div>
    </Slab>
  );
}
