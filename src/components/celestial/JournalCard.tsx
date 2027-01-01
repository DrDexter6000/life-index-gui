import { Fragment, memo } from 'react';
import { Link } from 'react-router';
import { useTranslation } from '@/hooks/useTranslation';
import { formatDateParts, getTopicColor, getTopicName, getMoodConfig, splitHighlightSegments } from '@/lib/formatters';
import { buildEntryHref } from '@/lib/v1-contract';
import type { EntryKind } from '@/lib/api-client';

interface JournalCardProps {
  id: string;
  relPath?: string;
  title: string;
  excerpt?: string;
  date: string;
  topics: string[];
  moods: string[];
  moodEmoji?: string;
  entryKind?: EntryKind;
  attachmentCount?: number;
  highlightTerms?: string[];
  isApproximateMatch?: boolean;
  /**
   * When true, renders as a demo card without link navigation.
   * Used for zero-data state preview cards.
   */
  isDemo?: boolean;
  /**
   * Callback when a tag (topic or mood) is clicked.
   */
  onTagClick?: (tag: string, type: 'topic' | 'mood') => void;
}

const tagColorMap: Record<string, { text: string; border: string }> = {
  gold: { text: 'var(--color-gold)', border: 'var(--color-gold-30)' },
  cyan: { text: 'var(--color-cyan)', border: 'var(--color-cyan-20)' },
  coral: { text: 'var(--color-coral)', border: 'var(--color-coral-20)' },
};

/**
 * Clean a raw search snippet for card display: strip Markdown table pipes,
 * horizontal rules, bold markers, and heading hashes, plus a snippet that just
 * repeats the entry title. Keeps only honest prose for the two-line preview.
 */
function sanitizeSnippet(rawExcerpt: string, title: string): string {
  let text = rawExcerpt;
  text = text.replace(/^#{1,6}\s+/gm, '');
  text = text.replace(/\*\*([^*]*)\*\*/g, '$1');
  text = text.replace(/^\s*[|｜]\s*[-—:：\s|｜]*\s*$/gm, ' ');
  text = text.replace(/\s*[|｜]\s*/g, ' ');
  text = text.replace(/^-{3,}\s*$/gm, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  const trimmedTitle = title.trim();
  if (trimmedTitle.length > 0 && text.startsWith(trimmedTitle)) {
    text = text.slice(trimmedTitle.length);
  }
  return text.replace(/^[|｜·—\-\s]+/, '').trim();
}

function HighlightedText({ text, terms }: { text: string; terms: string[] }) {
  return splitHighlightSegments(text, terms).map((segment, index) => (
    segment.matched ? (
      <mark
        key={`${index}-${segment.text}`}
        data-testid="search-highlight-mark"
        className="li-hl-mark"
      >
        {segment.text}
      </mark>
    ) : (
      <Fragment key={`${index}-${segment.text}`}>{segment.text}</Fragment>
    )
  ));
}

/**
 * JournalCard - 搜索结果行（L1 界栏：无底色、无圆角，仅一条底部细线）
 * Horizontal layout with date pillar on the left and content on the right.
 * Hover and focus warm the hairline, the gold accent and the title
 * (420ms symmetric, no positional lift).
 */
export const JournalCard = memo(function JournalCard({
  id,
  relPath,
  title,
  excerpt = '',
  date,
  topics,
  moods,
  entryKind,
  attachmentCount,
  highlightTerms = [],
  isApproximateMatch = false,
  isDemo = false,
  onTagClick: _onTagClick,
}: JournalCardProps) {
  const { t, lang } = useTranslation();
  const { monthAbbr, dayNum, year } = formatDateParts(date);
  const snippet = sanitizeSnippet(excerpt, title);

  const kindLabel =
    entryKind === 'fragment'
      ? t('recallEntryKindFragment')
      : entryKind === 'digest'
        ? t('recallEntryKindDigest')
        : entryKind === 'journal'
          ? t('recallEntryKindJournal')
          : null;

  const content = (
    <div className="border-b border-white/[0.08] transition-colors duration-[420ms] ease-[var(--ease-symmetric)] group-hover:border-[var(--color-gold)]/30 group-focus-visible:border-[var(--color-gold)]/40">
      <div className="flex items-stretch">
        {/* Date pillar */}
        <div className="relative flex w-18 flex-shrink-0 flex-col items-center justify-center px-2 py-5">
          <div className="journal-card-gold-line li-journal-card-line" aria-hidden="true" />
          <span
            className="text-xs font-medium uppercase tracking-widest"
            style={{ color: 'var(--color-gold)', fontFamily: 'var(--font-order)' }}
          >
            {monthAbbr}
          </span>
          <span
            className="mt-0.5 text-4xl font-light leading-none"
            style={{ color: 'var(--color-primary)', fontFamily: 'var(--font-divine)' }}
          >
            {dayNum}
          </span>
          <span
            className="mt-0.5 text-xs tracking-wider"
            style={{ color: 'var(--color-muted)', fontFamily: 'var(--font-order)' }}
          >
            {year}
          </span>
        </div>

        {/* Content */}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 py-5 pr-5">
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="li-journal-card-title line-clamp-1 text-lg font-medium leading-snug">
              <HighlightedText text={title} terms={highlightTerms} />
            </h3>
            <div className="flex shrink-0 items-center gap-2.5">
              {isApproximateMatch && (
                <span
                  data-testid="journal-card-approx-badge"
                  className="rounded-full border border-white/[0.08] px-2 py-0.5 text-xs text-[var(--color-muted)]"
                >
                  {t('recallApproxMatchBadge')}
                </span>
              )}
              {typeof attachmentCount === 'number' && attachmentCount > 0 && (
                <span
                  data-testid="journal-card-attachment-count"
                  aria-label={t('recallAttachmentCountAria', { count: attachmentCount })}
                  className="inline-flex shrink-0 items-center gap-0.5 text-xs text-[var(--color-cyan)]/85"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  <span className="material-symbols-outlined text-sm leading-none" aria-hidden="true">
                    attach_file
                  </span>
                  <span>{attachmentCount}</span>
                </span>
              )}
              {kindLabel && (
                <span
                  data-testid={`journal-card-kind-${entryKind}`}
                  className="shrink-0 text-xs uppercase tracking-widest text-[var(--color-muted)]"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  {kindLabel}
                </span>
              )}
            </div>
          </div>

          {snippet.length > 0 && (
            <p
              className="line-clamp-2 text-sm leading-relaxed"
              style={{ fontFamily: 'var(--font-narrative)', color: 'var(--color-muted)' }}
            >
              <HighlightedText text={snippet} terms={highlightTerms} />
            </p>
          )}

          {/* Tags — quiet editorial outline */}
          <div className="mt-1 flex flex-wrap gap-2">
            {topics.slice(0, 2).map((topic) => {
              const colorType = getTopicColor(topic);
              const colors = tagColorMap[colorType] || tagColorMap.cyan;
              return (
                <span
                  key={topic}
                  className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium uppercase tracking-wider"
                  style={{
                    fontFamily: 'var(--font-control)',
                    color: colors.text,
                    border: `1px solid ${colors.border}`,
                  }}
                >
                  {getTopicName(topic, lang)}
                </span>
              );
            })}
            {moods.slice(0, 1).map((mood) => {
              const config = getMoodConfig(mood);
              const colorType = config.color as string;
              const colors = tagColorMap[colorType] || tagColorMap.cyan;
              return (
                <span
                  key={mood}
                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium uppercase tracking-wider"
                  style={{
                    fontFamily: 'var(--font-control)',
                    color: colors.text,
                    border: `1px solid ${colors.border}`,
                  }}
                >
                  {config.emoji}
                  <span>{config.label}</span>
                </span>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );

  if (isDemo) {
    return content;
  }

  return (
    <Link
      to={buildEntryHref({ id, rel_path: relPath, date, entryKind })}
      className="group block"
      aria-label={title || t('journalEntry')}
    >
      {content}
    </Link>
  );
});
