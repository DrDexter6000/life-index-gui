import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import TheCore from '@/app/routes/TheCore';
import Archives from '@/app/routes/Archives';
import { useUIStore } from '@/stores/ui';
import { useJournalDraftStore } from '@/stores/journal-draft';

const mockCreateFragment = vi.fn();
const mockCreateJournal = vi.fn();
const mockUpdateJournal = vi.fn();
const mockUseArchivesBrief = vi.fn();
const mockUseArchivesHeatmap = vi.fn();

vi.mock('@/hooks/useJournals', () => ({
  useCreateFragment: () => ({ mutateAsync: mockCreateFragment, isPending: false }),
  useCreateJournal: () => ({ mutateAsync: mockCreateJournal, isPending: false }),
  useUpdateJournal: () => ({ mutateAsync: mockUpdateJournal, isPending: false }),
  useJournal: () => ({ data: undefined, isLoading: false }),
  useCanDeleteJournal: () => false,
  useHealthCheck: () => ({
    data: { status: 'ok', cli_available: true, compatible: true, health: { status: 'healthy', journal_count: 3 } },
    isLoading: false,
    isError: false,
  }),
}));

vi.mock('@/hooks/useArchivesDashboard', () => ({
  useArchivesDashboard: () => ({
    isLoading: false,
    isError: false,
    data: {
      period: { selected_month: '2026-12', today: '2026-12-22', current_month: '2026-12' },
      totals: { journal_count: 10, month_entry_count: 3, month_active_day_count: 2, today_entry_count: 1 },
      daily_activity: [],
      facets: { topics: [], tags: [], people: [] },
      warnings: [],
    },
  }),
  useArchivesBrief: () => mockUseArchivesBrief(),
  useArchivesHeatmap: () => mockUseArchivesHeatmap(),
}));

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  motion: { button: 'button', div: 'div' },
  useReducedMotion: () => true,
}));

function renderInApp(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/home']}>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Phase 3 CLI v2.0.0 UI wiring contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    useJournalDraftStore.getState().reset();
    useUIStore.getState().setHomeActivated(true);
    mockUseArchivesBrief.mockReturnValue({ data: undefined, isLoading: false, isError: false });
    mockUseArchivesHeatmap.mockReturnValue({ data: undefined, isLoading: false, isError: false });
  });

  it('locks fragment sourceMessageId & expressedAt on network timeout and reuses exact key on safe retry', async () => {
    mockCreateFragment
      .mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: 'CLI_TIMEOUT', status: 504 }))
      .mockResolvedValueOnce({
        id: 'frag-001',
        rel_path: 'Journals/2026/12/life-index_2026-12-22_001.md',
        date: '2026-12-22',
        deduplicated: true,
        dedupe_check: 'complete',
        dedupe_unreadable_count: 0,
        unapplied_attachments_count: 0,
        unapplied_attachments: [],
        retained_attachment_count: 0,
        attachments: [],
        warnings: [],
      });

    renderInApp(<TheCore />);
    fireEvent.change(screen.getByLabelText('Journal content'), {
      target: { value: '地铁里断网重试测试' },
    });
    fireEvent.click(screen.getByTestId('write-submit-button'));

    await waitFor(() => {
      expect(screen.getByTestId('capture-retry-locked-banner')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('capture-safe-retry-button'));

    await waitFor(() => {
      expect(mockCreateFragment).toHaveBeenCalledTimes(2);
    });

    const firstCall = mockCreateFragment.mock.calls[0][0];
    const secondCall = mockCreateFragment.mock.calls[1][0];
    expect(firstCall.sourceChannel).toBe('gui');
    expect(secondCall.sourceMessageId).toBe(firstCall.sourceMessageId);
    expect(secondCall.expressedAt).toBe(firstCall.expressedAt);
    expect(secondCall.date).toBe(firstCall.date);
  });

  it('preserves photos and offers fresh-fragment resend when unapplied_attachments_count > 0', async () => {
    mockCreateFragment
      .mockResolvedValueOnce({
        id: 'frag-existing',
        rel_path: 'Journals/2026/12/life-index_2026-12-22_001.md',
        date: '2026-12-22',
        deduplicated: true,
        dedupe_check: 'complete',
        dedupe_unreadable_count: 0,
        unapplied_attachments_count: 1,
        unapplied_attachments: ['li-upload-1.png'],
        dedupe_warning: '已去重，新照片未覆盖已存碎片',
        retained_attachment_count: 1,
        attachments: [],
        warnings: [],
      })
      .mockResolvedValueOnce({
        id: 'frag-photo-followup',
        rel_path: 'Journals/2026/12/life-index_2026-12-22_002.md',
        date: '2026-12-22',
        deduplicated: false,
        dedupe_check: 'complete',
        dedupe_unreadable_count: 0,
        unapplied_attachments_count: 0,
        unapplied_attachments: [],
        retained_attachment_count: 0,
        attachments: [],
        warnings: [],
      });

    renderInApp(<TheCore />);
    fireEvent.change(screen.getByLabelText('Journal content'), {
      target: { value: '带图去重验证' },
    });
    fireEvent.click(screen.getByTestId('write-submit-button'));

    await waitFor(() => {
      expect(screen.getByTestId('capture-partial-attachments-banner')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('capture-resend-photos-button'));
    await waitFor(() => {
      expect(mockCreateFragment).toHaveBeenCalledTimes(2);
    });

    const firstKey = mockCreateFragment.mock.calls[0][0].sourceMessageId;
    const secondCall = mockCreateFragment.mock.calls[1][0];
    expect(secondCall.sourceMessageId).not.toBe(firstKey);
    expect(secondCall.replyTo).toEqual([{ id: 'frag-existing' }]);
  });

  it('renders live brief.v1 On This Day link and incomplete_sections warning on Archives panel', () => {
    mockUseArchivesBrief.mockReturnValue({
      isLoading: false,
      isError: false,
      data: {
        raw: { schema_version: 'brief.v1', incomplete_sections: ['recent_7_days'] },
        view: {
          date: '2026-12-22',
          onThisDay: [
            {
              id: '2025/12/life-index_2025-12-22_001',
              href: '/journal/2025/12/life-index_2025-12-22_001',
              title: '去年的冬至夜步',
              excerpt: '旧桥边的风很轻',
              date: '2025-12-22',
              year: '2025',
              monthAbbr: 'DEC',
              day: '22',
              entryKind: 'journal',
              location: '杭州',
              moods: ['宁静'],
            },
          ],
          ingestedTodayCount: 2,
          recentlyTouchedDigests: ['2026-12-21'],
          recent7DayDates: new Set(['2026-12-22']),
          recent7DayEntryCount: 1,
          incompleteSections: ['recent_7_days'],
          unreadableCount: 1,
        },
      },
    });

    renderInApp(<Archives />);
    const otdLink = screen.getByTestId('panel-on-this-day-link');
    expect(otdLink).toHaveAttribute('href', '/journal/2025/12/life-index_2025-12-22_001');
    expect(otdLink).toHaveTextContent('去年的冬至夜步');
    expect(screen.getByTestId('archives-brief-incomplete-warning')).toBeInTheDocument();
  });
});
