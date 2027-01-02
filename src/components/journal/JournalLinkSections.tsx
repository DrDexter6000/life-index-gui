import { Link } from 'react-router';
import { listOutgoingLinks } from '@/components/journal/journal-detail-helpers';
import { useTranslation } from '@/hooks/useTranslation';
import type { JournalDetail } from '@/lib/api-client';
import { buildEntryHref } from '@/lib/v1-contract';

export function DeletedLinkBadge() {
  const { t } = useTranslation();
  return (
    <span
      data-testid="related-entry-deleted-badge"
      className="shrink-0 rounded-full border border-white/[0.12] px-2 py-0.5 text-[var(--text-caption)] text-[var(--color-muted)] font-order"
    >
      {t('relatedEntryDeletedBadge')}
    </span>
  );
}

/** Confirmed outgoing related entries (for non-digest journals). */
export function JournalRelatedEntriesSection({ journal }: { journal: JournalDetail }) {
  const { t } = useTranslation();
  const links = listOutgoingLinks(journal);
  return (
    <section
      data-testid="journal-related-entries-section"
      data-surface-tier="ruled"
      className="li-ruled pt-5"
      aria-label={t('digestRelatedTitle')}
    >
      <header className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-normal text-[var(--color-gold)] font-divine">
          {t('digestRelatedTitle')}
        </h2>
        <span className="li-panel-kicker">{links.length}</span>
      </header>
      <ul className="divide-y divide-white/[0.06]">
        {links.map((related) => (
          <li key={related.rawPath} className="py-2.5">
            <Link
              to={buildEntryHref({ rel_path: related.path })}
              className={`flex items-baseline justify-between gap-4 text-sm transition-colors duration-300 hover:text-[var(--color-gold)] ${
                related.isDeleted ? 'text-[var(--color-muted)]' : 'text-[var(--color-cyan)]'
              }`}
            >
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="truncate">{related.title}</span>
                {related.isDeleted && <DeletedLinkBadge />}
              </span>
              <span className="shrink-0 text-xs text-[var(--color-muted)] font-order">
                {related.date}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 3-State Backlinks Panel Shell (resolved / empty / unindexed). */
export function JournalBacklinksSection({ journal }: { journal: JournalDetail }) {
  const { t } = useTranslation();
  const backlinkedBy = journal.backlinkedBy ?? [];
  const backlinksStatus =
    journal.backlinksStatus ?? (backlinkedBy.length > 0 ? 'resolved' : 'empty');
  return (
    <section
      data-testid="journal-backlinks-section"
      data-backlinks-status={backlinksStatus}
      data-surface-tier="ruled"
      className="li-ruled pt-5"
      aria-label={t('backlinksTitle')}
    >
      <header className="mb-3 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-normal text-[var(--color-gold)] font-divine">
          {t('backlinksTitle')}
        </h2>
        <span className="li-panel-kicker">{t('backlinksKicker')}</span>
      </header>

      {backlinksStatus === 'resolved' && backlinkedBy.length > 0 ? (
        <ul className="divide-y divide-white/[0.06]">
          {backlinkedBy.map((ref) => {
            const locator = (ref.relPath ?? ref.id).split('/').pop()?.replace(/\.md$/i, '') ?? '';
            return (
              <li key={ref.relPath ?? ref.id} className="py-2.5">
                <Link
                  to={buildEntryHref(ref)}
                  className="flex items-baseline justify-between gap-4 text-sm text-[var(--color-primary)] transition-colors duration-300 hover:text-[var(--color-gold)]"
                >
                  <span className="min-w-0 truncate">{ref.title.trim() || locator}</span>
                  {ref.date && (
                    <span className="shrink-0 text-xs text-[var(--color-muted)] font-order">
                      {ref.date}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      ) : backlinksStatus === 'unindexed' ? (
        <div className="space-y-1.5 text-sm text-[var(--color-secondary)]">
          <p>{t('backlinksUnindexed')}</p>
          <p className="text-xs text-[var(--color-muted)] font-order">
            {t('backlinksUnindexedCommand')}
          </p>
        </div>
      ) : (
        <p className="text-sm text-[var(--color-secondary)]">
          {t('backlinksEmpty')}
        </p>
      )}
    </section>
  );
}
