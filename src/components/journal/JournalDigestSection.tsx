import { Link } from 'react-router';
import { DigestLinkForm } from '@/components/journal/DigestLinkForm';
import { listOutgoingLinks } from '@/components/journal/journal-detail-helpers';
import { DeletedLinkBadge } from '@/components/journal/JournalLinkSections';
import type { JournalDigestLinks } from '@/hooks/journal/useJournalDigestLinks';
import { useTranslation } from '@/hooks/useTranslation';
import type { JournalDetail } from '@/lib/api-client';
import { buildEntryHref } from '@/lib/v1-contract';

interface JournalDigestSectionProps {
  journal: JournalDetail;
  links: JournalDigestLinks;
}

/** What only a digest has: its source fragments and its editable related entries. */
export function JournalDigestSection({ journal, links }: JournalDigestSectionProps) {
  const { t } = useTranslation();
  const sourceFragments = journal.sourceFragments ?? [];
  const relatedEntries = journal.relatedEntries ?? [];

  return (
    <>
      {/* Digest Source Fragments Attribution Fold */}
      <details
        data-testid="digest-sources-panel"
        className="mt-6 border-t border-white/[0.06] pt-5"
      >
        <summary
          className="cursor-pointer text-xs uppercase tracking-widest text-[var(--color-gold)] font-order"
        >
          {t('digestSourcesTitle')} ({sourceFragments.length})
        </summary>
        {sourceFragments.length === 0 ? (
          <p className="mt-3 text-xs leading-relaxed text-[var(--color-secondary)]">
            {t('digestSourcesEmpty')}
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {sourceFragments.map((src) => (
              <li key={src.id}>
                <Link
                  to={buildEntryHref(src)}
                  className="inline-flex items-baseline gap-2 text-sm text-[var(--color-cyan)] transition-colors duration-300 hover:text-[var(--color-gold)]"
                >
                  {src.date && (
                    <span className="text-xs text-[var(--color-muted)] font-order">
                      {src.date}
                    </span>
                  )}
                  <span>{src.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </details>

      {/* Digest Related Entries Optimistic-Concurrency Editor (POST /api/v1/reader/digest/link) */}
      {journal.date && (
        <div
          data-testid="digest-related-entries-panel"
          className="mt-6 border-t border-white/[0.06] pt-5"
        >
          <p className="li-panel-kicker mb-3 text-[var(--color-gold)]">
            {t('digestRelatedTitle')}
          </p>
          {relatedEntries.length === 0 ? (
            <p className="mb-3 text-xs text-[var(--color-secondary)]">
              {t('digestRelatedEmpty')}
            </p>
          ) : (
            <ul className="mb-3 space-y-2">
              {listOutgoingLinks(journal).map((related) => (
                <li key={related.rawPath} className="flex items-center justify-between gap-3 text-xs">
                  <Link
                    to={buildEntryHref({ rel_path: related.rawPath })}
                    className={`flex min-w-0 items-baseline gap-2 text-sm transition-colors duration-300 hover:text-[var(--color-gold)] ${
                      related.isDeleted ? 'text-[var(--color-muted)]' : 'text-[var(--color-cyan)]'
                    }`}
                  >
                    {related.date && (
                      <span className="shrink-0 text-xs text-[var(--color-muted)] font-order">
                        {related.date}
                      </span>
                    )}
                    <span className="truncate">{related.title}</span>
                    {related.isDeleted && <DeletedLinkBadge />}
                  </Link>
                  <button
                    type="button"
                    disabled={links.isPending}
                    onClick={() => void links.mutate({ remove: [related.rawPath] })}
                    className="shrink-0 cursor-pointer text-[var(--color-muted)] transition-colors hover:text-[var(--color-coral)] disabled:opacity-50"
                  >
                    {t('digestRelatedRemove')}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <DigestLinkForm
            linkedPaths={relatedEntries}
            pending={links.isPending}
            onAdd={(relPath) => links.mutate({ add: [relPath] })}
          />
          {links.error && (
            <div role="alert" className="mt-2 flex flex-wrap items-center gap-3 text-xs text-[var(--color-coral)]">
              <span>{links.error}</span>
              {links.conflict && (
                <button
                  type="button"
                  data-testid="digest-link-reload-button"
                  onClick={() => void links.reload()}
                  className="cursor-pointer rounded-full border border-[var(--color-gold)]/45 px-3 py-1 text-[var(--color-gold)]"
                >
                  {t('digestLinkReload')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
