import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { journalAPI, type JournalDetail } from '@/lib/api-client';
import { MarkdownRenderer } from '@/components/journal/MarkdownRenderer';
import { CelestialLoader } from '@/components/celestial/CelestialLoader';
import { useTranslation } from '@/hooks/useTranslation';
import { stripTitleHeading } from '@/lib/journal-heading';

export function normalizeCandidateRelPath(raw: string): string {
  const normalized = (raw || '').trim().replace(/\\/g, '/');
  if (!normalized) return '';
  const journalsMatch = normalized.match(/(?:^|\/)(Journals\/\d{4}\/\d{2}\/[^/]+)$/i);
  if (journalsMatch) return journalsMatch[1];
  const fragmentsMatch = normalized.match(/(?:^|\/)(Fragments\/\d{4}\/\d{2}\/[^/]+(?:\/[^/]+)?)$/i);
  if (fragmentsMatch) return fragmentsMatch[1];
  const yearMonthMatch = normalized.match(/(?:^|\/)(\d{4}\/\d{2}\/[^/]+)$/);
  if (yearMonthMatch) return yearMonthMatch[1];
  // Never expose Windows drive letters or host root segments
  if (/^[a-zA-Z]:\//.test(normalized) || normalized.startsWith('/')) {
    const parts = normalized.split('/').filter(Boolean);
    return parts.slice(-3).join('/');
  }
  return normalized.replace(/^\.\//, '');
}

export function toPreviewJournalId(raw: string): string {
  const rel = normalizeCandidateRelPath(raw);
  return rel.replace(/^Journals\//i, '').replace(/\.md$/i, '');
}

export interface JournalPreviewTarget {
  relPath: string;
  title?: string;
  date?: string;
  reason?: string;
}

export interface JournalPreviewModalProps {
  target: JournalPreviewTarget | null;
  selected?: boolean;
  onToggleSelect?: (relPath: string) => void;
  onClose: () => void;
}

/**
 * Floating magazine preview modal for inspecting a related candidate journal
 * without navigating away from the current review/editing page.
 */
export function JournalPreviewModal({
  target,
  selected,
  onToggleSelect,
  onClose,
}: JournalPreviewModalProps) {
  const { t } = useTranslation();
  const [entry, setEntry] = useState<JournalDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!target) {
      setEntry(null);
      setLoading(false);
      setFailed(false);
      return;
    }

    let cancelled = false;
    setEntry(null);
    setLoading(true);
    setFailed(false);

    const previewId = toPreviewJournalId(target.relPath);
    if (!previewId) {
      setFailed(true);
      setLoading(false);
      return;
    }

    void journalAPI
      .getById(previewId)
      .then((detail) => {
        if (!cancelled) setEntry(detail);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [target]);

  useEffect(() => {
    if (!target) return undefined;
    const originalOverflow = document.body.style.overflow;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = originalOverflow;
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [target, onClose]);

  if (!target || typeof document === 'undefined') return null;

  const cleanRelPath = normalizeCandidateRelPath(target.relPath);
  const displayTitle = entry?.title || target.title || cleanRelPath;
  const displayDate = entry?.date || target.date || '';

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle}
      data-testid="journal-preview-modal"
      className="fixed inset-0 z-[9998] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm sm:p-6"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88dvh] w-full max-w-[740px] flex-col overflow-hidden rounded-2xl border border-[var(--color-gold)]/25 bg-[var(--color-ether-panel)] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-white/[0.08] px-6 py-4">
          <div className="min-w-0">
            {displayDate && (
              <p
                className="mb-1 text-xs uppercase tracking-widest text-[var(--color-gold)]"
                style={{ fontFamily: 'var(--font-order)' }}
              >
                {displayDate}
              </p>
            )}
            <h3
              className="truncate text-lg font-normal text-[var(--color-primary)]"
              style={{ fontFamily: 'var(--font-divine)' }}
            >
              {displayTitle}
            </h3>
            {target.reason && (
              <p className="mt-1 text-xs text-[var(--color-secondary)]">
                {target.reason}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('hostAgentMediaClose')}
            className="shrink-0 cursor-pointer rounded-full border border-white/[0.12] px-3 py-1.5 text-xs text-[var(--color-muted)] transition-colors hover:border-white/[0.25] hover:text-[var(--color-primary)]"
            style={{ fontFamily: 'var(--font-control)' }}
          >
            {t('hostAgentMediaClose')}
          </button>
        </header>

        <div className="min-h-[200px] flex-1 overflow-y-auto px-6 py-5">
          {loading && (
            <div className="flex items-center justify-center py-12">
              <CelestialLoader size="md" />
            </div>
          )}
          {failed && !loading && (
            <p className="py-10 text-center text-sm text-[var(--color-coral)]">
              {t('loadFailed')}
            </p>
          )}
          {entry && !loading && (
            <div className="space-y-4">
              {(entry.location || entry.weather || entry.moods.length > 0 || entry.topics.length > 0) && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-secondary)]">
                  {entry.location && <span>{entry.location}</span>}
                  {entry.weather && <span>· {entry.weather}</span>}
                  {entry.moods.length > 0 && <span>· {entry.moods.join(' / ')}</span>}
                  {entry.topics.map((topic) => (
                    <span
                      key={topic}
                      className="rounded-full border border-white/[0.08] px-2 py-0.5 text-[var(--color-cyan)]"
                      style={{ fontFamily: 'var(--font-order)' }}
                    >
                      #{topic}
                    </span>
                  ))}
                </div>
              )}
              <MarkdownRenderer content={stripTitleHeading(entry.content, entry.title).body} />
            </div>
          )}
        </div>

        {onToggleSelect && (
          <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-white/[0.08] px-6 py-3.5">
            <span className="truncate text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
              {cleanRelPath}
            </span>
            <button
              type="button"
              data-testid="journal-preview-toggle-link"
              onClick={() => onToggleSelect(target.relPath)}
              className={`shrink-0 cursor-pointer rounded-full border px-4 py-1.5 text-xs transition-colors ${
                selected
                  ? 'border-[var(--color-gold)]/55 bg-[var(--color-gold-10)] text-[var(--color-gold)]'
                  : 'border-white/[0.15] text-[var(--color-primary)] hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)]'
              }`}
              style={{ fontFamily: 'var(--font-control)' }}
            >
              {selected ? t('reviewPreviewSelected') : t('reviewPreviewSelect')}
            </button>
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}
