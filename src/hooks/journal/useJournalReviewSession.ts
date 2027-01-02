import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { JournalRouteState } from '@/components/journal/journal-detail-helpers';
import { errorCode } from '@/components/journal/journal-detail-helpers';
import {
  normalizeCandidateRelPath,
  type JournalPreviewTarget,
} from '@/components/journal/JournalPreviewModal';
import type { CanonicalEntryAccess } from '@/hooks/journal/useCanonicalEntry';
import { useEntryTaskGuard } from '@/hooks/journal/useEntryTaskGuard';
import { useConfirmJournal } from '@/hooks/useJournals';
import { useTranslation } from '@/hooks/useTranslation';
import { getErrorMessage } from '@/lib/error-messages';

const reviewSelectionKey = (id: string) => `li-review-selection:${id}`;

/** Picks survive a refresh of the review page, like the candidates do. */
function readReviewSelection(id: string): string[] {
  try {
    const stored: unknown = JSON.parse(sessionStorage.getItem(reviewSelectionKey(id)) ?? '[]');
    return Array.isArray(stored) ? stored.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

function storeReviewSelection(id: string, selection: string[]): void {
  try {
    if (selection.length > 0) sessionStorage.setItem(reviewSelectionKey(id), JSON.stringify(selection));
    else sessionStorage.removeItem(reviewSelectionKey(id));
  } catch {
    // Storage is unavailable; the picks simply do not survive a refresh.
  }
}

interface JournalReviewSessionOptions extends CanonicalEntryAccess {
  id: string;
}

/**
 * The post-save review of one entry: the suggested related entries, which of
 * them are picked, the one being previewed, and confirming (or skipping) them.
 */
export function useJournalReviewSession({
  id,
  journal,
  refetch,
  adoptCanonical,
}: JournalReviewSessionOptions) {
  const { t, lang } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const confirmJournal = useConfirmJournal();
  const beginEntryTask = useEntryTaskGuard();
  const [selected, setSelected] = useState<string[]>(() => readReviewSelection(id));
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [previewTarget, setPreviewTarget] = useState<JournalPreviewTarget | null>(null);
  const saveFirst = (location.state as JournalRouteState | null)?.saveFirst ?? null;

  const toggleCandidate = (relPath: string) => {
    const next = selected.includes(relPath)
      ? selected.filter((item) => item !== relPath)
      : [...selected, relPath];
    setSelected(next);
    storeReviewSelection(id, next);
  };

  /** With nothing picked this only finishes the review. */
  const confirm = async () => {
    setConfirmError(null);
    const stillHere = beginEntryTask();
    const targetId = journal?.relPath ?? id;
    const normalizedLinks = selected
      .map((item) => normalizeCandidateRelPath(item))
      .filter(Boolean);
    if (normalizedLinks.length > 0) {
      try {
        await confirmJournal.mutateAsync({
          id: targetId,
          data: { related_entries: normalizedLinks },
        });
        const refreshed = await refetch();
        if (refreshed.data) adoptCanonical(refreshed.data);
      } catch (err) {
        const code = errorCode(err);
        setConfirmError(code ? getErrorMessage({ code }, lang) : t('editSaveFailed'));
        return;
      }
    }
    storeReviewSelection(id, []);
    if (stillHere()) navigate(`/journal/${id}`, { replace: true });
  };

  return {
    saveFirst,
    candidates: saveFirst?.relatedCandidates ?? [],
    selected,
    toggleCandidate,
    previewTarget,
    openPreview: setPreviewTarget,
    closePreview: () => setPreviewTarget(null),
    confirm,
    confirmError,
    isConfirming: confirmJournal.isPending,
  };
}
