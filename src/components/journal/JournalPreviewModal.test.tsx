import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import {
  JournalPreviewModal,
  normalizeCandidateRelPath,
  toPreviewJournalId,
} from './JournalPreviewModal';
import { journalAPI } from '@/lib/api-client';

describe('JournalPreviewModal path normalization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('strips host disk prefixes from Windows and POSIX absolute paths', () => {
    expect(
      normalizeCandidateRelPath(
        'D:\\ExampleUser\\Sandboxes\\life-index-engine\\data-seed\\Journals\\2026\\11\\life-index_2026-11-21_001.md',
      ),
    ).toBe('Journals/2026/11/life-index_2026-11-21_001.md');
    expect(
      toPreviewJournalId(
        'D:\\ExampleUser\\Sandboxes\\life-index-engine\\data-seed\\Journals\\2026\\11\\life-index_2026-11-21_001.md',
      ),
    ).toBe('2026/11/life-index_2026-11-21_001');
  });

  it('fetches preview by normalized ID and never displays host disk paths in the footer', async () => {
    const spy = vi.spyOn(journalAPI, 'getById').mockResolvedValue({
      id: '2026/11/life-index_2026-11-21_001',
      title: '光影集样书到货',
      date: '2026-11-21',
      content: '首批 100 本印刷样书到了。',
      abstract: '',
      topics: ['create'],
      moods: ['开心'],
      people: ['Mina'],
      tags: [],
      location: '杭州',
      weather: '',
      project: '光影集',
      links: [],
      wordCount: 14,
      attachments: [],
    });

    render(
      <JournalPreviewModal
        target={{
          relPath: 'D:\\ExampleUser\\Sandboxes\\data\\Journals\\2026\\11\\life-index_2026-11-21_001.md',
          title: '光影集样书到货',
          date: '2026-11-21',
        }}
        selected={false}
        onToggleSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith('2026/11/life-index_2026-11-21_001');
    });
    expect(await screen.findByText('首批 100 本印刷样书到了。')).toBeInTheDocument();
    expect(screen.queryByText(/ExampleUser/i)).not.toBeInTheDocument();
    expect(screen.getByText('Journals/2026/11/life-index_2026-11-21_001.md')).toBeInTheDocument();
  });
});
