import { useMemo } from 'react';
import type { DashboardDailyActivity } from '@/lib/api-client';
import { Slab } from '@/components/surface';
import { useTranslation } from '@/hooks/useTranslation';

export interface MonthlyHeatmapProps {
  month: string;
  days: DashboardDailyActivity[];
  status?: MonthlyHeatmapStatus;
  onPreviousMonth: () => void;
  onNextMonth: () => void;
  nextDisabled?: boolean;
  onDaySelect?: (date: string) => void;
  /** 1-click jump callback; when provided, compact year/month selects render beside the arrows. */
  onSelectMonth?: (month: string) => void;
  /** Latest selectable month (YYYY-MM); defaults to the local current month. */
  maxMonth?: string;
}

export type MonthlyHeatmapStatus = 'loading' | 'unavailable' | 'ready';

const WEEKDAYS_ZH = ['一', '二', '三', '四', '五', '六', '日'] as const;
const WEEKDAYS_EN = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;

/**
 * Scheme C · Slab #2 (Monthly Weave 2-column stage).
 * Static translucent luminous slab — outer surface never glows; date cells and month controls respond locally.
 */
export function MonthlyHeatmap({
  month,
  days,
  status = 'ready',
  onPreviousMonth,
  onNextMonth,
  nextDisabled = false,
  onDaySelect,
  onSelectMonth,
  maxMonth,
}: MonthlyHeatmapProps) {
  const { t, lang } = useTranslation();
  const [year, monthNumber] = month.split('-').map(Number);
  const monthName = t(`monthName_${monthNumber}`);
  const dayCount = new Date(year, monthNumber, 0).getDate();
  const leadingEmptyCount = (new Date(year, monthNumber - 1, 1).getDay() + 6) % 7;
  const weekdays = lang === 'en' ? WEEKDAYS_EN : WEEKDAYS_ZH;

  // Quick-jump upper bound (never a future month): maxMonth when given, else the local current month.
  const [maxYear, maxMonthNumber] = useMemo(() => {
    const now = new Date();
    const bound = maxMonth ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    return [Number(bound.slice(0, 4)), Number(bound.slice(5))];
  }, [maxMonth]);
  // Cover at least 7 recent years AND extend down to the currently browsed year so
  // deep historical URLs (e.g. ?month=2017-09) never mismatch the dropdown value.
  const yearOptions = useMemo(() => {
    const floorYear = Math.min(maxYear - 6, year);
    const span = Math.max(7, maxYear - floorYear + 1);
    return Array.from({ length: span }, (_, index) => maxYear - index);
  }, [maxYear, year]);
  const jumpTo = (nextYear: number, nextMonthNumber: number) => {
    const clampedMonth =
      nextYear > maxYear || (nextYear === maxYear && nextMonthNumber > maxMonthNumber)
        ? maxMonthNumber
        : nextMonthNumber;
    onSelectMonth?.(`${Math.min(nextYear, maxYear)}-${String(clampedMonth).padStart(2, '0')}`);
  };

  const activityByDate = useMemo(
    () => new Map(days.map((day) => [day.date, day.count])),
    [days],
  );
  const cells = useMemo(
    () =>
      Array.from({ length: dayCount }, (_, index) => {
        const day = String(index + 1).padStart(2, '0');
        const date = `${month}-${day}`;
        return { date, count: activityByDate.get(date) ?? 0 };
      }),
    [activityByDate, dayCount, month],
  );
  const activeDayCount = useMemo(
    () => cells.filter((cell) => cell.count > 0).length,
    [cells],
  );

  return (
    <Slab intent="stage" className="li-atlas" testId="archives-heatmap-slab">
      <header className="li-atlas-meta" data-testid="archives-heatmap" aria-label={t('archivesHeatmapTitle')}>
        <div>
          <p className="li-panel-kicker">{t('archivesHeatmapKicker')}</p>
          <h3 className="li-atlas-month">
            {monthName}
            <span className="li-atlas-year">{year}</span>
          </h3>
          <p className="li-atlas-stat">
            <b>{status === 'ready' ? activeDayCount : '—'}</b> / {dayCount}{' '}
            {t('archivesHeatmapActiveDaysUnit')}
          </p>
          <div className="li-atlas-nav">
            <button
              type="button"
              aria-label={t('previousMonth')}
              onClick={onPreviousMonth}
              className="li-atlas-nav-btn"
            >
              <span className="material-symbols-outlined text-lg" aria-hidden="true">
                chevron_left
              </span>
            </button>
            <button
              type="button"
              aria-label={t('nextMonth')}
              onClick={onNextMonth}
              disabled={nextDisabled}
              className="li-atlas-nav-btn"
            >
              <span className="material-symbols-outlined text-lg" aria-hidden="true">
                chevron_right
              </span>
            </button>
            {onSelectMonth && (
              <div className="flex items-center gap-1.5" title={t('archivesHeatmapJumpMonth')}>
                <select
                  data-testid="heatmap-year-select"
                  aria-label={t('archivesHeatmapYearLabel')}
                  value={year}
                  onChange={(event) => jumpTo(Number(event.target.value), monthNumber)}
                  className="min-h-9 cursor-pointer rounded-full border border-[var(--color-hairline)] bg-[var(--color-void)] px-2.5 py-1.5 text-xs text-[var(--color-primary)] transition-colors duration-300 max-sm:min-h-10"
                >
                  {yearOptions.map((optionYear) => (
                    <option key={optionYear} value={optionYear}>
                      {optionYear}
                    </option>
                  ))}
                </select>
                <select
                  data-testid="heatmap-month-select"
                  aria-label={t('archivesHeatmapMonthLabel')}
                  value={monthNumber}
                  onChange={(event) => jumpTo(year, Number(event.target.value))}
                  className="min-h-9 cursor-pointer rounded-full border border-[var(--color-hairline)] bg-[var(--color-void)] px-2.5 py-1.5 text-xs text-[var(--color-primary)] transition-colors duration-300 max-sm:min-h-10"
                >
                  {Array.from({ length: 12 }, (_, index) => index + 1).map((optionMonth) => (
                    <option
                      key={optionMonth}
                      value={optionMonth}
                      disabled={year === maxYear && optionMonth > maxMonthNumber}
                    >
                      {t(`monthName_${optionMonth}`)}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>
        <p className="text-xs text-[var(--color-muted)]">
          {status === 'loading'
            ? t('archivesLoading')
            : status === 'unavailable'
              ? t('archivesDashboardUnavailable')
              : days.length === 0
                ? t('archivesHeatmapEmpty')
                : t('archivesHeatmapHint')}
        </p>
      </header>

      <div>
        <div className="li-cal-week" aria-hidden="true">
          {weekdays.map((dayLabel, idx) => (
            <span key={`${dayLabel}-${idx}`}>{dayLabel}</span>
          ))}
        </div>

        {status === 'ready' ? (
          <div
            role="grid"
            aria-label={`${monthName} ${year}`}
            className="li-cal-grid"
          >
            {Array.from({ length: leadingEmptyCount }, (_, index) => (
              <span key={`leading-empty-${index}`} aria-hidden="true" data-testid="heatmap-leading-empty" />
            ))}
            {cells.map(({ date, count }, dayIndex) => {
              const isEmpty = count === 0;
              const weekdayColumn = (leadingEmptyCount + dayIndex) % 7;
              const tooltipAlignClass =
                weekdayColumn === 0
                  ? 'left-0 translate-x-0'
                  : weekdayColumn === 6
                    ? 'right-0 left-auto translate-x-0'
                    : 'left-1/2 -translate-x-1/2';
              const tooltipText = count > 0
                ? t('archivesHeatmapTooltipCount', { date, count })
                : t('archivesHeatmapTooltipEmpty', { date });
              return (
                <div key={date} className="group relative flex items-center justify-center">
                  <button
                    type="button"
                    role="gridcell"
                    title={tooltipText}
                    aria-label={`${date}: ${count}`}
                    aria-disabled={isEmpty}
                    data-testid={`heatmap-day-${date}`}
                    disabled={isEmpty}
                    onClick={() => {
                      if (!isEmpty) onDaySelect?.(date);
                    }}
                    className="li-cal-day w-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--color-gold)]"
                    style={{
                      backgroundColor: heatmapColor(count),
                      color: count >= 7 ? 'var(--color-void)' : count > 0 ? 'var(--color-primary)' : undefined,
                    }}
                  >
                    {Number(date.slice(-2))}
                  </button>
                  <span
                    role="tooltip"
                    data-testid={`heatmap-tooltip-${date}`}
                    className={`pointer-events-none absolute bottom-full z-20 mb-2 whitespace-nowrap rounded-lg border border-[var(--color-gold-30)] bg-[var(--color-void)] px-2.5 py-1 text-xs text-[var(--color-primary)] opacity-0 shadow-lg transition-opacity duration-300 group-hover:opacity-100 group-focus-within:opacity-100 ${tooltipAlignClass}`}
                    style={{ fontFamily: 'var(--font-order)' }}
                  >
                    {tooltipText}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div
            aria-hidden="true"
            data-testid="heatmap-skeleton-grid"
            className="li-cal-grid"
          >
            {Array.from({ length: leadingEmptyCount }, (_, index) => (
              <span key={`leading-empty-${index}`} aria-hidden="true" data-testid="heatmap-leading-empty" />
            ))}
            {cells.map(({ date }) => (
              <span
                key={date}
                className="li-cal-day li-skeleton-shimmer opacity-55"
              >
                {Number(date.slice(-2))}
              </span>
            ))}
          </div>
        )}
      </div>
    </Slab>
  );
}

function heatmapColor(count: number): string {
  if (count >= 7) return 'rgba(133, 255, 242, 0.72)';
  if (count >= 4) return 'rgba(133, 255, 242, 0.48)';
  if (count >= 2) return 'rgba(133, 255, 242, 0.28)';
  if (count === 1) return 'rgba(133, 255, 242, 0.14)';
  return 'rgba(255, 255, 255, 0.025)';
}
