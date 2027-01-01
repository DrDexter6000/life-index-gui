import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router';
import Archives from './Archives';

const mockUseArchivesDashboard = vi.fn();
const mockUseArchivesBrief = vi.fn();
const mockNavigate = vi.fn();

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location-search">{location.search}</span>;
}

vi.mock('@/hooks/useArchivesDashboard', () => ({
  useArchivesDashboard: (month: string, top: number) => mockUseArchivesDashboard(month, top),
  useArchivesBrief: () => mockUseArchivesBrief(),
  useArchivesHeatmap: () => ({ data: undefined, isLoading: false, isError: false }),
}));

vi.mock('react-router', async () => {
  const actual = await vi.importActual<typeof import('react-router')>('react-router');
  return { ...actual, useNavigate: () => mockNavigate };
});

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({
    lang: 'en',
    t: (key: string, vars?: { items?: string; month?: string; count?: number; total?: number }) => ({
      archivesDataMissing: `Missing: ${vars?.items}`,
      archives: 'Archives',
      archivesTitleCn: '星图面板',
      archivesTitleEn: 'Constellation Panel',
      archivesLoading: 'Loading canonical data...',
      archivesDashboardUnavailable: 'Panel data unavailable',
      archivesMetricsTitle: 'Dashboard metrics',
      archivesMetricJournalCount: 'All journal entries',
      archivesMetricMonthEntryCount: 'Entries this month',
      archivesMetricMonthActiveDayCount: 'Active days this month',
      archivesMetricTodayEntryCount: 'Entries today',
      archivesWarningsTitle: 'Source warnings',
      retry: 'Retry',
      archivesHeatmapTitle: 'Monthly activity',
      archivesFacetsTitle: 'Top facets',
      archivesTopicsTitle: 'Top topics',
      archivesTagsTitle: 'Top tags',
      archivesPeopleTitle: 'Top people',
      archivesFacetEmpty: 'No canonical values were returned.',
      archivesMetricMonthEntryCountOf: `Entries in ${vars?.month}`,
      loading: 'Loading...',
      archivesHeatmapKicker: 'Calendar',
      archivesHeatmapEmpty: 'No active days',
      archivesHeatmapHint: 'Select a day',
      previousMonth: 'Previous month',
      nextMonth: 'Next month',
      panelBandBriefKicker: 'LIVING BRIEF',
      panelBandBriefTitle: 'Living Brief',
      panelOnThisDayKicker: 'ON THIS DAY',
      panelOnThisDayTitle: 'On This Day',
      panelOnThisDayLiveBadge: 'LIVE',
      panelOnThisDaySampleTitle: 'A quiet day',
      panelOnThisDayNone: 'Nothing from this day yet.',
      panelOnThisDayEmpty: 'Waiting for data.',
      panelOnThisDaySlotKind: 'Kind',
      panelOnThisDaySlotPlace: 'Place',
      panelDigestPulseKicker: 'PULSE',
      panelDigestPulseTitle: '7-day pulse',
      panelDigestPulse7Day: `${vars?.count} of 7 days active`,
      panelDigestPulseEmpty: 'No recent activity.',
      panelDigestStatusPending: 'pending',
      panelDigestTodayCount: `${vars?.count} ingested today`,
      panelDigestTodayRecorded: `${vars?.count} recorded today`,
      panelDigestTodayWithFragments: `${vars?.total} today (${vars?.count} ${vars?.count === 1 ? 'fragment' : 'fragments'})`,
      panelDigestTodayNone: 'None yet today',
      panelDigestTouchedCount: `${vars?.count} days pending digest`,
      archivesDigestPendingAction: 'View Digests',
      archivesFacetMonthBadge: `${vars?.month}`,
      operationsPortal: 'Operations',
      operationsPortalEn: 'Operations',
      portalImportTitle: 'Import Data',
      portalImportEn: 'Import',
      portalImportDesc: 'Import external data.',
      portalMaintenanceTitle: 'Health Center',
      portalMaintenanceEn: 'Health Center',
      portalMaintenanceDesc: 'CLI health.',
      diagnosticCenter: 'Diagnostic Center',
      panelDiagnosticHubKicker: 'DIAGNOSTIC CENTER',
      panelDiagnosticHubDesc: 'Health, indexes, entities.',
      portalHostAgentTitle: 'Host Agent & Remote Pair',
      portalHostAgentEn: 'ORBIT AI+ & REMOTE',
      panelRemoteHubDesc: 'External host agent and remote link.',
      portalEntitiesTitle: 'Entity Graph',
      portalEntitiesEn: 'Entity Graph',
      portalEntitiesDesc: 'Browse entities.',
      portalIndexDiagTitle: 'Index Diagnostics',
      portalIndexDiagEn: 'Index Diagnostics',
      portalIndexDiagDesc: 'Inspect indexes.',
      monthName_7: 'July',
      monthName_6: 'June',
    }[key] ?? key),
  }),
}));

vi.mock('@/components/archives/MonthlyHeatmap', () => ({
  MonthlyHeatmap: ({
    month,
    days,
    status = 'ready',
    nextDisabled,
    onPreviousMonth,
    onNextMonth,
    onDaySelect,
    onSelectMonth,
  }: {
    month: string;
    days?: Array<{ date: string }>;
    status?: 'loading' | 'unavailable' | 'ready';
    nextDisabled?: boolean;
    onPreviousMonth: () => void;
    onNextMonth: () => void;
    onDaySelect?: (date: string) => void;
    onSelectMonth?: (month: string) => void;
  }) => (
    <div data-testid="archives-heatmap-mock" data-month={month} data-status={status}>
      <button type="button" aria-label="Previous month" onClick={onPreviousMonth}>Previous</button>
      <button type="button" aria-label="Next month" disabled={nextDisabled} onClick={onNextMonth}>Next</button>
      {onSelectMonth && (
        <>
          <button type="button" aria-label="Jump month" onClick={() => onSelectMonth('2026-05')}>Jump</button>
          <button type="button" aria-label="Jump future month" onClick={() => onSelectMonth('2026-08')}>Jump future</button>
        </>
      )}
      {status === 'loading' && <p>Loading canonical data...</p>}
      {status === 'unavailable' && <p>Panel data unavailable</p>}
      {status === 'ready' && (
        <>
          <div role="grid">
            {days?.map(({ date }) => (
              <button key={date} type="button" data-testid={`archives-heatmap-day-${date}`} onClick={() => onDaySelect?.(date)}>
                {date}
              </button>
            ))}
          </div>
          {days?.length === 0 && <p>No active days</p>}
        </>
      )}
    </div>
  ),
}));

const dashboard = {
  period: { selected_month: '2026-07', today: '2026-07-15', current_month: '2026-07' },
  totals: { journal_count: 501, month_entry_count: 3, month_active_day_count: 2, today_entry_count: 1 },
  daily_activity: [{ date: '2026-07-02', count: 2 }],
  facets: {
    topics: [{ value: 'work', count: 3 }],
    tags: [{ value: 'urgent', count: 2 }],
    people: [{ value: 'Ada', count: 1 }],
  },
  warnings: [],
};

function renderArchives() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Archives />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function briefData(view: Record<string, unknown>) {
  return { data: { view }, isLoading: false, isError: false };
}

function briefViewFixture(overrides: Record<string, unknown> = {}) {
  return {
    onThisDay: [],
    recent7DayDates: new Set<string>(),
    recent7DayCounts: new Map<string, number>(),
    recentlyTouchedDigests: [] as string[],
    incompleteSections: [] as string[],
    unreadableCount: 0,
    ingestedTodayCount: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  mockUseArchivesDashboard.mockReturnValue({ data: dashboard, isLoading: false, isError: false });
  mockUseArchivesBrief.mockReturnValue({ data: undefined, isLoading: false, isError: false });
});

describe('Archives deterministic Panel', () => {
  it('renders exactly four metrics from gui.dashboard.v1 without fake or legacy cards', () => {
    renderArchives();

    expect(screen.getAllByTestId(/^archives-metric-card-/)).toHaveLength(4);
    expect(screen.getByTestId('archives-metric-journal-count')).toHaveTextContent('501');
    expect(screen.getByTestId('archives-metric-month-entry-count')).toHaveTextContent('3');
    expect(screen.getByTestId('archives-metric-month-active-day-count')).toHaveTextContent('2');
    expect(screen.getByTestId('archives-metric-today-entry-count')).toHaveTextContent('1');
    expect(screen.queryByText(/Coming Soon|Memory Gallery|Soul Slice|Mood Frequency/)).not.toBeInTheDocument();
  });

  it('keeps null source totals unknown and surfaces partial warnings', () => {
    const refetch = vi.fn();
    mockUseArchivesDashboard.mockReturnValue({
      data: {
        ...dashboard,
        totals: { ...dashboard.totals, journal_count: null, today_entry_count: null },
        warnings: [{ source: 'health', code: 'HEALTH_UNAVAILABLE', message: 'offline' }],
      },
      isLoading: false,
      isError: false,
      refetch,
    });

    renderArchives();

    expect(screen.getByTestId('archives-metric-journal-count')).toHaveTextContent('—');
    expect(screen.getByTestId('archives-metric-today-entry-count')).toHaveTextContent('—');
    // Named as the page names it, with a way out; never the internal source or its message.
    const notice = screen.getByTestId('archives-dashboard-warnings');
    expect(notice).toHaveTextContent('Missing: All journal entries');
    expect(notice).not.toHaveTextContent(/offline|health/);
    fireEvent.click(within(notice).getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/^0$/)).not.toBeInTheDocument();
  });

  it('disables future navigation and keeps selected month owned by Archives', () => {
    // Pin the local calendar day (only Date is faked) so the initial selected
    // month matches the fixture's period.current_month regardless of the real
    // wall clock. Assertions below are unchanged and remain deterministic.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));

    renderArchives();

    expect(mockUseArchivesDashboard).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}$/), 5);
    expect(screen.getByLabelText('Next month')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Previous month'));
    expect(mockUseArchivesDashboard).toHaveBeenLastCalledWith('2026-06', 5);
  });

  it('keeps operations portals and endgame studio bands reachable on their canonical routes', () => {
    renderArchives();

    expect(screen.getByTestId('panel-band-brief')).toBeInTheDocument();
    expect(screen.getByTestId('panel-brief-on-this-day')).toBeInTheDocument();
    expect(screen.getByTestId('panel-brief-digest-pulse')).toBeInTheDocument();
    expect(screen.getByTestId('panel-7day-cadence-strip')).toBeInTheDocument();
    expect(screen.getByTestId('panel-band-atlas')).toBeInTheDocument();
    expect(screen.getByTestId('panel-band-studio')).toBeInTheDocument();
    expect(screen.getByTestId('panel-band-system')).toBeInTheDocument();
    expect(screen.getByTestId('enter-orbit-studio-link')).toHaveAttribute('href', '/studio');

    expect(screen.getAllByText('Diagnostic Center')[0].closest('a')).toHaveAttribute('href', '/maintenance/health');
    expect(screen.getAllByText('Entity Graph')[0].closest('a')).toHaveAttribute('href', '/maintenance/entities');
    expect(screen.queryByTestId('orbit-module-card-index-tree')).not.toBeInTheDocument();
    expect(screen.getByTestId('orbit-module-card-biography')).toHaveAttribute('href', '/studio/biography');
  });

  it('navigates a selected day to the canonical Recall date range', () => {
    renderArchives();

    fireEvent.click(screen.getByTestId('archives-heatmap-day-2026-07-02'));

    expect(mockNavigate).toHaveBeenCalledWith('/recall?start=2026-07-02&end=2026-07-02');
  });

  it('restores the browsed month from the ?month= URL param after Back', () => {
    // Regression: picking a day in October navigated to /recall?start=...&end=...;
    // pressing Back reset the calendar to the current month.
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/archives?month=2026-10']}>
          <Archives />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-month', '2026-10');
    expect(mockUseArchivesDashboard).toHaveBeenCalledWith('2026-10', 5);

    fireEvent.click(screen.getByLabelText('Previous month'));

    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-month', '2026-09');
    expect(mockUseArchivesDashboard).toHaveBeenLastCalledWith('2026-09', 5);
    expect(screen.getByTestId('location-search').textContent).toContain('month=2026-09');
  });

  it('names the month its numbers belong to when it is not this month', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    renderArchives();
    expect(screen.getByText('Entries this month')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Previous month'));
    expect(screen.getByText('Entries in June')).toBeInTheDocument();
  });

  it.each([
    [{ data: undefined, isLoading: true, isError: false }, 'Loading...'],
    [{ data: undefined, isLoading: false, isError: true }, '—'],
    [{
      data: { ...dashboard, facets: { topics: [], tags: [], people: [] }, warnings: [{ source: 'facets', code: 'X', message: '' }] },
      isLoading: false,
      isError: false,
    }, '—'],
    [{
      data: { ...dashboard, facets: { topics: [], tags: [], people: [] } },
      isLoading: false,
      isError: false,
    }, 'No canonical values were returned.'],
  ])('says there is nothing only when that is known (%#)', (query, text) => {
    mockUseArchivesDashboard.mockReturnValue(query);
    renderArchives();
    expect(screen.getByTestId('archives-facet-topics-empty')).toHaveTextContent(text);
  });

  it('keeps the heatmap honest while dashboard data is loading', () => {
    mockUseArchivesDashboard.mockReturnValue({ data: undefined, isLoading: true, isError: false });

    renderArchives();

    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-status', 'loading');
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(screen.queryByText('No active days')).not.toBeInTheDocument();
  });

  it('keeps the heatmap unavailable when its source warns', () => {
    mockUseArchivesDashboard.mockReturnValue({
      data: {
        ...dashboard,
        warnings: [{ source: 'month_active_day_count', code: 'DASHBOARD_UNAVAILABLE', message: 'offline' }],
      },
      isLoading: false,
      isError: false,
    });

    renderArchives();

    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-status', 'unavailable');
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(screen.queryByText('No active days')).not.toBeInTheDocument();
  });

  it('labels a successful empty daily activity response as empty', () => {
    mockUseArchivesDashboard.mockReturnValue({
      data: { ...dashboard, daily_activity: [] },
      isLoading: false,
      isError: false,
    });

    renderArchives();

    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-status', 'ready');
    expect(screen.getByRole('grid')).toBeInTheDocument();
    expect(screen.getByText('No active days')).toBeInTheDocument();
  });

  it('renders an honest error state with four unknown metric cards', () => {
    mockUseArchivesDashboard.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    renderArchives();
    expect(screen.getByTestId('archives-dashboard-error')).toBeInTheDocument();
    expect(screen.getAllByTestId(/^archives-metric-card-/)).toHaveLength(4);
    expect(screen.getAllByTestId(/^archives-metric-(?!card)/).map((el) => el.textContent)).toEqual(['—', '—', '—', '—']);
  });

  it('keeps the localized On This Day title visible beside a live excerpt (F15)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({
      onThisDay: [{
        href: '/recall/otd-1',
        monthAbbr: 'JUL',
        day: '15',
        year: '2025',
        title: 'A past entry',
        excerpt: 'An excerpt from that day.',
        entryKind: 'journal',
        location: '',
        moods: [] as string[],
      }],
    })));

    renderArchives();

    // The localized section title must survive the switch to live content.
    expect(screen.getByText('On This Day')).toBeInTheDocument();
    expect(screen.getByText('A past entry')).toBeInTheDocument();
    expect(screen.getByText('An excerpt from that day.')).toBeInTheDocument();
    expect(screen.getByTestId('panel-on-this-day-link')).toHaveAttribute('href', '/recall/otd-1');
    // No pending digests in this fixture — no action link, honest empty copy instead.
    expect(screen.queryByTestId('panel-digest-pending-link')).not.toBeInTheDocument();
  });

  it('renders proportional 7-day rhythm bars with distinct low-count heights and tooltips (F16)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({
      recent7DayDates: new Set(['2026-07-10', '2026-07-12', '2026-07-13']),
      recent7DayCounts: new Map([['2026-07-10', 10], ['2026-07-12', 2], ['2026-07-13', 1]]),
    })));

    renderArchives();

    const strip = screen.getByTestId('panel-7day-cadence-strip');
    expect(within(strip).getAllByRole('listitem')).toHaveLength(7);

    const busiest = strip.querySelector('li[data-count="10"]');
    expect(busiest).not.toBeNull();
    expect(busiest).toHaveAttribute('data-active', 'true');
    expect(busiest).toHaveAttribute('title', '2026-07-10 · 10');
    expect(busiest?.querySelector('.li-rhythm-bar')).toHaveStyle({ height: '100%' });

    const twoEntries = strip.querySelector('li[data-count="2"]');
    expect(twoEntries).toHaveAttribute('data-active', 'true');
    expect(twoEntries).toHaveAttribute('title', '2026-07-12 · 2');
    expect(twoEntries?.querySelector('.li-rhythm-bar')).toHaveStyle({ height: '20%' });

    const oneEntry = strip.querySelector('li[data-count="1"]');
    expect(oneEntry).toHaveAttribute('data-active', 'true');
    expect(oneEntry).toHaveAttribute('title', '2026-07-13 · 1');
    expect(oneEntry?.querySelector('.li-rhythm-bar')).toHaveStyle({ height: '18%' });

    const inactive = strip.querySelector('li[data-count="0"]');
    expect(inactive).toHaveAttribute('data-active', 'false');
    expect(inactive?.querySelector('.li-rhythm-bar')).not.toHaveAttribute('style');
  });

  it('still draws today as a full vertical pillar from dashboard daily_activity when brief fails (SSOT)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    mockUseArchivesBrief.mockReturnValue({ data: undefined, isLoading: false, isError: true, errorUpdateCount: 1 });
    mockUseArchivesDashboard.mockReturnValue({
      data: {
        ...dashboard,
        daily_activity: [{ date: '2026-07-15', count: 2 }],
      },
      isLoading: false,
      isError: false,
    });

    renderArchives();

    const strip = screen.getByTestId('panel-7day-cadence-strip');
    const todayBar = strip.querySelector('li[data-count="2"]');
    expect(todayBar).not.toBeNull();
    expect(todayBar).toHaveAttribute('data-active', 'true');
    const barEl = todayBar?.querySelector('.li-rhythm-bar');
    expect(barEl).toHaveClass('li-rhythm-bar--today');
    expect(barEl).toHaveStyle({ height: '100%' });
  });

  it('aligns the digest status readout with today recorded entries and falls back honestly', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    mockUseArchivesDashboard.mockReturnValue({
      data: { ...dashboard, totals: { ...dashboard.totals, today_entry_count: 5 } },
      isLoading: false,
      isError: false,
    });
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({ ingestedTodayCount: 1 })));

    const first = renderArchives();
    const readout = () => screen.getByTestId('panel-digest-status-readout');
    expect(readout()).toHaveTextContent('5 today (1 fragment)');
    expect(readout()).not.toHaveTextContent('1 ingested today');
    first.unmount();

    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({ ingestedTodayCount: 5 })));
    const second = renderArchives();
    expect(readout()).toHaveTextContent('5 recorded today');
    second.unmount();

    mockUseArchivesDashboard.mockReturnValue({
      data: { ...dashboard, totals: { ...dashboard.totals, today_entry_count: 0 } },
      isLoading: false,
      isError: false,
    });
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({ ingestedTodayCount: 0 })));
    const third = renderArchives();
    expect(readout()).toHaveTextContent('None yet today');
    third.unmount();

    mockUseArchivesDashboard.mockReturnValue({ data: undefined, isLoading: false, isError: true });
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({ ingestedTodayCount: 3 })));
    const fourth = renderArchives();
    expect(readout()).toHaveTextContent('3 ingested today');
    fourth.unmount();

    mockUseArchivesBrief.mockReturnValue({ data: undefined, isLoading: false, isError: false });
    renderArchives();
    expect(readout()).toHaveTextContent('pending');
  });

  it('falls back to honest active markers without fabricating a count of 1 when recent7DayCounts is omitted (F16)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    mockUseArchivesDashboard.mockReturnValue({
      data: { ...dashboard, totals: { ...dashboard.totals, today_entry_count: null }, daily_activity: [] },
      isLoading: false,
      isError: false,
    });
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({
      recent7DayDates: new Set(['2026-07-10']),
    })));

    renderArchives();

    const strip = screen.getByTestId('panel-7day-cadence-strip');
    const fallbackActive = strip.querySelector('li[data-active="true"]');
    expect(fallbackActive).not.toBeNull();
    expect(fallbackActive).not.toHaveAttribute('data-count');
    expect(fallbackActive).toHaveAttribute('title', '2026-07-10');
    expect(fallbackActive?.querySelector('.li-rhythm-bar')).toHaveStyle({ height: '56%' });
  });

  it('never drops today pulse bars or readout to zero when browsing another month (P1-3)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    mockUseArchivesDashboard.mockReturnValue({
      data: {
        ...dashboard,
        period: { ...dashboard.period, selected_month: '2026-06' },
        totals: { ...dashboard.totals, today_entry_count: 5 },
        daily_activity: [{ date: '2026-06-10', count: 3 }],
      },
      isLoading: false,
      isError: false,
    });
    // Real normalizeBriefView returns an empty Map, never undefined.
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({ recent7DayCounts: new Map() })));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/archives?month=2026-06']}>
          <Archives />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-month', '2026-06');
    expect(screen.getByTestId('archives-metric-today-entry-count')).toHaveTextContent('5');
    const strip = screen.getByTestId('panel-7day-cadence-strip');
    const todayBar = strip.querySelector('li[data-active="true"]');
    expect(todayBar).not.toBeNull();
    expect(todayBar).toHaveAttribute('data-count', '5');
    expect(todayBar).toHaveAttribute('title', '2026-07-15 · 5');
    expect(screen.getByText('1 of 7 days active')).toBeInTheDocument();
    expect(screen.getByTestId('panel-digest-status-readout')).toHaveTextContent('5 recorded today');
    expect(screen.getByTestId('panel-digest-status-readout')).not.toHaveTextContent('None yet today');
  });

  it('uses dashboard today_entry_count over empty brief recent7DayCounts for today bar and readout', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    mockUseArchivesDashboard.mockReturnValue({
      data: { ...dashboard, totals: { ...dashboard.totals, today_entry_count: 2 }, daily_activity: [] },
      isLoading: false,
      isError: false,
    });
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({ recent7DayCounts: new Map() })));

    renderArchives();

    const todayBar = screen.getByTestId('panel-7day-cadence-strip').querySelector('li[title$="· 2"]');
    expect(todayBar).not.toBeNull();
    expect(todayBar).toHaveAttribute('data-count', '2');
    expect(screen.getByTestId('panel-digest-status-readout')).toHaveTextContent('2 recorded today');
  });

  it('reports ingested fragments honestly when zero journal entries were recorded today', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    mockUseArchivesDashboard.mockReturnValue({
      data: { ...dashboard, totals: { ...dashboard.totals, today_entry_count: 0 } },
      isLoading: false,
      isError: false,
    });
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({ ingestedTodayCount: 1 })));

    renderArchives();

    const readout = screen.getByTestId('panel-digest-status-readout');
    expect(readout).toHaveTextContent('1 ingested today');
    expect(readout).not.toHaveTextContent('None yet today');
  });

  it('never renders fragments-total copy when ingested fragments exceed recorded today total', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));
    mockUseArchivesDashboard.mockReturnValue({
      data: { ...dashboard, totals: { ...dashboard.totals, today_entry_count: 1 } },
      isLoading: false,
      isError: false,
    });
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({ ingestedTodayCount: 3 })));

    renderArchives();

    const readout = screen.getByTestId('panel-digest-status-readout');
    expect(readout).toHaveTextContent('1 recorded today');
    expect(readout).not.toHaveTextContent('today (');
    expect(readout).not.toHaveTextContent('3');
  });

  it('links pending digests straight to the Recall digest tab (F16)', () => {
    mockUseArchivesBrief.mockReturnValue(briefData(briefViewFixture({
      recentlyTouchedDigests: ['digest-a', 'digest-b'],
    })));

    renderArchives();

    const link = screen.getByTestId('panel-digest-pending-link');
    expect(link).toHaveAttribute('href', '/recall?tab=digest');
    expect(link).toHaveTextContent('2 days pending digest');
    expect(link).toHaveTextContent('View Digests');

    fireEvent.click(link);
    expect(screen.getByTestId('location-search').textContent).toContain('tab=digest');
  });

  it('jumps straight to a chosen month and refuses future months (F16)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));

    renderArchives();

    fireEvent.click(screen.getByLabelText('Jump month'));
    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-month', '2026-05');
    expect(mockUseArchivesDashboard).toHaveBeenLastCalledWith('2026-05', 5);
    expect(screen.getByTestId('location-search').textContent).toContain('month=2026-05');

    fireEvent.click(screen.getByLabelText('Jump future month'));
    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-month', '2026-05');
    expect(screen.getByTestId('location-search').textContent).not.toContain('month=2026-08');
  });

  it('clamps future ?month= URLs to the current month so Previous month never writes a future month (F16)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/archives?month=2099-05']}>
          <Archives />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-month', '2026-07');
    fireEvent.click(screen.getByLabelText('Previous month'));
    expect(screen.getByTestId('archives-heatmap-mock')).toHaveAttribute('data-month', '2026-06');
    expect(screen.getByTestId('location-search').textContent).toContain('month=2026-06');
  });

  it('shows which month each facet list belongs to (F16)', () => {
    // Pin the local calendar day so the fallback month matches the fixture's period.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 6, 15, 12));

    renderArchives();

    const badges = screen.getAllByTestId('facet-month-badge');
    expect(badges).toHaveLength(3);
    for (const badge of badges) {
      expect(badge).toHaveTextContent('July');
    }
  });
});
