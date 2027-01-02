/** What the page shows when the entry is gone, cannot load, or has just come back. */
import { Link } from 'react-router';
import { motion } from 'motion/react';
import { Slab } from '@/components/surface';
import {
  errorCode,
  errorDetails,
  errorStatus,
} from '@/components/journal/journal-detail-helpers';
import type { DeletedOutcome, RestoredNotice } from '@/hooks/journal/useJournalDeleteFlow';
import { useTranslation } from '@/hooks/useTranslation';
import { toCanonicalJournalRelPath } from '@/lib/v1-contract';

interface RestoreControls {
  restoreError: string | null;
  restoreRefreshFailed: boolean;
  isRestoring: boolean;
  onRetryRefresh: () => void;
}

function RestoreError({
  className,
  restoreError,
  restoreRefreshFailed,
  onRetryRefresh,
}: Omit<RestoreControls, 'isRestoring'> & { className: string }) {
  const { t } = useTranslation();
  if (!restoreError) return null;
  return (
    <div role="alert" className={className}>
      <span>{restoreError}</span>
      {restoreRefreshFailed && (
        <button
          type="button"
          data-testid="journal-restore-retry-refresh"
          onClick={onRetryRefresh}
          className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 px-3 py-1 text-[var(--color-gold)] transition-colors hover:border-[var(--color-gold)]/70"
        >
          {t('retryRefresh')}
        </button>
      )}
    </div>
  );
}

interface JournalDeletedOutcomeViewProps extends RestoreControls {
  outcome: DeletedOutcome;
  onBack: () => void;
  onRestore: (relPath: string) => void;
}

/** In place of the entry right after it was moved to Deleted Entries. */
export function JournalDeletedOutcomeView({
  outcome,
  restoreError,
  restoreRefreshFailed,
  isRestoring,
  onBack,
  onRestore,
  onRetryRefresh,
}: JournalDeletedOutcomeViewProps) {
  const { t } = useTranslation();
  return (
    <div className="li-page-shell" data-testid="journal-deleted-outcome">
      <div className="li-workbench mx-auto space-y-6 pb-20">
        <div className="pt-4">
          <button
            type="button"
            aria-label={t('back')}
            onClick={onBack}
            className="inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
          >
            <span className="material-symbols-outlined text-base">arrow_back</span>
            <span>{t('back')}</span>
          </button>
        </div>
        <Slab intent="stage" className="space-y-4 p-6 sm:p-8">
          <p className="li-panel-kicker text-[var(--color-gold)]">{t('deleteDoneKicker')}</p>
          <h1
            className="text-2xl font-normal text-[var(--color-primary)] font-divine"
          >
            {outcome.alreadyDeleted ? t('deleteDoneAlreadyTitle') : t('deleteDoneTitle')}
          </h1>
          <p className="text-sm text-[var(--color-primary)]">
            {outcome.title}
            {outcome.date ? ` · ${outcome.date}` : ''}
          </p>
          <p className="text-sm leading-relaxed text-[var(--color-secondary)]">
            {t('deleteDoneDesc')}
          </p>
          {outcome.indexDegraded && (
            <p
              role="status"
              data-testid="delete-done-index-degraded"
              className="rounded-xl border border-[var(--color-amber)]/35 bg-[var(--color-amber)]/10 px-4 py-3 text-xs text-[var(--color-amber)]"
            >
              {t('deleteDoneIndexDegraded')}
            </p>
          )}
          <RestoreError
            className="flex flex-wrap items-center gap-3 text-xs text-[var(--color-coral)]"
            restoreError={restoreError}
            restoreRefreshFailed={restoreRefreshFailed}
            onRetryRefresh={onRetryRefresh}
          />
          <div className="flex flex-wrap items-center gap-3 pt-2">
            {!restoreRefreshFailed && (
              <button
                type="button"
                data-testid="journal-undo-restore-button"
                disabled={isRestoring}
                onClick={() => onRestore(outcome.relPath)}
                className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-5 py-2 text-xs text-[var(--color-gold)] transition-colors hover:border-[var(--color-gold)]/70 hover:bg-[var(--color-gold-20)] disabled:opacity-50 font-control"
              >
                {isRestoring ? t('restoringEntry') : t('deleteUndoRestore')}
              </button>
            )}
            <Link
              to="/deleted"
              className="rounded-full border border-white/[0.12] px-5 py-2 text-xs text-[var(--color-primary)] transition-colors hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)] font-control"
            >
              {t('deleteViewDeletedList')}
            </Link>
          </div>
        </Slab>
      </div>
    </div>
  );
}

interface JournalUnavailableViewProps extends RestoreControls {
  id: string;
  error: unknown;
  onBack: () => void;
  onRestore: (relPath: string) => void;
  onRetry: () => void;
}

/** Deleted, not found, or failed to load: three different things, said apart. */
export function JournalUnavailableView({
  id,
  error,
  restoreError,
  restoreRefreshFailed,
  isRestoring,
  onBack,
  onRestore,
  onRetryRefresh,
  onRetry,
}: JournalUnavailableViewProps) {
  const { t } = useTranslation();
  const isMissing = !error || errorStatus(error) === 404;
  const missingDetails = error ? errorDetails(error) : undefined;
  const isDeletedMissing = Boolean(
    error
    && errorCode(error) === 'JOURNAL_NOT_FOUND'
    && missingDetails?.deleted === true,
  );
  const deletedTargetRel =
    (typeof missingDetails?.rel_path === 'string' && missingDetails.rel_path)
    || toCanonicalJournalRelPath(id);

  return (
    <div className="li-workbench mx-auto px-6 py-20 text-center">
      <motion.button
        type="button"
        aria-label={t('back')}
        onClick={onBack}
        className="mb-10 inline-flex cursor-pointer items-center gap-2 text-xs text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
      >
        <span className="material-symbols-outlined text-base">arrow_back</span>
        <span>{t('back')}</span>
      </motion.button>

      <motion.div
        className="py-16"
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, ease: [0.23, 1, 0.32, 1] }}
      >
        <span className="material-symbols-outlined mb-4 block text-5xl text-[var(--color-secondary)]">
          {isDeletedMissing ? 'restore_from_trash' : isMissing ? 'explore_off' : 'cloud_off'}
        </span>
        <h2 className="mb-2 text-xl font-semibold text-[var(--color-primary)]">
          {isDeletedMissing
            ? t('deletedEntryPageTitle')
            : isMissing
              ? t('journalNotFound')
              : t('loadFailed')}
        </h2>
        <p className="mb-8 text-sm text-[var(--color-secondary)]">
          {isDeletedMissing
            ? t('deletedEntryPageDesc')
            : isMissing
              ? t('journalMoved')
              : t('checkNetwork')}
        </p>
        <RestoreError
          className="mb-4 flex flex-wrap items-center justify-center gap-3 text-xs text-[var(--color-coral)]"
          restoreError={restoreError}
          restoreRefreshFailed={restoreRefreshFailed}
          onRetryRefresh={onRetryRefresh}
        />
        {isDeletedMissing ? (
          <div className="flex flex-wrap items-center justify-center gap-3">
            {!restoreRefreshFailed && (
              <button
                type="button"
                data-testid="journal-deleted-404-restore"
                disabled={isRestoring}
                onClick={() => onRestore(deletedTargetRel)}
                className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--color-gold)]/45 bg-[var(--color-gold-10)] px-5 py-2.5 text-sm font-medium text-[var(--color-gold)] transition-colors duration-300 hover:bg-[var(--color-gold-20)] disabled:opacity-50"
              >
                {isRestoring ? t('restoringEntry') : t('deleteUndoRestore')}
              </button>
            )}
            <Link
              to="/deleted"
              className="inline-flex items-center gap-2 rounded-full border border-white/[0.12] px-5 py-2.5 text-sm text-[var(--color-primary)] transition-colors duration-300 hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)]"
            >
              {t('deleteViewDeletedList')}
            </Link>
          </div>
        ) : !isMissing && (
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-[var(--color-gold)]/30 bg-[var(--color-gold-10)] px-5 py-2.5 text-sm font-medium text-[var(--color-gold)] transition-colors duration-300 hover:bg-[var(--color-gold-20)]"
          >
            <span className="material-symbols-outlined text-base">refresh</span>
            {t('retry')}
          </button>
        )}
      </motion.div>
    </div>
  );
}

/** Restored entry non-blocking advisories (missing attachments / degraded index). */
export function JournalRestoredWarnings({
  notice,
  onDismiss,
}: {
  notice: RestoredNotice;
  onDismiss: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="journal-restored-warnings-banner"
      role="status"
      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[var(--color-amber)]/35 bg-[var(--color-amber)]/10 px-4 py-3 text-xs text-[var(--color-amber)]"
    >
      <div className="space-y-1">
        <p className="font-medium text-[var(--color-primary)]">
          {t('journalRestoredNotice')}
        </p>
        {notice.missingAttachments.length > 0 && (
          <p>
            {t('restoreMissingAttachments', {
              count: notice.missingAttachments.length,
            })}
          </p>
        )}
        {notice.indexDegraded && <p>{t('restoreIndexDegraded')}</p>}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 cursor-pointer text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
      >
        {t('dismiss')}
      </button>
    </div>
  );
}
