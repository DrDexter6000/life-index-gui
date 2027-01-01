import { Link } from 'react-router';
import type { DashboardFacetValue } from '@/lib/api-client';
import { handleSpotlightPointerMove } from '@/components/surface';
import { useTranslation } from '@/hooks/useTranslation';
import { getTopicName } from '@/lib/formatters';

export interface FacetTopNProps {
  facet: 'topics' | 'tags' | 'people';
  title: string;
  items: DashboardFacetValue[];
  emptyLabel: string;
  /** Month (YYYY-MM) the counts belong to; shown as a quiet badge when provided. */
  month?: string;
}

const FACET_PARAM = { topics: 'topic', tags: 'q', people: 'person' } as const;

/** Search for the same value within the same month (when provided), so the numbers agree. */
function facetHref(facet: FacetTopNProps['facet'], value: string, month?: string): string {
  const params = new URLSearchParams({ [FACET_PARAM[facet]]: value });
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [year, monthNumber] = month.split('-').map(Number);
    const lastDay = new Date(year, monthNumber, 0).getDate();
    params.set('start', `${month}-01`);
    params.set('end', `${month}-${String(lastDay).padStart(2, '0')}`);
  }
  return `/recall?${params}`;
}

/**
 * Scheme C · L1 Book-TOC Top-N facet column.
 * Unboxed editorial table of contents with dotted leaders and cyan counts — zero outer card frame.
 */
export function FacetTopN({ facet, title, items, emptyLabel, month }: FacetTopNProps) {
  const { lang, t } = useTranslation();

  const formatLabel = (value: string) => {
    if (facet === 'topics') {
      return getTopicName(value, lang);
    }
    return value;
  };

  // Quiet month badge so the Top-N list never hides which month its counts belong to.
  const monthBadge = month
    ? t('archivesFacetMonthBadge', {
        month: `${t(`monthName_${Number(month.slice(5))}`)}${
          Number(month.slice(0, 4)) !== new Date().getFullYear() ? ` ${month.slice(0, 4)}` : ''
        }`,
      })
    : null;

  return (
    <section
      className="li-facet"
      data-testid={`archives-facet-${facet}`}
      data-surface-tier="ruled"
      aria-label={title}
      onPointerMove={handleSpotlightPointerMove}
    >
      <header className="li-facet-head">
        <h3 className="li-facet-title">{title}</h3>
        <span className="flex items-center gap-2">
          {monthBadge && (
            <span className="li-panel-kicker" data-testid="facet-month-badge">
              {monthBadge}
            </span>
          )}
          <span className="li-panel-kicker">Top {items.length}</span>
        </span>
      </header>
      {items.length === 0 ? (
        <p data-testid={`archives-facet-${facet}-empty`} className="li-panel-copy">
          {emptyLabel}
        </p>
      ) : (
        <ol className="li-toc" aria-label={title}>
          {items.map((item, idx) => {
            const displayLabel = formatLabel(item.value);
            return (
              <li key={`${item.value}-${item.count}`}>
                <span className="li-toc-rank" aria-hidden="true">
                  {String(idx + 1).padStart(2, '0')}
                </span>
                <Link
                  to={facetHref(facet, item.value, month)}
                  className="li-toc-val transition-colors duration-300 hover:text-[var(--color-gold)]"
                  title={item.value}
                >
                  {displayLabel}
                </Link>
                <span className="li-toc-lead" aria-hidden="true" />
                <span
                  data-testid={`archives-facet-${facet}-count-${item.value}`}
                  className="li-toc-cnt"
                >
                  {item.count}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
