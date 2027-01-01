import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import DeletedEntries from './DeletedEntries';

const mockUseDeletedJournals = vi.fn();
const mockRestoreMutateAsync = vi.fn();
let mockDeleteCapability = { supported: true, isLoading: false, isSettled: true };

vi.mock('@/hooks/useJournals', () => ({
  useDeleteCapability: () => mockDeleteCapability,
  useDeletedJournals: (params: unknown, enabled: unknown) =>
    mockUseDeletedJournals(params, enabled),
  useRestoreJournal: () => ({
    mutateAsync: mockRestoreMutateAsync,
    isPending: false,
  }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({
    lang: 'en',
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'restoreEntrySuccess') return `Restored ${opts?.title}`;
      if (key === 'restoreMissingAttachments') return `Missing ${opts?.count}`;
      if (key === 'deletedEntriesCount') return `${opts?.count} deleted`;
      if (key === 'deletedAtLabel') return `Deleted ${opts?.time}`;
      return key;
    },
  }),
}));

describe('DeletedEntries route', () => {
  beforeEach(() => {
    mockUseDeletedJournals.mockReset();
    mockRestoreMutateAsync.mockReset();
    mockDeleteCapability = { supported: true, isLoading: false, isSettled: true };
  });

  it('renders empty state when there are no deleted entries', () => {
    mockUseDeletedJournals.mockReturnValue({
      data: { items: [], totalMatches: 0, totalFound: 0, hasMore: false, sort: 'deleted_at_desc' },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });

    render(
      <MemoryRouter>
        <DeletedEntries />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('deleted-entries-empty')).toBeInTheDocument();
  });

  it('lists deleted entries and restores one with missing-attachment and degraded-index notices', async () => {
    const relPath = 'Journals/2026/12/life-index_2026-12-24_001.md';
    mockUseDeletedJournals.mockReturnValue({
      data: {
        items: [
          {
            id: '2026/12/life-index_2026-12-24_001',
            relPath,
            title: 'Evening Walk',
            date: '2026-12-24',
            entryKind: 'journal',
            deletedAt: '2026-12-24T12:00:00Z',
          },
        ],
        totalMatches: 1,
        totalFound: 1,
        hasMore: false,
        sort: 'deleted_at_desc',
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    mockRestoreMutateAsync.mockResolvedValue({
      rel_path: relPath,
      title: 'Evening Walk',
      date: '2026-12-24',
      applied: true,
      missing_attachments: ['attachments/2026/12/lost.jpg'],
      index_status: 'degraded',
    });

    render(
      <MemoryRouter>
        <DeletedEntries />
      </MemoryRouter>,
    );

    expect(screen.getByText('Evening Walk')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId(`restore-entry-${relPath}`));

    await waitFor(() => expect(mockRestoreMutateAsync).toHaveBeenCalledWith({ id: relPath }));
    const banner = await screen.findByTestId('deleted-restored-banner');
    expect(banner).toHaveTextContent('Restored Evening Walk');
    expect(banner).toHaveTextContent('Missing 1');
    expect(banner).toHaveTextContent('restoreIndexDegraded');
    expect(screen.getByRole('link', { name: /restoreOpenEntry/ })).toHaveAttribute(
      'href',
      '/journal/2026/12/life-index_2026-12-24_001',
    );
  });

  it('surfaces conflicting attachment path on JOURNAL_RESTORE_TARGET_EXISTS', async () => {
    const relPath = 'Journals/2026/12/life-index_2026-12-24_001.md';
    mockUseDeletedJournals.mockReturnValue({
      data: {
        items: [
          {
            id: '2026/12/life-index_2026-12-24_001',
            relPath,
            title: 'Evening Walk',
            date: '2026-12-24',
            entryKind: 'journal',
            deletedAt: null,
          },
        ],
        totalMatches: 1,
        totalFound: 1,
        hasMore: false,
        sort: 'deleted_at_desc',
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    });
    mockRestoreMutateAsync.mockRejectedValue(
      Object.assign(new Error('conflict'), {
        code: 'JOURNAL_RESTORE_TARGET_EXISTS',
        details: { attachment: 'attachments/2026/12/photo.jpg' },
      }),
    );

    render(
      <MemoryRouter>
        <DeletedEntries />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId(`restore-entry-${relPath}`));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('attachments/2026/12/photo.jpg');
  });

  it('paginates with fixed limit=20 and increasing offset while preserving loaded rows', () => {
    mockUseDeletedJournals.mockImplementation((params: { limit?: number; offset?: number }) => {
      if (params.offset === 0) {
        return {
          data: {
            items: [
              {
                id: '2026/12/a',
                relPath: 'Journals/2026/12/a.md',
                title: 'First Page Entry',
                date: '2026-12-24',
                entryKind: 'journal',
                deletedAt: null,
              },
            ],
            totalMatches: 25,
            totalFound: 25,
            hasMore: true,
            sort: 'deleted_at_desc',
          },
          isLoading: false,
          isFetching: false,
          isError: false,
          refetch: vi.fn(),
        };
      }
      return {
        data: {
          items: [
            {
              id: '2026/12/b',
              relPath: 'Journals/2026/12/b.md',
              title: 'Second Page Entry',
              date: '2026-12-23',
              entryKind: 'journal',
              deletedAt: null,
            },
          ],
          totalMatches: 25,
          totalFound: 25,
          hasMore: false,
          sort: 'deleted_at_desc',
        },
        isLoading: false,
        isFetching: false,
        isError: false,
        refetch: vi.fn(),
      };
    });

    render(
      <MemoryRouter>
        <DeletedEntries />
      </MemoryRouter>,
    );

    expect(screen.getByText('First Page Entry')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('deleted-load-more-button'));

    expect(mockUseDeletedJournals).toHaveBeenLastCalledWith({ limit: 20, offset: 20 }, true);
    expect(screen.getByText('First Page Entry')).toBeInTheDocument();
    expect(screen.getByText('Second Page Entry')).toBeInTheDocument();
  });

  it('shows unavailable state without fetching when CLI lacks journal delete capability', () => {
    mockDeleteCapability = { supported: false, isLoading: false, isSettled: true };
    mockUseDeletedJournals.mockReturnValue({
      data: undefined,
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch: vi.fn(),
    });

    render(
      <MemoryRouter>
        <DeletedEntries />
      </MemoryRouter>,
    );

    expect(mockUseDeletedJournals).toHaveBeenCalledWith({ limit: 20, offset: 0 }, false);
    expect(screen.getByTestId('deleted-entries-unavailable')).toBeInTheDocument();
  });

  it('refetches deleted list when restore hits JOURNAL_NOT_DELETED', async () => {
    const relPath = 'Journals/2026/12/life-index_2026-12-24_001.md';
    const refetch = vi.fn();
    mockUseDeletedJournals.mockReturnValue({
      data: {
        items: [
          {
            id: '2026/12/life-index_2026-12-24_001',
            relPath,
            title: 'Already Restored Elsewhere',
            date: '2026-12-24',
            entryKind: 'journal',
            deletedAt: null,
          },
        ],
        totalMatches: 1,
        totalFound: 1,
        hasMore: false,
        sort: 'deleted_at_desc',
      },
      isLoading: false,
      isFetching: false,
      isError: false,
      refetch,
    });
    mockRestoreMutateAsync.mockRejectedValue(
      Object.assign(new Error('not deleted'), { code: 'JOURNAL_NOT_DELETED' }),
    );

    render(
      <MemoryRouter>
        <DeletedEntries />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId(`restore-entry-${relPath}`));
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
  });
});
