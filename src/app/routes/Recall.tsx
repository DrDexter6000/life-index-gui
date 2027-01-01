import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigationType, useSearchParams } from 'react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from '@/hooks/useTranslation';
import { useDigestList, useJournalSearch } from '@/hooks/useJournals';
import { useIndexTreeDiscover } from '@/hooks/useIndexTree';
import { useHostAgentHealth, useHostAgentStream } from '@/hooks/useHostAgent';
import { useTurnDock } from '@/hooks/useTurnDock';
import { useFlipGroup } from '@/hooks/useFlipGroup';
import { resetOrbitConversations } from '@/api';
import { AI_PLUS_FEATURE_ENABLES } from '@/lib/health-status';
import { saveScrollPosition, readScrollPosition } from '@/lib/scroll-restoration';
import { getErrorMessage } from '@/lib/error-messages';
import { extractFallbackHighlightTerms, getTopicName } from '@/lib/formatters';
import type { HostAgentConversationTurn } from '@/hooks/useHostAgent';
import type { EntityExpansion, HostAgentQueryResponse } from '@/lib/api-client';
import { JournalCard } from '@/components/celestial/JournalCard';
import { CelestialLoader } from '@/components/celestial/CelestialLoader';
import { Slab } from '@/components/surface';
import { DateField } from '@/components/surface/DateField';
import { LiquidPill } from '@/components/celestial/LiquidPill';
import { useSlidingIndicator } from '@/components/celestial/SlidingCapsuleTabs';
import { HostAgentAnswerPanel } from '@/components/host-agent/HostAgentAnswerPanel';
import { HostAgentStreamPanel } from '@/components/host-agent/HostAgentStreamPanel';
import { TurnDockEnd, TurnDockReset, TurnDockRow } from '@/components/host-agent/TurnDock';

type RecallTab = 'keyword' | 'digest' | 'agent';
type SearchEntryKindFilter = 'all' | 'journal' | 'fragment';
type LaneStatus = 'idle' | 'loading' | 'success' | 'empty' | 'error';
type EntityExpansionEntry = EntityExpansion['expansions'][number];

// CLI v2.1.0 search warnings carry only one internal note, `index_stale: <issue>`;
// it is index upkeep, not something the reader asked about, so it stays out of the UI.
const INTERNAL_SEARCH_TELEMETRY_RE = /^index_stale\s*:/i;

// A person sees at most 100. Going deeper is the AI+ agent's job, which pages on its own.
const KEYWORD_LIMIT_STEPS = [20, 50, 100] as const;

function filterUserFacingSearchWarnings(warnings: readonly string[] | undefined): string[] {
  if (!warnings || warnings.length === 0) return [];
  return warnings
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && !INTERNAL_SEARCH_TELEMETRY_RE.test(item));
}

function formatEntityExpansionTargets(value: EntityExpansionEntry['to'] | string | unknown): string {
  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .join(', ');
  }
  return typeof value === 'string' ? value : '';
}

function deriveLaneStatus(
  hasCriteria: boolean,
  isLoading: boolean,
  isError: boolean,
  resultCount: number,
): LaneStatus {
  if (!hasCriteria) return 'idle';
  if (isLoading) return 'loading';
  if (isError) return 'error';
  if (resultCount === 0) return 'empty';
  return 'success';
}

function formatEntityExpansionEntry(
  entry: EntityExpansionEntry,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const from = typeof entry.from === 'string' ? entry.from : '';
  const to = formatEntityExpansionTargets(entry.to);
  if (entry.via === 'alias' && from && to) {
    return t('entityExpansionAlias', { from, to });
  }
  if (entry.via === 'relation' && from && to) {
    return t('entityExpansionRelation', { from, to });
  }
  return t('entityExpansionGeneric');
}

function entityProfilePath(entry: EntityExpansionEntry): string | null {
  return typeof entry.entity_id === 'string' && entry.entity_id.trim()
    ? '/maintenance/entities'
    : null;
}

export default function Recall() {
  const { t, lang } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  // URL tab state: `?tab=agent`, `?tab=digest` (or legacy `?kind=digest`), or default keyword lane.
  const rawTab = searchParams.get('tab');
  const rawKind = searchParams.get('kind');
  const activeTab: RecallTab =
    rawTab === 'agent'
      ? 'agent'
      : rawTab === 'digest' || rawKind === 'digest'
        ? 'digest'
        : 'keyword';
  const switchTab = useCallback((tab: RecallTab) => {
    const next = new URLSearchParams(searchParams);
    next.delete('show');
    if (tab === 'keyword') {
      next.delete('tab');
      if (next.get('kind') === 'digest') next.delete('kind');
    } else if (tab === 'digest') {
      next.set('tab', 'digest');
      if (next.get('kind') === 'digest') next.delete('kind');
    } else {
      next.set('tab', 'agent');
      if (next.get('kind') === 'digest') next.delete('kind');
    }
    setSearchParams(next);
  }, [searchParams, setSearchParams]);
  const [isFocused, setIsFocused] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [inputValue, setInputValue] = useState('');
  const [isComposing, setIsComposing] = useState(false);
  const [agentQueryText, setAgentQueryText] = useState('');
  const [isAgentFocused, setIsAgentFocused] = useState(false);
  const recallRootRef = useRef<HTMLDivElement | null>(null);
  const recallScrollPaneRef = useRef<HTMLDivElement | null>(null);
  const recallTabTrackRef = useRef<HTMLDivElement | null>(null);
  const agentQueryInputRef = useRef<HTMLTextAreaElement | null>(null);
  const keywordResultsRef = useRef<HTMLDivElement | null>(null);
  const recallTabGeom = useSlidingIndicator(recallTabTrackRef, `${activeTab}-${lang}`);

  const query = searchParams.get('q') || '';
  const submittedQuery = query.trim();
  const fallbackHighlightTerms = useMemo(
    () => extractFallbackHighlightTerms(submittedQuery),
    [submittedQuery],
  );
  const dateStart = searchParams.get('start') || '';
  const dateEnd = searchParams.get('end') || '';
  const topicFilter = searchParams.get('topic') || '';
  const personFilter = searchParams.get('person') || '';
  const hasAttachmentsFilter = searchParams.get('attachments') === '1';
  // How far the list was expanded lives in the URL too, so Back returns to it.
  const shown = Number(searchParams.get('show'));
  const listLimit = KEYWORD_LIMIT_STEPS.find((step) => step === shown) ?? KEYWORD_LIMIT_STEPS[0];
  const showMore = (limit: number) => {
    const next = new URLSearchParams(searchParams);
    next.set('show', String(limit));
    setSearchParams(next, { replace: true });
  };
  // Changing a filter also searches the words in the box, submitted or not.
  const changeFilters = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(searchParams);
    next.delete('show');
    const words = activeTab === 'keyword' ? { q: inputValue.trim() } : {};
    for (const [key, value] of Object.entries({ ...words, ...changes })) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setSearchParams(next);
  };
  const entryKindFilter: SearchEntryKindFilter =
    rawKind === 'journal' || rawKind === 'fragment' ? rawKind : 'all';

  const discoverFacetsQuery = useIndexTreeDiscover(
    { facets: ['topic', 'people'] },
    activeTab === 'keyword' && filtersOpen,
  );
  const topicFacetValues = discoverFacetsQuery.data?.data?.facets?.topic?.values ?? [];
  const peopleFacetValues = discoverFacetsQuery.data?.data?.facets?.people?.values ?? [];

  const hostHealth = useHostAgentHealth();
  const hostStream = useHostAgentStream();
  const agentChecking = AI_PLUS_FEATURE_ENABLES.groundedQuery && hostHealth.isLoading && !hostHealth.data;
  const agentReady = Boolean(
    AI_PLUS_FEATURE_ENABLES.groundedQuery
    && hostHealth.data?.running === true
    && hostHealth.data.ready === true
    && hostHealth.data.degraded !== true
    && !hostHealth.isError,
  );

  useEffect(() => {
    setInputValue(query.trim());
  }, [query]);

  // F17: grow the multi-line AI+ question box as the user types or when available
  // width changes (e.g. Cancel button mounting/unmounting or viewport resize), then reset to one line when cleared.
  useLayoutEffect(() => {
    const el = agentQueryInputRef.current;
    if (!el) return;
    const syncHeight = () => {
      if (!agentQueryText) {
        el.style.height = '';
        return;
      }
      el.style.height = 'auto';
      if (el.scrollHeight > 0) {
        el.style.height = `${el.scrollHeight}px`;
      }
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncHeight);
    observer.observe(el);
    return () => observer.disconnect();
  }, [agentQueryText, activeTab, agentReady]);

  useEffect(() => {
    const original = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    return () => {
      history.scrollRestoration = original;
    };
  }, []);

  // Back and Forward return to where the list was; a new search starts afresh.
  const navigationType = useNavigationType();
  const listKey = searchParams.toString();
  const returnToRef = useRef<number | null>(null);
  useEffect(() => {
    const pane = recallScrollPaneRef.current;
    if (!pane || activeTab === 'agent') return;
    returnToRef.current = navigationType === 'POP' ? readScrollPosition(listKey) : null;
    let position = pane.scrollTop;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      // Until the list is back, the position to return to is the one worth keeping.
      if (returnToRef.current === null) saveScrollPosition(listKey, position);
    };
    const onScroll = () => {
      position = pane.scrollTop;
      clearTimeout(timeoutId);
      timeoutId = setTimeout(save, 150);
    };
    pane.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      pane.removeEventListener('scroll', onScroll);
      clearTimeout(timeoutId);
      save();
    };
  }, [activeTab, listKey, navigationType]);

  const searchParamsForHook = useMemo(() => ({
    query: query.trim(),
    dateStart: dateStart || undefined,
    dateEnd: dateEnd || undefined,
    topics: topicFilter ? [topicFilter] : undefined,
    people: personFilter ? [personFilter] : undefined,
    entryKinds: entryKindFilter === 'all' ? undefined : [entryKindFilter],
    hasAttachments: hasAttachmentsFilter || undefined,
    limit: listLimit,
  }), [query, dateStart, dateEnd, topicFilter, personFilter, entryKindFilter, hasAttachmentsFilter, listLimit]);

  const goldChip = 'border-[var(--color-gold)]/40 bg-[var(--color-gold-10)] text-[var(--color-gold)]';
  const cyanChip = 'border-[var(--color-cyan)]/40 bg-[var(--color-cyan)]/10 text-[var(--color-cyan)]';
  const activeFilters = [
    (dateStart || dateEnd) && {
      label: dateStart === dateEnd ? dateStart : `${dateStart || '…'} — ${dateEnd || '…'}`,
      clear: ['start', 'end'],
      tone: goldChip,
    },
    entryKindFilter !== 'all' && {
      label: t(entryKindFilter === 'journal' ? 'recallEntryKindJournal' : 'recallEntryKindFragment'),
      clear: ['kind'],
      tone: goldChip,
    },
    hasAttachmentsFilter && {
      label: t('recallHasAttachmentsOnly'),
      clear: ['attachments'],
      tone: cyanChip,
    },
    topicFilter && { label: `#${getTopicName(topicFilter, lang)}`, clear: ['topic'], tone: goldChip },
    personFilter && {
      label: `@${personFilter}`,
      clear: ['person'],
      tone: cyanChip,
    },
  ].filter((item) => !!item);

  // ISO dates compare as text. A reversed range is explained, never sent.
  const dateRangeReversed = Boolean(dateStart && dateEnd && dateStart > dateEnd);
  const keywordQuery = useJournalSearch(
    searchParamsForHook,
    activeTab === 'keyword' && !dateRangeReversed,
  );
  const keywordResults = useMemo(() => {
    const results = keywordQuery.data?.results ?? [];
    // With words to match, the CLI's order is the ranking. Browsing by filters is by date.
    if (searchParamsForHook.query) return results;
    return [...results].sort((a, b) => new Date(String(b.date)).getTime() - new Date(String(a.date)).getTime());
  }, [keywordQuery.data, searchParamsForHook.query]);
  const filterFlipKey = useMemo(
    () =>
      [
        dateStart,
        dateEnd,
        topicFilter,
        personFilter,
        entryKindFilter,
        hasAttachmentsFilter ? 'att' : '',
        submittedQuery,
        keywordResults.map((journal) => String(journal.id)).join(','),
      ].join('|'),
    [dateStart, dateEnd, topicFilter, personFilter, entryKindFilter, hasAttachmentsFilter, submittedQuery, keywordResults],
  );
  useFlipGroup(keywordResultsRef, filterFlipKey);
  const outsideFilters = keywordQuery.data?.outsideFilters ?? 0;
  const querySyntaxError = (keywordQuery.error as { code?: string } | null)?.code === 'E0001';
  const keywordHasCriteria = !dateRangeReversed && (
    query.trim().length > 0
    || dateStart.length > 0
    || dateEnd.length > 0
    || topicFilter.length > 0
    || personFilter.length > 0
    || entryKindFilter !== 'all'
    || hasAttachmentsFilter
  );
  const keywordStatus = deriveLaneStatus(
    keywordHasCriteria,
    keywordQuery.isLoading,
    keywordQuery.isError,
    keywordResults.length,
  );

  // Constitutional digest browse lane (strictly separated from keyword/FTS search)
  const digestListQuery = useDigestList(
    {
      limit: listLimit,
      offset: 0,
      dateFrom: dateStart || undefined,
      dateTo: dateEnd || undefined,
    },
    activeTab === 'digest' && !dateRangeReversed,
  );
  const digestResults = digestListQuery.data?.items ?? [];
  const digestStatus: LaneStatus = deriveLaneStatus(
    !dateRangeReversed,
    digestListQuery.isLoading,
    digestListQuery.isError,
    digestResults.length,
  );
  const dateRangeNotice = (
    <p role="alert" data-testid="recall-date-range-reversed" className="mt-3 text-xs text-[var(--color-coral)]">
      {t('recallDateRangeReversed')}
    </p>
  );
  const entityExpansionItems = useMemo(() => {
    const expansion = keywordQuery.data?.entityExpansion;
    if (expansion?.applied !== true || !Array.isArray(expansion.expansions)) return [];
    return expansion.expansions.slice(0, 3);
  }, [keywordQuery.data]);
  const entityExpansionMore = Math.max(
    0,
    (keywordQuery.data?.entityExpansion?.expansions?.length ?? 0) - entityExpansionItems.length,
  );

  const listStatus = activeTab === 'digest' ? digestStatus : keywordStatus;
  // Read while rendering the rows: the ones already seen before leaving do not fade in again.
  const returning = navigationType === 'POP' && (readScrollPosition(listKey) ?? 0) > 0;
  useEffect(() => {
    const top = returnToRef.current;
    if (top === null || listStatus === 'loading') return;
    returnToRef.current = null;
    if (listStatus === 'success') recallScrollPaneRef.current?.scrollTo?.({ top, behavior: 'instant' });
  }, [listStatus, listKey]);

  const title = lang === 'en' ? t('recallTitleEn') : t('recallTitleCn');

  const handleSubmit = useCallback(() => {
    const q = inputValue.trim();
    const next: Record<string, string> = {};
    if (q) next.q = q;
    if (dateStart) next.start = dateStart;
    if (dateEnd) next.end = dateEnd;
    if (topicFilter) next.topic = topicFilter;
    if (personFilter) next.person = personFilter;
    if (entryKindFilter !== 'all') next.kind = entryKindFilter;
    if (hasAttachmentsFilter) next.attachments = '1';
    setSearchParams(next);
  }, [inputValue, dateStart, dateEnd, topicFilter, personFilter, entryKindFilter, hasAttachmentsFilter, setSearchParams]);

  const handleKeywordRetry = useCallback(() => {
    keywordQuery.refetch();
  }, [keywordQuery]);

  const handleAgentContinueSearch = useCallback(async (query: string) => {
    const q = query.trim();
    if (!q || hostStream.status === 'connecting' || hostStream.status === 'streaming') return;
    if (hostStream.canRestorePrevious) {
      // "New chat" can be undone until this question, so the host forgets the old one only now.
      await resetOrbitConversations().catch(() => {
        // External host agents may not offer /conversations/reset.
      });
    }
    void hostStream.start(q);
  }, [hostStream]);

  const handleAgentQuerySubmit = useCallback(() => {
    if (!agentQueryText.trim() || hostStream.status === 'connecting' || hostStream.status === 'streaming') return;
    void handleAgentContinueSearch(agentQueryText);
    setAgentQueryText('');
  }, [agentQueryText, handleAgentContinueSearch, hostStream.status]);

  const handleAgentRetry = useCallback(() => {
    void hostStream.retry();
  }, [hostStream]);

  const agentBusy = hostStream.status === 'connecting' || hostStream.status === 'streaming';
  const hasAgentTurns = hostStream.turns.length > 0;
  const agentFormVisible = activeTab === 'agent' && agentReady;
  const threadVisible = agentFormVisible && hasAgentTurns;
  const turnDock = useTurnDock(
    recallRootRef,
    recallScrollPaneRef,
    hostStream.turns.map((turn) => turn.id),
    threadVisible,
  );
  const { scrollToEnd, scrollToTurn } = turnDock;

  // Bring each new question to the top. An opened conversation is simply there.
  const latestTurnId = hostStream.turns[hostStream.turns.length - 1]?.id;
  const seenTurnIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!latestTurnId || !threadVisible) {
      seenTurnIdRef.current = null;
      return;
    }
    if (seenTurnIdRef.current === latestTurnId) return;
    scrollToTurn(latestTurnId, { instant: seenTurnIdRef.current === null });
    seenTurnIdRef.current = latestTurnId;
  }, [latestTurnId, scrollToTurn, threadVisible]);

  // The pressed control leaves the row, so hand focus to the question it leads to.
  const focusTurn = (id: string) => {
    recallScrollPaneRef.current
      ?.querySelector<HTMLElement>(`[data-agent-turn="${CSS.escape(id)}"]`)
      ?.focus({ preventScroll: true });
  };

  const handleTurnSelect = (id: string) => {
    scrollToTurn(id);
    focusTurn(id);
  };

  const handleEndSelect = () => {
    scrollToEnd();
    if (latestTurnId) focusTurn(latestTurnId);
  };

  const searchInputStyle = useMemo(() => ({
    background: 'transparent',
    border: 'none',
    outline: 'none',
  }), []);

  const noConfidentMatch = keywordQuery.data?.noConfidentMatch === true;
  const firstNewRow = KEYWORD_LIMIT_STEPS[KEYWORD_LIMIT_STEPS.indexOf(listLimit) - 1] ?? 0;
  const renderJournalCard = useCallback((journal: typeof keywordResults[number], index: number) => {
    const hasCliMatchMetadata = journal.confidence !== undefined || journal.matchLevel !== undefined;
    const isApproximateMatch = Boolean(
      activeTab === 'keyword'
      && submittedQuery
      && hasCliMatchMetadata
      && (
        journal.confidence === 'low'
        || journal.confidence === 'none'
        || journal.matchLevel === 'partial'
      )
    );
    const highlightTerms = activeTab !== 'keyword'
      ? []
      : journal.matchedWordings !== undefined
        ? journal.matchedWordings
        : (isApproximateMatch || noConfidentMatch)
          ? []
          : fallbackHighlightTerms;
    return (
    <motion.div
      key={String(journal.id)}
      initial={returning ? false : { opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        duration: 0.5,
        // Counted from the first row this step added, so more rows never wait on the ones above.
        delay: Math.min(Math.max(index - firstNewRow, 0), 5) * 0.1,
        ease: [0.23, 1, 0.32, 1],
      }}
    >
      <JournalCard
        id={String(journal.id)}
        relPath={typeof journal.relPath === 'string' ? journal.relPath : undefined}
        title={String(journal.title)}
        excerpt={typeof journal.excerpt === 'string' ? journal.excerpt : undefined}
        date={String(journal.date)}
        topics={Array.isArray(journal.topics) ? journal.topics.map(String) : []}
        moods={Array.isArray(journal.moods) ? journal.moods.map(String) : []}
        entryKind={journal.entryKind}
        attachmentCount={journal.attachmentCount}
        highlightTerms={highlightTerms}
        isApproximateMatch={isApproximateMatch}
      />
    </motion.div>
    );
  }, [activeTab, fallbackHighlightTerms, firstNewRow, noConfidentMatch, returning, submittedQuery]);

  const renderAgentResult = (data: HostAgentQueryResponse, elapsedMs?: number) => (
    <motion.div
      className="host-agent-result-enter"
      data-testid="agent-query-results"
      initial={{ opacity: 0, y: 18, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.48, ease: [0.23, 1, 0.32, 1] }}
    >
      <HostAgentAnswerPanel
        response={data}
        elapsedMs={elapsedMs}
        onContinueSearch={handleAgentContinueSearch}
      />
    </motion.div>
  );

  const renderCompletedThinking = (turn: HostAgentConversationTurn) => {
    if (!turn.finalResponse) return null;
    const rawDelta = turn.deltaText.trim();
    const summaryText = (turn.finalResponse.answer?.summary ?? '').trim();
    // Citations are rewritten in the final answer, so compare the words alone.
    const normalizeCmp = (text: string) => text
      .replace(/\[\[cite:[^\]]*\]\]/g, '')
      .replace(/\[[^\]]*\]\(Journals\/[^)]*\)/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, '');
    const isDuplicateOfAnswer = Boolean(
      rawDelta && summaryText && normalizeCmp(rawDelta).includes(normalizeCmp(summaryText)),
    );
    const traceLines = (turn.finalResponse.tool_trace ?? [])
      .map((item) => {
        if (!item || typeof item !== 'object') return '';
        const rec = item as Record<string, unknown>;
        const toolName = typeof rec.tool === 'string' ? rec.tool : '';
        if (!toolName) return '';
        const count = typeof rec.evidence_count === 'number' ? rec.evidence_count : null;
        if (toolName === 'search' && count !== null) return t('recallStepSearch', { count });
        if (toolName === 'journal_get') return t('recallStepRead');
        if (toolName === 'brief') return t('recallStepBrief');
        return count !== null ? `${toolName} · ${count}` : toolName;
      })
      .filter(Boolean);

    // Only the answer itself again: there are no steps to open.
    if (isDuplicateOfAnswer && traceLines.length === 0) return null;

    const displayBody = isDuplicateOfAnswer
      ? (traceLines.length > 0 ? traceLines.join('\n') : t('hostAgentStreamThinkingUnavailable'))
      : (rawDelta || t('hostAgentStreamThinkingUnavailable'));

    return (
      <details
        className="host-agent-thinking-collapsible group mb-2 px-1 py-1"
        data-testid="host-agent-thinking-collapsible"
      >
        <summary
          className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-secondary)]"
          style={{ fontFamily: 'var(--font-order)', letterSpacing: '0.08em', textTransform: 'uppercase' }}
        >
          <span
            className="material-symbols-outlined text-base transition-transform duration-300 group-open:rotate-90"
            aria-hidden="true"
          >
            chevron_right
          </span>
          <span>
            {isDuplicateOfAnswer && traceLines.length > 0
              ? t('recallToolTraceSummary')
              : t('hostAgentThinkingToggle')}
          </span>
        </summary>
        <pre
          className="mt-2 border-l border-[var(--color-hairline)] pl-3 whitespace-pre-wrap text-xs leading-relaxed text-[var(--color-muted)]"
          style={{ fontFamily: 'var(--font-order)' }}
        >
          {displayBody}
        </pre>
      </details>
    );
  };

  const renderAgentProgress = (turn: HostAgentConversationTurn) => (
    <HostAgentStreamPanel
      status={turn.status}
      phase={turn.phase}
      statusMessage={turn.statusMessage}
      startedAt={turn.startedAt}
      evidencePreview={turn.evidencePreview}
      evidenceCount={turn.evidencePreview.length}
      deltaText={turn.deltaText}
      error={turn.error}
      onRetry={turn === hostStream.turns[hostStream.turns.length - 1] ? handleAgentRetry : undefined}
    />
  );

  const renderAgentQueryForm = () => (
    <div className="li-workbench recall-query-workbench" role="search" data-testid="agent-follow-up-form">
      <div
        className={`glass-card no-hover search-input-card flex min-w-0 items-center gap-2 px-3 py-3 sm:gap-3 sm:px-5 ${isAgentFocused ? 'before:!bg-gradient-to-b before:from-[rgba(133,255,242,0.35)] before:via-transparent before:to-[rgba(133,255,242,0.35)]' : ''}`}
      >
        <textarea
          ref={agentQueryInputRef}
          rows={1}
          aria-label={t('hostAgentQueryPlaceholder')}
          className="li-field-placeholder max-h-32 min-w-0 flex-1 resize-none overflow-y-auto bg-transparent text-[var(--text-control)] text-[var(--color-primary)] outline-none"
          style={searchInputStyle}
          placeholder={t('hostAgentQueryPlaceholder')}
          value={agentQueryText}
          onFocus={() => setIsAgentFocused(true)}
          onBlur={() => setIsAgentFocused(false)}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={(e) => {
            setIsComposing(false);
            setAgentQueryText((e.target as HTMLTextAreaElement).value);
          }}
          onChange={(e) => setAgentQueryText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !isComposing && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleAgentQuerySubmit();
            }
          }}
          data-testid="agent-query-input"
        />
        <button
          type="button"
          aria-label={t('hostAgentQuerySubmit')}
          onClick={handleAgentQuerySubmit}
          disabled={!agentQueryText.trim() || agentBusy}
          data-action-state={agentBusy ? 'pending' : 'idle'}
          className="li-action-btn shrink-0 cursor-pointer whitespace-nowrap px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-40 sm:px-5"
          style={{
            background: 'transparent',
            color: agentQueryText.trim() || isAgentFocused ? 'var(--color-cyan)' : 'var(--color-muted)',
            fontFamily: 'var(--font-control)',
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
          }}
          data-testid="agent-submit"
        >
          {t('hostAgentQuerySubmit')}
        </button>
        {agentBusy && (
          <button
            type="button"
            aria-label={t('hostAgentQueryCancel')}
            onClick={hostStream.cancel}
            className="shrink-0 cursor-pointer whitespace-nowrap px-2.5 py-1.5 text-xs font-medium text-[var(--color-muted)] transition-colors duration-300 hover:text-[var(--color-primary)] sm:px-3"
            style={{ fontFamily: 'var(--font-control)', letterSpacing: '0.08em', textTransform: 'uppercase' }}
            data-testid="agent-cancel"
          >
            {t('hostAgentQueryCancel')}
          </button>
        )}
      </div>
      <p
        className="mt-1.5 px-3 text-xs leading-relaxed text-[var(--color-muted)] sm:px-5"
        data-testid="agent-input-hint"
        style={{ fontFamily: 'var(--font-order)' }}
      >
        {t('recallAgentInputHint')}
      </p>
      {/* F17: the dock slot is always reserved on the AI+ lane so the first question never shifts the controls. */}
      <div
        className={hasAgentTurns ? 'turn-dock' : 'turn-dock invisible'}
        data-testid="agent-turn-dock"
        aria-hidden={hasAgentTurns ? undefined : 'true'}
      >
        {hasAgentTurns && (
          <>
            <TurnDockReset
              hidden={agentBusy}
              onReset={hostStream.reset}
            />
            <TurnDockRow
              turns={hostStream.turns}
              dock={turnDock}
              onSelect={handleTurnSelect}
            />
            <TurnDockEnd dock={turnDock} onSelect={handleEndSelect} />
          </>
        )}
      </div>
    </div>
  );

  const renderAgentTurn = (turn: HostAgentConversationTurn) => (
    <div
      key={turn.id}
      className="space-y-3 outline-none"
      data-testid="agent-turn"
      data-agent-turn={turn.id}
      tabIndex={-1}
    >
      <div className="relative flex justify-end">
        <p
          className="turn-dock-surface max-w-[85%] rounded-2xl px-4 py-3 text-sm"
          data-testid="agent-turn-user"
          data-turn-bubble={turn.id}
        >
          {turn.query}
        </p>
      </div>
      <div data-testid="agent-turn-agent">
        {turn.finalResponse ? (
          <>
            {renderCompletedThinking(turn)}
            {renderAgentResult(turn.finalResponse, turn.elapsedMs)}
          </>
        ) : renderAgentProgress(turn)}
      </div>
    </div>
  );

  const renderKeywordQueryForm = () => (
    <div className="li-workbench recall-query-workbench li-control-row" role="search" data-testid="keyword-query-form">
      <div
        className={`glass-card search-input-card flex min-w-0 items-center gap-2 px-3 py-3 sm:gap-3 sm:px-5 ${isFocused ? 'before:!bg-gradient-to-b before:from-[rgba(255,231,146,0.35)] before:via-transparent before:to-[rgba(255,231,146,0.35)]' : ''}`}
      >
        <span className="material-symbols-outlined flex-shrink-0 text-[var(--color-secondary)]">
          search
        </span>
        <input
          type="text"
          aria-label={t('searchPlaceholder')}
          className="li-field-placeholder min-w-0 flex-1 bg-transparent text-[var(--text-control)] text-[var(--color-primary)] outline-none"
          style={searchInputStyle}
          placeholder={t('searchPlaceholder')}
          value={inputValue}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          onCompositionStart={() => setIsComposing(true)}
          onCompositionEnd={(e) => {
            setIsComposing(false);
            setInputValue((e.target as HTMLInputElement).value);
          }}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isComposing && !e.nativeEvent.isComposing) handleSubmit();
          }}
        />
        <button
          type="button"
          aria-label={t('searchSubmit')}
          onClick={handleSubmit}
          disabled={!inputValue.trim()}
          className="shrink-0 cursor-pointer whitespace-nowrap px-3 py-1.5 text-xs font-medium transition-colors duration-300 disabled:cursor-not-allowed disabled:opacity-40 sm:px-5"
          style={{
            background: 'transparent',
            color: inputValue.trim() || isFocused ? 'var(--color-gold)' : 'var(--color-muted)',
            fontFamily: 'var(--font-control)',
            letterSpacing: '0.08em',
            textTransform: 'uppercase',
          }}
        >
          {t('searchSubmit')}
        </button>
      </div>
    </div>
  );

  return (
    <div ref={recallRootRef} className="li-page-shell li-page-composition recall-composition">
      <div
        className={`recall-fixed-controls ${agentFormVisible ? 'recall-fixed-controls--floating' : ''}`}
        data-testid="recall-fixed-controls"
      >
        <section className="li-page-header">
          <h1 className="li-page-title" style={{ fontFamily: 'var(--font-divine)' }}>
            {title}
          </h1>
        </section>

        <div
          className="li-workbench li-control-row flex justify-center"
          role="tablist"
        >
          <div
            ref={recallTabTrackRef}
            className="relative inline-flex items-center gap-1 rounded-full border border-solid p-1"
            style={{
              background: 'var(--color-ether-surface-light)',
              borderColor: 'rgba(255,255,255,0.08)',
            }}
          >
            <LiquidPill geom={recallTabGeom} tint="var(--color-gold-10)" />
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'keyword'}
              data-testid="tab-keyword"
              data-sliding-active={activeTab === 'keyword' ? 'true' : undefined}
              className="relative z-10 cursor-pointer rounded-full px-4 py-2 text-xs font-medium transition-colors duration-300"
              style={{
                fontFamily: 'var(--font-control)',
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: activeTab === 'keyword' ? 'var(--color-gold)' : 'var(--color-muted)',
              }}
              onClick={() => switchTab('keyword')}
            >
              {t('recallTabKeyword')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'digest'}
              data-testid="tab-digest"
              data-sliding-active={activeTab === 'digest' ? 'true' : undefined}
              className="relative z-10 cursor-pointer rounded-full px-4 py-2 text-xs font-medium transition-colors duration-300"
              style={{
                fontFamily: 'var(--font-control)',
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: activeTab === 'digest' ? 'var(--color-gold)' : 'var(--color-muted)',
              }}
              onClick={() => switchTab('digest')}
            >
              {t('recallTabDigest')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'agent'}
              data-testid="tab-agent"
              data-agent-ready={agentReady ? 'true' : 'false'}
              data-sliding-active={activeTab === 'agent' ? 'true' : undefined}
              className="relative z-10 inline-flex cursor-pointer items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-colors duration-300"
              style={{
                fontFamily: 'var(--font-control)',
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: activeTab === 'agent' ? 'var(--color-gold)' : 'var(--color-muted)',
              }}
              onClick={() => switchTab('agent')}
            >
              <span>{t('recallTabAI')}</span>
              {!agentReady && !agentChecking && (
                <span
                  className="h-1.5 w-1.5 rounded-full bg-[var(--color-muted)] opacity-55"
                  aria-hidden="true"
                />
              )}
            </button>
          </div>
        </div>

        {activeTab === 'keyword'
          ? renderKeywordQueryForm()
          : agentFormVisible
            ? renderAgentQueryForm()
            : null}
      </div>

      <div
        className={`recall-scroll-pane ${threadVisible ? 'recall-scroll-pane--under' : ''}`}
        data-testid="recall-scroll-pane"
        ref={recallScrollPaneRef}
      >
        {activeTab === 'keyword' && (
          <div data-testid="keyword-tab-content">
          <div className="li-workbench mb-7">
            <div className="flex flex-wrap items-center justify-between gap-3 px-2 sm:px-5">
              <button
                type="button"
                data-testid="recall-filter-toggle"
                className="li-ghost-btn inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs"
                data-active={filtersOpen ? 'true' : 'false'}
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen((open) => !open)}
                style={{ fontFamily: 'var(--font-control)', letterSpacing: '0.08em', textTransform: 'uppercase' }}
              >
                <span className="material-symbols-outlined text-base">tune</span>
                <span>{t('recallFilterToggle')}</span>
                <span
                  className="material-symbols-outlined text-base transition-transform duration-300"
                  style={{ transform: filtersOpen ? 'rotate(180deg)' : 'rotate(0deg)' }}
                >
                  expand_more
                </span>
              </button>

              {activeFilters.length > 0 && (
                <div className="flex flex-wrap items-center gap-2" data-testid="recall-active-facet-chips">
                  {activeFilters.map(({ label, clear, tone }) => (
                    <button
                      key={clear.join()}
                      type="button"
                      onClick={() => changeFilters(Object.fromEntries(clear.map((key) => [key, null])))}
                      className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs ${tone}`}
                      style={{ fontFamily: 'var(--font-order)' }}
                    >
                      <span>{label}</span>
                      <span aria-hidden="true">×</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {dateRangeReversed && dateRangeNotice}

            <AnimatePresence initial={false}>
              {filtersOpen && (
                <motion.div
                  initial={{ height: 0, opacity: 0, y: -6 }}
                  animate={{ height: 'auto', opacity: 1, y: 0 }}
                  exit={{ height: 0, opacity: 0, y: -6 }}
                  transition={{ duration: 0.42, ease: [0.45, 0, 0.25, 1] }}
                  className="overflow-hidden"
                >
                  {/* L1 Unboxed hairline-ruled filter band: zero nested rounded boxes or pill borders. */}
                  <div
                    className="mt-3 space-y-5 border-y border-white/[0.08] px-2 py-4 sm:px-5"
                    data-testid="recall-filter-panel"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-white/[0.06] pb-3.5">
                      <span className="li-panel-kicker">{t('entryKindFilterLabel')}</span>
                      <div className="flex flex-wrap items-center gap-5" role="group" aria-label={t('entryKindFilterLabel')}>
                        {(
                          [
                            ['all', t('recallEntryKindAll')],
                            ['journal', t('recallEntryKindJournal')],
                            ['fragment', t('recallEntryKindFragment')],
                          ] as const
                        ).map(([kindValue, kindText]) => {
                          const selected = entryKindFilter === kindValue;
                          return (
                            <button
                              key={kindValue}
                              type="button"
                              data-testid={`recall-kind-filter-${kindValue}`}
                              aria-pressed={selected}
                              onClick={() => changeFilters({ kind: kindValue === 'all' ? null : kindValue })}
                              className={`cursor-pointer border-b-2 pb-1 text-xs uppercase tracking-wider transition-colors duration-300 ${
                                selected
                                  ? 'border-[var(--color-gold)] text-[var(--color-gold)]'
                                  : 'border-transparent text-[var(--color-muted)] hover:text-[var(--color-primary)]'
                              }`}
                              style={{ fontFamily: 'var(--font-control)' }}
                            >
                              {kindText}
                            </button>
                          );
                        })}
                        <span className="h-3 w-px bg-white/[0.12]" aria-hidden="true" />
                        <button
                          type="button"
                          data-testid="recall-has-attachments-filter"
                          aria-pressed={hasAttachmentsFilter}
                          onClick={() => changeFilters({ attachments: hasAttachmentsFilter ? null : '1' })}
                          className={`inline-flex cursor-pointer items-center gap-1 border-b-2 pb-1 text-xs uppercase tracking-wider transition-colors duration-300 ${
                            hasAttachmentsFilter
                              ? 'border-[var(--color-cyan)] text-[var(--color-cyan)]'
                              : 'border-transparent text-[var(--color-muted)] hover:text-[var(--color-primary)]'
                          }`}
                          style={{ fontFamily: 'var(--font-control)' }}
                        >
                          <span className="material-symbols-outlined text-sm leading-none" aria-hidden="true">
                            attach_file
                          </span>
                          <span>{t('recallHasAttachmentsOnly')}</span>
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-6 max-sm:grid-cols-1 max-sm:gap-4">
                      <div>
                        <label htmlFor="recall-date-start" className="li-panel-kicker mb-1 block">{t('searchDateStart')}</label>
                        <DateField
                          id="recall-date-start"
                          value={dateStart}
                          onCommit={(value) => changeFilters({ start: value })}
                          className="li-editorial-date-input"
                        />
                      </div>
                      <div>
                        <label htmlFor="recall-date-end" className="li-panel-kicker mb-1 block">{t('searchDateEnd')}</label>
                        <DateField
                          id="recall-date-end"
                          value={dateEnd}
                          onCommit={(value) => changeFilters({ end: value })}
                          className="li-editorial-date-input"
                        />
                      </div>
                    </div>

                    {(topicFacetValues.length > 0 || peopleFacetValues.length > 0) && (
                      <div className="space-y-3.5 border-t border-white/[0.06] pt-4" data-testid="recall-facet-filters">
                        {topicFacetValues.length > 0 && (
                          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
                            <span className="li-panel-kicker shrink-0">{t('topics')}</span>
                            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                              {topicFacetValues.slice(0, 12).map((item) => {
                                const selected = topicFilter === item.value;
                                return (
                                  <button
                                    key={item.value}
                                    type="button"
                                    aria-pressed={selected}
                                    onClick={() => changeFilters({ topic: selected ? null : item.value })}
                                    className={`cursor-pointer border-b pb-0.5 text-xs transition-colors duration-300 ${
                                      selected
                                        ? 'border-[var(--color-gold)] text-[var(--color-gold)]'
                                        : 'border-transparent text-[var(--color-secondary)] hover:text-[var(--color-primary)]'
                                    }`}
                                    style={{ fontFamily: 'var(--font-order)' }}
                                  >
                                    <span>#{getTopicName(item.value, lang)}</span>
                                    <span className="ml-1 opacity-55">{item.count}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                        {peopleFacetValues.length > 0 && (
                          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
                            <span className="li-panel-kicker shrink-0">{t('people')}</span>
                            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
                              {peopleFacetValues.slice(0, 14).map((item) => {
                                const selected = personFilter === item.value;
                                return (
                                  <button
                                    key={item.value}
                                    type="button"
                                    aria-pressed={selected}
                                    onClick={() => changeFilters({ person: selected ? null : item.value })}
                                    className={`cursor-pointer border-b pb-0.5 text-xs transition-colors duration-300 ${
                                      selected
                                        ? 'border-[var(--color-cyan)] text-[var(--color-cyan)]'
                                        : 'border-transparent text-[var(--color-secondary)] hover:text-[var(--color-primary)]'
                                    }`}
                                    style={{ fontFamily: 'var(--font-order)' }}
                                  >
                                    <span>{item.value}</span>
                                    <span className="ml-1 opacity-55">{item.count}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="li-workbench" aria-live="polite">
            <section aria-label={t('searchModeKeyword')} data-testid="keyword-lane">
              {entityExpansionItems.length > 0 && (
                <div
                  className="mb-4 border-l-2 border-l-[var(--color-cyan)]/55 py-1 pl-3.5 text-sm text-[var(--color-secondary)]"
                  data-testid="entity-expansion-strip"
                >
                  <div className="mb-2 flex items-center gap-2 text-[var(--color-primary)]">
                    <span className="material-symbols-outlined text-base text-[var(--color-cyan)]">hub</span>
                    <span className="font-medium">{t('entityExpansionTitle')}</span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {entityExpansionItems.map((entry, index) => {
                      const path = entityProfilePath(entry);
                      const label = formatEntityExpansionEntry(entry, t);
                      const key = `${String(entry.via ?? 'entity')}-${String(entry.from ?? index)}-${JSON.stringify(entry.to ?? index)}`;
                      const className = 'rounded-full border border-white/[0.08] px-3 py-1 text-xs text-[var(--color-secondary)]';
                      return path ? (
                        <Link key={key} to={path} className={className}>
                          {label}
                        </Link>
                      ) : (
                        <span key={key} className={className}>
                          {label}
                        </span>
                      );
                    })}
                    {entityExpansionMore > 0 && (
                      <span className="rounded-full border border-white/[0.08] px-3 py-1 text-xs text-[var(--color-muted)]">
                        {t('entityExpansionMore', { count: entityExpansionMore })}
                      </span>
                    )}
                  </div>
                </div>
              )}
              {keywordStatus === 'error' && querySyntaxError && (
                <div className="py-10 text-center" data-testid="keyword-syntax-error">
                  <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-secondary)]">explore_off</span>
                  <p className="mb-1 text-sm text-[var(--color-secondary)]">{t('searchSyntaxError')}</p>
                  <p className="text-xs text-[var(--color-secondary)]">{t('searchSyntaxErrorHint')}</p>
                </div>
              )}

              {keywordStatus === 'error' && !querySyntaxError && (
                <div className="py-10 text-center" data-testid="keyword-error">
                  <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-coral)]">error_outline</span>
                  <p className="mb-2 text-sm text-[var(--color-primary)]">{t('loadFailed')}</p>
                  <p className="mb-4 text-xs text-[var(--color-secondary)]">
                    {keywordQuery.error && 'code' in keywordQuery.error && typeof keywordQuery.error.code === 'string' && keywordQuery.error.code !== 'HTTP_ERROR'
                      ? getErrorMessage(keywordQuery.error as { code?: string; message?: string })
                      : t('checkNetwork')}
                  </p>
                  <button
                    type="button"
                    onClick={handleKeywordRetry}
                    className="cursor-pointer rounded-full px-5 py-2 text-xs font-medium transition-colors duration-300 hover:border-white/25 hover:text-[var(--color-primary)]"
                    style={{
                      background: 'transparent',
                      color: 'var(--color-muted)',
                      border: '1px solid rgba(255, 255, 255, 0.08)',
                      fontFamily: 'var(--font-control)',
                      letterSpacing: '0.08em',
                      textTransform: 'uppercase',
                    }}
                    data-testid="keyword-retry"
                  >
                    {t('retry')}
                  </button>
                </div>
              )}

              {keywordStatus === 'loading' && (
                <div className="py-10 text-center" data-testid="keyword-loading">
                  <div className="mb-3 flex justify-center">
                    <CelestialLoader size="md" />
                  </div>
                  <p className="text-sm text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-order)' }}>{t('loading')}</p>
                </div>
              )}

              {keywordStatus === 'empty' && (
                <div className="py-10 text-center" data-testid="keyword-empty">
                  <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-secondary)]">explore_off</span>
                  <p className="mb-1 text-sm text-[var(--color-secondary)]">{t('noResults')}</p>
                  <p className={`text-xs ${outsideFilters > 0 ? 'text-[var(--color-cyan)]/85' : 'text-[var(--color-secondary)]'}`}>
                    {outsideFilters > 0
                      ? t('noResultsOutsideFilters', { count: outsideFilters })
                      : t('noResultsHint')}
                  </p>
                </div>
              )}

              {keywordStatus === 'idle' && (
                <div className="py-10 text-center" data-testid="keyword-idle">
                  <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-secondary)]">search</span>
                  <p className="text-sm text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-order)' }}>{t('recallSubtitle')}</p>
                </div>
              )}

              {keywordStatus === 'success' && submittedQuery && keywordQuery.data?.noConfidentMatch === true && (
                <div
                  role="status"
                  data-testid="keyword-approx-match-banner"
                  className="mb-4 border-l-2 border-l-[var(--color-cyan)]/65 border-b border-b-white/[0.07] py-2 pl-3.5 text-xs leading-relaxed text-[var(--color-secondary)]"
                >
                  <span className="mr-2 font-medium text-[var(--color-cyan)]">{t('recallApproxMatchLead')}</span>
                  <span>{t('recallApproxMatchBanner')}</span>
                </div>
              )}

              {keywordStatus === 'success' && (
                <div ref={keywordResultsRef} className="grid grid-cols-1 gap-1" data-testid="keyword-results">
                  {keywordResults.map((journal, index) => (
                    <div key={String(journal.id)} data-flip-id={String(journal.id)}>
                      {renderJournalCard(journal, index)}
                    </div>
                  ))}
                </div>
              )}

              {keywordStatus === 'success' && (() => {
                // Never truncate silently: surface the match total and offer a
                // bigger page (20 -> 50 -> 100) when the backend returned fewer
                // than it found.
                const total = keywordQuery.data?.total ?? 0;
                const fetchedCount = keywordQuery.data?.results?.length ?? 0;
                const nextLimit = total > fetchedCount && KEYWORD_LIMIT_STEPS.find((step) => step > listLimit);
                return (
                  <div className="mt-6 text-center" data-testid="keyword-results-more">
                    <p className="mb-3 text-xs text-[var(--color-muted)]" data-testid="keyword-results-total" style={{ fontFamily: 'var(--font-order)' }}>
                      {total > fetchedCount
                        ? t('recallResultsShownTotal', { shown: fetchedCount, total })
                        : t('recallResultsTotal', { total: fetchedCount })}
                    </p>
                    {nextLimit && (
                      <button
                        type="button"
                        onClick={() => showMore(nextLimit)}
                        data-testid="keyword-load-more"
                        className="cursor-pointer rounded-full px-5 py-2 text-xs font-medium transition-colors duration-300 hover:border-white/25 hover:text-[var(--color-primary)]"
                        style={{
                          background: 'transparent',
                          color: 'var(--color-muted)',
                          border: '1px solid rgba(255, 255, 255, 0.08)',
                          fontFamily: 'var(--font-control)',
                          letterSpacing: '0.08em',
                          textTransform: 'uppercase',
                        }}
                      >
                        {t('recallLoadMore')}
                      </button>
                    )}
                  </div>
                );
              })()}

              {(() => {
                const visibleWarnings = filterUserFacingSearchWarnings(keywordQuery.data?.warnings);
                if (visibleWarnings.length === 0) return null;
                return (
                  <details
                    data-testid="keyword-search-warnings"
                    className="mt-6 text-xs text-[var(--color-muted)]"
                    style={{ fontFamily: 'var(--font-order)' }}
                  >
                    <summary className="cursor-pointer select-none opacity-75 transition-opacity hover:opacity-100">
                      {t('archivesWarningsTitle')} ({visibleWarnings.length})
                    </summary>
                    <p className="mt-2 break-words leading-relaxed text-[var(--color-secondary)]">
                      {visibleWarnings.join(' · ')}
                    </p>
                  </details>
                );
              })()}
            </section>
          </div>
          </div>
        )}

        {activeTab === 'digest' && (
          <div className="li-workbench" data-testid="digest-tab-panel" aria-live="polite">
            <div className="mb-6 border-y border-white/[0.08] px-2 py-4 sm:px-5">
              <p className="mb-3 text-xs text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-order)' }}>
                {t('recallDigestSubtitle')}
              </p>
              <div className="grid grid-cols-2 gap-6 max-sm:grid-cols-1 max-sm:gap-4">
                <div>
                  <label htmlFor="digest-date-start" className="li-panel-kicker mb-1 block">{t('searchDateStart')}</label>
                  <DateField
                    id="digest-date-start"
                    value={dateStart}
                    onCommit={(value) => changeFilters({ start: value })}
                    className="li-editorial-date-input"
                  />
                </div>
                <div>
                  <label htmlFor="digest-date-end" className="li-panel-kicker mb-1 block">{t('searchDateEnd')}</label>
                  <DateField
                    id="digest-date-end"
                    value={dateEnd}
                    onCommit={(value) => changeFilters({ end: value })}
                    className="li-editorial-date-input"
                  />
                </div>
              </div>
              {dateRangeReversed && dateRangeNotice}
            </div>

            {digestStatus === 'loading' && (
              <div className="py-10 text-center" data-testid="digest-loading">
                <div className="mb-3 flex justify-center">
                  <CelestialLoader size="md" />
                </div>
                <p className="text-sm text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-order)' }}>
                  {t('loading')}
                </p>
              </div>
            )}

            {digestStatus === 'error' && (
              <div className="py-10 text-center" data-testid="digest-error">
                <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-coral)]">error_outline</span>
                <p className="mb-3 text-sm text-[var(--color-primary)]">{t('loadFailed')}</p>
                <button
                  type="button"
                  onClick={() => digestListQuery.refetch()}
                  data-testid="digest-retry"
                  className="cursor-pointer rounded-full border border-white/[0.1] px-5 py-2 text-xs uppercase tracking-wider text-[var(--color-muted)] transition-colors hover:border-white/25 hover:text-[var(--color-primary)]"
                  style={{ fontFamily: 'var(--font-control)' }}
                >
                  {t('retry')}
                </button>
              </div>
            )}

            {digestStatus === 'empty' && (
              <div className="py-10 text-center" data-testid="digest-empty">
                <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-secondary)]">auto_stories</span>
                <p className="text-sm text-[var(--color-secondary)]">{t('recallDigestEmpty')}</p>
              </div>
            )}

            {digestStatus === 'success' && (
              <div className="grid grid-cols-1 gap-1" data-testid="digest-results">
                {digestResults.map(renderJournalCard)}
              </div>
            )}

            {digestStatus === 'success' && digestListQuery.data && digestListQuery.data.total > digestResults.length && (
              <div className="mt-6 text-center" data-testid="digest-results-more">
                <p className="mb-3 text-xs text-[var(--color-muted)]" data-testid="digest-results-total" style={{ fontFamily: 'var(--font-order)' }}>
                  {t('recallResultsShownTotal', { shown: digestResults.length, total: digestListQuery.data.total })}
                </p>
                {KEYWORD_LIMIT_STEPS.find((step) => step > listLimit) && (
                  <button
                    type="button"
                    onClick={() => {
                      const nextLimit = KEYWORD_LIMIT_STEPS.find((step) => step > listLimit);
                      if (nextLimit) showMore(nextLimit);
                    }}
                    data-testid="digest-load-more"
                    className="cursor-pointer rounded-full border border-white/[0.08] px-5 py-2 text-xs font-medium uppercase tracking-wider text-[var(--color-muted)] transition-colors hover:border-white/25 hover:text-[var(--color-primary)]"
                    style={{ fontFamily: 'var(--font-control)' }}
                  >
                    {t('recallLoadMore')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'agent' && (
          <div className="li-workbench" data-testid="agent-tab-panel" aria-live="polite">
          {agentChecking && (
            <div className="py-12 text-center" data-testid="agent-probe-loading">
              <div className="mb-4 flex justify-center py-8">
                <CelestialLoader size="md" />
              </div>
              <p className="text-sm text-[var(--color-secondary)]" style={{ fontFamily: 'var(--font-order)' }}>
                {t('hostAgentHealthLoading')}
              </p>
            </div>
          )}

          {!agentChecking && !agentReady && (
            <Slab intent="stage" className="p-8 text-center" testId="agent-unavailable">
              <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-gold)] opacity-80" aria-hidden="true">
                hub
              </span>
              <p className="li-panel-kicker mb-1">ORBIT AI+</p>
              <h2 className="li-panel-title mb-2 text-lg" style={{ fontFamily: 'var(--font-divine)' }}>
                {t('recallOrbitOfflineTitle')}
              </h2>
              <p className="mx-auto mb-6 max-w-md text-sm leading-relaxed text-[var(--color-secondary)]">
                {t('recallOrbitOfflineDesc')}
              </p>
              <div className="mx-auto flex flex-wrap items-center justify-center gap-4">
                <Link
                  to="/maintenance/host-agent"
                  data-testid="agent-offline-guide-link"
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--color-cyan)]/35 px-5 py-2.5 text-xs uppercase tracking-wider text-[var(--color-cyan)] transition-colors duration-300 hover:border-[var(--color-gold)]/50 hover:text-[var(--color-gold)]"
                  style={{ fontFamily: 'var(--font-control)' }}
                >
                  <span>{t('orbitConnectGuideLink')}</span>
                  <span aria-hidden="true">→</span>
                </Link>
                <button
                  type="button"
                  onClick={() => switchTab('keyword')}
                  className="cursor-pointer rounded-full border border-white/10 px-5 py-2.5 text-xs uppercase tracking-wider text-[var(--color-muted)] transition-colors duration-300 hover:border-white/25 hover:text-[var(--color-primary)]"
                  style={{ fontFamily: 'var(--font-control)' }}
                >
                  {t('recallBackToKeyword')}
                </button>
              </div>
            </Slab>
          )}

          {agentReady && (
            <section aria-label={t('searchModeAI')} data-testid="agent-query-section">
              {hasAgentTurns && (
                <div className="mb-6 space-y-7" data-testid="agent-conversation-thread">
                  {hostStream.turns.map(renderAgentTurn)}
                </div>
              )}

              {!hasAgentTurns && hostStream.status !== 'idle' && !hostStream.finalResponse && (
                <HostAgentStreamPanel
                  status={hostStream.status}
                  phase={hostStream.phase}
                  statusMessage={hostStream.statusMessage}
                  evidencePreview={hostStream.evidencePreview}
                  evidenceCount={hostStream.evidenceCount}
                  deltaText={hostStream.deltaText}
                  error={hostStream.error}
                />
              )}

              {!hasAgentTurns && hostStream.finalResponse && renderAgentResult(hostStream.finalResponse)}

              {!hasAgentTurns && hostStream.status === 'idle' && !hostStream.finalResponse && (
                <div className="py-10 text-center" data-testid="agent-idle">
                  <span className="material-symbols-outlined mb-3 block text-3xl text-[var(--color-secondary)]">psychology</span>
                  <p className="text-sm text-[var(--color-secondary)]">{t('hostAgentQueryEmpty')}</p>
                  {hostStream.canRestorePrevious && (
                    <div className="mt-5 flex h-8 justify-center">
                      <button
                        type="button"
                        className="turn-dock-reset animate-fade-in"
                        data-testid="agent-restore-button"
                        onClick={hostStream.restorePrevious}
                      >
                        <span className="material-symbols-outlined" aria-hidden="true">undo</span>
                        {t('recallRestoreConversation')}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
          </div>
        )}
      </div>
      <div data-turn-layer className="turn-flight-stage" aria-hidden="true" />
    </div>
  );
}
