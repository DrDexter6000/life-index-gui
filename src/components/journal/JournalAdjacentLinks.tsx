import { Link } from 'react-router';
import { useRecentJournals } from '@/hooks/useJournals';
import { useTranslation } from '@/hooks/useTranslation';
import { archiveRelPathKey, buildEntryHref } from '@/lib/v1-contract';

const ADJACENT_LOOKUP_LIMIT = 50;
const ADJACENT_CACHE_STALE_MS = 5 * 60 * 1000;

/**
 * Links to the entries written just before and after this one. The list comes
 * newest first; an entry outside it gets no links rather than wrong ones.
 */
export function JournalAdjacentLinks({ relPath }: { relPath: string }) {
  const { t } = useTranslation();
  const { data: entries = [] } = useRecentJournals(ADJACENT_LOOKUP_LIMIT, {
    staleTime: ADJACENT_CACHE_STALE_MS,
  });
  const key = archiveRelPathKey(relPath);
  const index = entries.findIndex((entry) => archiveRelPathKey(entry.relPath ?? entry.id) === key);
  const older = index >= 0 ? entries[index + 1] : undefined;
  const newer = index > 0 ? entries[index - 1] : undefined;
  if (!older && !newer) return null;

  const linkClass = 'text-sm text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-gold)]';
  return (
    <nav
      // On phones the bottom padding lifts the links clear of the back-to-top button.
      data-testid="journal-adjacent-entries"
      aria-label={`${t('journalPrevEntry')} / ${t('journalNextEntry')}`}
      className="li-ruled flex items-center justify-between gap-4 pt-5 max-sm:pb-12"
    >
      {older && (
        <Link
          to={buildEntryHref(older)}
          data-testid="journal-prev-entry"
          title={older.title}
          aria-label={`${t('journalPrevEntry')}: ${older.title}`}
          className={linkClass}
        >
          ← {t('journalPrevEntry')}
        </Link>
      )}
      {newer && (
        <Link
          to={buildEntryHref(newer)}
          data-testid="journal-next-entry"
          title={newer.title}
          aria-label={`${t('journalNextEntry')}: ${newer.title}`}
          className={`ml-auto ${linkClass}`}
        >
          {t('journalNextEntry')} →
        </Link>
      )}
    </nav>
  );
}
