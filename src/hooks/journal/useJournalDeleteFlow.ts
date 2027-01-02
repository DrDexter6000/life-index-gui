import { useCallback, useRef, useState } from 'react';
import type { JournalDeleteData } from '@/api';
import { errorCode, errorDetails } from '@/components/journal/journal-detail-helpers';
import type { CanonicalEntryAccess } from '@/hooks/journal/useCanonicalEntry';
import { useEntryTaskGuard } from '@/hooks/journal/useEntryTaskGuard';
import { useCanDeleteJournal, useRestoreJournal } from '@/hooks/useJournals';
import { useTranslation } from '@/hooks/useTranslation';
import { getErrorMessage } from '@/lib/error-messages';
import { scrollAppTo } from '@/lib/scroll-container';
import { toCanonicalJournalRelPath } from '@/lib/v1-contract';

export interface DeletedOutcome {
  title: string;
  date?: string;
  relPath: string;
  indexDegraded: boolean;
  alreadyDeleted?: boolean;
}

export interface RestoredNotice {
  missingAttachments: string[];
  indexDegraded: boolean;
}

interface JournalDeleteFlowOptions extends CanonicalEntryAccess {
  id: string;
}

/**
 * Moving one entry to Deleted Entries and bringing it back: the dialog, the
 * in-place outcome, restore (also from the 404 of a deleted entry), and what the
 * restore has to report.
 */
export function useJournalDeleteFlow({
  id,
  journal,
  refetch,
  adoptCanonical,
}: JournalDeleteFlowOptions) {
  const { t, lang } = useTranslation();
  const restoreJournal = useRestoreJournal();
  const canDelete = useCanDeleteJournal();
  const beginEntryTask = useEntryTaskGuard();
  /** Set when the dialog opens; late delete results are checked against it. */
  const dialogEntryRef = useRef<() => boolean>(() => true);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [deletedOutcome, setDeletedOutcome] = useState<DeletedOutcome | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreRefreshFailed, setRestoreRefreshFailed] = useState(false);
  const [restoredNotice, setRestoredNotice] = useState<RestoredNotice | null>(null);
  const pendingRestoredNoticeRef = useRef<RestoredNotice | null>(null);

  const openDialog = useCallback(() => {
    dialogEntryRef.current = beginEntryTask();
    setIsDialogOpen(true);
  }, [beginEntryTask]);

  const closeDialog = useCallback(() => setIsDialogOpen(false), []);

  const showOutcome = useCallback((outcome: DeletedOutcome) => {
    setIsDialogOpen(false);
    setRestoreError(null);
    setRestoreRefreshFailed(false);
    setDeletedOutcome(outcome);
    scrollAppTo(0);
  }, []);

  const completeDelete = useCallback(
    (result: JournalDeleteData) => {
      if (!dialogEntryRef.current()) return;
      showOutcome({
        title: result.display_label || result.title || journal?.title || id,
        date: result.date || journal?.date,
        relPath: result.rel_path || journal?.relPath || toCanonicalJournalRelPath(id),
        indexDegraded: result.index_status === 'degraded',
      });
    },
    [journal?.date, journal?.relPath, journal?.title, id, showOutcome],
  );

  const markAlreadyDeleted = useCallback(() => {
    if (!dialogEntryRef.current()) return;
    showOutcome({
      title: journal?.title || id,
      date: journal?.date,
      relPath: journal?.relPath || toCanonicalJournalRelPath(id),
      indexDegraded: false,
      alreadyDeleted: true,
    });
  }, [journal?.date, journal?.relPath, journal?.title, id, showOutcome]);

  const finishRestoreReload = useCallback(
    async (stillHere: () => boolean, notice: RestoredNotice) => {
      try {
        const refreshed = await refetch();
        if (!stillHere()) return;
        if (!refreshed || refreshed.error || !refreshed.data) {
          throw new Error('restore refresh failed');
        }
        adoptCanonical(refreshed.data);
        pendingRestoredNoticeRef.current = null;
        setDeletedOutcome(null);
        setRestoreRefreshFailed(false);
        setRestoreError(null);
        setRestoredNotice(notice);
        scrollAppTo(0);
      } catch {
        if (!stillHere()) return;
        pendingRestoredNoticeRef.current = notice;
        setRestoreRefreshFailed(true);
        setRestoreError(t('restoreRefreshFailed'));
      }
    },
    [adoptCanonical, refetch, t],
  );

  const restore = async (targetRelPath: string) => {
    const stillHere = beginEntryTask();
    setRestoreError(null);
    setRestoreRefreshFailed(false);
    let restoreResult: Awaited<ReturnType<typeof restoreJournal.mutateAsync>>;
    try {
      restoreResult = await restoreJournal.mutateAsync({ id: targetRelPath });
    } catch (err) {
      if (!stillHere()) return;
      const code = errorCode(err);
      const details = errorDetails(err);
      const base = code ? getErrorMessage({ code }, lang) : t('restoreEntryFailed');
      const conflictAttachment = typeof details?.attachment === 'string' ? details.attachment : '';
      setRestoreError(conflictAttachment ? `${base} (${conflictAttachment})` : base);
      return;
    }
    if (!stillHere()) return;
    await finishRestoreReload(stillHere, {
      missingAttachments: Array.isArray(restoreResult?.missing_attachments)
        ? restoreResult.missing_attachments
        : [],
      indexDegraded: restoreResult?.index_status === 'degraded',
    });
  };

  /** The restore went through but reading the entry back did not: reload only, keeping the original receipt. */
  const retryRestoreReload = () => finishRestoreReload(
    beginEntryTask(),
    pendingRestoredNoticeRef.current ?? {
      missingAttachments: [],
      indexDegraded: false,
    },
  );

  const restoredHasWarnings = Boolean(
    restoredNotice
    && (restoredNotice.missingAttachments.length > 0 || restoredNotice.indexDegraded),
  );

  const dismissRestoredNotice = useCallback(() => setRestoredNotice(null), []);

  return {
    canDelete,
    isDialogOpen,
    openDialog,
    closeDialog,
    completeDelete,
    markAlreadyDeleted,
    deletedOutcome,
    restore,
    retryRestoreReload,
    isRestoring: restoreJournal.isPending,
    restoreError,
    restoreRefreshFailed,
    restoredNotice,
    restoredHasWarnings,
    dismissRestoredNotice,
  };
}
