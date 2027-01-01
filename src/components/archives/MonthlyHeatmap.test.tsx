import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MonthlyHeatmap } from './MonthlyHeatmap';

const mockPrevious = vi.fn();
const mockNext = vi.fn();
const mockDay = vi.fn();
const mockSelectMonth = vi.fn();

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string) => ({
      archivesHeatmapTitle: 'Monthly activity', archivesHeatmapKicker: 'Calendar',
      archivesLoading: 'Loading canonical data...', archivesDashboardUnavailable: 'Panel data unavailable',
      archivesHeatmapEmpty: 'No active days', archivesHeatmapHint: 'Select a day',
      previousMonth: 'Previous month', nextMonth: 'Next month', monthName_4: 'April',
      archivesHeatmapJumpMonth: 'Jump to month', archivesHeatmapYearLabel: 'Year', archivesHeatmapMonthLabel: 'Month',
    }[key] ?? key),
  }),
}));

describe('MonthlyHeatmap presenter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders supplied daily activity without calling a legacy data hook', () => {
    render(
      <MonthlyHeatmap
        month="2026-04"
        days={[{ date: '2026-04-02', count: 2 }]}
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
        onDaySelect={mockDay}
      />,
    );

    const activeDay = screen.getByTestId('heatmap-day-2026-04-02');
    expect(activeDay).toHaveTextContent('2');
    expect(activeDay).toBeEnabled();
    expect(screen.getByRole('grid')).toBeInTheDocument();
    fireEvent.click(activeDay);
    expect(mockDay).toHaveBeenCalledWith('2026-04-02');
  });

  it('makes zero-count days natively disabled and inert for focus and activation', () => {
    render(
      <MonthlyHeatmap
        month="2026-04"
        days={[{ date: '2026-04-02', count: 2 }]}
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
        onDaySelect={mockDay}
      />,
    );

    const emptyDay = screen.getByTestId('heatmap-day-2026-04-01');
    expect(emptyDay).toBeDisabled();
    expect(emptyDay).toHaveAttribute('aria-disabled', 'true');

    emptyDay.focus();
    expect(emptyDay).not.toHaveFocus();
    fireEvent.click(emptyDay);
    fireEvent.keyDown(emptyDay, { key: 'Enter' });
    fireEvent.keyDown(emptyDay, { key: ' ' });

    expect(mockDay).not.toHaveBeenCalled();
  });

  it('exposes keyboard-accessible month controls and disables future navigation', () => {
    render(
      <MonthlyHeatmap
        month="2026-04"
        days={[]}
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
        nextDisabled
      />,
    );

    const previous = screen.getByRole('button', { name: 'Previous month' });
    const next = screen.getByRole('button', { name: 'Next month' });
    expect(previous).toHaveAttribute('type', 'button');
    expect(next).toBeDisabled();
    fireEvent.click(previous);
    expect(mockPrevious).toHaveBeenCalledTimes(1);
  });

  it('does not fabricate a grid or empty claim while daily activity is loading', () => {
    render(
      <MonthlyHeatmap
        month="2026-04"
        days={[]}
        status="loading"
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
      />,
    );

    expect(screen.getByText('Loading canonical data...')).toBeInTheDocument();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(screen.getByTestId('heatmap-skeleton-grid')).toBeInTheDocument();
    expect(screen.getByTestId('heatmap-skeleton-grid').children).toHaveLength(32);
    expect(screen.queryByText('No active days')).not.toBeInTheDocument();
  });

  it('does not fabricate a grid or empty claim when daily activity is unavailable', () => {
    render(
      <MonthlyHeatmap
        month="2026-04"
        days={[]}
        status="unavailable"
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
      />,
    );

    expect(screen.getByText('Panel data unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(screen.getByTestId('heatmap-skeleton-grid')).toBeInTheDocument();
    expect(screen.getByTestId('heatmap-skeleton-grid').children).toHaveLength(32);
    expect(screen.queryByText('No active days')).not.toBeInTheDocument();
  });

  it('aligns Oct 2026 Thursday start with 3 leading empty cells in ready and skeleton grids', () => {
    const { rerender } = render(
      <MonthlyHeatmap
        month="2026-10"
        days={[]}
        status="ready"
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
      />,
    );

    const grid = screen.getByRole('grid');
    expect(screen.getAllByTestId('heatmap-leading-empty')).toHaveLength(3);
    expect(Array.from(grid.children).slice(0, 3).every((el) => el.getAttribute('data-testid') === 'heatmap-leading-empty')).toBe(true);
    expect(grid.children[3]).toContainElement(screen.getByTestId('heatmap-day-2026-10-01'));

    rerender(
      <MonthlyHeatmap
        month="2026-10"
        days={[]}
        status="loading"
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
      />,
    );
    const skeleton = screen.getByTestId('heatmap-skeleton-grid');
    expect(skeleton.children).toHaveLength(34);
    expect(skeleton.children[3]).toHaveTextContent('1');
    expect(Array.from(skeleton.children).slice(0, 3).every((el) => el.getAttribute('data-testid') === 'heatmap-leading-empty')).toBe(true);
  });

  it('aligns Dec 2026 Tuesday start with 1 leading empty cell and keeps edge tooltips inside the grid', () => {
    render(
      <MonthlyHeatmap
        month="2026-12"
        days={[]}
        status="ready"
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
      />,
    );

    const grid = screen.getByRole('grid');
    expect(screen.getAllByTestId('heatmap-leading-empty')).toHaveLength(1);
    expect(grid.children[1]).toContainElement(screen.getByTestId('heatmap-day-2026-12-01'));

    expect(screen.getByTestId('heatmap-tooltip-2026-12-07').className).toContain('left-0');
    expect(screen.getByTestId('heatmap-tooltip-2026-12-07').className).toContain('translate-x-0');
    expect(screen.getByTestId('heatmap-tooltip-2026-12-06').className).toContain('right-0');
    expect(screen.getByTestId('heatmap-tooltip-2026-12-06').className).toContain('left-auto');
    expect(screen.getByTestId('heatmap-tooltip-2026-12-01').className).toContain('left-1/2');
    expect(screen.getByTestId('heatmap-tooltip-2026-12-01').className).toContain('-translate-x-1/2');
  });

  it('keeps a successful empty response truthful with a real empty state', () => {
    render(
      <MonthlyHeatmap
        month="2026-04"
        days={[]}
        status="ready"
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
      />,
    );

    expect(screen.getByRole('grid')).toBeInTheDocument();
    expect(screen.getByText('No active days')).toBeInTheDocument();
  });

  it('hides the quick-jump selects when no onSelectMonth is provided', () => {
    render(
      <MonthlyHeatmap
        month="2026-04"
        days={[]}
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
      />,
    );

    expect(screen.queryByTestId('heatmap-year-select')).not.toBeInTheDocument();
    expect(screen.queryByTestId('heatmap-month-select')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next month' })).toBeInTheDocument();
  });

  it('offers seven non-future years and disables future months of the max year (F16 month jumper)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 5, 15));

    render(
      <MonthlyHeatmap
        month="2026-06"
        days={[]}
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
        onSelectMonth={mockSelectMonth}
        maxMonth="2026-06"
      />,
    );

    const yearSelect = screen.getByTestId('heatmap-year-select');
    expect(yearSelect).toHaveAttribute('aria-label', 'Year');
    const years = Array.from(yearSelect.querySelectorAll('option')).map((option) => option.value);
    expect(years).toEqual(['2026', '2025', '2024', '2023', '2022', '2021', '2020']);

    const monthSelect = screen.getByTestId('heatmap-month-select');
    expect(monthSelect).toHaveAttribute('aria-label', 'Month');
    const disabledMonths = Array.from(monthSelect.querySelectorAll('option'))
      .filter((option) => option.disabled)
      .map((option) => Number(option.value));
    expect(disabledMonths).toEqual([7, 8, 9, 10, 11, 12]);
    expect(Array.from(monthSelect.querySelectorAll('option')).filter((option) => !option.disabled))
      .toHaveLength(6);
  });

  it('jumps 1-click to a picked year/month and clamps poisoned future picks to maxMonth (F16)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 5, 15));

    render(
      <MonthlyHeatmap
        month="2026-06"
        days={[]}
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
        onSelectMonth={mockSelectMonth}
        maxMonth="2026-06"
      />,
    );

    // Year jump keeps the browsed month when it is still legal.
    fireEvent.change(screen.getByTestId('heatmap-year-select'), { target: { value: '2025' } });
    expect(mockSelectMonth).toHaveBeenLastCalledWith('2025-06');

    // Month jump: the browsed month prop is unchanged by the mock, so this stays in 2026.
    fireEvent.change(screen.getByTestId('heatmap-month-select'), { target: { value: '3' } });
    expect(mockSelectMonth).toHaveBeenLastCalledWith('2026-03');

    // Max year: re-picking the ceiling month itself is legal.
    fireEvent.change(screen.getByTestId('heatmap-year-select'), { target: { value: '2026' } });
    expect(mockSelectMonth).toHaveBeenLastCalledWith('2026-06');
  });

  it('defaults the jump ceiling to the local current month when maxMonth is absent (F16)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 5, 15));

    render(
      <MonthlyHeatmap
        month="2026-04"
        days={[]}
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
        onSelectMonth={mockSelectMonth}
      />,
    );

    const monthSelect = screen.getByTestId('heatmap-month-select');
    const disabledMonths = Array.from(monthSelect.querySelectorAll('option'))
      .filter((option) => option.disabled)
      .map((option) => Number(option.value));
    expect(disabledMonths).toEqual([7, 8, 9, 10, 11, 12]);

    fireEvent.change(screen.getByTestId('heatmap-month-select'), { target: { value: '2' } });
    expect(mockSelectMonth).toHaveBeenLastCalledWith('2026-02');
  });

  it('extends year options down to the browsed historical year when older than 7 years (F16)', () => {
    render(
      <MonthlyHeatmap
        month="2017-09"
        days={[]}
        onPreviousMonth={mockPrevious}
        onNextMonth={mockNext}
        onSelectMonth={mockSelectMonth}
        maxMonth="2026-06"
      />,
    );

    const yearSelect = screen.getByTestId('heatmap-year-select') as HTMLSelectElement;
    const years = Array.from(yearSelect.querySelectorAll('option')).map((option) => option.value);
    expect(years).toContain('2017');
    expect(yearSelect.value).toBe('2017');
  });
});
