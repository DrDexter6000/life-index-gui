import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { JournalMetadataPanel } from './JournalMetadataPanel';

describe('JournalMetadataPanel', () => {
  it('leads from topics, tags and people to their entries, and offers no dead controls', () => {
    render(
      <MemoryRouter>
        <JournalMetadataPanel
          metadata={{
            date: '2026-12-21',
            topics: ['life'],
            moods: ['calm'],
            people: ['小林'],
            tags: ['火锅'],
            wordCount: 12,
          }}
        />
      </MemoryRouter>,
    );

    const hrefs = screen.getAllByRole('link').map((link) => decodeURIComponent(link.getAttribute('href') ?? ''));
    expect(hrefs).toEqual(expect.arrayContaining(['/recall?topic=life', '/recall?q=火锅', '/recall?person=小林']));
    // Moods cannot be searched for, so they must not look clickable.
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  const full = {
    date: '2026-12-21',
    topics: ['life'],
    moods: ['calm'],
    people: ['小林'],
    tags: ['Trip', ' trip ', '火锅', 'TRIP', ''],
    abstract: '一次短途旅行',
    location: '杭州',
    weather: 'Sunny',
    project: 'Project A',
    links: ['https://example.com/a', ' http://example.com/b ', 'javascript:alert(1)', 'HTTPS note', ''],
    wordCount: 12,
  };
  const renderPanel = (props: { hideHeaderFields?: boolean; metadata?: typeof full }) => render(
    <MemoryRouter>
      <JournalMetadataPanel metadata={full} {...props} />
    </MemoryRouter>,
  );

  it('keeps every field when used on its own', () => {
    const { container } = renderPanel({});
    expect(screen.queryByTestId('journal-metadata-footer')).not.toBeInTheDocument();
    expect(screen.getByText('杭州')).toBeInTheDocument();
    expect(screen.getByText('晴')).toBeInTheDocument();
    expect(container.querySelector('a[href="/recall?topic=life"]')).toBeInTheDocument();
  });

  it('drops what the page header shows, and only that, as an unboxed footer', () => {
    const { container } = renderPanel({ hideHeaderFields: true });
    const footer = screen.getByTestId('journal-metadata-footer');
    expect(footer).toHaveClass('li-ruled');
    expect(container.querySelector('.li-slab')).toBeNull();
    for (const shownInHeader of ['杭州', '晴', '日期', '地点', '天气', '心情', '主题']) {
      expect(screen.queryByText(shownInHeader)).not.toBeInTheDocument();
    }
    expect(container.querySelector('a[href^="/recall?topic="]')).toBeNull();
    for (const kept of ['一次短途旅行', '小林', 'Project A', '12字']) {
      expect(screen.getByText(kept)).toBeInTheDocument();
    }
  });

  it.each([false, true])('merges repeated tags and links only web addresses (hideHeaderFields: %s)', (hideHeaderFields) => {
    const { container } = renderPanel({ hideHeaderFields });
    const tags = [...screen.getByTestId('journal-metadata-tags').querySelectorAll('a')];
    expect(tags.map((tag) => tag.textContent)).toEqual(['#Trip', '#火锅']);

    const external = [...container.querySelectorAll('a[target="_blank"]')];
    expect(external.map((link) => link.getAttribute('href'))).toEqual(['https://example.com/a', 'http://example.com/b']);
    external.forEach((link) => expect(link).toHaveAttribute('rel', 'noopener noreferrer'));
    expect(screen.getByText('javascript:alert(1)').closest('a')).toBeNull();
    expect(screen.getByText('HTTPS note').closest('a')).toBeNull();
  });

  it('renders no footer at all when there is nothing left to say', () => {
    const { container } = renderPanel({
      hideHeaderFields: true,
      metadata: { ...full, people: [], tags: [], abstract: '', project: '', links: [], wordCount: 0 },
    });
    expect(container).toBeEmptyDOMElement();
  });
});
