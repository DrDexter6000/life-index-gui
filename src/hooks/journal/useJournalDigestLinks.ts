import { useState } from 'react';
import { errorCode, errorStatus } from '@/components/journal/journal-detail-helpers';
import type { CanonicalEntryAccess } from '@/hooks/journal/useCanonicalEntry';
import { useLinkDigest } from '@/hooks/useJournals';
import { useTranslation } from '@/hooks/useTranslation';
import { getErrorMessage } from '@/lib/error-messages';

/** A digest's related entries, written under its revision and file guards. */
export function useJournalDigestLinks({ journal, refetch, adoptCanonical }: CanonicalEntryAccess) {
  const { t, lang } = useTranslation();
  const linkDigest = useLinkDigest();
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const mutate = async (action: { add?: string[]; remove?: string[] }) => {
    if (!journal?.date) return false;
    setError(null);
    setConflict(false);
    try {
      await linkDigest.mutateAsync({
        date: journal.date,
        add: action.add ?? [],
        remove: action.remove ?? [],
        expected_revision: journal.digestRevision,
        expected_file_sha256: journal.digestFileSha256,
      });
      const next = await refetch();
      if (next.data) adoptCanonical(next.data);
      return true;
    } catch (err) {
      const code = errorCode(err);
      if (code === 'E0903' || errorStatus(err) === 409) {
        setConflict(true);
        setError(t('digestLinkConflict'));
      } else {
        setError(getErrorMessage({ code: code || 'EDIT_ERROR' }, lang));
      }
      return false;
    }
  };

  /** After a conflict: read the digest as it now stands. */
  const reload = async () => {
    setConflict(false);
    setError(null);
    const next = await refetch();
    if (next.data) adoptCanonical(next.data);
  };

  return { mutate, reload, error, conflict, isPending: linkDigest.isPending };
}

export type JournalDigestLinks = ReturnType<typeof useJournalDigestLinks>;
