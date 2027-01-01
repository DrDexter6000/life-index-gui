import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { FacetTopN } from './FacetTopN';

describe('FacetTopN presenter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ['topics', 'Top topics', 'Planning', 3, 'topic'],
    ['tags', 'Top tags', 'focus', 2, 'q'],
    ['people', 'Top people', 'Ada', 4, 'person'],
  ] as const)('links %s values to the same month in search, with counts', (facet, title, value, count, param) => {
    render(
      <MemoryRouter>
        <FacetTopN
          facet={facet}
          title={title}
          items={[{ value, count }]}
          emptyLabel="Empty"
          month="2024-02"
        />
      </MemoryRouter>,
    );

    expect(screen.getByText(value)).toBeInTheDocument();
    expect(screen.getByTestId(`archives-facet-${facet}-count-${value}`)).toHaveTextContent(String(count));
    expect(screen.getByRole('link', { name: value }))
      .toHaveAttribute('href', `/recall?${param}=${value}&start=2024-02-01&end=2024-02-29`);
    expect(screen.queryByText(/relationship|graph edge/i)).not.toBeInTheDocument();
  });

  it('shows a quiet localized month badge with the year when the month is not in the current year (F16)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 5, 15));

    render(
      <MemoryRouter>
        <FacetTopN
          facet="topics"
          title="Top topics"
          items={[{ value: 'Planning', count: 3 }]}
          emptyLabel="Empty"
          month="2024-02"
        />
      </MemoryRouter>,
    );

    const badge = screen.getByTestId('facet-month-badge');
    expect(badge.textContent).toMatch(/(February|二月)\s*2024/);
    expect(badge).not.toHaveTextContent('Top');
  });

  it('omits the year for months inside the current year (F16)', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 5, 15));

    render(
      <MemoryRouter>
        <FacetTopN
          facet="tags"
          title="Top tags"
          items={[{ value: 'focus', count: 2 }]}
          emptyLabel="Empty"
          month="2026-02"
        />
      </MemoryRouter>,
    );

    const badge = screen.getByTestId('facet-month-badge');
    expect(badge.textContent).toMatch(/February|二月/);
    expect(badge.textContent).not.toContain('2026');
  });

  it('renders no month badge and builds a safe unbounded link when month is omitted', () => {
    render(
      <MemoryRouter>
        <FacetTopN
          facet="people"
          title="Top people"
          items={[{ value: 'Lin', count: 4 }]}
          emptyLabel="Empty"
        />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('facet-month-badge')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Lin' })).toHaveAttribute('href', '/recall?person=Lin');
  });
});
