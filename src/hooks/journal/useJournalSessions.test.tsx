import { createContext, useContext, type ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEntryTaskGuard } from './useEntryTaskGuard';
import { useJournalDeleteFlow } from './useJournalDeleteFlow';
import { useJournalEditSession } from './useJournalEditSession';
import { useJournalReviewSession } from './useJournalReviewSession';
import type { JournalDetail } from '@/lib/api-client';

const mutations = vi.hoisted(() => ({
  update: vi.fn(),
  confirm: vi.fn(),
  restore: vi.fn(),
}));

vi.mock('@/hooks/useJournals', () => ({
  useUpdateJournal: () => ({ mutateAsync: mutations.update, isPending: false }),
  useConfirmJournal: () => ({ mutateAsync: mutations.confirm, isPending: false }),
  useRestoreJournal: () => ({ mutateAsync: mutations.restore, isPending: false }),
  useCanDeleteJournal: () => true,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key, lang: 'en' }),
}));

// The router builds a Request with jsdom's AbortSignal, which undici rejects.
const NativeRequest = globalThis.Request;
vi.stubGlobal('Request', class TestRequest extends NativeRequest {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(input, init ? { ...init, signal: undefined } : undefined);
  }
});

const ID = '2026/04/life-index_2026-04-19_001';
const journal = {
  id: ID,
  title: 'Original title',
  date: '2026-04-19',
  content: 'Original content.',
  abstract: null,
  topics: [],
  moods: [],
  people: [],
  location: null,
  weather: null,
  project: null,
  links: [],
  wordCount: 2,
  attachments: [
    { relPath: 'attachments/2026/04/photo.jpg', filename: 'photo.jpg', contentType: 'image/jpeg', sizeBytes: 1 },
  ],
} as unknown as JournalDetail;

const SlotContext = createContext<ReactNode>(null);
function Slot() {
  return <>{useContext(SlotContext)}</>;
}

function renderInRouter<Result>(hook: () => Result, initialEntry = `/journal/${ID}`) {
  const router = createMemoryRouter([{ path: '*', element: <Slot /> }], {
    initialEntries: [initialEntry],
  });
  const view = renderHook(hook, {
    wrapper: ({ children }) => (
      <SlotContext.Provider value={children}>
        <RouterProvider router={router} />
      </SlotContext.Provider>
    ),
  });
  return { ...view, router };
}

const entryAccess = () => ({
  id: ID,
  journal,
  refetch: vi.fn().mockResolvedValue({ data: journal, error: null }),
  adoptCanonical: vi.fn(),
});

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
});

describe('useEntryTaskGuard', () => {
  it('stays true across query changes and turns false on another page', async () => {
    const { result, router } = renderInRouter(() => useEntryTaskGuard());
    const stillHere = result.current();

    await act(async () => {
      await router.navigate(`/journal/${ID}?mode=edit`);
    });
    expect(stillHere()).toBe(true);

    await act(async () => {
      await router.navigate('/recall');
    });
    expect(stillHere()).toBe(false);
  });

  it('turns false once the view is gone', () => {
    const { result, unmount } = renderInRouter(() => useEntryTaskGuard());
    const stillHere = result.current();
    expect(stillHere()).toBe(true);
    unmount();
    expect(stillHere()).toBe(false);
  });
});

describe('useJournalEditSession', () => {
  it('stages changes on a draft and saves exactly those', async () => {
    const access = entryAccess();
    const { result } = renderInRouter(
      () => useJournalEditSession({ ...access, editModeRequested: true }),
      `/journal/${ID}?mode=edit`,
    );
    expect(result.current.isEditing).toBe(true);
    expect(result.current.formProps?.canSave).toBe(false);

    act(() => result.current.formProps!.onRemoveAttachment(0));
    expect(result.current.formProps?.attachments).toEqual([]);
    expect(result.current.formProps?.canSave).toBe(true);

    await act(async () => result.current.formProps!.onSave());

    expect(mutations.update).toHaveBeenCalledWith({
      id: ID,
      data: { removeAttachments: ['attachments/2026/04/photo.jpg'] },
    });
    expect(access.adoptCanonical).toHaveBeenCalledWith(journal);
    expect(result.current.isEditing).toBe(false);
    expect(result.current.savedNotice).toBe(true);
  });

  it('refuses a title over the limit and keeps the draft', async () => {
    const access = entryAccess();
    const { result } = renderInRouter(
      () => useJournalEditSession({ ...access, editModeRequested: true }),
      `/journal/${ID}?mode=edit`,
    );
    act(() => result.current.formProps!.onChange('title', 'a'.repeat(21)));
    await act(async () => result.current.formProps!.onSave());

    expect(result.current.formProps?.error).toBe('saveTitleTooLong');
    expect(result.current.formProps?.draft.title).toBe('a'.repeat(21));
    expect(mutations.update).not.toHaveBeenCalled();
  });
});

describe('useJournalReviewSession', () => {
  it('restores the picks, confirms them as canonical paths and then forgets them', async () => {
    const picked = 'Journals\\2026\\04\\other.md';
    sessionStorage.setItem(`li-review-selection:${ID}`, JSON.stringify([picked, 7]));
    const access = entryAccess();
    const { result, router } = renderInRouter(
      () => useJournalReviewSession(access),
      `/journal/${ID}?review=1`,
    );
    expect(result.current.selected).toEqual([picked]);

    await act(async () => result.current.confirm());

    expect(mutations.confirm).toHaveBeenCalledWith({
      id: ID,
      data: { related_entries: ['Journals/2026/04/other.md'] },
    });
    expect(sessionStorage.length).toBe(0);
    expect(router.state.location.search).toBe('');
  });
});

describe('useJournalDeleteFlow', () => {
  const deleted = { rel_path: `Journals/${ID}.md`, index_status: 'degraded' } as never;

  it('shows the outcome of a delete and restores in place', async () => {
    mutations.restore.mockResolvedValue({ missing_attachments: ['a.jpg'] });
    const access = entryAccess();
    const { result } = renderInRouter(() => useJournalDeleteFlow(access));

    act(() => result.current.openDialog());
    act(() => result.current.completeDelete(deleted));
    expect(result.current.isDialogOpen).toBe(false);
    expect(result.current.deletedOutcome).toMatchObject({ title: 'Original title', indexDegraded: true });

    await act(async () => result.current.restore(result.current.deletedOutcome!.relPath));

    expect(mutations.restore).toHaveBeenCalledWith({ id: `Journals/${ID}.md` });
    expect(access.adoptCanonical).toHaveBeenCalledWith(journal);
    expect(result.current.deletedOutcome).toBeNull();
    expect(result.current.restoredHasWarnings).toBe(true);
  });

  it('drops a restore that finishes after the reader moved on', async () => {
    let finishRestore: (value: unknown) => void = () => undefined;
    mutations.restore.mockReturnValue(new Promise((resolve) => { finishRestore = resolve; }));
    const access = entryAccess();
    const { result, router } = renderInRouter(() => useJournalDeleteFlow(access));

    let restoring: Promise<void> = Promise.resolve();
    act(() => {
      restoring = result.current.restore(`Journals/${ID}.md`);
    });
    await act(async () => {
      await router.navigate('/recall');
    });
    await act(async () => {
      finishRestore({});
      await restoring;
    });

    expect(access.refetch).not.toHaveBeenCalled();
    expect(access.adoptCanonical).not.toHaveBeenCalled();
  });

  it('preserves restore warnings when the automatic post-restore refetch fails and a manual retry succeeds', async () => {
    mutations.restore.mockResolvedValue({
      missing_attachments: ['a.jpg'],
      index_status: 'degraded',
    });
    const access = entryAccess();
    access.refetch
      .mockRejectedValueOnce(new Error('transient read error'))
      .mockResolvedValueOnce({ data: journal, error: null });
    const { result } = renderInRouter(() => useJournalDeleteFlow(access));

    await act(async () => result.current.restore(`Journals/${ID}.md`));
    expect(result.current.restoreRefreshFailed).toBe(true);
    expect(result.current.restoredNotice).toBeNull();

    await act(async () => result.current.retryRestoreReload());
    expect(result.current.restoreRefreshFailed).toBe(false);
    expect(result.current.restoredNotice).toEqual({
      missingAttachments: ['a.jpg'],
      indexDegraded: true,
    });
    expect(result.current.restoredHasWarnings).toBe(true);
  });
});
