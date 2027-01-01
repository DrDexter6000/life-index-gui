import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from 'react';
import { Link, useNavigate } from 'react-router';
import {
  journalAPI,
  type HostAgentQueryResponse,
  type JournalAttachment,
  type JournalDetail,
} from '@/lib/api-client';
import { attachmentUrl } from '@/lib/attachments';
import { buildEntryHref, stripMarkdownMarkers } from '@/lib/v1-contract';
import { MarkdownRenderer } from '@/components/journal/MarkdownRenderer';
import {
  MediaLightbox,
  type MediaLightboxAttachment,
} from '@/components/journal/MediaLightbox';
import { useTranslation } from '@/hooks/useTranslation';

export interface HostAgentAnswerPanelProps {
  response: HostAgentQueryResponse;
  elapsedMs?: number;
  onContinueSearch?: (query: string) => void;
}

type BadgeTone = 'positive' | 'warning' | 'neutral' | 'disabled';
type EvidenceItem = HostAgentQueryResponse['evidence'][number];
type MediaAttachment = MediaLightboxAttachment;

interface HydratedEvidenceDetails {
  title?: string;
  date?: string;
  excerpt?: string;
  media: MediaAttachment[];
}

const RAW_FILENAME_RE = /^(?:Journals\/\d{4}\/\d{2}\/)?life-index_\d{4}-\d{2}-\d{2}_\d+(?:\.md)?$/i;
const PATH_DATE_RE = /(\d{4}-\d{2}-\d{2})/;

function extractHeadingFromBody(content: string): string {
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const heading = trimmed.match(/^#\s+(.+)$/);
    if (heading) return heading[1].trim();
    break;
  }
  return '';
}

function cleanExcerptFromBody(content: string, title = ''): string {
  const normalizedTitle = title.trim();
  const lines: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('```') || trimmed.startsWith('![')) continue;
    const cleaned = trimmed
      .replace(/^#{1,6}\s+/, '')
      .replace(/[*_`>#]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    if (lines.length === 0 && normalizedTitle && cleaned === normalizedTitle) continue;
    lines.push(cleaned);
    if (lines.join(' ').length >= 180) break;
  }
  const joined = lines.join(' ').trim();
  return joined.length > 180 ? `${joined.slice(0, 177).trim()}…` : joined;
}

const MODE_TONES: Record<string, BadgeTone> = {
  GROUNDED: 'positive',
  PARTIAL: 'warning',
  SCAFFOLD: 'neutral',
  UNGROUNDED: 'warning',
  UNAVAILABLE: 'disabled',
};

function toneForMode(mode: string): BadgeTone {
  return MODE_TONES[mode] ?? 'neutral';
}

const SAFE_EVIDENCE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function journalIdFromEvidenceId(id: string): string | null {
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  if (!trimmed || trimmed !== id || /[\\?#]/.test(trimmed)) return null;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(trimmed)) {
    return null;
  }

  const withoutPrefix = trimmed.replace(/^Journals\//i, '');
  const withoutExtension = withoutPrefix.replace(/\.md$/i, '');
  const segments = withoutExtension.split('/');
  if (
    !withoutExtension
    || segments.length === 0
    || segments.some((segment) => !SAFE_EVIDENCE_SEGMENT.test(segment))
  ) {
    return null;
  }
  return segments.join('/');
}

function evidenceHref(item: EvidenceItem): string | null {
  if (journalIdFromEvidenceId(item.id) === null) return null;
  const relPath = journalIdFromEvidenceId(item.rel_path) !== null ? item.rel_path : undefined;
  return buildEntryHref({ id: item.id, rel_path: relPath, date: item.date });
}

function isBareEvidenceId(id: string): boolean {
  return !id.includes('/') && !/\.md$/i.test(id);
}

function evidenceBatchLocators(items: EvidenceItem[]): {
  relPaths: string[];
  entryIds: string[];
} {
  const relPaths = new Set<string>();
  const entryIds = new Set<string>();

  for (const item of items) {
    const journalId = journalIdFromEvidenceId(item.id);
    if (!journalId) continue;

    if (journalIdFromEvidenceId(item.rel_path) !== null) {
      relPaths.add(item.rel_path);
    } else if (isBareEvidenceId(item.id)) {
      entryIds.add(item.id);
    } else {
      relPaths.add(`Journals/${journalId}.md`);
    }
  }

  return { relPaths: [...relPaths], entryIds: [...entryIds] };
}

function journalMatchesEvidence(journal: JournalDetail, item: EvidenceItem): boolean {
  if (journal.entryId && journal.entryId === item.id) return true;

  const evidenceId = journalIdFromEvidenceId(item.id);
  const evidencePath = journalIdFromEvidenceId(item.rel_path);
  const journalId = journalIdFromEvidenceId(journal.id);
  const journalPath = journal.relPath ? journalIdFromEvidenceId(journal.relPath) : null;
  return [journalId, journalPath].some((locator) => (
    locator !== null && (locator === evidenceId || (evidencePath !== null && locator === evidencePath))
  ));
}

function formatEvidenceDate(date: string): string {
  const match = date.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return date;
  return `${match[1]}年${Number(match[2])}月${Number(match[3])}日`;
}

function entryOrdinal(id: string): string | null {
  const match = id.match(/_(\d{3})(?:\.md)?$/);
  if (!match) return null;
  return `当日第${Number(match[1])}篇`;
}

function evidenceLabel(item: EvidenceItem, hydrated?: HydratedEvidenceDetails): string {
  const rawTitle = (item.title || '').trim();
  const resolvedTitle =
    (!rawTitle || RAW_FILENAME_RE.test(rawTitle)) && hydrated?.title
      ? hydrated.title
      : rawTitle;
  const resolvedDate =
    (item.date || '').trim()
    || hydrated?.date
    || PATH_DATE_RE.exec(item.rel_path || item.id)?.[1]
    || '';
  const ordinal = entryOrdinal(item.id) || entryOrdinal(item.rel_path);
  const prefix = [
    formatEvidenceDate(resolvedDate),
    ordinal,
  ].filter(Boolean).join(' · ');
  return prefix ? `${prefix} ·《${resolvedTitle}》` : `《${resolvedTitle}》`;
}

function evidenceExcerpt(item: EvidenceItem, hydrated?: HydratedEvidenceDetails): string {
  const extras = item as Record<string, unknown>;
  const direct = stripMarkdownMarkers(String(item.snippet || extras.excerpt || ''));
  if (direct) return direct;
  return hydrated?.excerpt || '';
}

function isImageAttachment(contentType: string): boolean {
  return contentType.toLowerCase().startsWith('image/');
}

function isVideoAttachment(contentType: string): boolean {
  return contentType.toLowerCase().startsWith('video/');
}

function mediaAttachmentKind(attachment: JournalAttachment): MediaAttachment['kind'] | null {
  if (isImageAttachment(attachment.contentType)) return 'image';
  if (isVideoAttachment(attachment.contentType)) return 'video';
  return null;
}

function splitWorkSummary(summary: string): string[] {
  return summary
    .split('·')
    .map((part) => part.trim())
    .filter(Boolean);
}

function sectionAnimationStyle(index: number): CSSProperties {
  return { '--host-agent-section-index': index } as CSSProperties;
}

/** Cited entries shown before "show more": the list must not outgrow the answer. */
const CITED_PREVIEW_COUNT = 3;

const INTERNAL_GROUNDED_REASONS = new Set([
  'verified_tool_evidence',
  'reused_session_evidence',
]);

/** Verdict and reason codes in the reader's words; unknown host text passes through. */
const MODE_LABEL_KEYS: Record<string, string> = {
  GROUNDED: 'hostAgentModeCited',
  PARTIAL: 'hostAgentModePartial',
  UNGROUNDED: 'hostAgentModeUncited',
};
const REASON_LABEL_KEYS: Record<string, string> = {
  no_verified_archive_evidence: 'hostAgentReasonNoMatch',
  no_tool_retrieval_performed: 'hostAgentReasonNotSearched',
};

/** Point `[label](Journals/….md)` citations at the in-app reader route. */
function linkCitations(summary: string): string {
  return summary.replace(
    /\]\((Journals\/[^\s()]+\.md)\)/g,
    (_match, relPath: string) => `](${buildEntryHref({ rel_path: relPath })})`,
  );
}

function formatElapsedDuration(elapsedMs: number, lang: string): string {
  const totalSeconds = Math.max(0.1, elapsedMs / 1000);
  if (totalSeconds >= 60) {
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = Math.round(totalSeconds % 60);
    return lang === 'en' ? `${minutes}m ${seconds}s` : `耗时 ${minutes} 分 ${seconds} 秒`;
  }
  const formatted = totalSeconds.toFixed(1);
  return lang === 'en' ? `${formatted}s` : `耗时 ${formatted} 秒`;
}

function toneColor(tone: BadgeTone): string {
  switch (tone) {
    case 'positive':
      return 'var(--color-cyan)';
    case 'warning':
      return 'var(--color-gold)';
    case 'disabled':
      return 'var(--color-muted)';
    case 'neutral':
      return 'var(--color-secondary)';
  }
}

export function HostAgentAnswerPanel({ response, elapsedMs, onContinueSearch }: HostAgentAnswerPanelProps) {
  const { t, lang } = useTranslation();
  const navigate = useNavigate();
  const panelRef = useRef<HTMLElement | null>(null);
  const [hydratedByEvidenceId, setHydratedByEvidenceId] = useState<Record<string, HydratedEvidenceDetails>>({});
  const [lightboxState, setLightboxState] = useState<{
    active: MediaAttachment;
    gallery: MediaAttachment[];
  } | null>(null);
  const [failedThumbnailPaths, setFailedThumbnailPaths] = useState<Set<string>>(() => new Set());
  const mode = response.mode || response.answer?.mode || 'UNKNOWN';
  const reason = response.reason || response.answer?.reason || '';
  const summary = response.answer?.summary || '';
  const insights = response.answer?.insights ?? [];
  const answerExtras = (response.answer ?? {}) as Record<string, unknown>;
  const workSummary = typeof answerExtras.work_summary === 'string'
    ? answerExtras.work_summary
    : '';
  // Our own companion reports counts; another host may describe its work in words.
  const lookups = (response.tool_trace ?? []).length;
  const workSummaryStats = response.source === 'orbit-companion'
    ? [
        lookups > 0 ? t('hostAgentWorkLookups', { count: lookups }) : '',
        response.evidence.length > 0 ? t('hostAgentWorkCited', { count: response.evidence.length }) : '',
      ].filter(Boolean)
    : splitWorkSummary(workSummary);
  const [allCitedShown, setAllCitedShown] = useState(false);
  const hiddenCited = allCitedShown ? 0 : Math.max(0, response.evidence.length - CITED_PREVIEW_COUNT);
  const suggestions = response.answer?.suggestions ?? [];
  const tone = toneForMode(mode);
  const evidenceIds = useMemo(
    () => response.evidence.map((item) => item.id).filter(Boolean).join('|'),
    [response.evidence],
  );
  const verifiedJournalHrefs = useMemo(() => {
    const hrefs = new Set<string>();
    response.evidence.forEach((item) => {
      const href = evidenceHref(item);
      if (href) hrefs.add(href);
    });
    return hrefs;
  }, [response.evidence]);

  useEffect(() => {
    let active = true;

    async function hydrateEvidence() {
      const next: Record<string, HydratedEvidenceDetails> = {};
      const uniqueEvidence = Array.from(
        new Map(response.evidence.map((item) => [item.id, item])).values(),
      );
      const safeEvidence = uniqueEvidence.filter((item) => journalIdFromEvidenceId(item.id) !== null);
      const locators = evidenceBatchLocators(safeEvidence);
      if (locators.relPaths.length === 0 && locators.entryIds.length === 0) {
        setHydratedByEvidenceId((current) => (Object.keys(current).length > 0 ? {} : current));
        return;
      }

      try {
        const journals = await journalAPI.batchGet(locators);
        for (const item of safeEvidence) {
          const journal = journals.find((candidate) => journalMatchesEvidence(candidate, item));
          if (!journal) continue;

          const media = journal.attachments
            .map((attachment) => {
              const kind = mediaAttachmentKind(attachment);
              return kind ? { ...attachment, kind } : null;
            })
            .filter((attachment): attachment is MediaAttachment => attachment != null);

          const cleanTitle =
            (journal.title && !RAW_FILENAME_RE.test(journal.title) ? journal.title : '')
            || extractHeadingFromBody(journal.content || '');
          const cleanExcerpt =
            cleanExcerptFromBody(journal.content || '', cleanTitle)
            || (journal.abstract || '').trim();

          next[item.id] = {
            title: cleanTitle || undefined,
            date: journal.date || undefined,
            excerpt: cleanExcerpt || undefined,
            media,
          };
        }
      } catch {
        // Best-effort enrichment; cited text remains authoritative.
      }

      if (active) {
        setHydratedByEvidenceId((current) => {
          if (Object.keys(next).length > 0) return next;
          return Object.keys(current).length > 0 ? {} : current;
        });
      }
    }

    if (response.evidence.length === 0) {
      setHydratedByEvidenceId((current) => (Object.keys(current).length > 0 ? {} : current));
      return undefined;
    }

    void hydrateEvidence();

    return () => {
      active = false;
    };
  }, [evidenceIds, response.evidence]);

  useEffect(() => {
    setFailedThumbnailPaths(new Set());
  }, [evidenceIds]);

  const openLightbox = (attachment: MediaAttachment, gallery: MediaAttachment[]) => {
    setLightboxState({ active: attachment, gallery });
  };

  const closeLightbox = useCallback(() => {
    setLightboxState(null);
  }, []);

  const markThumbnailFailed = (relPath: string) => {
    setFailedThumbnailPaths((current) => {
      const next = new Set(current);
      next.add(relPath);
      return next;
    });
  };

  const displayReason =
    mode === 'GROUNDED' && INTERNAL_GROUNDED_REASONS.has(reason.trim().toLowerCase())
      ? ''
      : REASON_LABEL_KEYS[reason]
        ? t(REASON_LABEL_KEYS[reason])
        : reason;
  // Rendered Markdown links are plain anchors: keep in-app ones inside the SPA.
  const openCitation = (event: MouseEvent<HTMLDivElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const href = (event.target as HTMLElement).closest('a')?.getAttribute('href');
    if (!href || !verifiedJournalHrefs.has(href)) return;
    event.preventDefault();
    navigate(href);
  };
  const elapsedLabel =
    typeof elapsedMs === 'number' && Number.isFinite(elapsedMs) && elapsedMs >= 0
      ? formatElapsedDuration(elapsedMs, lang)
      : '';
  const statusAccent = toneColor(tone);

  return (
    <section
      ref={panelRef}
      className="host-agent-answer-panel--animated rounded-2xl p-5"
      data-testid="host-agent-answer-panel"
      style={{
        background: 'var(--color-ether-panel)',
        border: '1px solid var(--color-hairline)',
      }}
    >
      <div
        className="mb-4 flex flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-[var(--color-hairline)] pb-3 text-xs text-[var(--color-secondary)]"
        style={{ fontFamily: 'var(--font-order)' }}
      >
        <span
          className="inline-flex items-center gap-1.5 tracking-wider uppercase"
          data-testid="host-agent-mode-badge"
          data-tone={tone}
          style={{ color: statusAccent }}
        >
          <span
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{ backgroundColor: statusAccent }}
            aria-hidden="true"
          />
          {MODE_LABEL_KEYS[mode] ? t(MODE_LABEL_KEYS[mode]) : mode}
        </span>

        {displayReason && (
          <>
            <span aria-hidden="true" className="text-[var(--color-muted)] opacity-45">·</span>
            <span
              data-testid="host-agent-reason"
              style={{ color: 'var(--color-secondary)' }}
            >
              {displayReason}
            </span>
          </>
        )}

        {workSummaryStats.length > 0 && (
          <span
            className="host-agent-answer-section inline-flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[var(--color-muted)]"
            data-testid="host-agent-work-summary"
            style={sectionAnimationStyle(0)}
          >
            {workSummaryStats.map((stat) => (
              <span key={stat} className="inline-flex items-center gap-2.5">
                <span aria-hidden="true" className="opacity-45">·</span>
                <span data-testid="host-agent-work-summary-stat">{stat}</span>
              </span>
            ))}
          </span>
        )}

        {elapsedLabel && (
          <>
            <span aria-hidden="true" className="text-[var(--color-muted)] opacity-45">·</span>
            <span
              data-testid="host-agent-elapsed"
              className="text-[var(--color-muted)]"
            >
              {elapsedLabel}
            </span>
          </>
        )}
      </div>

      {/* Conclusion First */}
      <section
        className="host-agent-answer-section mb-5"
        data-testid="host-agent-summary-advice"
        style={sectionAnimationStyle(1)}
      >
        <h4 className="mb-2 text-sm text-[var(--color-gold)]" style={{ fontFamily: 'var(--font-control)' }}>
          {lang === 'en' ? 'Summary & Recommendations' : '总结归纳·建议'}
        </h4>
        {summary ? (
          <div data-testid="host-agent-answer" onClick={openCitation}>
            <MarkdownRenderer content={linkCitations(summary)} allowedJournalHrefs={verifiedJournalHrefs} />
          </div>
        ) : (
          <p
            className="text-xs"
            data-testid="host-agent-answer"
            style={{ color: 'var(--color-muted)', fontFamily: 'var(--font-order)' }}
          >
            {lang === 'en'
              ? 'The host agent did not provide a summary or recommendations.'
              : '宿主 agent 未提供总结建议。'}
          </p>
        )}

        {insights.length > 0 && (
          <div className={summary ? 'mt-4' : 'mt-3'} data-testid="host-agent-insights">
            <ul className="space-y-3">
              {insights.map((insight, index) => (
                <li key={`${insight.theme ?? 'insight'}-${index}`}>
                  {insight.theme && (
                    <p
                      className="mb-1 text-sm"
                      style={{ color: 'var(--color-primary)', fontFamily: 'var(--font-control)' }}
                    >
                      {insight.theme}
                    </p>
                  )}
                  {insight.interpretation && (
                    <p
                      className="text-sm leading-relaxed"
                      style={{ color: 'var(--color-secondary)', fontFamily: 'var(--font-narrative)' }}
                    >
                      {insight.interpretation}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Cited Evidence Below Conclusion */}
      <section
        className="host-agent-answer-section mb-4 border-t border-white/[0.08] pt-4"
        data-testid="host-agent-cited-journals"
        style={sectionAnimationStyle(2)}
      >
        <h4 className="mb-2.5 text-sm text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-control)' }}>
          {lang === 'en' ? 'Cited Journals' : '引用日志'}
        </h4>
        {response.evidence.length > 0 ? (
          <ul className="space-y-3">
            {response.evidence.slice(0, response.evidence.length - hiddenCited).map((item) => {
              const hydrated = hydratedByEvidenceId[item.id];
              const href = evidenceHref(item);
              const excerpt = evidenceExcerpt(item, hydrated);
              const media = hydrated?.media ?? [];
              const displayTitle =
                (!item.title || RAW_FILENAME_RE.test(item.title)) && hydrated?.title
                  ? hydrated.title
                  : item.title;
              return (
                <li key={item.id || item.title}>
                  {href ? (
                    <Link
                      className="text-sm text-[var(--color-cyan)] transition-colors hover:text-[var(--color-gold)]"
                      to={href}
                      aria-label={displayTitle}
                    >
                      {evidenceLabel(item, hydrated)}
                    </Link>
                  ) : (
                    <span className="text-sm text-[var(--color-primary)]">{evidenceLabel(item, hydrated)}</span>
                  )}
                  {excerpt && (
                    <blockquote
                      className="mt-2 rounded-r-lg border-l-4 border-[var(--color-gold)] bg-[var(--color-ether-surface-ghost)] px-4 py-2 text-sm italic text-[var(--color-muted)]"
                      data-testid="host-agent-evidence-excerpt"
                    >
                      {excerpt}
                    </blockquote>
                  )}
                  {media.length > 0 && (
                    <div
                      className="mt-2 flex flex-wrap gap-2"
                      data-testid="host-agent-evidence-media"
                    >
                      {media.map((attachment) => {
                        const thumbnailUrl = attachment.kind === 'image'
                          ? attachmentUrl(attachment.relPath, { variant: 'thumbnail', maxPx: 160 })
                          : null;
                        const thumbnailFailed = failedThumbnailPaths.has(attachment.relPath);
                        return (
                          <button
                            key={attachment.relPath}
                            type="button"
                            aria-label={t('hostAgentOpenAttachment', { filename: attachment.filename })}
                            onClick={() => openLightbox(attachment, media)}
                            className="relative h-[62px] w-[62px] overflow-hidden rounded-lg border border-white/[0.08] bg-[var(--color-ether-surface-ghost)] text-[var(--color-primary)] transition-colors hover:border-[var(--color-cyan)]/40"
                          >
                            {thumbnailUrl && !thumbnailFailed ? (
                              <img
                                src={thumbnailUrl}
                                alt={attachment.filename}
                                loading="lazy"
                                onError={() => markThumbnailFailed(attachment.relPath)}
                                className="h-full w-full object-cover"
                              />
                            ) : thumbnailFailed ? (
                              <span
                                className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/25 px-1 text-center text-[0.62rem] leading-tight text-[var(--color-muted)]"
                                data-testid="host-agent-evidence-image-fallback"
                                style={{ fontFamily: 'var(--font-order)' }}
                              >
                                <span className="material-symbols-outlined text-base text-[var(--color-gold)]/80">
                                  broken_image
                                </span>
                                <span>{t('hostAgentMediaImageUnavailable')}</span>
                              </span>
                            ) : (
                              <>
                                <span
                                  className="absolute inset-0 flex items-center justify-center bg-black/20"
                                  data-testid="host-agent-evidence-video-thumbnail"
                                >
                                  <span className="material-symbols-outlined text-2xl text-[var(--color-cyan)]">
                                    play_circle
                                  </span>
                                </span>
                              </>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p
            className="text-xs"
            data-testid="host-agent-evidence-empty"
            style={{ color: 'var(--color-muted)', fontFamily: 'var(--font-order)' }}
          >
            {t('hostAgentNoCitedEvidence')}
          </p>
        )}
        {response.evidence.length > CITED_PREVIEW_COUNT && (
          <button
            type="button"
            data-testid="host-agent-cited-toggle"
            aria-expanded={allCitedShown}
            onClick={() => setAllCitedShown((shown) => !shown)}
            className="mt-3 cursor-pointer text-xs text-[var(--color-cyan)] transition-colors hover:text-[var(--color-gold)]"
            style={{ fontFamily: 'var(--font-control)' }}
          >
            {allCitedShown ? t('hostAgentLessCited') : t('hostAgentMoreCited', { count: hiddenCited })}
          </button>
        )}
      </section>

      {suggestions.length > 0 && (
        <section
          className="host-agent-answer-section mt-4 border-t border-white/[0.08] pt-4"
          data-testid="host-agent-related-extensions"
          style={sectionAnimationStyle(3)}
        >
          <h4 className="mb-2 text-sm text-[var(--color-primary)]" style={{ fontFamily: 'var(--font-control)' }}>
            {lang === 'en' ? 'Related Topics' : '相关话题延展'}
          </h4>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                onClick={() => onContinueSearch?.(suggestion)}
                className="rounded-full border border-[var(--color-cyan)]/25 px-3 py-1.5 text-xs text-[var(--color-cyan)] hover:border-[var(--color-cyan)]/45"
                style={{ fontFamily: 'var(--font-control)' }}
              >
                {suggestion}
              </button>
            ))}
          </div>
        </section>
      )}

      {!summary && insights.length === 0 && response.evidence.length === 0 && (
        <p
          className="text-xs"
          data-testid="host-agent-evidence-empty"
          style={{ color: 'var(--color-muted)', fontFamily: 'var(--font-order)' }}
        >
          {t('hostAgentNoCitedEvidence')}
        </p>
      )}

      {lightboxState && (
        <MediaLightbox
          attachment={lightboxState.active}
          attachments={lightboxState.gallery}
          onSelect={(next) => setLightboxState((prev) => (prev ? { ...prev, active: next } : null))}
          onClose={closeLightbox}
        />
      )}
    </section>
  );
}
