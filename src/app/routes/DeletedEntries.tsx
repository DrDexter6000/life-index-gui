import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { Slab } from '@/components/surface';
import { PageLoader } from '@/components/celestial/CelestialLoader';
import { useDeleteCapability, useDeletedJournals, useRestoreJournal } from '@/hooks/useJournals';
import { useTranslation } from '@/hooks/useTranslation';
import { buildEntryHref } from '@/lib/v1-contract';
import { getErrorMessage } from '@/lib/error-messages';
import type { DeletedJournalSummary } from '@/lib/api-client';

const PAGE_SIZE = 20;

interface RestoredNotice {
  title: string;
  href: string;
  missingAttachments: string[];
  indexDegraded: boolean;
}

function formatDeletedTimestamp(raw: string | null, lang: 'zh' | 'en'): string {
  if (!raw) return '';
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(parsed);
}

function readErrorCode(err: unknown): string {
  if (!(err instanceof Error)) return '';
  return 'code' in err ? String((err as { code?: unknown }).code ?? '') : '';
}

function extractRestoreError(err: unknown, lang: 'zh' | 'en', fallback: string): string {
  if (!(err instanceof Error)) return fallback;
  const code = readErrorCode(err);
  const details =
    'details' in err && typeof (err as { details?: unknown }).details === 'object'
      ? ((err as { details?: Record<string, unknown> }).details ?? undefined)
      : undefined;
  const base = code ? getErrorMessage({ code }, lang) : fallback;
  const attachment = typeof details?.attachment === 'string' ? details.attachment : '';
  return attachment ? `${base} (${attachment})` : base;
}

export default function DeletedEntries() {
  const { t, lang } = useTranslation();
  const {
    supported: canDelete,
    isLoading: capabilityLoading,
    isSettled: capabilitySettled,
  } = useDeleteCapability();
  const [offset, setOffset] = useState(0);
  const [previousItems, setPreviousItems] = useState<DeletedJournalSummary[]>([]);
  const queryEnabled = capabilitySettled && canDelete;
  const { data, isLoading, isFetching, isError, refetch } = useDeletedJournals(
    { limit: PAGE_SIZE, offset },
    queryEnabled,
  );
  const restoreMutation = useRestoreJournal();
  const [restoringPath, setRestoringPath] = useState<string | null>(null);
  const [restoredNotice, setRestoredNotice] = useState<RestoredNotice | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const items = useMemo(() => {
    const pageItems = data?.items ?? [];
    if (offset === 0 || previousItems.length === 0) return pageItems;
    const seen = new Set(previousItems.map((item) => item.relPath));
    const merged = [...previousItems];
    for (const item of pageItems) {
      if (!seen.has(item.relPath)) {
        seen.add(item.relPath);
        merged.push(item);
      }
    }
    return merged;
  }, [data?.items, offset, previousItems]);

  const resetToFirstPage = () => {
    setPreviousItems([]);
    if (offset !== 0) {
      setOffset(0);
    } else {
      void refetch();
    }
  };

  const handleLoadMore = () => {
    if (isFetching) return;
    setPreviousItems(items);
    setOffset((prev) => prev + PAGE_SIZE);
  };

  const handleRestore = async (item: DeletedJournalSummary) => {
    setRestoringPath(item.relPath);
    setRestoreError(null);
    setRestoredNotice(null);
    try {
      const result = await restoreMutation.mutateAsync({ id: item.relPath });
      const href = buildEntryHref({
        rel_path: result.rel_path || item.relPath,
        date: result.date || item.date,
        entryKind: item.entryKind,
      });
      setRestoredNotice({
        title: result.display_label || result.title || item.title,
        href,
        missingAttachments: Array.isArray(result.missing_attachments)
          ? result.missing_attachments
          : [],
        indexDegraded: result.index_status === 'degraded',
      });
      resetToFirstPage();
    } catch (err) {
      const code = readErrorCode(err);
      setRestoreError(extractRestoreError(err, lang, t('restoreEntryFailed')));
      if (code === 'JOURNAL_NOT_DELETED' || code === 'JOURNAL_NOT_FOUND') {
        resetToFirstPage();
      }
    } finally {
      setRestoringPath(null);
    }
  };

  if (capabilityLoading || (queryEnabled && isLoading && items.length === 0)) {
    return (
      <div className="li-workbench mx-auto px-6 py-20">
        <PageLoader />
      </div>
    );
  }

  return (
    <div className="li-page-shell" data-testid="deleted-entries-page">
      <div className="li-workbench mx-auto space-y-6 pb-20">
        <div className="pt-4">
          <Link
            to="/archives"
            className="inline-flex items-center gap-2 text-xs text-[var(--color-muted)] transition-colors hover:text-[var(--color-primary)]"
          >
            <span className="material-symbols-outlined text-base">arrow_back</span>
            <span>{t('backToArchives')}</span>
          </Link>
        </div>

        <header className="space-y-2">
          <p className="li-panel-kicker text-[var(--color-gold)]">{t('deletedEntriesKicker')}</p>
          <h1
            className="text-2xl font-normal text-[var(--color-primary)]"
            style={{ fontFamily: 'var(--font-divine)' }}
          >
            {t('deletedEntriesTitle')}
          </h1>
          <p className="text-sm text-[var(--color-secondary)]">{t('deletedEntriesDesc')}</p>
        </header>

        {restoredNotice && (
          <div
            role="status"
            data-testid="deleted-restored-banner"
            className="space-y-2 rounded-2xl border border-[var(--color-gold)]/35 bg-[var(--color-gold-10)] px-5 py-4 text-sm text-[var(--color-primary)]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span>{t('restoreEntrySuccess', { title: restoredNotice.title })}</span>
              <Link
                to={restoredNotice.href}
                className="text-xs text-[var(--color-gold)] underline-offset-4 hover:underline"
                style={{ fontFamily: 'var(--font-control)' }}
              >
                {t('restoreOpenEntry')} →
              </Link>
            </div>
            {restoredNotice.missingAttachments.length > 0 && (
              <p className="text-xs text-[var(--color-amber)]">
                {t('restoreMissingAttachments', {
                  count: restoredNotice.missingAttachments.length,
                })}
              </p>
            )}
            {restoredNotice.indexDegraded && (
              <p className="text-xs text-[var(--color-amber)]">{t('restoreIndexDegraded')}</p>
            )}
          </div>
        )}

        {restoreError && (
          <div
            role="alert"
            className="rounded-xl border border-[var(--color-coral)]/40 bg-[var(--color-coral)]/10 px-4 py-3 text-sm text-[var(--color-coral)]"
          >
            {restoreError}
          </div>
        )}

        {capabilitySettled && !canDelete ? (
          <Slab intent="stage" className="p-8 text-center" testId="deleted-entries-unavailable">
            <p className="text-sm text-[var(--color-secondary)]">{t('deletedEntriesUnavailable')}</p>
          </Slab>
        ) : isError && items.length === 0 ? (
          <Slab intent="stage" className="p-6 text-center">
            <p className="mb-4 text-sm text-[var(--color-secondary)]">
              {t('deletedEntriesLoadFailed')}
            </p>
            <button
              type="button"
              onClick={() => void refetch()}
              className="cursor-pointer rounded-full border border-[var(--color-gold)]/35 px-4 py-2 text-xs text-[var(--color-gold)] transition-colors hover:border-[var(--color-gold)]/65"
            >
              {t('retry')}
            </button>
          </Slab>
        ) : items.length === 0 ? (
          <Slab intent="stage" className="p-10 text-center" testId="deleted-entries-empty">
            <p className="text-sm text-[var(--color-secondary)]">{t('deletedEntriesEmpty')}</p>
          </Slab>
        ) : (
          <Slab intent="stage" className="p-6 max-sm:p-5">
            <div className="mb-4 flex items-baseline justify-between gap-3 border-b border-white/[0.06] pb-3">
              <span className="text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                {t('deletedEntriesCount', { count: data?.totalMatches ?? items.length })}
              </span>
            </div>

            <ul className="divide-y divide-white/[0.06]" data-testid="deleted-entries-list">
              {items.map((item) => {
                const isRestoring = restoringPath === item.relPath && restoreMutation.isPending;
                const kindLabel =
                  item.entryKind === 'fragment'
                    ? t('entryKindBadgeFragment')
                    : t('entryKindBadgeJournal');
                return (
                  <li
                    key={item.relPath}
                    data-testid="deleted-entry-row"
                    className="flex flex-col gap-3 py-4 first:pt-1 last:pb-1 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--color-muted)]" style={{ fontFamily: 'var(--font-order)' }}>
                        <span className="text-[var(--color-gold)]">{kindLabel}</span>
                        {item.date && (
                          <>
                            <span>·</span>
                            <span>{item.date}</span>
                          </>
                        )}
                        {item.deletedAt && (
                          <>
                            <span>·</span>
                            <span>
                              {t('deletedAtLabel', {
                                time: formatDeletedTimestamp(item.deletedAt, lang),
                              })}
                            </span>
                          </>
                        )}
                      </div>
                      <p className="truncate text-base text-[var(--color-primary)]">
                        {item.title}
                      </p>
                    </div>
                    <button
                      type="button"
                      data-testid={`restore-entry-${item.relPath}`}
                      disabled={restoreMutation.isPending}
                      onClick={() => void handleRestore(item)}
                      className="shrink-0 cursor-pointer self-start rounded-full border border-[var(--color-gold)]/40 bg-[var(--color-gold-10)] px-4 py-1.5 text-xs text-[var(--color-gold)] transition-colors hover:border-[var(--color-gold)]/70 hover:bg-[var(--color-gold-20)] disabled:cursor-not-allowed disabled:opacity-45 sm:self-center"
                      style={{ fontFamily: 'var(--font-control)' }}
                    >
                      {isRestoring ? t('restoringEntry') : t('restoreEntryAction')}
                    </button>
                  </li>
                );
              })}
            </ul>

            {isError && (
              <div
                role="alert"
                className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--color-coral)]/35 bg-[var(--color-coral)]/10 px-4 py-3 text-xs text-[var(--color-coral)]"
              >
                <span>{t('deletedEntriesLoadFailed')}</span>
                <button
                  type="button"
                  onClick={() => void refetch()}
                  className="cursor-pointer rounded-full border border-[var(--color-coral)]/45 px-3 py-1 text-[var(--color-primary)] transition-colors hover:border-[var(--color-gold)]/55"
                >
                  {t('retry')}
                </button>
              </div>
            )}

            {(data?.hasMore || (isFetching && offset > 0)) && (
              <div className="mt-5 flex justify-center border-t border-white/[0.06] pt-4">
                <button
                  type="button"
                  data-testid="deleted-load-more-button"
                  disabled={isFetching}
                  onClick={handleLoadMore}
                  className="cursor-pointer rounded-full border border-white/[0.12] px-5 py-2 text-xs text-[var(--color-primary)] transition-colors hover:border-[var(--color-gold)]/45 hover:text-[var(--color-gold)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isFetching ? t('loadingMore') : t('loadMore')}
                </button>
              </div>
            )}
          </Slab>
        )}
      </div>
    </div>
  );
}
