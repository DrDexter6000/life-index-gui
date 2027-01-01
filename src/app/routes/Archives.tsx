import { useEffect, useMemo, useRef } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { Band, ColophonLink, handleSpotlightPointerMove, RuledGrid, Slab } from '@/components/surface';
import { useTranslation } from '@/hooks/useTranslation';
import {
  useArchivesBrief,
  useArchivesDashboard,
  useArchivesHeatmap,
} from '@/hooks/useArchivesDashboard';
import { useCanDeleteJournal } from '@/hooks/useJournals';
import { FacetTopN } from '@/components/archives/FacetTopN';
import { MonthlyHeatmap } from '@/components/archives/MonthlyHeatmap';
import { OrbitModuleCard } from '@/components/studio/OrbitModuleCard';
import { readScrollPosition, saveScrollPosition } from '@/lib/scroll-restoration';
import { getAppScrollTop, scrollAppTo, subscribeAppScroll } from '@/lib/scroll-container';
import {
  getPanelFeaturedExperiences,
  getPanelWorkbenchModules,
} from '@/features/studio/registry';
import {
  getLocalCurrentMonth,
  isFutureLocalMonth,
  shiftLocalMonth,
} from './archives-contract';

const PULSE_WEEKDAY_KEYS_ZH = ['日', '一', '二', '三', '四', '五', '六'] as const;
const PULSE_WEEKDAY_KEYS_EN = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;

/** Strict `YYYY-MM` shape so an arbitrary `?month=` value can never poison the calendar. */
const MONTH_PARAM_RE = /^\d{4}-(?:0[1-9]|1[0-2])$/;

function buildTrailing7Days(lang: string): Array<{ date: string; label: string; isToday: boolean }> {
  const labels = lang === 'en' ? PULSE_WEEKDAY_KEYS_EN : PULSE_WEEKDAY_KEYS_ZH;
  const now = new Date();
  const days: Array<{ date: string; label: string; isToday: boolean }> = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    days.push({
      date: `${yyyy}-${mm}-${dd}`,
      label: labels[d.getDay()],
      isToday: offset === 0,
    });
  }
  return days;
}

/** What each dashboard source is called on this page. */
const DASHBOARD_SOURCE_LABELS: Record<string, string> = {
  health: 'archivesMetricJournalCount',
  month_entry_count: 'archivesMetricMonthEntryCount',
  month_active_day_count: 'archivesMetricMonthActiveDayCount',
  today_entry_count: 'archivesMetricTodayEntryCount',
  facets: 'archivesFacetsTitle',
};

/**
 * Archives (Constellation Panel / 星图面板) — Scheme C「星卷疏密」Endgame Layout:
 * - Band I · Living Brief: L1 4-metric hairline cross + Slab #1 (2-in-1 On This Day + Nightly Digest)
 * - Band II · Memory Atlas: Slab #2 (Monthly Weave) + L1 3-col book-TOC Facets + Slab #3 (3-in-1 Workbenches)
 * - Band III · Orbit Studio: L1 01/02/03 editorial exhibits + borderless link to /studio
 * - Band IV · Vault & System: L1 quiet 2-column colophon footer
 */
export default function Archives() {
  const { t, lang } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const lastScrollYRef = useRef(0);
  const title = lang === 'en' ? t('archivesTitleEn') : t('archivesTitleCn');
  // The browsed month lives in the URL (`?month=YYYY-MM`) as the single source of truth:
  // pressing Back from a day's Recall results restores the exact month, pressing Back to
  // a plain `/archives` returns to the current month, and future-month URLs clamp cleanly.
  const localCurrentMonth = getLocalCurrentMonth();
  const monthParam = searchParams.get('month');
  const parsedMonth = monthParam && MONTH_PARAM_RE.test(monthParam) ? monthParam : localCurrentMonth;
  const selectedMonth = isFutureLocalMonth(parsedMonth, localCurrentMonth) ? localCurrentMonth : parsedMonth;
  const dashboardQuery = useArchivesDashboard(selectedMonth, 5);
  const briefQuery = useArchivesBrief('day');
  const heatmapQuery = useArchivesHeatmap(selectedMonth);
  const dashboard = dashboardQuery.data;
  const briefView = briefQuery?.data?.view ?? null;
  const currentMonth = dashboard?.period.current_month ?? getLocalCurrentMonth();
  const rawHeatmapDays = heatmapQuery?.data?.days;
  const rawDashboardDays = dashboard?.daily_activity;
  const heatmapDays = useMemo(
    () => rawHeatmapDays ?? rawDashboardDays ?? [],
    [rawHeatmapDays, rawDashboardDays],
  );
  const hasHeatmapData = Boolean(heatmapQuery?.data) || Boolean(dashboard);
  const heatmapStatus =
    !hasHeatmapData && (heatmapQuery?.isLoading || dashboardQuery.isLoading)
      ? 'loading'
      : (!hasHeatmapData && (heatmapQuery?.isError || dashboardQuery.isError))
        || Boolean(
          !heatmapQuery?.data
          && dashboard?.warnings.some((warning) => warning.source === 'month_active_day_count'),
        )
        ? 'unavailable'
        : 'ready';

  // Browsing another month: its numbers must not be called this month's.
  const monthMetricLabel = (key: string) => (
    selectedMonth === currentMonth
      ? t(key)
      : t(`${key}Of`, { month: t(`monthName_${Number(selectedMonth.slice(5))}`) })
  );
  const sourceLabel = (source: string) => {
    const key = DASHBOARD_SOURCE_LABELS[source] ?? 'archivesMetricsTitle';
    return source.startsWith('month_') ? monthMetricLabel(key) : t(key);
  };
  // "None" is only said once the answer is in.
  const facetsKnown = dashboard && !dashboard.warnings.some((warning) => warning.source === 'facets');
  const facetNote = facetsKnown
    ? t('archivesFacetEmpty')
    : dashboardQuery.isLoading ? t('loading') : '—';

  const briefFailed = !briefView && (briefQuery?.errorUpdateCount ?? 0) > 0;
  const missingData = [...new Set([
    ...(dashboard?.warnings ?? []).map((warning) => sourceLabel(warning.source)),
    ...(briefFailed ? [t('panelOnThisDayTitle')] : []),
  ])];
  const retryingData = dashboardQuery.isFetching || (briefFailed && briefQuery.isFetching);
  const retryMissingData = () => {
    if (dashboard?.warnings.length) void dashboardQuery.refetch();
    if (briefFailed) void briefQuery.refetch();
    if (heatmapQuery.isError) void heatmapQuery.refetch();
  };

  const setMonthParams = (next: string) => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('month', next);
    setSearchParams(nextParams);
  };

  const changeMonth = (delta: number) => {
    const next = shiftLocalMonth(selectedMonth, delta);
    if (delta > 0 && isFutureLocalMonth(next, currentMonth)) return;
    setMonthParams(next);
  };

  // Quick year/month jumper: one click lands on any past month, never a future one.
  const jumpToMonth = (next: string) => {
    if (isFutureLocalMonth(next, currentMonth)) return;
    setMonthParams(next);
  };

  // Persist and restore scroll position so returning from /studio, /index-tree,
  // or /maintenance lands right back at the band the user came from.
  // Never overwrite with 0 during route-exit unmount when pathname has already changed.
  useEffect(() => {
    const savedY = readScrollPosition('archives');
    let restoring = typeof savedY === 'number' && savedY > 0;
    let raf1 = 0;
    let raf2 = 0;
    let settleTimer: number | null = null;

    if (restoring && savedY !== null) {
      lastScrollYRef.current = savedY;
      raf1 = window.requestAnimationFrame(() => {
        scrollAppTo(savedY, 'auto');
        raf2 = window.requestAnimationFrame(() => {
          scrollAppTo(savedY, 'auto');
          settleTimer = window.setTimeout(() => {
            restoring = false;
          }, 120);
        });
      });
    }

    let scrollFrame = 0;
    const onScroll = () => {
      if (restoring || window.location.pathname !== '/archives') return;
      if (scrollFrame) return;
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = 0;
        if (window.location.pathname !== '/archives') return;
        const currentY = getAppScrollTop();
        lastScrollYRef.current = currentY;
        saveScrollPosition('archives', currentY);
      });
    };
    const unsubscribe = subscribeAppScroll(onScroll);
    return () => {
      if (raf1) window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (settleTimer) window.clearTimeout(settleTimer);
      if (scrollFrame) window.cancelAnimationFrame(scrollFrame);
      unsubscribe();
    };
  }, [location.key]);

  const todayPillar = useMemo(() => {
    const now = new Date();
    return {
      month: now.toLocaleString('en', { month: 'short' }).toUpperCase(),
      day: String(now.getDate()).padStart(2, '0'),
      prevYear: String(now.getFullYear() - 1),
    };
  }, []);

  const trailing7Days = useMemo(() => buildTrailing7Days(lang), [lang]);
  const primaryOtd = briefView?.onThisDay[0] ?? null;

  // SSOT reconciliation for the 7-day pulse: merge canonical per-day counts from
  // `brief` with the current-month `heatmapDays` / `dashboard.daily_activity` already
  // loaded on this page (filtered strictly to the trailing 7-day window), so
  // "Today = 2" in the KPI strip and the 7-day bar chart directly below can NEVER
  // contradict each other even if `brief` transiently fails.
  const trailing7ActivityCounts = useMemo(() => {
    const map = new Map<string, number>();
    if (selectedMonth === currentMonth) {
      const windowDates = new Set(trailing7Days.map((d) => d.date));
      for (const item of heatmapDays) {
        if (item.date && windowDates.has(item.date) && item.count > 0) {
          map.set(item.date, Math.max(map.get(item.date) ?? 0, item.count));
        }
      }
    }
    return map;
  }, [heatmapDays, selectedMonth, currentMonth, trailing7Days]);

  const todayDashboardCount = dashboard?.totals.today_entry_count ?? null;

  const activeRecent7Count = useMemo(() => {
    const hasBrief = Boolean(briefView);
    const hasCurrentMonthActivity = selectedMonth === currentMonth && hasHeatmapData;
    if (!hasBrief && !hasCurrentMonthActivity && todayDashboardCount === null) return null;
    return trailing7Days.filter(
      (d) =>
        Boolean(briefView?.recent7DayDates.has(d.date))
        || (briefView?.recent7DayCounts?.get(d.date) ?? 0) > 0
        || (trailing7ActivityCounts.get(d.date) ?? 0) > 0
        || (d.isToday && (todayDashboardCount ?? 0) > 0),
    ).length;
  }, [briefView, trailing7Days, trailing7ActivityCounts, selectedMonth, currentMonth, hasHeatmapData, todayDashboardCount]);

  // F16 · 7-day proportional vertical pillar bars. When exact per-day counts are
  // available (from brief or merged current-month activity), scale linearly from a
  // clear pillar floor (18%..100%) so low counts (e.g. 1 vs 2) stay visually distinct
  // while active days always read unmistakably as vertical pillars rather than dots.
  const cadenceDays = useMemo(() => {
    const hasExactCounts =
      (briefView?.recent7DayCounts?.size ?? 0) > 0
      || trailing7ActivityCounts.size > 0
      || todayDashboardCount !== null;
    if (hasExactCounts) {
      const counts = trailing7Days.map((dayItem) =>
        Math.max(
          briefView?.recent7DayCounts?.get(dayItem.date) ?? 0,
          trailing7ActivityCounts.get(dayItem.date) ?? 0,
          dayItem.isToday ? (todayDashboardCount ?? 0) : 0,
        ),
      );
      const maxCount = Math.max(1, ...counts);
      return trailing7Days.map((dayItem, index) => {
        const count = counts[index];
        return {
          ...dayItem,
          active: count > 0,
          count,
          heightPct: count > 0 ? Math.max(18, Math.round((count / maxCount) * 100)) : 0,
          tooltip: `${dayItem.date} · ${count}`,
          ariaLabel: `${dayItem.date}: ${count}`,
        };
      });
    }
    return trailing7Days.map((dayItem) => {
      const active = Boolean(briefView?.recent7DayDates.has(dayItem.date));
      return {
        ...dayItem,
        active,
        count: null as number | null,
        heightPct: active ? 56 : 0,
        tooltip: dayItem.date,
        ariaLabel: dayItem.date,
      };
    });
  }, [briefView, trailing7Days, trailing7ActivityCounts, todayDashboardCount]);
  const todayRecordedCount = todayDashboardCount
    ?? cadenceDays.find((dayItem) => dayItem.isToday)?.count
    ?? null;
  const fragmentsTodayCount = briefView?.ingestedTodayCount ?? null;
  const digestStatusReadout = todayRecordedCount === null
    ? (fragmentsTodayCount !== null
      ? t('panelDigestTodayCount', { count: fragmentsTodayCount })
      : t('panelDigestStatusPending'))
    : todayRecordedCount === 0
      ? (fragmentsTodayCount !== null && fragmentsTodayCount > 0
        ? t('panelDigestTodayCount', { count: fragmentsTodayCount })
        : t('panelDigestTodayNone'))
      : fragmentsTodayCount !== null && fragmentsTodayCount > 0 && fragmentsTodayCount < todayRecordedCount
        ? t('panelDigestTodayWithFragments', { total: todayRecordedCount, count: fragmentsTodayCount })
        : t('panelDigestTodayRecorded', { count: todayRecordedCount });
  const workbenchModules = useMemo(() => getPanelWorkbenchModules(), []);
  const featuredExperiences = useMemo(() => getPanelFeaturedExperiences(), []);
  const canDeleteJournal = useCanDeleteJournal();

  const foldedSystemHubs = useMemo(
    () => [
      {
        title: t('diagnosticCenter'),
        kicker: t('panelDiagnosticHubKicker'),
        desc: t('panelDiagnosticHubDesc'),
        path: '/maintenance/health',
        testId: 'panel-colophon-diagnostics',
      },
      {
        title: t('portalHostAgentTitle'),
        kicker: t('portalHostAgentEn'),
        desc: t('panelRemoteHubDesc'),
        path: '/maintenance/host-agent',
        testId: 'panel-colophon-host-agent',
      },
      ...(canDeleteJournal
        ? [
            {
              title: t('panelDeletedHubTitle'),
              kicker: t('panelDeletedHubKicker'),
              desc: t('panelDeletedHubDesc'),
              path: '/deleted',
              testId: 'panel-colophon-deleted',
            },
          ]
        : []),
    ],
    [canDeleteJournal, t],
  );

  return (
    <div className="li-page-shell li-page-composition li-page-composition--dashboard">
      <section className="li-page-header" aria-label={t('archives')}>
        <h1 className="li-page-title" style={{ fontFamily: 'var(--font-divine)' }}>
          {title}
        </h1>
      </section>

      {dashboardQuery.isError && (
        <div data-testid="archives-dashboard-error" className="mb-6" role="alert">
          <PanelError text={t('archivesDashboardUnavailable')} />
        </div>
      )}

      {/* ── Band I · Living Brief (此刻脉搏) ── */}
      <Band
        numeral="I"
        headingId="panel-band-brief-heading"
        kicker={t('panelBandBriefKicker')}
        title={t('panelBandBriefTitle')}
        ariaLabel={t('panelBandBriefTitle')}
        testId="panel-band-brief"
      >
        <RuledGrid layout="metrics" ariaLabel={t('archivesMetricsTitle')}>
          <MetricReadout
            id="journal-count"
            label={t('archivesMetricJournalCount')}
            value={dashboard?.totals.journal_count}
            loading={dashboardQuery.isLoading}
          />
          <MetricReadout
            id="month-entry-count"
            label={monthMetricLabel('archivesMetricMonthEntryCount')}
            value={dashboard?.totals.month_entry_count}
            loading={dashboardQuery.isLoading}
          />
          <MetricReadout
            id="month-active-day-count"
            label={monthMetricLabel('archivesMetricMonthActiveDayCount')}
            value={dashboard?.totals.month_active_day_count}
            loading={dashboardQuery.isLoading}
          />
          <MetricReadout
            id="today-entry-count"
            label={t('archivesMetricTodayEntryCount')}
            value={dashboard?.totals.today_entry_count}
            loading={dashboardQuery.isLoading}
          />
        </RuledGrid>

        {missingData.length > 0 && !dashboardQuery.isLoading && (
          <p
            data-testid="archives-dashboard-warnings"
            role="status"
            className="mt-6 text-sm text-[var(--color-secondary)]"
          >
            {t('archivesDataMissing', { items: missingData.join(lang === 'en' ? ', ' : '、') })}
            <button
              type="button"
              onClick={retryMissingData}
              disabled={retryingData}
              className="ml-1 cursor-pointer px-2 py-2 text-[var(--color-cyan)] disabled:cursor-default disabled:opacity-60"
            >
              {retryingData ? t('archivesDataRetrying') : t('retry')}
            </button>
          </p>
        )}

        {briefView && briefView.incompleteSections.length > 0 && (
          <div
            data-testid="archives-brief-incomplete-warning"
            className="mt-6"
            role="status"
          >
            <div className="rounded-xl border border-[var(--color-amber)]/30 bg-[var(--color-amber)]/5 p-4">
              <p className="li-panel-kicker mb-1 text-[var(--color-amber)]">
                {t('panelBriefIncompleteTitle')}
              </p>
              <p className="text-xs text-[var(--color-secondary)]">
                {t('panelBriefIncompleteDesc', {
                  sections: briefView.incompleteSections.join(', '),
                  count: briefView.unreadableCount,
                })}
              </p>
            </div>
          </div>
        )}

        {/* Slab #1 · Unified 2-in-1 Luminous Stage (On This Day + Nightly Digest) */}
        <Slab intent="stage" className="li-overture" testId="panel-brief-overture-slab">
          <article className="li-overture-memory" data-testid="panel-brief-on-this-day">
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="li-panel-kicker whitespace-nowrap">
                  {t('panelOnThisDayKicker')}
                </p>
                <span
                  className="shrink-0 whitespace-nowrap text-xs uppercase tracking-widest text-[var(--color-muted)] opacity-75"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  {briefView && t('panelOnThisDayLiveBadge')}
                </span>
              </div>

              {/* F15: the localized section title stays visible even when a live entry replaces the placeholder. */}
              <p
                className="mt-1.5 text-base leading-snug text-[var(--color-primary)]"
                style={{ fontFamily: 'var(--font-narrative)' }}
              >
                {t('panelOnThisDayTitle')}
              </p>

              {primaryOtd ? (
                <Link
                  to={primaryOtd.href}
                  data-testid="panel-on-this-day-link"
                  className="li-overture-memory-body group block"
                >
                  <time className="li-overture-date">
                    <span>{primaryOtd.monthAbbr || todayPillar.month}</span>
                    <b className="li-overture-day">{primaryOtd.day || todayPillar.day}</b>
                    <span>{primaryOtd.year || todayPillar.prevYear}</span>
                  </time>

                  <div className="min-w-0 flex-1">
                    <h3 className="li-overture-title transition-colors duration-300 group-hover:text-[var(--color-gold)]">
                      {primaryOtd.title}
                    </h3>
                    {primaryOtd.excerpt && (
                      <p className="li-overture-copy line-clamp-3">{primaryOtd.excerpt}</p>
                    )}
                  </div>
                </Link>
              ) : (
                <div className="li-overture-memory-body">
                  <time className="li-overture-date">
                    <span>{todayPillar.month}</span>
                    <b className="li-overture-day">{todayPillar.day}</b>
                    <span>{todayPillar.prevYear}</span>
                  </time>

                  <div className="min-w-0 flex-1">
                    <h3 className="li-overture-title">{t('panelOnThisDaySampleTitle')}</h3>
                    <p className="li-overture-copy">
                      {briefView ? t('panelOnThisDayNone') : t('panelOnThisDayEmpty')}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <p
              className="mt-5 text-xs tracking-wider text-[var(--color-muted)]"
              style={{ fontFamily: 'var(--font-order)' }}
            >
              {primaryOtd
                ? [
                    primaryOtd.entryKind === 'fragment'
                      ? t('recallEntryKindFragment')
                      : primaryOtd.entryKind === 'digest'
                        ? t('recallEntryKindDigest')
                        : t('recallEntryKindJournal'),
                    primaryOtd.location,
                    primaryOtd.moods.join(' · '),
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : `${t('panelOnThisDaySlotKind')} · ${t('panelOnThisDaySlotPlace')}`}
            </p>
          </article>

          <article className="li-overture-digest" data-testid="panel-brief-digest-pulse">
            <div>
              <div className="flex items-center justify-between gap-2">
                <p className="li-panel-kicker">{t('panelDigestPulseKicker')}</p>
                <span
                  data-testid="panel-digest-status-readout"
                  className="text-xs text-[var(--color-muted)] opacity-75"
                  style={{ fontFamily: 'var(--font-order)' }}
                >
                  {digestStatusReadout}
                </span>
              </div>

              <h3 className="li-overture-title mt-5">
                {activeRecent7Count !== null
                  ? t('panelDigestPulse7Day', { count: activeRecent7Count })
                  : t('panelDigestPulseTitle')}
              </h3>

              <ol
                className="li-rhythm-bars"
                aria-label={t('panelDigestPulseTitle')}
                data-testid="panel-7day-cadence-strip"
              >
                {cadenceDays.map((dayItem) => (
                  <li
                    key={dayItem.date}
                    className="li-rhythm-col"
                    data-active={dayItem.active ? 'true' : 'false'}
                    data-count={dayItem.count !== null ? dayItem.count : undefined}
                    aria-label={dayItem.ariaLabel}
                    title={dayItem.tooltip}
                  >
                    <span className="li-rhythm-slot">
                      <i
                        className={`li-rhythm-bar ${
                          dayItem.active
                            ? dayItem.isToday
                              ? 'li-rhythm-bar--today'
                              : 'li-rhythm-bar--active'
                            : dayItem.isToday
                              ? 'li-rhythm-bar--today-idle'
                              : ''
                        }`}
                        style={dayItem.heightPct > 0 ? { height: `${dayItem.heightPct}%` } : undefined}
                        aria-hidden="true"
                      />
                    </span>
                    <span>{dayItem.label}</span>
                  </li>
                ))}
              </ol>
            </div>

            {briefView && briefView.recentlyTouchedDigests.length > 0 ? (
              <Link
                to="/recall?tab=digest"
                data-testid="panel-digest-pending-link"
                className="li-overture-copy flex flex-wrap items-center gap-x-2 transition-colors duration-300 hover:text-[var(--color-gold)]"
              >
                <span>
                  {t('panelDigestTouchedCount', { count: briefView.recentlyTouchedDigests.length })}
                </span>
                <span className="inline-flex items-center gap-1 text-xs uppercase tracking-wider text-[var(--color-cyan)]">
                  {t('archivesDigestPendingAction')}
                  <span aria-hidden="true">→</span>
                </span>
              </Link>
            ) : (
              <p className="li-overture-copy">{t('panelDigestPulseEmpty')}</p>
            )}
          </article>
        </Slab>
      </Band>

      {/* ── Band II · Memory Atlas (记忆星图 & 三合一工作台) ── */}
      <Band
        numeral="II"
        headingId="panel-band-atlas-heading"
        kicker={t('panelBandAtlasKicker')}
        title={t('panelBandAtlasTitle')}
        ariaLabel={t('panelBandAtlasTitle')}
        testId="panel-band-atlas"
      >
        {/* Slab #2 · Monthly Weave */}
        <div aria-label={t('archivesHeatmapTitle')}>
          <MonthlyHeatmap
            month={selectedMonth}
            days={heatmapDays}
            status={heatmapStatus}
            onPreviousMonth={() => changeMonth(-1)}
            onNextMonth={() => changeMonth(1)}
            nextDisabled={isFutureLocalMonth(shiftLocalMonth(selectedMonth, 1), currentMonth)}
            onSelectMonth={jumpToMonth}
            maxMonth={currentMonth}
            onDaySelect={(date) => {
              const encodedDate = encodeURIComponent(date);
              navigate(`/recall?start=${encodedDate}&end=${encodedDate}`);
            }}
          />
        </div>

        {/* L1 · 3-Column Book-TOC Top Facets */}
        <RuledGrid layout="facets" ariaLabel={t('archivesFacetsTitle')}>
          <FacetTopN
            facet="topics"
            title={t('archivesTopicsTitle')}
            items={dashboard?.facets.topics ?? []}
            emptyLabel={facetNote}
            month={selectedMonth}
          />
          <FacetTopN
            facet="tags"
            title={t('archivesTagsTitle')}
            items={dashboard?.facets.tags ?? []}
            emptyLabel={facetNote}
            month={selectedMonth}
          />
          <FacetTopN
            facet="people"
            title={t('archivesPeopleTitle')}
            items={dashboard?.facets.people ?? []}
            emptyLabel={facetNote}
            month={selectedMonth}
          />
        </RuledGrid>

        {/* L1 · Open Editorial Archive Workbenches (unified with Band III Orbit Studio exhibits) */}
        <RuledGrid
          layout="exhibits"
          className="li-exhibits--spaced"
          ariaLabel={t('panelWorkbenchesAria')}
          testId="panel-workbench-grid"
        >
          {workbenchModules.map((mod, idx) => (
            <OrbitModuleCard
              key={mod.id}
              module={mod}
              presentation="exhibit"
              indexLabel={String(idx + 1).padStart(2, '0')}
            />
          ))}
        </RuledGrid>
      </Band>

      {/* ── Band III · Orbit Studio (星轨工坊 · 无框顶部金线陈列) ── */}
      <Band
        numeral="III"
        headingId="panel-band-studio-heading"
        kicker={t('panelBandStudioKicker')}
        title={t('panelBandStudioTitle')}
        ariaLabel={t('panelBandStudioTitle')}
        testId="panel-band-studio"
        action={
          <Link
            to="/studio"
            data-testid="enter-orbit-studio-link"
            className="li-text-link"
          >
            <span>{t('panelEnterStudio')}</span>
            <span className="li-text-link-arrow" aria-hidden="true">
              →
            </span>
          </Link>
        }
      >
        <RuledGrid layout="exhibits" testId="panel-studio-grid">
          {featuredExperiences.map((mod, idx) => (
            <OrbitModuleCard
              key={mod.id}
              module={mod}
              presentation="exhibit"
              indexLabel={String(idx + 1).padStart(2, '0')}
            />
          ))}
        </RuledGrid>
      </Band>

      {/* ── Band IV · Vault & System (档案馆底座 · 无框双栏版记) ── */}
      <Band
        numeral="IV"
        headingId="panel-band-system-heading"
        kicker={t('panelBandSystemKicker')}
        title={t('panelBandSystemTitle')}
        ariaLabel={t('operationsPortal')}
        testId="panel-band-system"
      >
        <RuledGrid layout="colophon">
          {foldedSystemHubs.map((portal) => (
            <ColophonLink
              key={portal.path}
              to={portal.path}
              kicker={portal.kicker}
              title={portal.title}
              description={portal.desc}
              testId={portal.testId}
            />
          ))}
        </RuledGrid>
        <p className="li-colophon-note">{t('panelColophonNote')}</p>
      </Band>
    </div>
  );
}

function MetricReadout({
  id,
  label,
  value,
  loading,
}: {
  id: string;
  label: string;
  value: number | null | undefined;
  loading: boolean;
}) {
  return (
    <div
      className="li-metric"
      data-testid={`archives-metric-card-${id}`}
      aria-label={label}
      aria-busy={loading}
      onPointerMove={handleSpotlightPointerMove}
    >
      <dt className="li-panel-kicker">{label}</dt>
      {loading ? (
        <dd data-testid={`archives-metric-${id}-loading`} className="li-metric-num">
          <span className="li-metric-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
          <span className="sr-only">…</span>
        </dd>
      ) : (
        <dd data-testid={`archives-metric-${id}`} className="li-metric-num">
          {value ?? '—'}
        </dd>
      )}
    </div>
  );
}

function PanelError({ text }: { text: string }) {
  return <p className="text-sm text-[var(--color-coral)]">{text}</p>;
}
