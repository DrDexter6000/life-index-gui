import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { JournalCard } from './JournalCard';

describe('JournalCard', () => {
  const defaultProps = {
    id: 'journal-1',
    title: 'Test Journal Entry',
    excerpt: 'This is a test excerpt for the journal card.',
    date: '2024-01-15',
    topics: ['日常', '思考'],
    moods: ['平静'],
    moodEmoji: '🌿',
  };

  const renderWithRouter = (ui: React.ReactElement) => {
    return render(<MemoryRouter>{ui}</MemoryRouter>);
  };

  it('should render journal card with all content', () => {
    renderWithRouter(<JournalCard {...defaultProps} />);

    expect(screen.getByText('Test Journal Entry')).toBeInTheDocument();
    expect(screen.getByText('This is a test excerpt for the journal card.')).toBeInTheDocument();
  });

  it('should render topics as outline badges', () => {
    renderWithRouter(<JournalCard {...defaultProps} />);

    expect(screen.getByText('日常')).toBeInTheDocument();
    expect(screen.getByText('思考')).toBeInTheDocument();
  });

  it('should render mood as outline tag', () => {
    renderWithRouter(<JournalCard {...defaultProps} />);

    expect(screen.getByText('平静')).toBeInTheDocument();
  });

  it('should render as link when not demo', () => {
    renderWithRouter(<JournalCard {...defaultProps} isDemo={false} />);

    const link = screen.getByRole('link');
    expect(link).toBeInTheDocument();
    expect(link).toHaveAttribute('href', '/journal/journal-1');
  });

  it('should not render as link when demo', () => {
    renderWithRouter(<JournalCard {...defaultProps} isDemo={true} />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('should format date parts correctly', () => {
    renderWithRouter(<JournalCard {...defaultProps} date="2024-03-15" />);

    expect(screen.getByText('MAR')).toBeInTheDocument();
    expect(screen.getByText('15')).toBeInTheDocument();
  });

  it('should limit topics to 2', () => {
    renderWithRouter(
      <JournalCard {...defaultProps} topics={['话题1', '话题2', '话题3', '话题4']} />
    );

    expect(screen.getByText('话题1')).toBeInTheDocument();
    expect(screen.getByText('话题2')).toBeInTheDocument();
    expect(screen.queryByText('话题3')).not.toBeInTheDocument();
    expect(screen.queryByText('话题4')).not.toBeInTheDocument();
  });

  it('should limit moods to 1', () => {
    renderWithRouter(
      <JournalCard {...defaultProps} moods={['开心', '兴奋', '平静']} />
    );

    expect(screen.getByText('开心')).toBeInTheDocument();
    expect(screen.queryByText('兴奋')).not.toBeInTheDocument();
  });

  it('should render horizontal layout with date pillar', () => {
    const { container } = renderWithRouter(<JournalCard {...defaultProps} />);

    const goldLine = container.querySelector('.journal-card-gold-line');
    expect(goldLine).toBeInTheDocument();
  });

  it('is an unboxed row ruled by a single hairline', () => {
    renderWithRouter(<JournalCard {...defaultProps} />);

    const row = screen.getByRole('link').firstElementChild;
    expect(row).toHaveClass('border-b', 'group-hover:border-[var(--color-gold)]/30');
    expect(row?.className).not.toMatch(/li-journal-card|rounded|bg-|translate/);
  });

  describe('dirty snippet sanitization', () => {
    it('strips Markdown table pipes and separator rows from the snippet', () => {
      renderWithRouter(
        <JournalCard
          {...defaultProps}
          excerpt={'| 日期 | 内容 |\n|---|---|\n| 2026-12-23 | 讨论了报价模型 |'}
        />,
      );

      const snippet = screen.getByText(/2026-12-23 讨论了报价模型/);
      expect(snippet.textContent).not.toContain('|');
      expect(snippet.textContent).not.toContain('---');
    });

    it('strips bold markers and heading hashes', () => {
      renderWithRouter(
        <JournalCard {...defaultProps} excerpt={'## 会议纪要\n今天**SkyVision**进入报价阶段。'} />,
      );

      const snippet = screen.getByText(/会议纪要 今天SkyVision进入报价阶段。/);
      expect(snippet.textContent).not.toContain('#');
      expect(snippet.textContent).not.toContain('**');
    });

    it('drops a snippet that merely repeats the entry title', () => {
      renderWithRouter(
        <JournalCard {...defaultProps} excerpt="Test Journal Entry" />,
      );

      expect(screen.queryByText('Test Journal Entry')).toBeInTheDocument(); // title still there
      const titles = screen.getAllByText('Test Journal Entry');
      expect(titles).toHaveLength(1);
    });

    it('removes a duplicate leading title prefix before the real snippet text', () => {
      renderWithRouter(
        <JournalCard
          {...defaultProps}
          excerpt="Test Journal Entry — 会议讨论了 SkyVision Africa 的报价模型。"
        />,
      );

      // The duplicated title prefix and its separator are stripped; only the
      // real snippet prose remains in the two-line preview.
      expect(screen.getByText('会议讨论了 SkyVision Africa 的报价模型。')).toBeInTheDocument();
    });
  });

  describe('search match presentation', () => {
    it('renders matched title and excerpt terms as marks without HTML injection', () => {
      const { container } = renderWithRouter(
        <JournalCard
          {...defaultProps}
          title="SkyVision planning"
          excerpt="Met SKYVISION about drones."
          highlightTerms={['skyvision', 'drones']}
        />,
      );

      expect(screen.getAllByTestId('search-highlight-mark').map((mark) => mark.textContent)).toEqual([
        'SkyVision',
        'SKYVISION',
        'drones',
      ]);
      for (const mark of screen.getAllByTestId('search-highlight-mark')) {
        expect(mark).toHaveClass('li-hl-mark');
      }
      expect(container.querySelector('script')).toBeNull();
    });

    it('shows the approximate-match badge only when requested', () => {
      const { unmount } = renderWithRouter(<JournalCard {...defaultProps} isApproximateMatch />);
      expect(screen.getByTestId('journal-card-approx-badge')).toBeInTheDocument();
      unmount();

      renderWithRouter(<JournalCard {...defaultProps} />);
      expect(screen.queryByTestId('journal-card-approx-badge')).not.toBeInTheDocument();
    });

    it('renders an unboxed attachment count indicator only when attachmentCount > 0', () => {
      const { unmount } = renderWithRouter(<JournalCard {...defaultProps} attachmentCount={3} />);
      const badge = screen.getByTestId('journal-card-attachment-count');
      expect(badge).toHaveTextContent('3');
      expect(badge.className).not.toMatch(/rounded|border/);
      unmount();

      renderWithRouter(<JournalCard {...defaultProps} attachmentCount={0} />);
      expect(screen.queryByTestId('journal-card-attachment-count')).not.toBeInTheDocument();
    });
  });
});
