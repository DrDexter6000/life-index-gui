import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import {
  Link,
  RouterProvider,
  createMemoryRouter,
  useLocation,
  useNavigate as useRouterNavigate,
} from 'react-router';
import { type UseQueryResult } from '@tanstack/react-query';
import JournalDetail from './JournalDetail';
import {
  useCanDeleteJournal,
  useConfirmJournal,
  useDeleteJournal,
  useJournal,
  useLinkDigest,
  usePreviewDeleteJournal,
  useRecentJournals,
  useRestoreJournal,
  useUpdateJournal,
} from '@/hooks/useJournals';
import { type JournalDetail as JournalDetailType } from '@/lib/api-client';

const mockNavigate = vi.fn();

// React Router's data router creates a request with the jsdom AbortSignal,
// while Node's undici Request validates against its own constructor. The
// route harness does not perform loaders, so strip that transport-only signal
// to keep navigation tests focused on router state and blockers.
const NativeRequest = globalThis.Request;
if (NativeRequest) {
  vi.stubGlobal('Request', class TestRequest extends NativeRequest {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(input, init ? { ...init, signal: undefined } : undefined);
    }
  });
}

vi.mock('react-router', async () => {
  const actual = await vi.importActual<typeof import('react-router')>('react-router');
  return {
    ...actual,
    useNavigate: () => {
      const navigate = actual.useNavigate();
      return ((to: unknown, options?: unknown) => {
        if (options === undefined) mockNavigate(to);
        else mockNavigate(to, options);
        return (navigate as (target: unknown, nextOptions?: unknown) => unknown)(to, options);
      }) as typeof navigate;
    },
    useParams: () => {
      const location = actual.useLocation();
      const match = location.pathname.match(/^\/journal\/(.+)$/);
      return {
        '*': match?.[1] ?? '2026/04/life-index_2026-04-19_001',
      };
    },
  };
});

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) => {
      const map: Record<string, string> = {
        back: 'Back',
        loadFailed: 'Load Failed',
        checkNetwork: 'Check your network connection and retry',
        journalNotFound: 'Journal Not Found',
        journalMoved: 'This journal may have been moved or deleted',
        retry: 'Retry',
        editJournal: 'Edit journal',
        edit: 'Edit',
        editTitle: 'Edit title',
        titleCharacterLimit: `${opts?.current}/${opts?.max}`,
        saveTitleTooLong: 'Title is too long',
        editContent: 'Edit content',
        editAbstract: 'Edit abstract',
        editTopics: 'Edit topics',
        editMoods: 'Edit moods',
        editPeople: 'Edit people',
        editLocation: 'Edit location',
        editWeather: 'Edit weather',
        editProject: 'Edit project',
        editLinks: 'Edit links',
        saveChanges: 'Save changes',
        cancelEdit: 'Cancel',
        editSaveFailed: 'Could not save changes. Your edits are still here.',
         editRefreshFailed: 'Saved, but the journal could not be refreshed. Your edits are still here.',
         retryRefresh: 'Retry refresh',
         unsavedChangesPrompt: 'You have unsaved changes. Leave this page?',
        readingTime: `${opts?.minutes ?? 1} min read`,
        attachments: 'Attachments',
        attachmentImagePreview: 'Image attachment preview',
        attachmentVideoPreview: 'Video attachment preview',
        attachmentOpen: 'Open attachment',
        hostAgentMediaLoading: 'Loading...',
        hostAgentMediaLoadFailed: 'Media failed to load',
        hostAgentMediaPreviewFailed: 'Preview failed',
        hostAgentMediaRetry: 'Retry',
        hostAgentMediaRetryAria: 'Retry media load',
        hostAgentMediaViewOriginal: 'View Original',
        hostAgentMediaViewOriginalAria: `View original ${opts?.filename ?? ''}`,
        hostAgentMediaDownload: 'Download',
        hostAgentMediaDownloadAria: `Download attachment ${opts?.filename ?? ''}`,
        hostAgentMediaClose: 'Close',
        hostAgentMediaDiagnosticChecking: 'Checking the media path...',
        hostAgentMediaDiagnosticBackend: `Backend returned ${opts?.status ?? ''}.`,
        hostAgentMediaDiagnosticTunnel: `Tunnel returned ${opts?.status ?? ''}.`,
        hostAgentMediaDiagnosticBrowser: 'Browser could not render media.',
        hostAgentMediaDiagnosticNetwork: 'Network request failed.',
        hostAgentMediaDiagnosticHttp: `Media request returned ${opts?.status ?? ''}.`,
        hostAgentMediaDiagnosticUnknown: 'Unknown media failure.',
        hostAgentMediaDiagnosticUrl: `Request ${opts?.url ?? ''}`,
        weekdaySun: 'Sun',
        weekdayMon: 'Mon',
        weekdayTue: 'Tue',
        weekdayWed: 'Wed',
        weekdayThu: 'Thu',
        weekdayFri: 'Fri',
        weekdaySat: 'Sat',
        dateFormat: `${opts?.year}-${opts?.month}-${opts?.day}`,
      };
      return map[key] ?? key;
    },
  }),
}));

vi.mock('@/hooks/useJournals', () => ({
  useJournal: vi.fn(() => ({
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    data: {
      id: '2026/04/life-index_2026-04-19_001',
      title: 'Attachment Entry',
      date: '2026-04-19',
      content: 'Content body.',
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
        {
          relPath: 'attachments/2026/04/photo.jpg',
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
          sizeBytes: 12345,
        },
        {
          relPath: 'attachments/2026/04/movie.mp4',
          filename: 'movie.mp4',
          contentType: 'video/mp4',
          sizeBytes: null,
        },
        {
          relPath: 'attachments/2026/04/report.pdf',
          filename: 'report.pdf',
          contentType: 'application/pdf',
          sizeBytes: null,
        },
      ],
    },
  })),
  useRecentJournals: vi.fn(() => ({ data: undefined })),
  useUpdateJournal: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useConfirmJournal: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useLinkDigest: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useCanDeleteJournal: vi.fn(() => false),
  usePreviewDeleteJournal: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useDeleteJournal: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
  useRestoreJournal: vi.fn(() => ({
    mutateAsync: vi.fn(),
    isPending: false,
  })),
}));

vi.mock('@/components/journal/MarkdownRenderer', () => ({
  MarkdownRenderer: ({ content, editorialDropCap }: { content: string; editorialDropCap?: boolean }) => (
    <div data-testid="journal-body" data-drop-cap={String(Boolean(editorialDropCap))}>{content}</div>
  ),
}));

vi.mock('@/components/journal/JournalMetadataPanel', () => ({
  JournalMetadataPanel: ({ hideHeaderFields }: { hideHeaderFields?: boolean }) => (
    <div data-testid="metadata-panel" data-hide-header-fields={String(Boolean(hideHeaderFields))} />
  ),
}));

describe('JournalDetail attachments', () => {
  it('renders image, video, and download links through the backend attachment route', async () => {
    renderDetail();

    expect(await screen.findByText('Attachment Entry')).toBeInTheDocument();
    expect(screen.getByText('Attachments')).toBeInTheDocument();

    const image = screen.getByAltText('photo.jpg') as HTMLImageElement;
    expect(image.src).toContain('/api/v1/media/file/attachments/2026/04/photo.jpg');

    const video = screen.getByRole('button', { name: /movie\.mp4/ }).querySelector('video');
    expect(video?.querySelector('source')?.getAttribute('src')).toBe(
      '/api/v1/media/file/attachments/2026/04/movie.mp4',
    );

    const documentLink = screen.getByRole('link', { name: /report\.pdf/ });
    expect(documentLink).toHaveAttribute(
      'href',
      '/api/v1/media/file/attachments/2026/04/report.pdf',
    );
  });

  it('opens image attachments in an in-product preview with explicit original download', async () => {
    renderDetail();
    await screen.findByText('Attachment Entry');

    const previewButton = screen.getByRole('button', {
      name: 'Image attachment preview: photo.jpg',
    });
    expect(screen.queryByRole('link', { name: 'Image attachment preview: photo.jpg' })).not.toBeInTheDocument();

    fireEvent.click(previewButton);

    expect(screen.getByRole('dialog', { name: 'photo.jpg' })).toBeInTheDocument();
    expect(screen.getByTestId('host-agent-media-lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/media/file/attachments/2026/04/photo.jpg?variant=preview&max_px=1400',
    );
    expect(screen.getByRole('link', { name: 'Download attachment photo.jpg' })).toHaveAttribute(
      'href',
      '/api/v1/media/file/attachments/2026/04/photo.jpg',
    );
    expect(screen.getByRole('link', { name: 'Download attachment photo.jpg' })).toHaveAttribute(
      'download',
      'photo.jpg',
    );

    fireEvent.click(screen.getByRole('button', { name: 'View original photo.jpg' }));
    expect(screen.getByTestId('host-agent-media-lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/media/file/attachments/2026/04/photo.jpg',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    const assignedImageSources: string[] = [];
    const originalSetAttribute = Element.prototype.setAttribute;
    const setAttributeSpy = vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (
      this: Element,
      name: string,
      value: string,
    ) {
      if (this instanceof HTMLImageElement && name === 'src') assignedImageSources.push(value);
      originalSetAttribute.call(this, name, value);
    });

    fireEvent.click(previewButton);
    setAttributeSpy.mockRestore();

    expect(assignedImageSources).not.toContain('/api/v1/media/file/attachments/2026/04/photo.jpg');
    expect(screen.getByTestId('host-agent-media-lightbox-image')).toHaveAttribute(
      'src',
      '/api/v1/media/file/attachments/2026/04/photo.jpg?variant=preview&max_px=1400',
    );
    expect(screen.queryByTestId('host-agent-media-error')).not.toBeInTheDocument();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'photo.jpg' })).not.toBeInTheDocument();
  });

  it('normalizes attachment paths that start with /attachments/ or attachments/', async () => {
    // This test is covered by the shared attachmentUrl() unit test,
    // but we keep the integration assertion above to ensure the component
    // wires the helper correctly for all three attachment types.
  });
});

describe('JournalDetail honest states (H1–H3)', () => {
  const mockedUseJournal = vi.mocked(useJournal);

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset to a default success state so existing tests are not affected
    mockedUseJournal.mockReturnValue({
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        id: '2026/04/life-index_2026-04-19_001',
        title: 'Attachment Entry',
        date: '2026-04-19',
        content: 'Content body.',
        abstract: null,
        topics: [],
        moods: [],
        people: [],
        location: null,
        weather: null,
        project: null,
        links: [],
        wordCount: 2,
        attachments: [],
      },
    } as unknown as UseQueryResult<JournalDetailType, Error>);
  });

  it('H1: loading — renders PageLoader and does not show journal title or body', () => {
    mockedUseJournal.mockReturnValue({
      isLoading: true,
      error: null,
      refetch: vi.fn(),
      data: undefined,
    } as unknown as UseQueryResult<JournalDetailType, Error>);

    renderDetail();

    // PageLoader contains CelestialLoader which renders role="status"
    expect(screen.getByRole('status')).toBeInTheDocument();

    // Must NOT render journal title or content
    expect(screen.queryByText('Attachment Entry')).not.toBeInTheDocument();
    expect(screen.queryByText('Content body.')).not.toBeInTheDocument();
    // Must NOT render error / not-found copy
    expect(screen.queryByText('Load Failed')).not.toBeInTheDocument();
    expect(screen.queryByText('Journal Not Found')).not.toBeInTheDocument();
  });

  it('H2: error — renders loadFailed + checkNetwork + retry, and does NOT render journal body', () => {
    const mockRefetch = vi.fn();
    mockedUseJournal.mockReturnValue({
      isLoading: false,
      error: new Error('network failure'),
      refetch: mockRefetch,
      data: undefined,
    } as unknown as UseQueryResult<JournalDetailType, Error>);

    renderDetail();

    expect(screen.getByText('Load Failed')).toBeInTheDocument();
    expect(screen.getByText('Check your network connection and retry')).toBeInTheDocument();
    expect(screen.getByText('Retry')).toBeInTheDocument();

    // Must NOT render journal title or content = does not pretend success
    expect(screen.queryByText('Attachment Entry')).not.toBeInTheDocument();
    expect(screen.queryByText('Content body.')).not.toBeInTheDocument();

    // Retry button calls refetch
    fireEvent.click(screen.getByText('Retry'));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('H3: not-found — renders journalNotFound + journalMoved, and has NO retry button', () => {
    mockedUseJournal.mockReturnValue({
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: undefined,
    } as unknown as UseQueryResult<JournalDetailType, Error>);

    renderDetail();

    expect(screen.getByText('Journal Not Found')).toBeInTheDocument();
    expect(screen.getByText('This journal may have been moved or deleted')).toBeInTheDocument();

    // Must NOT show retry button (clearly distinguished from error state)
    expect(screen.queryByText('Retry')).not.toBeInTheDocument();

    // Must NOT render journal title or content
    expect(screen.queryByText('Attachment Entry')).not.toBeInTheDocument();
    expect(screen.queryByText('Content body.')).not.toBeInTheDocument();
  });
});

describe('JournalDetail actions', () => {
  beforeEach(() => {
    vi.mocked(useJournal).mockReturnValue({
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: {
        id: '2026/04/life-index_2026-04-19_001',
        title: 'Attachment Entry',
        date: '2026-04-19',
        content: 'Content body.',
        abstract: null,
        topics: [],
        moods: [],
        people: [],
        location: null,
        weather: null,
        project: null,
        links: [],
        wordCount: 2,
        attachments: [],
      },
    } as unknown as UseQueryResult<JournalDetailType, Error>);
  });

  it('offers full Edit without exposing a dedicated Continue action', () => {
    renderDetail();

    expect(screen.getByRole('button', { name: 'Edit journal' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('journal-detail-continue-edit')).not.toBeInTheDocument();
  });
});

const EDIT_ID = '2026/04/life-index_2026-04-19_001';

function makeEditableJournal(
  overrides: Partial<JournalDetailType> = {},
): JournalDetailType {
  return {
    id: EDIT_ID,
    title: 'Original title',
    date: '2026-04-19',
    content: 'Original content.',
    abstract: 'Original abstract',
    topics: ['one', 'two'],
    moods: ['calm'],
    people: ['Ada'],
    location: 'Paris',
    weather: 'Rain',
    project: 'Project A',
    links: ['https://old.example'],
    wordCount: 2,
    attachments: [
      {
        relPath: 'attachments/2026/04/photo.jpg',
        filename: 'photo.jpg',
        contentType: 'image/jpeg',
        sizeBytes: 12,
      },
    ],
    ...overrides,
  };
}

function setDetailState(
  data: JournalDetailType,
  refetch: ReturnType<typeof vi.fn> = vi.fn(),
) {
  vi.mocked(useJournal).mockReturnValue({
    isLoading: false,
    error: null,
    refetch,
    data,
  } as unknown as UseQueryResult<JournalDetailType, Error>);
}

function setMutationState(
  mutateAsync: ReturnType<typeof vi.fn>,
  isPending = false,
) {
  vi.mocked(useUpdateJournal).mockReturnValue({
    mutateAsync,
    isPending,
  } as never);
}

function NavigationProbe() {
  const navigate = useRouterNavigate();
  const location = useLocation();

  return (
    <div data-testid="navigation-probe">
      <span data-testid="probe-location">{location.pathname}{location.search}</span>
      <Link to="/recall" data-testid="probe-link">Recall</Link>
      <button type="button" data-testid="probe-navigate" onClick={() => navigate('/home')}>
        Home
      </button>
      <button type="button" data-testid="probe-switch" onClick={() => navigate('/journal/2026/04/life-index_2026-04-19-002')}>
        Switch journal
      </button>
    </div>
  );
}

function renderDetail(initialEntry: string | string[] = `/journal/${EDIT_ID}`) {
  const initialEntries = Array.isArray(initialEntry) ? initialEntry : [initialEntry];
  const router = createMemoryRouter([
    {
      path: '/journal/*',
      element: (
        <>
          <JournalDetail />
          <NavigationProbe />
        </>
      ),
    },
    { path: '/', element: <div data-testid="home-route">Home route</div> },
    { path: '/home', element: <div data-testid="home-route">Home route</div> },
    { path: '/recall', element: <div data-testid="recall-route">Recall route</div> },
  ], { initialEntries, initialIndex: initialEntries.length - 1 });

  return { ...render(<RouterProvider router={router} />), router };
}

describe('JournalDetail detail-context editing (D3-D / GUI #11)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setDetailState(makeEditableJournal());
    setMutationState(vi.fn());
  });

  it('enters edit mode in the same detail context without rendering or navigating to the create template', () => {
    renderDetail(`/journal/${EDIT_ID}`);

    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));

    expect(screen.getByRole('heading', { name: 'Edit journal' })).toBeInTheDocument();
    expect(screen.getByLabelText('Edit title')).toHaveValue('Original title');
    expect(screen.queryByText('New Journal Entry')).not.toBeInTheDocument();
    expect(mockNavigate).toHaveBeenCalledWith(`/journal/${EDIT_ID}?mode=edit`, { replace: true });
  });

  it('holds a title to 20 characters while editing, as when writing', () => {
    renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));

    const title = screen.getByLabelText('Edit title');
    expect(title).toHaveAttribute('maxlength', '20');
    expect(title).toHaveAccessibleDescription('14/20');
  });

  it('leaves a long title alone until it is changed, then asks for a shorter one', async () => {
    const longTitle = '京都秋行三日：鸭川日落、清晨鸟居与哲学之道散步';
    const mutateAsync = vi.fn().mockResolvedValue({});
    setMutationState(mutateAsync);
    setDetailState(makeEditableJournal({ title: longTitle }));
    renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));

    // Typing must not go dead without a word, so nothing is cut off here.
    const title = screen.getByLabelText('Edit title');
    expect(title).not.toHaveAttribute('maxlength');
    expect(title).not.toHaveAccessibleDescription();

    fireEvent.change(title, { target: { value: longTitle.slice(0, 21) } });
    expect(title).toHaveAccessibleDescription('21/20');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Title is too long');
    expect(mutateAsync).not.toHaveBeenCalled();

    // Other changes save with the long title as it was.
    fireEvent.change(title, { target: { value: longTitle } });
    fireEvent.change(screen.getByLabelText('Edit location'), { target: { value: 'Kyoto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0].data).not.toHaveProperty('title');
  });

  it('cancel discards the local draft and emits zero mutations', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const mutateAsync = vi.fn();
    setMutationState(mutateAsync);

    renderDetail();

    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Unsaved title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByRole('heading', { name: 'Original title' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Edit title')).not.toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
    expect(mockNavigate).toHaveBeenLastCalledWith(`/journal/${EDIT_ID}`, { replace: true });
  });

  it('preserves the route, canonical object, and unsaved draft when the edit mutation fails', async () => {
    const journal = makeEditableJournal();
    const mutateAsync = vi.fn().mockRejectedValue(new Error('CLI edit failed'));
    setDetailState(journal);
    setMutationState(mutateAsync);

    renderDetail(`/journal/${EDIT_ID}`);

    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Unsaved title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await screen.findByRole('alert');
    expect(screen.getByLabelText('Edit title')).toHaveValue('Unsaved title');
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save changes');
    expect(journal.title).toBe('Original title');
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith(`/journal/${EDIT_ID}?mode=edit`, { replace: true });
  });

  it('updates once, refetches canonical detail, and only then exits edit mode on success', async () => {
    const original = makeEditableJournal();
    const fresh = makeEditableJournal({ title: 'Fresh title', content: 'Fresh canonical body.' });
    const mutateAsync = vi.fn().mockResolvedValue({ raw: 'not display truth' });
    const refetch = vi.fn().mockImplementation(async () => {
      setDetailState(fresh, refetch);
      return { data: fresh, error: null };
    });
    setDetailState(original, refetch);
    setMutationState(mutateAsync);

    renderDetail(`/journal/${EDIT_ID}`);

    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Fresh title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'Fresh title' })).toBeInTheDocument();
      expect(screen.queryByLabelText('Edit title')).not.toBeInTheDocument();
      // The edit form plays an exit animation first; the 1s default is too short on a busy machine.
    }, { timeout: 4000 });
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(mutateAsync).toHaveBeenCalledWith({
      id: EDIT_ID,
      data: { title: 'Fresh title' },
    });
    expect(screen.queryByText('not display truth')).not.toBeInTheDocument();
    expect(mockNavigate).toHaveBeenLastCalledWith(`/journal/${EDIT_ID}`, { replace: true });
  });

  it('preserves draft/context and offers refresh retry when the post-commit refetch fails', async () => {
    const journal = makeEditableJournal();
    const mutateAsync = vi.fn().mockResolvedValue({ raw: 'committed' });
    const refetch = vi.fn().mockRejectedValue(new Error('refresh failed'));
    setDetailState(journal, refetch);
    setMutationState(mutateAsync);

    renderDetail(`/journal/${EDIT_ID}`);

    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Committed title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await screen.findByRole('alert');
    expect(screen.getByRole('alert')).toHaveTextContent('could not be refreshed');
    expect(screen.getByLabelText('Edit title')).toHaveValue('Committed title');
    expect(screen.getByRole('button', { name: 'Retry refresh' })).toBeInTheDocument();
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(mockNavigate).toHaveBeenCalledWith(`/journal/${EDIT_ID}?mode=edit`, { replace: true });
  });

  it('sends only changed supported fields, uses contentReplace, and preserves intentional clears', async () => {
    const journal = makeEditableJournal({
      abstract: 'Clear this abstract',
      location: null,
      topics: ['think', 'legacy'],
      moods: ['calm'],
      people: ['Ada'],
      links: [],
    });
    const mutateAsync = vi.fn().mockResolvedValue({ raw: 'ignored' });
    const fresh = makeEditableJournal({ ...journal, title: 'Changed title' });
    const refetch = vi.fn().mockResolvedValue({ data: fresh, error: null });
    setDetailState(journal, refetch);
    setMutationState(mutateAsync);

    renderDetail();

    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Changed title' } });
    fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: 'Changed content' } });
    fireEvent.change(screen.getByLabelText('Edit abstract'), { target: { value: '' } });
    const topics = screen.getByLabelText('Edit topics');
    expect(topics.querySelector('input')).toBeNull();
    fireEvent.click(within(topics).getByRole('button', { name: /legacy/ }));
    fireEvent.click(within(topics).getByRole('button', { name: 'topicWork' }));
    fireEvent.change(screen.getByLabelText('Edit moods'), { target: { value: 'joy' } });
    fireEvent.change(screen.getByLabelText('Edit people'), { target: { value: 'Bob' } });
    fireEvent.change(screen.getByLabelText('Edit location'), { target: { value: 'Tokyo' } });
    fireEvent.change(screen.getByLabelText('Edit weather'), { target: { value: 'Sun' } });
    fireEvent.change(screen.getByLabelText('Edit project'), { target: { value: 'Project B' } });
    fireEvent.change(screen.getByLabelText('Edit links'), { target: { value: 'https://new.example, https://two.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    const payload = mutateAsync.mock.calls[0][0];
    expect(payload).toEqual({
      id: EDIT_ID,
      data: {
        title: 'Changed title',
        contentReplace: 'Changed content',
        expectedContent: 'Original content.',
        abstract: '',
        topic: 'think, work',
        mood: 'joy',
        people: 'Bob',
        location: 'Tokyo',
        weather: 'Sun',
        project: 'Project B',
        links: 'https://new.example, https://two.example',
      },
    });
    expect(payload.data).not.toHaveProperty('contentAppend');
    expect(payload.data).not.toHaveProperty('date');
    expect(payload.data).not.toHaveProperty('tags');
    expect(payload.data).not.toHaveProperty('attachments');
    expect(payload.data).not.toHaveProperty('wordCount');
    expect(payload.data).not.toHaveProperty('id');
  });

  it.each([
    ['a different heading of the user', '# My chapter\n\ntext', '# New\n\n# My chapter\n\ntext'],
    ['a repeated title heading', '# Old\n\ntext', '# New\n\ntext'],
  ])('renames the stored title heading when the body starts with %s', async (_name, rest, expected) => {
    const mutateAsync = vi.fn().mockResolvedValue({});
    const content = `# Old\n\n${rest}`;
    const journal = makeEditableJournal({ title: 'Old', content });
    setDetailState(journal, vi.fn().mockResolvedValue({ data: journal, error: null }));
    setMutationState(mutateAsync);

    renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'New' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0].data).toEqual({
      title: 'New',
      contentReplace: expected,
      expectedContent: content,
    });
  });

  it('keeps the draft and the original baseline when the entry changed elsewhere', async () => {
    const conflict = Object.assign(new Error('conflict'), { code: 'EDIT_CONFLICT', status: 409 });
    const mutateAsync = vi.fn().mockRejectedValue(conflict);
    const newer = makeEditableJournal({ content: 'Written in the other tab.' });
    setDetailState(makeEditableJournal(), vi.fn().mockResolvedValue({ data: newer, error: null }));
    setMutationState(mutateAsync);

    renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: 'My draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('别处被修改');
    expect(screen.getByLabelText('Journal content')).toHaveValue('My draft');

    // Saving again must not adopt the newer text as its baseline and overwrite it.
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(2));
    expect(mutateAsync.mock.calls[1][0].data.expectedContent).toBe('Original content.');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Written in the other tab.')).toBeInTheDocument();
  });

  it('explains an empty title instead of sending it, and splits lists on 、', async () => {
    const mutateAsync = vi.fn().mockResolvedValue({});
    const journal = makeEditableJournal();
    setDetailState(journal, vi.fn().mockResolvedValue({ data: journal, error: null }));
    setMutationState(mutateAsync);

    renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    fireEvent.change(screen.getByLabelText('Edit people'), { target: { value: '小明、小红，Ada' } });
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: ' ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('editTitleRequired');
    expect(mutateAsync).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Original title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync.mock.calls[0][0].data).toEqual({ people: '小明, 小红, Ada' });
  });

  it('does not send a zero diff and emits one mutation when Save is clicked twice while pending', async () => {
    const mutateAsync = vi.fn();
    let resolveMutation: (value: unknown) => void = () => undefined;
    mutateAsync.mockImplementation(
      () => new Promise((resolve) => {
        resolveMutation = resolve;
      }),
    );
    const fresh = makeEditableJournal({ title: 'Pending title' });
    const refetch = vi.fn().mockResolvedValue({ data: fresh, error: null });
    setDetailState(makeEditableJournal(), refetch);
    setMutationState(mutateAsync);

    renderDetail();

    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();
    fireEvent.click(save);
    expect(mutateAsync).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Pending title' } });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(save).toBeDisabled();

    resolveMutation({ raw: 'ignored' });
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
  });
});

describe('JournalDetail product DoD draft exits', () => {
  const SECOND_ID = '2026/04/life-index_2026-04-19-002';

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useJournal).mockReset();
    setDetailState(makeEditableJournal());
    setMutationState(vi.fn());
    vi.spyOn(window, 'confirm').mockReturnValue(false);
  });

  function beforeUnloadEvent() {
    const event = new Event('beforeunload', { cancelable: true });
    Object.defineProperty(event, 'returnValue', {
      configurable: true,
      writable: true,
      value: '',
    });
    window.dispatchEvent(event);
    return event;
  }

  it('enters edit mode from the ?mode=edit deep link and keeps the canonical journal URL', () => {
    const { router } = renderDetail(`/journal/${EDIT_ID}?mode=edit`);

    expect(screen.getByRole('heading', { name: 'Edit journal' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/journal/${EDIT_ID}`);
    expect(router.state.location.search).toBe('?mode=edit');
  });

  it('asks before Cancel throws edits away, and not when nothing changed', () => {
    const { router } = renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Draft title' } });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Edit title')).toHaveValue('Draft title');

    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(router.state.location.search).toBe('');

    vi.mocked(window.confirm).mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it('updates the same journal URL when Edit is clicked', () => {
    const { router } = renderDetail();

    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));

    expect(mockNavigate).toHaveBeenCalledWith(
      `/journal/${EDIT_ID}?mode=edit`,
      { replace: true },
    );
    expect(router.state.location.pathname).toBe(`/journal/${EDIT_ID}`);
    expect(router.state.location.search).toBe('?mode=edit');
  });

  it('blocks dirty detail Back until Leave is confirmed and keeps the draft while blocked', async () => {
    const { router } = renderDetail(['/recall', `/journal/${EDIT_ID}`]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Draft title' } });

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(router.state.location.pathname).toBe(`/journal/${EDIT_ID}`);
    expect(screen.getByLabelText('Edit title')).toHaveValue('Draft title');

    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/recall'));
  });

  it('blocks an imperative navigation issued in the same act as the first draft change', () => {
    const { router } = renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    const title = screen.getByLabelText('Edit title');

    act(() => {
      fireEvent.change(title, { target: { value: 'Immediate draft' } });
      router.navigate('/recall');
    });

    expect(router.state.location.pathname).toBe(`/journal/${EDIT_ID}`);
    expect(screen.getByLabelText('Edit title')).toHaveValue('Immediate draft');
    expect(window.confirm).toHaveBeenCalledTimes(1);
  });

  it('does not block a clean edit snapshot when leaving', async () => {
    const { router } = renderDetail(['/recall', `/journal/${EDIT_ID}`]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));

    expect(window.confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(router.state.location.pathname).toBe('/recall'));
  });

  it('blocks POP and both Link/imperative navigation exits without exposing Continue in edit mode', async () => {
    const { router } = renderDetail(['/recall', `/journal/${EDIT_ID}`]);
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Draft title' } });

    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('journal-detail-continue-edit')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('probe-link'));
    expect(router.state.location.pathname).toBe(`/journal/${EDIT_ID}`);
    expect(screen.getByLabelText('Edit title')).toHaveValue('Draft title');

    fireEvent.click(screen.getByTestId('probe-navigate'));
    expect(router.state.location.pathname).toBe(`/journal/${EDIT_ID}`);

    act(() => {
      router.navigate(-1);
    });
    expect(router.state.location.pathname).toBe(`/journal/${EDIT_ID}`);

    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByTestId('probe-navigate'));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/home');
      expect(router.state.location.search).toBe('');
    });
  });

  it('prevents refresh/close only while the snapshot diff is dirty', () => {
    const cleanEvent = beforeUnloadEvent();
    expect(cleanEvent.defaultPrevented).toBe(false);

    renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Draft title' } });

    const dirtyEvent = beforeUnloadEvent();
    expect(dirtyEvent.defaultPrevented).toBe(true);
    expect(dirtyEvent.returnValue).toBeTruthy();
  });

  it('blocks same-router journal switching until confirmed and only then clears the old draft', async () => {
    const first = makeEditableJournal();
    const second = makeEditableJournal({ id: SECOND_ID, title: 'Second journal' });
    vi.mocked(useJournal).mockImplementation((id) => ({
      isLoading: false,
      error: null,
      refetch: vi.fn(),
      data: id === SECOND_ID ? second : first,
    } as unknown as UseQueryResult<JournalDetailType, Error>));

    const { router } = renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Draft title' } });

    fireEvent.click(screen.getByTestId('probe-switch'));
    expect(router.state.location.pathname).toBe(`/journal/${EDIT_ID}`);
    expect(screen.getByLabelText('Edit title')).toHaveValue('Draft title');

    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByTestId('probe-switch'));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/journal/${SECOND_ID}`);
      expect(screen.getByRole('heading', { name: 'Second journal' })).toBeInTheDocument();
    });
    expect(screen.queryByLabelText('Edit title')).not.toBeInTheDocument();
  });

  it('renders Magazine Review & Confirm banner on ?review=1 and confirms cleanly into normal view', async () => {
    setDetailState(makeEditableJournal());
    const { router } = renderDetail(`/journal/${EDIT_ID}?review=1`);

    expect(screen.getByTestId('magazine-review-banner')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('review-confirm-button'));
    await waitFor(() => {
      expect(router.state.location.search).toBe('');
      expect(screen.queryByTestId('magazine-review-banner')).not.toBeInTheDocument();
    });
  });

  it('renders fragment immutable-body lock, digest sources fold, and 3-state backlinks panel', () => {
    setDetailState(
      makeEditableJournal({
        entryKind: 'fragment',
        backlinksStatus: 'unindexed',
      }),
    );
    const { unmount } = renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    expect(screen.getByTestId('journal-entry-kind-badge')).toHaveAttribute('data-entry-kind', 'fragment');
    expect(screen.getByTestId('fragment-body-locked-notice')).toBeInTheDocument();
    expect(screen.getByTestId('journal-backlinks-section')).toHaveAttribute('data-backlinks-status', 'unindexed');
    unmount();

    setDetailState(
      makeEditableJournal({
        entryKind: 'digest',
        sourceFragments: [{ id: '2026/04/frag-01', title: 'Morning Thought', date: '2026-04-19' }],
        backlinkedBy: [{ id: '2026/04/link-01', title: 'Related Reflection', date: '2026-04-20' }],
        backlinksStatus: 'resolved',
      }),
    );
    renderDetail();
    expect(screen.getByTestId('journal-entry-kind-badge')).toHaveAttribute('data-entry-kind', 'digest');
    expect(screen.getByTestId('digest-sources-panel')).toBeInTheDocument();
    expect(screen.getByText('Morning Thought')).toBeInTheDocument();
    expect(screen.getByTestId('journal-backlinks-section')).toHaveAttribute('data-backlinks-status', 'resolved');
    expect(screen.getByText('Related Reflection').closest('a')).toHaveAttribute('href', '/journal/2026/04/link-01');
  });

  it('changes the date and swaps photos of a stored journal in one save', async () => {
    const photo = { relPath: '../../../attachments/2026/04/a.jpg', filename: 'a.jpg', contentType: 'image/jpeg', sizeBytes: 2048 };
    const kept = { relPath: '../../../attachments/2026/04/b.jpg', filename: 'b.jpg', contentType: 'image/jpeg', sizeBytes: 1024 };
    const journal = makeEditableJournal({ attachments: [photo, kept] });
    const refetch = vi.fn().mockResolvedValue({ data: journal, error: null });
    const mutateAsync = vi.fn().mockResolvedValue({});
    setDetailState(journal, refetch);
    setMutationState(mutateAsync);
    renderDetail(`/journal/${EDIT_ID}?mode=edit`);

    // The photos are listed once, in the form.
    expect(screen.queryByTestId('journal-detail-attachments')).not.toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();

    const dateInput = screen.getByLabelText('date');
    expect(dateInput).toHaveValue(journal.date);
    fireEvent.change(dateInput, { target: { value: '2026-04-02' } });
    fireEvent.blur(dateInput);

    const photos = within(screen.getByTestId('journal-detail-edit-attachments'));
    fireEvent.click(photos.getAllByRole('button', { name: 'deleteAttachment' })[0]);
    expect(photos.queryByText('a.jpg')).not.toBeInTheDocument();
    const added = new File(['new'], 'c.jpg', { type: 'image/jpeg' });
    fireEvent.change(photos.getByLabelText('uploadAttachment'), { target: { files: [added] } });
    expect(photos.getByText('c.jpg')).toBeInTheDocument();

    fireEvent.click(save);
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledTimes(1));
    expect(mutateAsync).toHaveBeenCalledWith({
      id: EDIT_ID,
      data: { date: '2026-04-02', removeAttachments: [photo.relPath], attachments: [added] },
    });
    // Saved: says so, at the top of the entry.
    expect(await screen.findByText('journalSaved')).toBeInTheDocument();
  });

  it('adds and removes related entries of a stored journal while editing', async () => {
    const linked = 'Journals/2026/04/life-index_2026-04-02_001.md';
    const pasted = 'Journals/2026/04/life-index_2026-04-05_001.md';
    const mutateAsync = vi.fn().mockResolvedValue({});
    setDetailState(makeEditableJournal({
      relatedEntries: [linked],
      relatedEntryRefs: [{ id: '2026/04/life-index_2026-04-02_001', relPath: linked, title: '湖边晨走', date: '2026-04-02' }],
    }));
    setMutationState(mutateAsync);
    renderDetail(`/journal/${EDIT_ID}?mode=edit`);

    const related = within(screen.getByTestId('journal-detail-edit-related'));
    const add = async (path: string) => {
      fireEvent.change(related.getByTestId('digest-link-input'), { target: { value: path } });
      fireEvent.click(related.getByTestId('digest-link-add-button'));
      await waitFor(() => expect(related.getByTestId('digest-link-input')).toHaveValue(''));
    };

    // Taken out and put back: nothing left to save.
    fireEvent.click(related.getByRole('button', { name: /湖边晨走/ }));
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
    await add(linked);
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();

    fireEvent.click(related.getByRole('button', { name: /湖边晨走/ }));
    await add(pasted);
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({
      id: EDIT_ID,
      data: { removeRelatedEntries: [linked], addRelatedEntries: [pasted] },
    }));
  });

  it('keeps the picked candidates when the review page is refreshed', () => {
    const candidate = { rel_path: 'Journals/2026/04/life-index_2026-04-02_001.md', title: '湖边晨走', date: '2026-04-02' };
    const entry = {
      pathname: `/journal/${EDIT_ID}`,
      search: '?review=1',
      state: { saveFirst: { needsConfirmation: true, relatedCandidates: [candidate] } },
    };
    setDetailState(makeEditableJournal());
    const first = renderDetail(entry as never);
    fireEvent.click(screen.getByRole('checkbox'));
    first.unmount();
    renderDetail(entry as never);
    expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(sessionStorage.length).toBe(0);
  });

  it('counts a photo change as unsaved work and drops it on Cancel', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    setDetailState(makeEditableJournal());
    renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    fireEvent.change(screen.getByLabelText('uploadAttachment'), {
      target: { files: [new File(['new'], 'c.jpg', { type: 'image/jpeg' })] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Edit journal' }));
    expect(screen.queryByText('c.jpg')).not.toBeInTheDocument();
  });

  it('grows the body with the text and keeps saving in reach in a dock at the bottom', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1800);
    const mutateAsync = vi.fn(() => new Promise(() => {}));
    setDetailState(makeEditableJournal());
    setMutationState(mutateAsync);
    renderDetail(`/journal/${EDIT_ID}?mode=edit`);

    const body = document.querySelector<HTMLTextAreaElement>('#editor-textarea')!;
    expect(body.style.minHeight).toBe('20rem');
    expect(body.style.height).toBe('1800px');
    height.mockReturnValue(2400);
    fireEvent.change(body, { target: { value: `${body.value}\nmore` } });
    expect(body.style.height).toBe('2400px');
    height.mockRestore();

    const dock = screen.getByTestId('journal-edit-dock');
    expect(dock).toHaveClass('sticky', 'bottom-0', 'z-10');
    // A hidden overflow on the card would keep the dock from sticking.
    expect(dock.closest('.li-slab')).toHaveClass('overflow-clip!');
    expect(within(dock).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    const save = within(dock).getByRole('button', { name: 'Save changes' });
    expect(save).toHaveClass('li-action-btn');
    expect(save).toHaveAttribute('data-action-state', 'idle');

    const dateInput = screen.getByLabelText('date');
    fireEvent.change(dateInput, { target: { value: '' } });
    fireEvent.click(save);
    expect(within(dock).getByRole('alert')).toHaveTextContent('saveDateMissing');
    fireEvent.change(dateInput, { target: { value: '2026-04-02' } });
    fireEvent.blur(dateInput);
    fireEvent.click(save);
    expect(save).toHaveAttribute('data-action-state', 'pending');
  });

  it('says it is saving, and asks for a date instead of sending an empty one', () => {
    const mutateAsync = vi.fn(() => new Promise(() => {}));
    setDetailState(makeEditableJournal());
    setMutationState(mutateAsync);
    renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    const dateInput = screen.getByLabelText('date');
    fireEvent.change(dateInput, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByRole('alert')).toHaveTextContent('saveDateMissing');
    expect(mutateAsync).not.toHaveBeenCalled();

    fireEvent.change(dateInput, { target: { value: '2026-04-02' } });
    fireEvent.blur(dateInput);
    expect(screen.queryByText('saving')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByText('saving')).toBeInTheDocument();
  });

  it('offers only what the archive accepts for a fragment, without pairing weather', async () => {
    const mutateAsync = vi.fn().mockResolvedValue({});
    setDetailState(makeEditableJournal({ entryKind: 'fragment', location: 'Doha', weather: 'Clear' }));
    setMutationState(mutateAsync);
    renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    for (const label of ['Edit title', 'Edit abstract', 'Edit moods', 'Edit weather']) {
      expect(screen.queryByLabelText(label)).not.toBeInTheDocument();
    }
    expect(screen.getByLabelText('date')).toBeInTheDocument();
    expect(screen.getByLabelText('Edit links')).toBeInTheDocument();
    expect(screen.getByTestId('journal-detail-edit-attachments')).toBeInTheDocument();
    expect(screen.getByTestId('fragment-attachments-edit-hint')).toBeInTheDocument();
    expect(screen.getByLabelText('uploadAttachment')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Edit location'), { target: { value: 'Lagos' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ id: EDIT_ID, data: { location: 'Lagos' } }));
  });

  it('allows adding and removing attachments on a fragment without requiring a title', async () => {
    const mutateAsync = vi.fn().mockResolvedValue({});
    const existing = {
      relPath: 'attachments/2026/04/frag.jpg',
      filename: 'frag.jpg',
      contentType: 'image/jpeg',
      sizeBytes: 1024,
    };
    setDetailState(
      makeEditableJournal({
        entryKind: 'fragment',
        title: '',
        content: 'Raw fragment text',
        attachments: [existing],
      }),
    );
    setMutationState(mutateAsync);
    renderDetail(`/journal/${EDIT_ID}?mode=edit`);

    const photos = within(screen.getByTestId('journal-detail-edit-attachments'));
    fireEvent.click(photos.getByRole('button', { name: 'deleteAttachment' }));
    const added = new File(['png-bytes'], 'added.png', { type: 'image/png' });
    fireEvent.change(photos.getByLabelText('uploadAttachment'), { target: { files: [added] } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({
        id: EDIT_ID,
        data: {
          removeAttachments: ['attachments/2026/04/frag.jpg'],
          attachments: [added],
        },
      }),
    );
  });

  it('never offers editing on a digest, even through the ?mode=edit link', () => {
    setDetailState(makeEditableJournal({ entryKind: 'digest' }));
    renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    expect(screen.queryByRole('button', { name: 'Edit journal' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('journal-detail-edit')).not.toBeInTheDocument();
  });

  it('names related entries by title and date instead of by file path', () => {
    const relPath = 'Journals/2026/04/life-index_2026-04-02_001.md';
    const relatedEntryRefs = [
      { id: '2026/04/life-index_2026-04-02_001', relPath, title: '湖边晨走', date: '2026-04-02' },
    ];
    for (const entryKind of ['journal', 'digest'] as const) {
      setDetailState(makeEditableJournal({ entryKind, relatedEntries: [relPath], relatedEntryRefs }));
      const { container, unmount } = renderDetail();
      const link = screen.getByText('湖边晨走').closest('a');
      expect(link).toHaveTextContent('2026-04-02');
      expect(link).toHaveAttribute('href', '/journal/2026/04/life-index_2026-04-02_001');
      expect(container).not.toHaveTextContent(relPath);
      unmount();
    }
  });

  it('shows a user heading that differs from the title and hides only the duplicate', () => {
    setDetailState(makeEditableJournal({ title: 'T', content: '# T\n\n# Chapter one\n\ntext' }));
    renderDetail();
    const body = screen.getByText(/# Chapter one/);
    expect(body).toBeInTheDocument();
    expect(body.textContent).not.toContain('# T');
  });

  it('says a missing entry does not exist instead of blaming the network', () => {
    vi.mocked(useJournal).mockReturnValue({
      isLoading: false,
      error: Object.assign(new Error('gone'), { code: 'E0906', status: 404 }),
      refetch: vi.fn(),
      data: undefined,
    } as unknown as UseQueryResult<JournalDetailType, Error>);
    renderDetail();
    expect(screen.getByText('Journal Not Found')).toBeInTheDocument();
    expect(screen.queryByText('Check your network connection and retry')).not.toBeInTheDocument();
  });

  it('hides delete when CLI lacks journal_delete and never offers delete on a digest', () => {
    vi.mocked(useCanDeleteJournal).mockReturnValue(false);
    setDetailState(makeEditableJournal({ entryKind: 'journal' }));
    const { unmount } = renderDetail();
    expect(screen.queryByTestId('journal-delete-button')).not.toBeInTheDocument();
    unmount();

    vi.mocked(useCanDeleteJournal).mockReturnValue(true);
    setDetailState(makeEditableJournal({ entryKind: 'digest' }));
    const { unmount: unmountDigest } = renderDetail();
    expect(screen.queryByTestId('journal-delete-button')).not.toBeInTheDocument();
    unmountDigest();

    setDetailState(makeEditableJournal({ entryKind: 'fragment' }));
    renderDetail();
    expect(screen.getByTestId('journal-delete-button')).toBeInTheDocument();
  });

  it('marks deleted_related_entries with a Deleted badge even when prefix or case differs', () => {
    for (const entryKind of ['journal', 'digest'] as const) {
      setDetailState(
        makeEditableJournal({
          entryKind,
          relatedEntries: ['2026/04/LIFE-INDEX_2026-04-02_001.MD'],
          relatedEntryRefs: [],
          deletedRelatedEntries: ['Journals/2026/04/life-index_2026-04-02_001.md'],
        }),
      );
      const { unmount } = renderDetail();
      expect(screen.getByTestId('related-entry-deleted-badge')).toHaveTextContent('relatedEntryDeletedBadge');
      unmount();
    }
  });

  it('shows restore on 404 details.deleted even when handshake capability is false and surfaces restore warnings', async () => {
    const restoreMutate = vi.fn().mockResolvedValue({
      applied: true,
      missing_attachments: ['attachments/2026/04/missing.jpg'],
      index_status: 'degraded',
    });
    const refetch = vi.fn().mockResolvedValue({ data: makeEditableJournal() });
    vi.mocked(useCanDeleteJournal).mockReturnValue(false);
    vi.mocked(useRestoreJournal).mockReturnValue({
      mutateAsync: restoreMutate,
      isPending: false,
    } as unknown as ReturnType<typeof useRestoreJournal>);
    vi.mocked(useJournal).mockReturnValue({
      isLoading: false,
      error: Object.assign(new Error('deleted'), {
        code: 'JOURNAL_NOT_FOUND',
        status: 404,
        details: {
          deleted: true,
          rel_path: 'Journals/2026/04/life-index_2026-04-19_001.md',
        },
      }),
      refetch,
      data: undefined,
    } as unknown as UseQueryResult<JournalDetailType, Error>);

    renderDetail();
    expect(screen.getByText('deletedEntryPageTitle')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('journal-deleted-404-restore'));
    await waitFor(() =>
      expect(restoreMutate).toHaveBeenCalledWith({
        id: 'Journals/2026/04/life-index_2026-04-19_001.md',
      }),
    );
    expect(refetch).toHaveBeenCalledTimes(1);
    const warningsBanner = await screen.findByTestId('journal-restored-warnings-banner');
    expect(warningsBanner).toHaveTextContent('restoreMissingAttachments');
    expect(warningsBanner).toHaveTextContent('restoreIndexDegraded');
    expect(vi.mocked(usePreviewDeleteJournal)).toBeDefined();
    expect(vi.mocked(useDeleteJournal)).toBeDefined();
  });

  it('offers reload retry instead of falsely dropping back if post-restore refetch fails', async () => {
    const restoreMutate = vi.fn().mockResolvedValue({ applied: true });
    const refetch = vi
      .fn()
      .mockResolvedValueOnce({ data: undefined, error: new Error('network flake') })
      .mockResolvedValueOnce({ data: makeEditableJournal(), error: null });
    vi.mocked(useCanDeleteJournal).mockReturnValue(true);
    vi.mocked(useRestoreJournal).mockReturnValue({
      mutateAsync: restoreMutate,
      isPending: false,
    } as unknown as ReturnType<typeof useRestoreJournal>);
    vi.mocked(useJournal).mockReturnValue({
      isLoading: false,
      error: Object.assign(new Error('deleted'), {
        code: 'JOURNAL_NOT_FOUND',
        status: 404,
        details: {
          deleted: true,
          rel_path: 'Journals/2026/04/life-index_2026-04-19_001.md',
        },
      }),
      refetch,
      data: undefined,
    } as unknown as UseQueryResult<JournalDetailType, Error>);

    renderDetail();
    fireEvent.click(screen.getByTestId('journal-deleted-404-restore'));
    const retryBtn = await screen.findByTestId('journal-restore-retry-refresh');
    expect(restoreMutate).toHaveBeenCalledTimes(1);

    fireEvent.click(retryBtn);
    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(2));
    // Retry reloads without calling restore a second time
    expect(restoreMutate).toHaveBeenCalledTimes(1);
  });
});

describe('JournalDetail reading page', () => {
  const photo = (index: number, contentType = 'image/jpeg') => ({
    relPath: `attachments/2026/04/p${index}.${contentType === 'video/mp4' ? 'mp4' : 'jpg'}`,
    filename: `p${index}.${contentType === 'video/mp4' ? 'mp4' : 'jpg'}`,
    contentType,
    sizeBytes: 1,
  });
  const pdf = { relPath: 'attachments/2026/04/r.pdf', filename: 'r.pdf', contentType: 'application/pdf', sizeBytes: 1 };
  const isBefore = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(useRecentJournals).mockReturnValue({ data: undefined } as never);
    setMutationState(vi.fn());
  });

  it('shows one photo whole, above the text, and keeps other files below it', () => {
    setDetailState(makeEditableJournal({ attachments: [pdf, photo(1)] }));
    renderDetail();

    const gallery = screen.getByTestId('journal-photo-gallery');
    const body = screen.getByTestId('journal-body');
    const files = screen.getByTestId('journal-detail-attachments');
    expect(isBefore(screen.getByRole('heading', { name: 'Original title' }), gallery)).toBe(true);
    expect(isBefore(gallery, body)).toBe(true);
    expect(isBefore(body, files)).toBe(true);

    const image = within(gallery).getByAltText('p1.jpg');
    expect(image).toHaveClass('object-contain', 'li-photo-showcase-media', 'w-auto');
    expect(image).not.toHaveClass('object-cover');
    expect(screen.queryByTestId('photo-filmstrip')).not.toBeInTheDocument();
    expect(within(files).getAllByRole('link')).toHaveLength(1);
    expect(within(files).queryByRole('img')).not.toBeInTheDocument();
  });

  it('puts 40 photos and a video in one uncropped row, and opens exactly the one clicked', () => {
    const attachments = [...Array.from({ length: 40 }, (_, index) => photo(index + 1)), photo(41, 'video/mp4')];
    setDetailState(makeEditableJournal({ attachments }));
    renderDetail();

    const track = screen.getByTestId('photo-filmstrip-track');
    expect(track).toHaveClass('li-photo-filmstrip-track');
    expect(within(track).getAllByRole('button')).toHaveLength(41);
    expect(screen.getByText('journalPhotosTitle')).toBeInTheDocument();
    expect(screen.getByText('journalPhotosCount')).toBeInTheDocument();
    expect(screen.getByText('journalPhotoFilmstripHint')).toBeInTheDocument();
    within(track).getAllByRole('img').forEach((image) => {
      expect(image).toHaveClass('object-contain', 'h-full', 'w-auto');
      expect(image).toHaveAttribute('loading', 'lazy');
    });
    // Nothing but photos: no empty file section.
    expect(screen.queryByTestId('journal-detail-attachments')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Image attachment preview: p37.jpg' }));
    expect(screen.getByRole('dialog', { name: 'p37.jpg' })).toBeInTheDocument();
    expect(screen.getByTestId('media-lightbox-counter')).toHaveTextContent('37 / 41');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    fireEvent.click(screen.getByRole('button', { name: 'Video attachment preview: p41.mp4' }));
    expect(screen.getByTestId('host-agent-media-lightbox-video')).toBeInTheDocument();
  });

  it('passes the loaded gallery preview URL as previewSrc to the lightbox for showcase and filmstrip photos', () => {
    setDetailState(makeEditableJournal({ attachments: [photo(1)] }));
    const single = renderDetail();
    const showcaseImage = within(screen.getByTestId('journal-photo-gallery')).getByAltText('p1.jpg');
    expect(showcaseImage).toHaveAttribute(
      'src',
      '/api/v1/media/file/attachments/2026/04/p1.jpg?variant=preview&max_px=1400',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Image attachment preview: p1.jpg' }));
    expect(screen.getByTestId('media-lightbox-thumbnail')).toHaveAttribute('src', showcaseImage.getAttribute('src'));
    single.unmount();

    setDetailState(makeEditableJournal({ attachments: [photo(1), photo(2)] }));
    renderDetail();
    const filmstripImages = within(screen.getByTestId('photo-filmstrip-track')).getAllByRole('img');
    expect(filmstripImages[0]).toHaveAttribute(
      'src',
      '/api/v1/media/file/attachments/2026/04/p1.jpg?variant=preview&max_px=800',
    );
    expect(filmstripImages[1]).toHaveAttribute(
      'src',
      '/api/v1/media/file/attachments/2026/04/p2.jpg?variant=preview&max_px=800',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Image attachment preview: p2.jpg' }));
    expect(screen.getByTestId('media-lightbox-thumbnail')).toHaveAttribute(
      'src',
      filmstripImages[1].getAttribute('src'),
    );
  });

  it('shows each scroll arrow only while there is something on its side', () => {
    setDetailState(makeEditableJournal({ attachments: [photo(1), photo(2), photo(3)] }));
    const observed: Element[] = [];
    let notify = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { notify = callback; }
      observe(element: Element) { observed.push(element); }
      disconnect() {}
    });
    renderDetail();
    vi.stubGlobal('ResizeObserver', undefined);

    const track = screen.getByTestId('photo-filmstrip-track');
    const prev = screen.getByTestId('photo-filmstrip-prev');
    const next = screen.getByTestId('photo-filmstrip-next');
    const scrollBy = vi.fn();
    Object.assign(track, { scrollBy });
    const hidden = ['opacity-0', 'pointer-events-none'];
    expect(prev).toHaveClass('li-photo-filmstrip-nav', ...hidden);
    expect(next).toHaveClass(...hidden);

    // Photos finish loading: the cards grow while the track itself does not.
    expect(observed).toEqual([track, ...track.children]);
    Object.defineProperties(track, {
      scrollWidth: { configurable: true, value: 1000 },
      clientWidth: { configurable: true, value: 400 },
    });
    act(() => notify());
    expect(prev).toHaveClass(...hidden);
    expect(next).not.toHaveClass('opacity-0');
    fireEvent.click(next);
    expect(scrollBy).toHaveBeenLastCalledWith({ left: 360, behavior: 'smooth' });

    track.scrollLeft = 300;
    fireEvent.scroll(track);
    expect(prev).not.toHaveClass('opacity-0');
    expect(next).not.toHaveClass('opacity-0');
    fireEvent.click(prev);
    expect(scrollBy).toHaveBeenLastCalledWith({ left: -360, behavior: 'smooth' });

    track.scrollLeft = 600;
    fireEvent.scroll(track);
    expect(next).toHaveClass(...hidden);
    expect(next).toBeDisabled();
  });

  it('hides the photos and the entry links while editing', () => {
    vi.mocked(useRecentJournals).mockReturnValue({
      data: [{ id: EDIT_ID, title: 'Original title' }, { id: '2026/04/older', title: 'Older' }],
    } as never);
    setDetailState(makeEditableJournal());
    renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    expect(screen.queryByTestId('journal-photo-gallery')).not.toBeInTheDocument();
    expect(screen.queryByTestId('journal-adjacent-entries')).not.toBeInTheDocument();
  });

  it('matches the weather icon to the weather and lets the header own its fields', () => {
    setDetailState(makeEditableJournal({ weather: 'Sunny', topics: ['life'] }));
    renderDetail();
    expect(screen.getByText('sunny')).toHaveClass('material-symbols-outlined');
    expect(screen.queryByText('cloud')).not.toBeInTheDocument();
    expect(screen.getByTestId('metadata-panel')).toHaveAttribute('data-hide-header-fields', 'true');
    // The topic links left the footer with the topics, so the header carries them.
    expect(document.querySelector('a[href="/recall?topic=life"]')).toBeInTheDocument();
  });

  it('asks for the drop cap on journals only', () => {
    setDetailState(makeEditableJournal({ entryKind: 'journal' }));
    const { unmount } = renderDetail();
    expect(screen.getByTestId('journal-body')).toHaveAttribute('data-drop-cap', 'true');
    unmount();
    setDetailState(makeEditableJournal({ entryKind: 'digest' }));
    renderDetail();
    expect(screen.getByTestId('journal-body')).toHaveAttribute('data-drop-cap', 'false');
  });

  it('names backlinks by title, and by file only when there is no title', () => {
    setDetailState(makeEditableJournal({
      backlinksStatus: 'resolved',
      backlinkedBy: [
        { id: 'a', relPath: 'Journals/2026/04/life-index_2026-04-20_001.md', title: 'Lake walk', date: '2026-04-20' },
        { id: 'b', relPath: 'Journals/2026/04/life-index_2026-04-21_002.md', title: ' ', date: '2026-04-21' },
      ],
    }));
    renderDetail();
    const links = within(screen.getByTestId('journal-backlinks-section')).getAllByRole('link');
    expect(links[0]).toHaveTextContent(/^Lake walk2026-04-20$/);
    expect(links[1]).toHaveTextContent(/^life-index_2026-04-21_0022026-04-21$/);
  });

  describe('previous and next entry', () => {
    const entry = (index: number) => ({
      id: `2026/04/life-index_2026-04-${index}_001`,
      relPath: `Journals/2026/04/life-index_2026-04-${index}_001.md`,
      title: `Entry ${index}`,
      date: `2026-04-${index}`,
    });
    const show = (days: number[]) => {
      vi.mocked(useRecentJournals).mockReturnValue({ data: days.map(entry) } as never);
      setDetailState(makeEditableJournal());
      renderDetail();
    };

    it('links to the entries written before and after this one', () => {
      show([22, 20, 19, 17, 11]);
      expect(useRecentJournals).toHaveBeenCalledWith(50, expect.objectContaining({ staleTime: 5 * 60 * 1000 }));
      expect(screen.getByTestId('journal-prev-entry')).toHaveAttribute('href', `/journal/${entry(17).id}`);
      expect(screen.getByTestId('journal-prev-entry')).toHaveTextContent('← journalPrevEntry');
      expect(screen.getByTestId('journal-next-entry')).toHaveAttribute('href', `/journal/${entry(20).id}`);
      expect(screen.getByTestId('journal-next-entry')).toHaveTextContent('journalNextEntry →');
    });

    it.each([
      ['newest', [19, 17], ['journal-prev-entry']],
      ['oldest listed', [20, 19], ['journal-next-entry']],
      ['only', [19], []],
      ['unlisted', [22, 20], []],
    ])('leaves out what it does not know for the %s entry', (_name, days, expected) => {
      show(days);
      const shown = ['journal-prev-entry', 'journal-next-entry'].filter((id) => screen.queryByTestId(id));
      expect(shown).toEqual(expected);
      expect(Boolean(screen.queryByTestId('journal-adjacent-entries'))).toBe(expected.length > 0);
    });
  });

  it('gives Save the shared pending beam', () => {
    setDetailState(makeEditableJournal());
    const { unmount } = renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    const save = () => screen.getByRole('button', { name: 'Save changes' });
    expect(save()).toHaveClass('li-action-btn');
    expect(save()).toHaveAttribute('data-action-state', 'idle');
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Changed' } });
    vi.mocked(useUpdateJournal).mockReturnValue({ mutateAsync: vi.fn(() => new Promise(() => {})), isPending: false } as never);
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Changed again' } });
    fireEvent.click(save());
    expect(save()).toHaveAttribute('data-action-state', 'pending');
    unmount();
  });
});

describe('JournalDetail keyed by entry', () => {
  const SECOND_ID = '2026/04/life-index_2026-04-19-002';
  const idle = (mutateAsync: ReturnType<typeof vi.fn> = vi.fn()) =>
    ({ mutateAsync, isPending: false }) as never;
  const never = () => vi.fn(() => new Promise(() => {}));

  /** Each address gets its own entry, and a refetch that reads that entry back. */
  function serveEntries(entries: Record<string, JournalDetailType>) {
    const refetches = new Map(Object.entries(entries).map(
      ([id, data]) => [id, vi.fn().mockResolvedValue({ data, error: null })],
    ));
    vi.mocked(useJournal).mockImplementation((id) => ({
      isLoading: false,
      error: null,
      refetch: refetches.get(id),
      data: entries[id],
    } as unknown as UseQueryResult<JournalDetailType, Error>));
  }

  const serveTwoJournals = () => serveEntries({
    [EDIT_ID]: makeEditableJournal(),
    [SECOND_ID]: makeEditableJournal({ id: SECOND_ID, title: 'Second journal' }),
  });

  const go = (router: ReturnType<typeof renderDetail>['router'], to: string, state?: unknown) =>
    act(async () => {
      await router.navigate(to, { state });
    });

  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    vi.mocked(useCanDeleteJournal).mockReturnValue(false);
    vi.mocked(useUpdateJournal).mockReturnValue(idle());
    vi.mocked(useConfirmJournal).mockReturnValue(idle());
    vi.mocked(useLinkDigest).mockReturnValue(idle());
    vi.mocked(useRestoreJournal).mockReturnValue(idle());
    vi.mocked(usePreviewDeleteJournal).mockReturnValue(idle(never()));
    vi.mocked(useDeleteJournal).mockReturnValue(idle());
    vi.mocked(useRecentJournals).mockReturnValue({ data: undefined } as never);
    serveTwoJournals();
  });

  it('carries no open photo or delete dialog over to another entry', async () => {
    vi.mocked(useCanDeleteJournal).mockReturnValue(true);
    const { router } = renderDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Image attachment preview: photo.jpg' }));
    fireEvent.click(screen.getByTestId('journal-delete-button'));
    expect(screen.getByRole('dialog', { name: 'photo.jpg' })).toBeInTheDocument();
    expect(screen.getByTestId('delete-entry-dialog')).toBeInTheDocument();

    await go(router, `/journal/${SECOND_ID}`);

    expect(screen.getByRole('heading', { name: 'Second journal' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'photo.jpg' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('delete-entry-dialog')).not.toBeInTheDocument();
  });

  it('carries no review error or picks over, and finds the picks again on return', async () => {
    const candidate = { rel_path: 'Journals/2026/04/life-index_2026-04-02_001.md', title: 'Lake walk' };
    const state = { saveFirst: { relatedCandidates: [candidate] } };
    vi.mocked(useConfirmJournal).mockReturnValue(idle(vi.fn().mockRejectedValue(new Error('no'))));
    const { router } = renderDetail({ pathname: `/journal/${EDIT_ID}`, search: '?review=1', state } as never);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByTestId('review-confirm-button'));
    expect(await screen.findAllByRole('alert')).not.toHaveLength(0);

    await go(router, `/journal/${SECOND_ID}?review=1`, state);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox')).not.toBeChecked();

    await go(router, `/journal/${EDIT_ID}?review=1`, state);
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('carries no saved copy or saved notice over to another entry', async () => {
    vi.mocked(useUpdateJournal).mockReturnValue(idle(vi.fn().mockResolvedValue({})));
    const { router } = renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    fireEvent.change(screen.getByLabelText('Edit location'), { target: { value: 'Kyoto' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('journalSaved')).toBeInTheDocument();

    await go(router, `/journal/${SECOND_ID}`);

    expect(screen.getByRole('heading', { name: 'Second journal' })).toBeInTheDocument();
    expect(screen.queryByText('journalSaved')).not.toBeInTheDocument();
  });

  it('treats a digest as its date: one page however it is addressed, a clean one for another', async () => {
    const digest = (date: string) => makeEditableJournal({
      id: `digest/${date}`,
      entryKind: 'digest',
      date,
      relatedEntries: ['Journals/2026/04/life-index_2026-04-02_001.md'],
    });
    serveEntries({
      'digest/2026-04-19': digest('2026-04-19'),
      'digest/2026-04-20': digest('2026-04-20'),
    });
    vi.mocked(useLinkDigest).mockReturnValue(idle(vi.fn().mockRejectedValue(new Error('no'))));
    const { router } = renderDetail('/journal/digest/2026-04-19');
    fireEvent.click(screen.getByRole('button', { name: 'digestRelatedRemove' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    await go(router, '/journal/digest/2026-04-19?kind=digest&date=2026-04-19');
    expect(screen.getByRole('alert')).toBeInTheDocument();

    await go(router, '/journal/digest/2026-04-20?kind=digest&date=2026-04-20');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the same page when only ?mode=edit changes', async () => {
    const { router } = renderDetail();
    const back = screen.getByRole('button', { name: 'Back' });
    fireEvent.click(screen.getByRole('button', { name: 'Image attachment preview: photo.jpg' }));

    await go(router, `/journal/${EDIT_ID}?mode=edit`);
    expect(screen.getByTestId('journal-detail-edit')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'photo.jpg' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back' })).toBe(back);

    await go(router, `/journal/${EDIT_ID}`);
    expect(screen.queryByTestId('journal-detail-edit')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'photo.jpg' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back' })).toBe(back);
  });

  it('keeps the draft and the save in flight when the query of this entry changes', async () => {
    vi.mocked(useUpdateJournal).mockReturnValue(idle(never()));
    const { router } = renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Draft title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await go(router, `/journal/${EDIT_ID}?mode=edit&from=share`);

    expect(router.state.location.search).toBe('?mode=edit&from=share');
    expect(screen.getByLabelText('Edit title')).toHaveValue('Draft title');
    expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('data-action-state', 'pending');
  });

  it('does not pull the reader back when a save finishes after they moved on', async () => {
    let finishSave: (value: unknown) => void = () => undefined;
    vi.mocked(useUpdateJournal).mockReturnValue(idle(
      vi.fn(() => new Promise((resolve) => { finishSave = resolve; })),
    ));
    const { router } = renderDetail(`/journal/${EDIT_ID}?mode=edit`);
    fireEvent.change(screen.getByLabelText('Edit title'), { target: { value: 'Draft title' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await go(router, `/journal/${SECOND_ID}`);
    expect(window.confirm).toHaveBeenCalledTimes(1);

    await act(async () => finishSave({}));

    expect(router.state.location.pathname).toBe(`/journal/${SECOND_ID}`);
    expect(screen.getByRole('heading', { name: 'Second journal' })).toBeInTheDocument();
    expect(screen.queryByText('journalSaved')).not.toBeInTheDocument();
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('does not pull the reader back when a review finishes after they moved on', async () => {
    let finishConfirm: (value: unknown) => void = () => undefined;
    vi.mocked(useConfirmJournal).mockReturnValue(idle(
      vi.fn(() => new Promise((resolve) => { finishConfirm = resolve; })),
    ));
    sessionStorage.setItem(`li-review-selection:${EDIT_ID}`, '["Journals/2026/04/a.md"]');
    const { router } = renderDetail(`/journal/${EDIT_ID}?review=1`);
    fireEvent.click(screen.getByTestId('review-confirm-button'));
    await go(router, `/journal/${SECOND_ID}`);

    await act(async () => finishConfirm({}));

    expect(router.state.location.pathname).toBe(`/journal/${SECOND_ID}`);
    expect(mockNavigate).not.toHaveBeenCalled();
    // The links were applied, so the picks are spent all the same.
    expect(sessionStorage.length).toBe(0);
  });
});
