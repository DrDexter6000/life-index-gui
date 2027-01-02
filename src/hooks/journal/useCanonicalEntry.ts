import { useState } from 'react';
import { useJournal } from '@/hooks/useJournals';
import type { JournalDetail } from '@/lib/api-client';

/**
 * The entry as currently shown: the fetched one, or the newer copy a write on
 * this page read back. Every writer replaces it through `adoptCanonical`.
 */
export function useCanonicalEntry(id: string, searchParams: URLSearchParams) {
  const { data, isLoading, error, refetch } = useJournal(id, searchParams);
  const [override, adoptCanonical] = useState<JournalDetail | null>(null);
  return {
    journal: override ?? data,
    hasOverride: override !== null,
    isLoading,
    error,
    refetch,
    adoptCanonical,
  };
}

/** What a write on this page needs to read the entry back. */
export type CanonicalEntryAccess = Pick<
  ReturnType<typeof useCanonicalEntry>,
  'journal' | 'refetch' | 'adoptCanonical'
>;
