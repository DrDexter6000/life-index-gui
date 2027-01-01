import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { DeleteEntryDialog, DELETE_HOLD_DURATION_MS } from './DeleteEntryDialog';

const mockPreviewMutateAsync = vi.fn();
const mockDeleteMutateAsync = vi.fn();
let mockPreviewPending = false;
let mockDeletePending = false;

vi.mock('@/hooks/useJournals', () => ({
  usePreviewDeleteJournal: () => ({
    mutateAsync: mockPreviewMutateAsync,
    isPending: mockPreviewPending,
  }),
  useDeleteJournal: () => ({
    mutateAsync: mockDeleteMutateAsync,
    isPending: mockDeletePending,
  }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({
    lang: 'en',
    t: (key: string, opts?: Record<string, unknown>) => {
      if (key === 'deleteHoldingProgress') return `Unweaving ${opts?.percent}%`;
      if (key === 'deleteImpactMovingAttachments') return `${opts?.count} moving`;
      if (key === 'deleteAttachmentKeptShared') return `shared (${opts?.count})`;
      if (key === 'deleteImpactReferencesCount') return `${opts?.count} refs`;
      if (key === 'deleteImpactScanIncomplete') return `${opts?.count} unread`;
      return key;
    },
  }),
}));

function makePreview(overrides: Record<string, unknown> = {}) {
  return {
    rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md',
    id: 'abc123',
    title: 'Winter Walk',
    display_label: 'Winter Walk',
    date: '2026-12-24',
    entry_kind: 'journal',
    file_sha256: 'sha-v1',
    attachments: {
      moves: ['attachments/2026/12/solo.jpg'],
      kept: [
        {
          rel_path: 'attachments/2026/12/shared.jpg',
          reason: 'shared',
          used_by: ['Journals/2026/12/life-index_2026-12-25_001.md'],
        },
      ],
    },
    referenced_by: [
      { rel_path: 'Journals/2026/12/life-index_2026-12-25_001.md', entry_kind: 'journal' },
    ],
    unreadable_paths: [],
    recoverable: true,
    dry_run: true,
    applied: false,
    ...overrides,
  };
}

describe('DeleteEntryDialog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockPreviewMutateAsync.mockReset();
    mockDeleteMutateAsync.mockReset();
    mockPreviewPending = false;
    mockDeletePending = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('previews impact on open, ignores early release, and applies only after full hold', async () => {
    mockPreviewMutateAsync.mockResolvedValue(makePreview());
    mockDeleteMutateAsync.mockResolvedValue({
      rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md',
      applied: true,
    });
    const onDeleted = vi.fn();

    render(
      <DeleteEntryDialog
        open
        entryId="2026/12/life-index_2026-12-24_001"
        entryTitle="Winter Walk"
        entryDate="2026-12-24"
        entryKind="journal"
        onClose={vi.fn()}
        onDeleted={onDeleted}
        onAlreadyDeleted={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockPreviewMutateAsync).toHaveBeenCalledWith('2026/12/life-index_2026-12-24_001');
    expect(screen.getByTestId('delete-recoverable-note')).toBeInTheDocument();
    expect(screen.getByText('1 moving')).toBeInTheDocument();
    expect(screen.getByText(/shared\.jpg — shared \(1\)/)).toBeInTheDocument();
    expect(screen.getByText('1 refs')).toBeInTheDocument();

    const holdBtn = screen.getByTestId('delete-hold-confirm-button');

    // Early release cancels without deleting
    fireEvent.pointerDown(holdBtn, { button: 0, pointerType: 'mouse' });
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    fireEvent.pointerUp(holdBtn);
    expect(mockDeleteMutateAsync).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('deleteHoldReleasedEarly');

    // Full hold commits with exact preview sha256
    fireEvent.pointerDown(holdBtn, { button: 0, pointerType: 'mouse' });
    await act(async () => {
      vi.advanceTimersByTime(DELETE_HOLD_DURATION_MS + 60);
      await Promise.resolve();
    });

    expect(mockDeleteMutateAsync).toHaveBeenCalledWith({
      id: '2026/12/life-index_2026-12-24_001',
      expectedSha256: 'sha-v1',
    });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it('requires fresh re-preview on JOURNAL_CONTENT_CHANGED and never auto-retries', async () => {
    mockPreviewMutateAsync
      .mockResolvedValueOnce(makePreview({ file_sha256: 'sha-old' }))
      .mockResolvedValueOnce(makePreview({ file_sha256: 'sha-fresh' }));
    mockDeleteMutateAsync
      .mockRejectedValueOnce(Object.assign(new Error('changed'), { code: 'JOURNAL_CONTENT_CHANGED' }))
      .mockResolvedValueOnce({ rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md', applied: true });
    const onDeleted = vi.fn();

    render(
      <DeleteEntryDialog
        open
        entryId="2026/12/life-index_2026-12-24_001"
        entryTitle="Winter Walk"
        onClose={vi.fn()}
        onDeleted={onDeleted}
        onAlreadyDeleted={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const holdBtn = screen.getByTestId('delete-hold-confirm-button');
    fireEvent.keyDown(holdBtn, { key: ' ' });
    await act(async () => {
      vi.advanceTimersByTime(DELETE_HOLD_DURATION_MS + 60);
      await Promise.resolve();
    });

    expect(mockDeleteMutateAsync).toHaveBeenCalledTimes(1);
    expect(mockDeleteMutateAsync).toHaveBeenCalledWith({
      id: '2026/12/life-index_2026-12-24_001',
      expectedSha256: 'sha-old',
    });
    expect(holdBtn).toBeDisabled();

    const repreviewBtn = screen.getByTestId('delete-repreview-button');
    fireEvent.click(repreviewBtn);
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockPreviewMutateAsync).toHaveBeenCalledTimes(2);
    expect(holdBtn).not.toBeDisabled();

    fireEvent.keyDown(holdBtn, { key: 'Enter' });
    await act(async () => {
      vi.advanceTimersByTime(DELETE_HOLD_DURATION_MS + 60);
      await Promise.resolve();
    });

    expect(mockDeleteMutateAsync).toHaveBeenLastCalledWith({
      id: '2026/12/life-index_2026-12-24_001',
      expectedSha256: 'sha-fresh',
    });
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it('treats JOURNAL_ALREADY_DELETED as already completed', async () => {
    mockPreviewMutateAsync.mockRejectedValue(
      Object.assign(new Error('already deleted'), {
        code: 'JOURNAL_ALREADY_DELETED',
        details: { deleted_at: '2026-12-24T12:00:00Z' },
      }),
    );
    const onAlreadyDeleted = vi.fn();

    render(
      <DeleteEntryDialog
        open
        entryId="2026/12/life-index_2026-12-24_001"
        entryTitle="Winter Walk"
        onClose={vi.fn()}
        onDeleted={vi.fn()}
        onAlreadyDeleted={onAlreadyDeleted}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    expect(onAlreadyDeleted).toHaveBeenCalledWith({ deleted_at: '2026-12-24T12:00:00Z' });
  });

  it('cancels hold on window blur, visibilitychange, and background timer sleep jump', async () => {
    mockPreviewMutateAsync.mockResolvedValue(makePreview());
    mockDeleteMutateAsync.mockResolvedValue({ applied: true });
    const onDeleted = vi.fn();

    render(
      <DeleteEntryDialog
        open
        entryId="2026/12/life-index_2026-12-24_001"
        entryTitle="Winter Walk"
        onClose={vi.fn()}
        onDeleted={onDeleted}
        onAlreadyDeleted={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const holdBtn = screen.getByTestId('delete-hold-confirm-button');

    // 1. Window blur mid-hold must abort immediately and never commit
    fireEvent.pointerDown(holdBtn, { button: 0, pointerType: 'mouse' });
    await act(async () => {
      vi.advanceTimersByTime(500);
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(DELETE_HOLD_DURATION_MS + 200);
      await Promise.resolve();
    });
    expect(mockDeleteMutateAsync).not.toHaveBeenCalled();

    // 2. Document becoming hidden mid-hold must abort immediately
    const hiddenSpy = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    try {
      fireEvent.pointerDown(holdBtn, { button: 0, pointerType: 'mouse' });
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        vi.advanceTimersByTime(DELETE_HOLD_DURATION_MS + 200);
        await Promise.resolve();
      });
      expect(mockDeleteMutateAsync).not.toHaveBeenCalled();
    } finally {
      hiddenSpy.mockRestore();
    }

    // 3. Background sleep/throttle jump (>250ms in one tick) must abort instead of completing
    fireEvent.pointerDown(holdBtn, { button: 0, pointerType: 'mouse' });
    await act(async () => {
      vi.advanceTimersByTime(200);
      vi.setSystemTime(Date.now() + 2000);
      vi.advanceTimersByTime(48);
      await Promise.resolve();
    });
    expect(mockDeleteMutateAsync).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('ignores stale delete completion when entryId changes or dialog closes mid-request', async () => {
    mockPreviewMutateAsync.mockResolvedValue(makePreview());
    let resolveDelete!: (value: unknown) => void;
    mockDeleteMutateAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveDelete = resolve;
        }),
    );
    const onDeleted = vi.fn();

    const { rerender } = render(
      <DeleteEntryDialog
        open
        entryId="2026/12/life-index_2026-12-24_001"
        entryTitle="Entry A"
        onClose={vi.fn()}
        onDeleted={onDeleted}
        onAlreadyDeleted={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.pointerDown(screen.getByTestId('delete-hold-confirm-button'), {
      button: 0,
      pointerType: 'mouse',
    });
    await act(async () => {
      vi.advanceTimersByTime(DELETE_HOLD_DURATION_MS + 60);
    });
    expect(mockDeleteMutateAsync).toHaveBeenCalledTimes(1);

    // Switch entry before in-flight delete resolves
    rerender(
      <DeleteEntryDialog
        open
        entryId="2026/12/life-index_2026-12-25_001"
        entryTitle="Entry B"
        onClose={vi.fn()}
        onDeleted={onDeleted}
        onAlreadyDeleted={vi.fn()}
      />,
    );

    await act(async () => {
      resolveDelete({ rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md', applied: true });
      await Promise.resolve();
    });

    expect(onDeleted).not.toHaveBeenCalled();
  });

  it('manages dialog focus, traps Tab, restores focus on close, and blocks context menu', async () => {
    mockPreviewMutateAsync.mockResolvedValue(makePreview());
    const trigger = document.createElement('button');
    trigger.textContent = 'Open Delete';
    document.body.appendChild(trigger);
    trigger.focus();

    const { rerender, unmount } = render(
      <DeleteEntryDialog
        open
        entryId="2026/12/life-index_2026-12-24_001"
        entryTitle="Winter Walk"
        onClose={vi.fn()}
        onDeleted={vi.fn()}
        onAlreadyDeleted={vi.fn()}
      />,
    );

    await act(async () => {
      await Promise.resolve();
    });

    const cancelBtn = screen.getByRole('button', { name: 'cancelEdit' });
    const holdBtn = screen.getByTestId('delete-hold-confirm-button');
    expect(document.activeElement).toBe(cancelBtn);

    // Context menu on hold button is prevented for touch long-press safety
    const ctxEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    holdBtn.dispatchEvent(ctxEvent);
    expect(ctxEvent.defaultPrevented).toBe(true);

    // Shift+Tab from first focusable wraps to last (hold button)
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(holdBtn);

    // Tab from last focusable wraps back to cancel button
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(cancelBtn);

    // Closing dialog restores focus to trigger
    rerender(
      <DeleteEntryDialog
        open={false}
        entryId="2026/12/life-index_2026-12-24_001"
        entryTitle="Winter Walk"
        onClose={vi.fn()}
        onDeleted={vi.fn()}
        onAlreadyDeleted={vi.fn()}
      />,
    );
    expect(document.activeElement).toBe(trigger);

    unmount();
    trigger.remove();
  });
});
