import { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { journalAPI, type JournalSummary } from '@/lib/api-client';

const CANDIDATE_LIMIT = 6;

export interface DigestLinkFormProps {
  linkedPaths: string[];
  pending: boolean;
  /** Resolves true once the link is taken; `entry` is absent for a pasted path. */
  onAdd: (relPath: string, entry?: JournalSummary) => Promise<boolean>;
}

/**
 * Add a related entry: search by title or words, then pick. A pasted
 * `Journals/…` path still links directly. Not a <form>: it also sits inside
 * the entry's edit form.
 */
export function DigestLinkForm({ linkedPaths, pending, onAdd }: DigestLinkFormProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [candidates, setCandidates] = useState<JournalSummary[] | null>(null);

  const add = async (relPath: string, entry?: JournalSummary) => {
    if (await onAdd(relPath, entry)) {
      setQuery('');
      setCandidates(null);
    }
  };

  const submit = async () => {
    const text = query.trim();
    if (!text) return;
    if (/^Journals\//i.test(text)) {
      await add(text);
      return;
    }
    setSearching(true);
    setFailed(false);
    try {
      const { results } = await journalAPI.search({ query: text, limit: CANDIDATE_LIMIT });
      setCandidates(results.filter((entry) => entry.relPath && !linkedPaths.includes(entry.relPath)));
    } catch {
      setCandidates(null);
      setFailed(true);
    } finally {
      setSearching(false);
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          data-testid="digest-link-input"
          aria-label={t('digestRelatedAddPlaceholder')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setCandidates(null);
            setFailed(false);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!pending && !searching) void submit();
          }}
          placeholder={t('digestRelatedAddPlaceholder')}
          className="li-ether-input min-w-0 flex-1 rounded-xl px-3 py-2 text-xs text-[var(--color-primary)] outline-none"
        />
        <button
          type="button"
          onClick={() => void submit()}
          data-testid="digest-link-add-button"
          disabled={!query.trim() || pending || searching}
          className="cursor-pointer rounded-full border border-[var(--color-gold)]/40 px-4 py-2 text-xs text-[var(--color-gold)] transition-colors hover:border-[var(--color-gold)]/70 disabled:opacity-50"
          style={{ fontFamily: 'var(--font-control)' }}
        >
          {t('digestRelatedSearch')}
        </button>
      </div>
      {failed && (
        <p role="alert" className="mt-2 text-xs text-[var(--color-coral)]">
          {t('digestRelatedSearchFailed')}
        </p>
      )}
      {candidates?.length === 0 && (
        <p role="status" className="mt-2 text-xs text-[var(--color-secondary)]">
          {t('digestRelatedNoMatch')}
        </p>
      )}
      {candidates && candidates.length > 0 && (
        <ul data-testid="digest-link-candidates" className="mt-2 divide-y divide-white/[0.06]">
          {candidates.map((entry) => (
            <li key={entry.relPath}>
              <button
                type="button"
                disabled={pending}
                onClick={() => void add(entry.relPath as string, entry)}
                className="flex w-full cursor-pointer items-baseline gap-2 py-2 text-left text-sm text-[var(--color-primary)] transition-colors hover:text-[var(--color-gold)] disabled:opacity-50"
              >
                <span className="shrink-0 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                  {entry.date}
                </span>
                <span className="truncate">{entry.title}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
