import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, useLocation } from 'react-router';
import TheCore from './TheCore';
import { forgetMetadataProposal } from '@/components/editor/MetadataSidebar';
import { useUIStore } from '@/stores/ui';
import { useJournalDraftStore } from '@/stores/journal-draft';

/** Renders the current pathname so tests can assert no navigation occurred. */
function LocationProbe() {
  const location = useLocation();
  return <span data-testid="current-pathname">{location.pathname}</span>;
}

// Mock the hooks - will be configured per test
const mockUseHealthCheck = vi.fn();
const mockUseRecentJournals = vi.fn();
const mockUseJournal = vi.fn();
const mockUseCreateFragment = vi.fn();
const mockUseCreateJournal = vi.fn();
const mockUseUpdateJournal = vi.fn();
const mockJournalAPI = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
}));
const mockHostAgentAPI = vi.hoisted(() => ({
  getHealth: vi.fn(),
  proposeMetadata: vi.fn(),
}));
const mockDashboardAPI = vi.hoisted(() => ({
  getGeocode: vi.fn(),
  getIpGeocode: vi.fn(),
  getWeather: vi.fn(),
}));

vi.mock('@/hooks/useJournals', () => ({
  useRecentJournals: () => mockUseRecentJournals(),
  useJournal: (id: string) => mockUseJournal(id),
  useCreateFragment: () => mockUseCreateFragment(),
  useCreateJournal: () => mockUseCreateJournal(),
  useUpdateJournal: () => mockUseUpdateJournal(),
  useHealthCheck: () => mockUseHealthCheck(),
}));

// Mock healthAPI — S5 health-degraded banner
vi.mock('@/lib/api-client', () => ({
  healthAPI: {
    getHealth: vi.fn().mockResolvedValue({
      status: 'ok',
      cli_available: true,
      compatible: true,
      package_version: '1.2.1',
      repo_version: '1.2.1',
      health: { status: 'healthy' },
    }),
  },
  journalAPI: mockJournalAPI,
  hostAgentAPI: mockHostAgentAPI,
  dashboardAPI: mockDashboardAPI,
}));

// Mock motion/react so AnimatePresence panels render their children in JSDOM.
// This lets TA-3 tests interact with the attachment file input.
// useReducedMotion defaults to true so existing navigate assertions stay synchronous.
const mockReducedMotion = vi.hoisted(() => ({ value: true }));
vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  motion: {
    button: 'button',
    div: 'div',
  },
  useReducedMotion: () => mockReducedMotion.value,
}));

const readyHostAgentHealth = {
  schema_version: 'gui.host_agent.health.v1',
  running: true,
  ready: true,
  degraded: false,
  mode: 'READY',
  reason: 'ready',
  runtime: { kind: 'external-host-agent', interface_version: 'v1' },
  checks: [],
};

// Default mock implementations
const defaultMocks = () => {
  mockUseHealthCheck.mockReturnValue({
    data: {
      status: 'ok',
      cli_available: true,
      compatible: true,
      health: { status: 'healthy', journal_count: 0 },
    },
    isLoading: false,
    isError: false,
  });
  mockUseRecentJournals.mockReturnValue({
    data: [],
    isLoading: false,
  });
  mockUseJournal.mockReturnValue({
    data: undefined,
    isLoading: false,
  });
  mockUseCreateFragment.mockReturnValue({
    mutateAsync: vi.fn().mockResolvedValue({
      id: 'fragment-default-id',
      rel_path: 'Journals/2026/12/life-index_2026-12-22_001.md',
      date: '2026-12-22',
      deduplicated: false,
      dedupe_check: 'complete',
      dedupe_unreadable_count: 0,
      unapplied_attachments_count: 0,
      unapplied_attachments: [],
      retained_attachment_count: 0,
      attachments: [],
      warnings: [],
    }),
    isPending: false,
  });
  mockUseCreateJournal.mockReturnValue({
    mutateAsync: vi.fn(),
    isPending: false,
  });
  mockUseUpdateJournal.mockReturnValue({
    mutateAsync: vi.fn(),
    isPending: false,
  });
  mockJournalAPI.create.mockReset().mockResolvedValue({ id: 'journal-write-boundary' });
  mockJournalAPI.update.mockReset().mockResolvedValue({ id: 'journal-write-boundary' });
  mockDashboardAPI.getGeocode.mockReset().mockResolvedValue('Doha, Qatar');
  mockDashboardAPI.getIpGeocode.mockReset().mockResolvedValue('Lagos, Nigeria');
  mockDashboardAPI.getWeather.mockReset().mockResolvedValue('Clear, 18℃-27℃');
  mockHostAgentAPI.getHealth.mockReset().mockResolvedValue(readyHostAgentHealth);
  mockHostAgentAPI.proposeMetadata.mockReset().mockImplementation((request: { request_id: string }) => Promise.resolve({
    schema_version: 'gui.host_agent.metadata_proposal.v1',
    request_id: request.request_id,
    mode: 'PROPOSED',
    reason: 'synthetic proposal',
    fields: {
      project: {
        value: 'Proposed project',
        field_source: 'test',
        confidence: 0.9,
        rationale: 'synthetic',
      },
    },
    warnings: [],
  }));
};

const createTestQueryClient = () =>
  new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });

function renderWithProviders(
  ui: React.ReactElement,
  initialEntries: string[] = ['/'],
) {
  const queryClient = createTestQueryClient();
  return {
    ...render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={initialEntries}>
          {ui}
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>
    ),
    queryClient,
  };
}

describe('TheCore', () => {
  beforeEach(() => {
    defaultMocks();
    mockReducedMotion.value = true;
    window.localStorage.clear();
    useUIStore.getState().resetHome();
    // Reset draft store
    useJournalDraftStore.getState().reset();
    forgetMetadataProposal();
  });

  afterEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it('should render EmptyState when totalJournals is 0', async () => {
    renderWithProviders(<TheCore />);

    // EmptyState is lazy-loaded via React.lazy, so we need waitFor
    await waitFor(
      () => {
        expect(screen.getByText('你的星空尚未点亮')).toBeInTheDocument();
      },
      { timeout: 5_000 },
    );
    expect(screen.getByText('写第一篇')).toBeInTheDocument();

    // Should NOT show greeting or editor (EmptyState replaces the write page)
    expect(screen.queryByTestId('hero-product-title')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("写下此时的想法... / Write down what's on your mind...")).not.toBeInTheDocument();

    // Legacy empty state text should not appear
    expect(screen.queryByText('开始记录')).not.toBeInTheDocument();
  });

  it('activates the official editor from a fresh zero-journal EmptyState without creating a journal', async () => {
    window.localStorage.clear();
    useUIStore.getState().resetHome();
    useJournalDraftStore.getState().reset();
    mockUseHealthCheck.mockReturnValue({
      data: {
        status: 'ok',
        cli_available: true,
        compatible: true,
        health: { status: 'healthy', journal_count: 0 },
      },
      isLoading: false,
      isError: false,
    });
    const createMutation = vi.fn();
    mockUseCreateJournal.mockReturnValue({
      mutateAsync: createMutation,
      isPending: false,
    });

    renderWithProviders(<TheCore />);

    await waitFor(() => {
      expect(screen.getByText('你的星空尚未点亮')).toBeInTheDocument();
    });
    expect(screen.queryByLabelText('Journal content')).not.toBeInTheDocument();

    const writeFirstButton = screen.getByRole('button', { name: '写第一篇' });
    expect(writeFirstButton).toBeEnabled();
    expect(writeFirstButton).toHaveAttribute('type', 'button');

    fireEvent.click(writeFirstButton);

    const editor = await screen.findByLabelText('Journal content');
    expect(screen.queryByText('你的星空尚未点亮')).not.toBeInTheDocument();
    expect(screen.getByTestId('current-pathname')).toHaveTextContent('/');
    expect(editor).toHaveAttribute('id', 'editor-textarea');
    expect(editor).toHaveFocus();
    expect(createMutation).not.toHaveBeenCalled();
  });

  it('should render write page with greeting and editor when journals exist', () => {
    mockUseHealthCheck.mockReturnValue({
      data: {
        status: 'ok',
        cli_available: true,
        compatible: true,
        health: { status: 'healthy', journal_count: 5 },
      },
      isLoading: false,
      isError: false,
    });
    useUIStore.getState().setHomeActivated(true);

    renderWithProviders(<TheCore />);

    // Editor with translated placeholder after the hero has been activated
    expect(screen.getByPlaceholderText("写下此时的想法... / Write down what's on your mind...")).toBeInTheDocument();
    expect(screen.getByText('新织线')).toBeInTheDocument();

    // Save button
    expect(screen.getByTestId('write-submit-button')).toBeInTheDocument();

    // Should NOT have old deprecated sections
    expect(screen.queryByText('数碑')).not.toBeInTheDocument();
    expect(screen.queryByText('潮汐线')).not.toBeInTheDocument();
  });

  it('refreshes a pristine new draft date when the write surface opens after module load', async () => {
    mockUseHealthCheck.mockReturnValue({
      data: {
        status: 'ok',
        cli_available: true,
        compatible: true,
        health: { status: 'healthy', journal_count: 5 },
      },
      isLoading: false,
      isError: false,
    });
    useUIStore.getState().setHomeActivated(true);

    const currentState = useJournalDraftStore.getState();
    useJournalDraftStore.setState({
      content: '',
      metadata: { ...currentState.metadata, date: '1999-12-31' },
      isDirty: false,
      lastSaved: null,
    });

    const now = new Date();
    const expectedLocalDate = [
      now.getFullYear(),
      String(now.getMonth() + 1).padStart(2, '0'),
      String(now.getDate()).padStart(2, '0'),
    ].join('-');

    renderWithProviders(<TheCore />);

    await waitFor(() => {
      expect(useJournalDraftStore.getState().metadata.date).toBe(expectedLocalDate);
    });
  });

  it('keeps the write card in place with a pending save button during journal creation', () => {
    // Must have journals > 0 to skip EmptyState path
    mockUseHealthCheck.mockReturnValue({
      data: {
        status: 'ok',
        cli_available: true,
        compatible: true,
        health: { status: 'healthy', journal_count: 5 },
      },
      isLoading: false,
      isError: false,
    });
    mockUseCreateJournal.mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: true,
    });
    useUIStore.getState().setHomeActivated(true);

    renderWithProviders(<TheCore />);

    const save = screen.getByTestId('write-submit-button');
    expect(save).toHaveAttribute('data-action-state', 'pending');
    expect(save).toHaveTextContent('正在保存…');
    expect(save).toBeDisabled();
    expect(screen.getByLabelText('Journal content')).toBeInTheDocument();
    expect(screen.queryByTestId('celestial-loader')).not.toBeInTheDocument();
  });

  it('should NOT render demo cards in zero-data state', () => {
    renderWithProviders(<TheCore />);

    // Demo card content should not exist (current implementation uses EmptyState)
    expect(screen.queryByText('周末的街角咖啡馆')).not.toBeInTheDocument();
    expect(screen.queryByText('关于新项目的灵感')).not.toBeInTheDocument();
    expect(screen.queryByText('睡不着的夜晚')).not.toBeInTheDocument();
    expect(screen.queryByText('Synthetic legacy memory card')).not.toBeInTheDocument();

    // Topic badges from legacy demo cards should not exist
    expect(screen.queryByText('日常碎片')).not.toBeInTheDocument();
    expect(screen.queryByText('工作灵感')).not.toBeInTheDocument();

    // Mood emojis from legacy demo cards should not exist
    expect(screen.queryByText('☕')).not.toBeInTheDocument();
    expect(screen.queryByText('🌱')).not.toBeInTheDocument();
  });

  describe('Loading states', () => {
    it('should render content when not loading and journals exist', () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      // Should show actual content
      expect(screen.getByPlaceholderText("写下此时的想法... / Write down what's on your mind...")).toBeInTheDocument();
      expect(screen.getByTestId('write-submit-button')).toBeInTheDocument();

      // Should NOT show stale loading text
      expect(screen.queryByText('正在读取记忆...')).not.toBeInTheDocument();
      expect(screen.queryByText('正在加载...')).not.toBeInTheDocument();
    });
  });

  // --- S2 Exit Gate: Write, Draft, And Confirmation Flow ---

  describe('S2 - Write error handling', () => {
    it('should display error message when write fails', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const rejectError = Object.assign(new Error('Write failed'), {
        code: 'WRITE_ERROR',
      });
      const mockMutateAsync = vi.fn().mockRejectedValue(rejectError);
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      // Set draft content so save is enabled
      useJournalDraftStore.getState().setContent('test content');
      useJournalDraftStore.getState().updateMetadata({ title: 'Test Title' });

      renderWithProviders(<TheCore />);

      // Find and click save button
      const saveButton = screen.getByTestId('write-submit-button');
      expect(saveButton).toBeInTheDocument();
      fireEvent.click(saveButton);

      // Wait for error banner to appear
      await waitFor(() => {
        expect(screen.getByText('保存失败，请重试')).toBeInTheDocument();
      });
    });

    it('should preserve draft text after failed write attempt', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const rejectError = Object.assign(new Error('Write failed'), {
        code: 'WRITE_ERROR',
      });
      const mockMutateAsync = vi.fn().mockRejectedValue(rejectError);
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      const originalContent = 'My precious draft content that must survive';
      useJournalDraftStore.getState().setContent(originalContent);
      useJournalDraftStore.getState().updateMetadata({ title: 'Survivor Title' });

      renderWithProviders(<TheCore />);

      // Click save to trigger failure
      const saveButton = screen.getByTestId('write-submit-button');
      fireEvent.click(saveButton);

      // Wait for error to appear
      await waitFor(() => {
        expect(screen.getByText('保存失败，请重试')).toBeInTheDocument();
      });

      // Draft content must still be in the editor
      const textarea = screen.getByLabelText('Journal content');
      expect(textarea).toHaveValue(originalContent);

      // Draft store must still hold the content
      expect(useJournalDraftStore.getState().content).toBe(originalContent);
      expect(useJournalDraftStore.getState().metadata.title).toBe('Survivor Title');
    });

    it('should navigate to journal detail even when create returns needsConfirmation=true', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const mockMutateAsync = vi.fn().mockResolvedValue({
        id: 'journal-confirm-001',
        needsConfirmation: true,
        confirmation: {
          message: '确认要保存这篇日志吗？',
          choices: ['确认', '取消'],
        },
      });
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      useJournalDraftStore.getState().setContent('Draft content');
      useJournalDraftStore.getState().updateMetadata({ title: 'Confirmation Title' });

      renderWithProviders(<TheCore />);

      const saveButton = screen.getByTestId('write-submit-button');
      fireEvent.click(saveButton);

      // Must navigate to the detail page — needsConfirmation no longer blocks create
      await waitFor(() => {
        expect(screen.getByTestId('current-pathname')).toHaveTextContent(
          '/journal/journal-confirm-001',
        );
      });

      // Must NOT show any confirmation-needed banner
      expect(screen.queryByText('确认要保存这篇日志吗？')).not.toBeInTheDocument();
      expect(screen.queryByText('需要确认，请检查后再保存')).not.toBeInTheDocument();

      // Must NOT show the save error banner — this is not a write failure
      expect(screen.queryByText('保存失败，请重试')).not.toBeInTheDocument();
    });

    it('should display validation error message for incomplete data', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const rejectError = Object.assign(new Error('Validation failed'), {
        code: 'VALIDATION_ERROR',
      });
      const mockMutateAsync = vi.fn().mockRejectedValue(rejectError);
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      useJournalDraftStore.getState().setContent('validation test');
      useJournalDraftStore.getState().updateMetadata({ title: 'Val Test' });

      renderWithProviders(<TheCore />);

      const saveButton = screen.getByTestId('write-submit-button');
      fireEvent.click(saveButton);

      await waitFor(() => {
        expect(screen.getByText('信息不完整，请检查后重试')).toBeInTheDocument();
      });
    });

    it('keeps explicit metadata fill outside the journal write boundary until normal save', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().setContent('write-boundary integration draft');
      useJournalDraftStore.getState().updateMetadata({
        location: 'Stored City, Stored Country',
        weather: 'Clear',
      });

      mockUseCreateJournal.mockReturnValue({
        mutateAsync: (data: unknown) => mockJournalAPI.create(data),
        isPending: false,
      });
      mockUseUpdateJournal.mockReturnValue({
        mutateAsync: (variables: { id: string; data: unknown }) => mockJournalAPI.update(variables.id, variables.data),
        isPending: false,
      });

      renderWithProviders(<TheCore />);

      fireEvent.click(screen.getByText('元数据').closest('button')!);
      expect(mockHostAgentAPI.proposeMetadata).not.toHaveBeenCalled();
      const proposeButton = await screen.findByTestId('metadata-agent-propose-button');
      await waitFor(() => expect(proposeButton).not.toBeDisabled());
      fireEvent.click(proposeButton);
      await waitFor(() => expect(mockHostAgentAPI.proposeMetadata).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(document.querySelector<HTMLInputElement>('#metadata-project')).toHaveValue('Proposed project'));

      expect(mockJournalAPI.create).not.toHaveBeenCalled();
      expect(mockJournalAPI.update).not.toHaveBeenCalled();

      fireEvent.click(screen.getByTestId('write-submit-button'));
      await waitFor(() => expect(mockJournalAPI.create).toHaveBeenCalledTimes(1));
      expect(mockJournalAPI.update).not.toHaveBeenCalled();
    });

    it('should submit filled weather when creating a new journal', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const mockMutateAsync = vi.fn().mockResolvedValue({ id: 'journal-001' });
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      useJournalDraftStore.getState().setContent('weather-enriched content');
      useJournalDraftStore.getState().updateMetadata({
        title: 'Weather Title',
        location: 'Hangzhou, China',
        weather: 'Clear, 18℃-27℃',
      });

      renderWithProviders(<TheCore />);

      fireEvent.click(screen.getByTestId('write-submit-button'));

      await waitFor(() => {
        expect(mockMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
          title: 'Weather Title',
          content: 'weather-enriched content',
          location: 'Hangzhou, China',
          weather: 'Clear, 18℃-27℃',
        }));
      });
    });

    it('should submit the date currently shown in the new journal metadata', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const mockMutateAsync = vi.fn().mockResolvedValue({ id: 'journal-local-date' });
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      useJournalDraftStore.getState().setContent('local date content');
      useJournalDraftStore.getState().updateMetadata({
        title: 'Local Date Title',
        date: '2026-07-20',
      });

      renderWithProviders(<TheCore />);
      fireEvent.click(screen.getByTestId('write-submit-button'));

      await waitFor(() => {
        expect(mockMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
          date: '2026-07-20',
        }));
      });
    });

    it('should attach local HH:MM:SS timestamp when saving a structured journal for today', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const mockMutateAsync = vi.fn().mockResolvedValue({ id: 'journal-today-ts' });
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      const now = new Date();
      const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      useJournalDraftStore.getState().setContent('today timestamp content');
      useJournalDraftStore.getState().updateMetadata({
        title: 'Today Timestamp',
        date: today,
      });

      renderWithProviders(<TheCore />);
      fireEvent.click(screen.getByTestId('write-submit-button'));

      await waitFor(() => {
        expect(mockMutateAsync).toHaveBeenCalledWith(expect.objectContaining({
          date: expect.stringMatching(new RegExp(`^${today}T\\d{2}:\\d{2}:\\d{2}[+-]\\d{2}:\\d{2}$`)),
        }));
      });
    });

    it('should block a new journal save when the editable date is blank', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const mockMutateAsync = vi.fn().mockResolvedValue({ id: 'journal-host-date-fallback' });
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      useJournalDraftStore.getState().setContent('blank date must not reach the host');
      useJournalDraftStore.getState().updateMetadata({
        title: 'Blank Date',
        date: '',
      });

      renderWithProviders(<TheCore />);
      fireEvent.click(screen.getByTestId('write-submit-button'));

      await waitFor(() => {
        expect(screen.getByText('日期没有填好，请先选一个日期')).toBeInTheDocument();
      });
      expect(mockMutateAsync).not.toHaveBeenCalled();
    });
  });

  describe('unsaved draft recovery', () => {
    beforeEach(() => {
      window.localStorage.clear();
    });

    afterEach(() => {
      window.localStorage.clear();
    });

    it('restores unsaved content and metadata after the write page is recreated', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const firstRender = renderWithProviders(<TheCore />);

      fireEvent.change(screen.getByLabelText('Journal content'), {
        target: { value: '手机端写了很长的一段草稿，刷新后不能丢。' },
      });
      fireEvent.click(screen.getByText('元数据'));
      fireEvent.change(screen.getByLabelText('标题'), {
        target: { value: '手机草稿恢复测试' },
      });

      firstRender.unmount();
      useJournalDraftStore.getState().reset();
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      await waitFor(() => {
        expect(screen.getByLabelText('Journal content')).toHaveValue(
          '手机端写了很长的一段草稿，刷新后不能丢。',
        );
      });

      fireEvent.click(screen.getByText('元数据'));
      await waitFor(() => {
        expect(screen.getByLabelText('标题')).toHaveValue('手机草稿恢复测试');
      });
    });

    it('restores selected attachments after the write page is recreated', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const firstRender = renderWithProviders(<TheCore />);

      fireEvent.change(screen.getByLabelText('Journal content'), {
        target: { value: '带附件的草稿也不能因为刷新丢失。' },
      });
      fireEvent.click(screen.getByText('附件'));

      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      const file = new File(['phone attachment bytes'], 'phone-note.txt', { type: 'text/plain' });
      fireEvent.change(fileInput, { target: { files: [file] } });

      await waitFor(() => {
        expect(screen.getByText('phone-note.txt')).toBeInTheDocument();
      });
      await waitFor(() => {
        const cachedValues = Array.from({ length: window.localStorage.length }, (_, index) => {
          const key = window.localStorage.key(index);
          return key ? window.localStorage.getItem(key) : null;
        });
        expect(cachedValues.some((value) => value?.includes('phone-note.txt'))).toBe(true);
      });

      firstRender.unmount();
      useJournalDraftStore.getState().reset();
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);
      fireEvent.click(screen.getByText('附件'));

      await waitFor(() => {
        expect(screen.getByText('phone-note.txt')).toBeInTheDocument();
      });
    });

    it('clears the recovered draft after a successful save', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const mockFragmentMutate = vi.fn().mockResolvedValue({
        id: 'journal-saved-draft',
        rel_path: null,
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
      mockUseCreateFragment.mockReturnValue({
        mutateAsync: mockFragmentMutate,
        isPending: false,
      });

      const firstRender = renderWithProviders(<TheCore />);

      fireEvent.change(screen.getByLabelText('Journal content'), {
        target: { value: '保存后这份本地草稿必须清掉。' },
      });
      fireEvent.click(screen.getByTestId('write-submit-button'));

      await waitFor(() => {
        expect(screen.getByTestId('current-pathname')).toHaveTextContent(
          '/journal/journal-saved-draft',
        );
      });

      firstRender.unmount();
      useJournalDraftStore.getState().reset();
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      await waitFor(() => {
        expect(screen.getByLabelText('Journal content')).toHaveValue('');
      });
    });
  });

  // --- S3/S6 Exit Gate: Detail -> edit continuation flow ---

  describe('old edit links', () => {
    it('opens the entry in its own editor instead of the write page', async () => {
      const { container } = renderWithProviders(<TheCore />, ['/?edit=2026%2F05%2Flife-index_2026-05-28_001']);
      expect(screen.getByTestId('current-pathname')).toHaveTextContent('/journal/2026/05/life-index_2026-05-28_001');
      expect(container.querySelector('#editor-textarea')).not.toBeInTheDocument();
    });
  });

  describe('one save at a time', () => {
    const savedFragment = {
      id: 'saved', rel_path: null, date: '2026-12-24', deduplicated: false, dedupe_check: 'complete',
      dedupe_unreadable_count: 0, unapplied_attachments_count: 0, unapplied_attachments: [],
      retained_attachment_count: 0, attachments: [], warnings: [],
    };
    const slowSave = () => {
      let settle!: { resolve: (value: unknown) => void; reject: (error: Error) => void };
      const mutateAsync = vi.fn(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
      mockUseCreateFragment.mockReturnValue({ mutateAsync, isPending: false });
      return { mutateAsync, finish: () => act(async () => settle.resolve(savedFragment)), fail: () => act(async () => settle.reject(new Error('disk full'))) };
    };
    const openWriter = () => {
      const client = createTestQueryClient();
      const page = (shown: boolean) => (
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/home']}>
            {shown && <TheCore />}
            <LocationProbe />
          </MemoryRouter>
        </QueryClientProvider>
      );
      const view = render(page(true));
      return { leave: () => view.rerender(page(false)), comeBack: () => view.rerender(page(true)) };
    };

    afterEach(() => useJournalDraftStore.setState({ saving: false, leftSaveOutcome: null }));

    it('stores one entry however fast the button is pressed', async () => {
      const save = slowSave();
      useJournalDraftStore.getState().setContent('只存一篇');
      openWriter();
      const button = screen.getByTestId('write-submit-button');
      act(() => { button.click(); button.click(); });
      expect(save.mutateAsync).toHaveBeenCalledTimes(1);
      await save.finish();
      expect(screen.getByTestId('current-pathname')).toHaveTextContent('/journal/saved');
    });

    it('waits for the save when the writer is reopened, then opens the entry', async () => {
      const save = slowSave();
      useJournalDraftStore.getState().setContent('保存途中离开');
      const page = openWriter();
      fireEvent.click(screen.getByTestId('write-submit-button'));
      page.leave();
      page.comeBack();
      expect(screen.queryByLabelText('Journal content')).not.toBeInTheDocument();
      expect(screen.getByTestId('celestial-loader')).toBeInTheDocument();
      await save.finish();
      expect(screen.getByTestId('current-pathname')).toHaveTextContent('/journal/saved');
      expect(useJournalDraftStore.getState().content).toBe('');
    });

    it('does not pull the person back from another page, and starts clean next time', async () => {
      const save = slowSave();
      useJournalDraftStore.getState().setContent('存完别跳走');
      const page = openWriter();
      fireEvent.click(screen.getByTestId('write-submit-button'));
      page.leave();
      await save.finish();
      expect(screen.getByTestId('current-pathname')).toHaveTextContent('/home');
      page.comeBack();
      expect(screen.getByLabelText('Journal content')).toHaveValue('');
      expect(screen.getByTestId('current-pathname')).toHaveTextContent('/home');
    });

    it('keeps the text and says why when the save failed after leaving', async () => {
      const save = slowSave();
      useJournalDraftStore.getState().setContent('没存上也不能丢');
      const page = openWriter();
      fireEvent.click(screen.getByTestId('write-submit-button'));
      page.leave();
      await save.fail();
      page.comeBack();
      expect(screen.getByLabelText('Journal content')).toHaveValue('没存上也不能丢');
      expect(document.querySelector('[data-testid="write-save-status"] [aria-live="polite"]')?.textContent).toBeTruthy();
    });

    it('saves in place: same card, held still, then usable again after a failure', async () => {
      const save = slowSave();
      useJournalDraftStore.getState().setContent('原地保存');
      openWriter();
      const editor = screen.getByLabelText('Journal content');
      const button = screen.getByTestId('write-submit-button');
      fireEvent.click(button);

      expect(screen.getByLabelText('Journal content')).toBe(editor);
      expect(editor).toHaveAttribute('readonly');
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('data-action-state', 'pending');
      expect(button).toHaveTextContent('正在保存…');
      expect(screen.getByRole('button', { name: '元数据' })).toBeDisabled();
      expect(screen.getByRole('button', { name: '附件' })).toBeDisabled();
      expect(screen.queryByTestId('celestial-loader')).not.toBeInTheDocument();

      await save.fail();
      expect(screen.getByLabelText('Journal content')).toBe(editor);
      expect(editor).toHaveValue('原地保存');
      expect(editor).not.toHaveAttribute('readonly');
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute('data-action-state', 'idle');
      expect(button).toHaveTextContent('记碎片');
    });

    it('brings the tucked-away tray back so a save started from the keyboard is visible', async () => {
      const save = slowSave();
      openWriter();
      const editor = screen.getByLabelText('Journal content');
      fireEvent.focus(editor);
      fireEvent.change(editor, { target: { value: '专注时保存' } });
      const bar = document.querySelector('.ether-action-bar');
      expect(bar).toHaveClass('ether-action-bar--collapsed');
      fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
      expect(bar).toHaveClass('ether-action-bar--open');
      expect(screen.getByTestId('write-submit-button')).toHaveAttribute('data-action-state', 'pending');
      await save.finish();
    });

    it('keeps the saving card on screen when the cover is asked for meanwhile', async () => {
      const save = slowSave();
      mockUseHealthCheck.mockReturnValue({ data: { health: { journal_count: 5 } }, isLoading: false, isError: false });
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().setContent('存着呢');
      renderWithProviders(<TheCore />);
      fireEvent.click(screen.getByTestId('write-submit-button'));
      act(() => useUIStore.getState().resetHome());
      expect(document.querySelector('.hero-screen-layer')).not.toBeInTheDocument();
      expect(document.querySelector('.the-core-composition')).toHaveClass('opacity-100');
      await save.finish();
    });
  });

  describe('metadata fills only on explicit AI action', () => {
    const metadataButton = () => screen.getByRole('button', { name: /^(元数据|收起)$/ });
    const clickAiFill = async () => {
      const button = await screen.findByTestId('metadata-agent-propose-button');
      await waitFor(() => expect(button).not.toBeDisabled());
      fireEvent.click(button);
    };

    beforeEach(() => {
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().setContent('随手写的一段');
    });

    it('stays a fragment and makes no silent requests when only the panel is opened', async () => {
      vi.useFakeTimers();
      try {
        renderWithProviders(<TheCore />, ['/home']);
        expect(screen.getByTestId('write-submit-button')).toHaveTextContent('记碎片');

        fireEvent.click(metadataButton());
        await act(async () => { await vi.advanceTimersByTimeAsync(4000); });

        expect(mockHostAgentAPI.proposeMetadata).not.toHaveBeenCalled();
        expect(mockDashboardAPI.getIpGeocode).not.toHaveBeenCalled();
        expect(mockDashboardAPI.getGeocode).not.toHaveBeenCalled();
        expect(mockDashboardAPI.getWeather).not.toHaveBeenCalled();
        expect(useJournalDraftStore.getState().metadata).toMatchObject({ project: '', location: '', weather: '' });
        expect(screen.getByTestId('write-submit-button')).toHaveTextContent('记碎片');
      } finally {
        vi.useRealTimers();
      }
    });

    it('requests a proposal and fills fields only when AI fill is clicked', async () => {
      renderWithProviders(<TheCore />, ['/home']);
      fireEvent.click(metadataButton());
      expect(mockHostAgentAPI.proposeMetadata).not.toHaveBeenCalled();
      expect(screen.getByTestId('write-submit-button')).toHaveTextContent('记碎片');

      await clickAiFill();
      await waitFor(() => expect(mockHostAgentAPI.proposeMetadata).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(useJournalDraftStore.getState().metadata.project).toBe('Proposed project'));
      expect(document.querySelector<HTMLInputElement>('#metadata-project')).toHaveValue('Proposed project');
      expect(screen.getByTestId('write-submit-button')).toHaveTextContent('记日志');
    });

    it('offers to fill again from the collapsed row after the text changed', async () => {
      renderWithProviders(<TheCore />, ['/home']);
      fireEvent.click(metadataButton());
      await clickAiFill();
      await waitFor(() => expect(useJournalDraftStore.getState().metadata.project).toBe('Proposed project'));
      fireEvent.click(metadataButton());
      expect(screen.queryByTestId('refill-metadata')).not.toBeInTheDocument();

      fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: '完全换了一段' } });
      fireEvent.click(await screen.findByTestId('refill-metadata', {}, { timeout: 3000 }));
      await waitFor(() => expect(mockHostAgentAPI.proposeMetadata).toHaveBeenCalledTimes(2));
      expect(mockHostAgentAPI.proposeMetadata.mock.calls[1][0].draft).toMatchObject({
        content: '完全换了一段',
        existing_metadata: { project: '' },
      });
    });

    it('lets a refill click expire while the host is offline instead of sending text written later', async () => {
      const { queryClient } = renderWithProviders(<TheCore />, ['/home']);
      fireEvent.click(metadataButton());
      await clickAiFill();
      await waitFor(() => expect(useJournalDraftStore.getState().metadata.project).toBe('Proposed project'));
      fireEvent.click(metadataButton());

      const setHostReady = async (ready: boolean) => {
        mockHostAgentAPI.getHealth.mockResolvedValue(
          ready ? readyHostAgentHealth : { ...readyHostAgentHealth, ready: false, mode: 'OFFLINE', reason: 'offline' },
        );
        await act(async () => { await queryClient.refetchQueries({ queryKey: ['host-agent'] }); });
        expect(queryClient.getQueryData(['host-agent', 'health'])).toMatchObject({ ready });
      };

      await setHostReady(false);
      fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: '完全换了一段' } });
      fireEvent.click(await screen.findByTestId('refill-metadata', {}, { timeout: 3000 }));
      expect(mockHostAgentAPI.proposeMetadata).toHaveBeenCalledTimes(1);

      fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: '离线时后写的正文' } });
      await setHostReady(true);
      await waitFor(() => expect(screen.getByTestId('metadata-agent-status-capsule')).toHaveAttribute('data-state', 'stale'));
      expect(mockHostAgentAPI.proposeMetadata).toHaveBeenCalledTimes(1);
    });

    it('does not ask the AI again when the filled values are cleared after a refill', async () => {
      renderWithProviders(<TheCore />, ['/home']);
      fireEvent.click(metadataButton());
      await clickAiFill();
      await waitFor(() => expect(useJournalDraftStore.getState().metadata.project).toBe('Proposed project'));
      fireEvent.click(metadataButton());
      fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: '完全换了一段' } });
      fireEvent.click(await screen.findByTestId('refill-metadata', {}, { timeout: 3000 }));
      await waitFor(() => expect(mockHostAgentAPI.proposeMetadata).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(useJournalDraftStore.getState().metadata.project).toBe('Proposed project'));
      fireEvent.click(metadataButton());

      fireEvent.click(screen.getByTestId('clear-structured-metadata'));
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 100); }); });
      expect(useJournalDraftStore.getState().metadata.project).toBe('');
      expect(mockHostAgentAPI.proposeMetadata).toHaveBeenCalledTimes(2);
    });

    it('takes filled values away with the text, but not what the person typed', async () => {
      renderWithProviders(<TheCore />, ['/home']);
      fireEvent.click(metadataButton());
      await clickAiFill();
      await waitFor(() => expect(useJournalDraftStore.getState().metadata.project).toBe('Proposed project'));
      fireEvent.change(document.querySelector('#metadata-title')!, { target: { value: '我的标题' } });
      fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: '' } });
      expect(useJournalDraftStore.getState().metadata).toMatchObject({ project: '', title: '我的标题' });
    });

    it('still knows after a reload which values were filled in', async () => {
      const first = renderWithProviders(<TheCore />, ['/home']);
      fireEvent.click(metadataButton());
      await clickAiFill();
      await waitFor(() => expect(useJournalDraftStore.getState().metadata.project).toBe('Proposed project'));
      first.unmount();
      useJournalDraftStore.getState().reset();
      renderWithProviders(<TheCore />, ['/home']);
      expect(useJournalDraftStore.getState().filled).toEqual({
        values: { project: 'Proposed project' },
        body: '随手写的一段',
      });
    });
  });

  // --- S5 Exit Gate: Mobile, Smart status, Manual Fallback ---

  describe('S5 - Write surface status presentation', () => {
    it('does not render a large degraded-status banner above the editor', () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      expect(screen.queryByTestId('health-degraded-banner')).not.toBeInTheDocument();
      expect(screen.getByPlaceholderText("写下此时的想法... / Write down what's on your mind...")).toBeInTheDocument();
    });

    it('allows writing controls to keep their original position without a status banner', () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      expect(screen.getByTestId('write-submit-button')).toBeInTheDocument();
      expect(screen.getByText('元数据')).toBeInTheDocument();
      expect(screen.queryByTestId('health-degraded-banner')).not.toBeInTheDocument();
    });
  });

  describe('M6-B - dedicated continuation removal', () => {
    it('treats a legacy append query as the ordinary new-entry flow without fetching or updating the target', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const appendId = '2026/05/life-index_2026-05-28_001';
      const createFragment = vi.fn().mockResolvedValue({
        id: 'new-entry',
        rel_path: null,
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
      const update = vi.fn();
      mockUseCreateFragment.mockReturnValue({
        mutateAsync: createFragment,
        isPending: false,
      });
      mockUseUpdateJournal.mockReturnValue({
        mutateAsync: update,
        isPending: false,
      });

      renderWithProviders(
        <TheCore />,
        [`/?append=${encodeURIComponent(appendId)}`],
      );

      const textarea = screen.getByLabelText('Journal content');
      expect(textarea).toHaveValue('');
      expect(screen.getByText('新织线')).toBeInTheDocument();
      expect(screen.queryByText(/继续写/)).not.toBeInTheDocument();
      expect(mockUseJournal).not.toHaveBeenCalledWith(appendId);

      fireEvent.change(textarea, { target: { value: 'Fresh entry content' } });
      fireEvent.click(screen.getByTestId('write-submit-button'));

      await waitFor(() => {
        expect(createFragment).toHaveBeenCalledWith(expect.objectContaining({
          text: 'Fresh entry content',
          sourceChannel: 'gui',
        }));
      });
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('S5 - Mobile writing controls', () => {
    it('should show metadata toggle accessible on mobile', () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      // Metadata toggle button must exist
      const metadataBtn = screen.getByText('元数据');
      expect(metadataBtn).toBeInTheDocument();
      expect(metadataBtn.closest('button')).toHaveAttribute('aria-expanded', 'false');
    });

    it('should show save button reachable without desktop-only controls', () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().setContent('some content');

      renderWithProviders(<TheCore />);

      // Save button must be present and enabled when there is content
      const saveBtn = screen.getByTestId('write-submit-button');
      expect(saveBtn).toBeInTheDocument();
      expect(saveBtn.closest('button')).not.toBeDisabled();
    });

    it('should toggle metadata panel when clicking metadata button', () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().updateMetadata({
        location: 'Stored City, Stored Country',
        weather: 'Stored weather, 1℃-2℃',
      });

      renderWithProviders(<TheCore />);

      // Initially collapsed: aria-expanded=false, button text = "元数据"
      const metadataBtn = screen.getByText('元数据').closest('button')!;
      expect(metadataBtn).toHaveAttribute('aria-expanded', 'false');

      // Click to expand
      fireEvent.click(metadataBtn);

      // Toggle state updated: aria-expanded=true, button text changes to "收起"
      expect(metadataBtn).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText('收起')).toBeInTheDocument();

      // Note: AnimatePresence/motion.div does not complete animation in JSDOM,
      // so the MetadataSidebar content is not rendered in this test environment.
      // MetadataSidebar rendering is covered by its own 16 tests.
    });

    it('opens the metadata panel after focusing the editor', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      fireEvent.focus(screen.getByLabelText('Journal content'));

      const metadataBtn = screen.getByText('元数据').closest('button')!;
      const actionBar = metadataBtn.closest('.ether-action-bar');
      expect(actionBar).toBeInTheDocument();

      await waitFor(() => {
        expect(useUIStore.getState().isEtherDissolve).toBe(true);
      });

      fireEvent.click(metadataBtn);

      await waitFor(() => {
        expect(metadataBtn).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByText('收起')).toBeInTheDocument();
        expect(actionBar?.className).not.toContain('pointer-events-none');
        expect(actionBar?.className).not.toContain('opacity-0');
      });
    });

    it('dissolves the action bar in zen mode when drawers are closed', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      fireEvent.focus(screen.getByLabelText('Journal content'));

      const metadataBtn = screen.getByText('元数据').closest('button')!;
      const actionBar = metadataBtn.closest('.ether-action-bar');
      expect(actionBar).toBeInTheDocument();

      await waitFor(() => {
        expect(useUIStore.getState().isEtherDissolve).toBe(true);
        expect(actionBar?.className).toContain('ether-action-bar--collapsed');
        expect(actionBar?.className).toContain('opacity-0');
        expect(actionBar?.className).toContain('pointer-events-none');
      });
    });

    it('wakes action bar chrome so drawers can open after writing has entered zen', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      fireEvent.change(screen.getByLabelText('Journal content'), {
        target: { value: '写正文后进入 Zen，再打开元数据抽屉。' },
      });
      fireEvent.focus(screen.getByLabelText('Journal content'));

      const metadataBtn = screen.getByText('元数据').closest('button')!;
      const actionBar = metadataBtn.closest('.ether-action-bar');
      await waitFor(() => {
        expect(useUIStore.getState().isEtherDissolve).toBe(true);
        expect(actionBar?.className).toContain('ether-action-bar--collapsed');
        expect(actionBar?.className).toContain('pointer-events-none');
      });

      fireEvent.pointerDown(screen.getByTestId('zen-drawer-wake-zone'));

      await waitFor(() => {
        expect(actionBar?.className).toContain('ether-action-bar--open');
        expect(actionBar?.className).toContain('opacity-100');
        expect(actionBar?.className).not.toContain('pointer-events-none');
      });

      fireEvent.click(metadataBtn);

      await waitFor(() => {
        expect(metadataBtn).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByTestId('metadata-agent-action-cluster')).toBeInTheDocument();
        expect(useUIStore.getState().isEtherDissolve).toBe(true);
      });

      fireEvent.click(metadataBtn);

      await waitFor(() => {
        expect(metadataBtn).toHaveAttribute('aria-expanded', 'false');
        expect(actionBar?.className).toContain('ether-action-bar--collapsed');
        expect(actionBar?.className).toContain('opacity-0');
        expect(actionBar?.className).toContain('pointer-events-none');
      });
    });

    describe('focus-mode exit hint', () => {
      beforeEach(() => {
        mockUseHealthCheck.mockReturnValue({
          data: { status: 'ok', cli_available: true, compatible: true, health: { status: 'healthy', journal_count: 5 } },
          isLoading: false,
          isError: false,
        });
        useUIStore.getState().setHomeActivated(true);
        vi.useFakeTimers();
      });
      afterEach(() => vi.useRealTimers());

      const type = (value: string) =>
        fireEvent.change(screen.getByLabelText('Journal content'), { target: { value } });
      const idle = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
      const hint = () => screen.getByTestId('zen-exit-hint');

      it('starts at 3.9s of idle so the 1.1s fade completes within 5s, and restarts on every keystroke', () => {
        renderWithProviders(<TheCore />);
        fireEvent.focus(screen.getByLabelText('Journal content'));
        type('一');
        idle(3000);
        type('一二');
        idle(3899);
        expect(hint()).toHaveAttribute('aria-hidden', 'true');
        idle(1);
        expect(hint()).toHaveAttribute('aria-hidden', 'false');
        expect(hint()).toHaveClass('zen-exit-hint--visible');

        type('一二三');
        expect(hint()).not.toHaveClass('zen-exit-hint--visible');
      });

      it('gives way as soon as the action bar returns, and never shows outside focus mode', () => {
        renderWithProviders(<TheCore />);
        idle(10000);
        expect(hint()).not.toHaveClass('zen-exit-hint--visible');

        fireEvent.focus(screen.getByLabelText('Journal content'));
        idle(3900);
        expect(hint()).toHaveClass('zen-exit-hint--visible');
        fireEvent.pointerDown(document.body);
        expect(useUIStore.getState().isEtherDissolve).toBe(false);
        expect(hint()).not.toHaveClass('zen-exit-hint--visible');
        idle(10000);
        expect(hint()).not.toHaveClass('zen-exit-hint--visible');
      });
    });

    it('restores action bar chrome while a drawer is open and dissolves it after closing', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      const metadataBtn = screen.getByText('元数据').closest('button')!;
      const actionBar = metadataBtn.closest('.ether-action-bar');
      expect(actionBar).toBeInTheDocument();

      fireEvent.click(metadataBtn);
      fireEvent.focus(screen.getByLabelText('Journal content'));

      await waitFor(() => {
        expect(useUIStore.getState().isEtherDissolve).toBe(true);
        expect(metadataBtn).toHaveAttribute('aria-expanded', 'true');
        expect(actionBar?.className).toContain('ether-action-bar--open');
        expect(actionBar?.className).toContain('opacity-100');
        expect(actionBar?.className).not.toContain('pointer-events-none');
      });

      fireEvent.click(metadataBtn);

      await waitFor(() => {
        expect(metadataBtn).toHaveAttribute('aria-expanded', 'false');
        expect(actionBar?.className).toContain('ether-action-bar--collapsed');
        expect(actionBar?.className).toContain('opacity-0');
        expect(actionBar?.className).toContain('pointer-events-none');
      });
    });

    it('keeps zen mode while interacting with an open metadata drawer', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      const metadataBtn = screen.getByText('元数据').closest('button')!;
      fireEvent.click(metadataBtn);
      fireEvent.focus(screen.getByLabelText('Journal content'));

      await waitFor(() => {
        expect(useUIStore.getState().isEtherDissolve).toBe(true);
        expect(metadataBtn).toHaveAttribute('aria-expanded', 'true');
      });

      fireEvent.mouseDown(screen.getByText('标题'));

      expect(useUIStore.getState().isEtherDissolve).toBe(true);
    });
  });

  // --- TA-3 Exit Gate: Create-time attachment upload ---

  describe('TA-3 - Attachment upload', () => {
    it('should pass selected files to the create mutation as attachments', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const mockMutateAsync = vi.fn().mockResolvedValue({ id: 'journal-002' });
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      useJournalDraftStore.getState().setContent('content with attachment');
      useJournalDraftStore.getState().updateMetadata({ title: 'Attachment Title' });

      renderWithProviders(<TheCore />);

      // Expand the attachments panel so the file input is mounted.
      fireEvent.click(screen.getByText('附件'));

      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      expect(fileInput).toBeInTheDocument();

      const file = new File(['fake image bytes'], 'test.png', { type: 'image/png' });
      fireEvent.change(fileInput, { target: { files: [file] } });

      fireEvent.click(screen.getByTestId('write-submit-button'));

      await waitFor(() => {
        expect(mockMutateAsync).toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'Attachment Title',
            content: 'content with attachment',
            attachments: [file],
          }),
        );
      });

      await waitFor(() => {
        expect(screen.getByTestId('current-pathname')).toHaveTextContent('/journal/journal-002');
      });
    });
  });

  // --- TA-4 Exit Gate: instant post-save navigation ---

  describe('TA-4 - Instant post-save navigation', () => {
    it('navigates to the saved entry immediately after save succeeds, with no ceremony loader', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);

      const mockMutateAsync = vi.fn().mockResolvedValue({ id: 'journal-ceremony-001' });
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      useJournalDraftStore.getState().setContent('ceremony content');
      useJournalDraftStore.getState().updateMetadata({ title: 'Ceremony Title' });

      renderWithProviders(<TheCore />);

      await act(async () => {
        fireEvent.click(screen.getByTestId('write-submit-button'));
      });

      await waitFor(() => {
        expect(screen.getByTestId('current-pathname')).toHaveTextContent(
          '/journal/journal-ceremony-001',
        );
      });

      // The old 700ms fake-save-ceremony loader must be gone entirely.
      expect(document.querySelector('[class*="min-h-[60vh]"]')).not.toBeInTheDocument();
    });

    it('also navigates immediately when reduced motion is on', async () => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: 5 },
        },
        isLoading: false,
        isError: false,
      });
      useUIStore.getState().setHomeActivated(true);
      mockReducedMotion.value = true;

      const mockMutateAsync = vi.fn().mockResolvedValue({ id: 'journal-reduced-001' });
      mockUseCreateJournal.mockReturnValue({
        mutateAsync: mockMutateAsync,
        isPending: false,
      });

      useJournalDraftStore.getState().setContent('reduced content');
      useJournalDraftStore.getState().updateMetadata({ title: 'Reduced Title' });

      renderWithProviders(<TheCore />);

      await act(async () => {
        fireEvent.click(screen.getByTestId('write-submit-button'));
      });

      await waitFor(() => {
        expect(screen.getByTestId('current-pathname')).toHaveTextContent(
          '/journal/journal-reduced-001',
        );
      });
      expect(document.querySelector('[class*="min-h-[60vh]"]')).not.toBeInTheDocument();
    });
  });

  // --- Phase 2 Wave 2B: minimalist app shell ---

  describe('Minimalist shell (game-cover Hero ritual on /, direct /home write, quiet badge, outer zen glow)', () => {
    const readyJournals = (journalCount: number) => {
      mockUseHealthCheck.mockReturnValue({
        data: {
          status: 'ok',
          cli_available: true,
          compatible: true,
          health: { status: 'healthy', journal_count: journalCount },
        },
        isLoading: false,
        isError: false,
      });
    };

    it('presents the full-bright game-cover Hero Screen on `/` until clicked, then enters write mode', () => {
      readyJournals(5);
      useUIStore.getState().resetHome();

      renderWithProviders(<TheCore />);

      expect(screen.getByTestId('hero-product-title')).toHaveTextContent(
        /早安，记下此刻|午后安静，留住这一刻|傍晚了，今天想留住什么|夜深了，留住这一刻/,
      );
      expect(screen.getByTestId('hero-product-title')).not.toHaveTextContent(/Life Index|人生索引/);
      expect(screen.getByTestId('hero-tagline')).toHaveTextContent('写下随感或长日记，安稳存在本机。');
      expect(screen.getByTestId('hero-weave-prompt')).toHaveTextContent('点击任意处开始记录');
      expect(document.querySelector('.hero-screen-layer')).not.toHaveTextContent(/织星者|Starweaver/);
      expect(useUIStore.getState().homeActivated).toBe(false);

      const heroLayer = document.querySelector('.hero-screen-layer');
      expect(heroLayer).toBeInTheDocument();
      fireEvent.click(heroLayer!);

      expect(useUIStore.getState().homeActivated).toBe(true);
      expect(document.querySelector('.hero-screen-layer')).not.toBeInTheDocument();
      expect(screen.getByPlaceholderText("写下此时的想法... / Write down what's on your mind...")).toBeInTheDocument();
    });

    it.each([
      [4, 59, '夜深了，留住这一刻'],
      [5, 0, '早安，记下此刻'],
      [11, 59, '早安，记下此刻'],
      [12, 0, '午后安静，留住这一刻'],
      [17, 59, '午后安静，留住这一刻'],
      [18, 0, '傍晚了，今天想留住什么'],
      [21, 59, '傍晚了，今天想留住什么'],
      [22, 0, '夜深了，留住这一刻'],
    ])('greets on the cover by the local time %i:%i, above today’s date', (hour, minute, greeting) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 11, 31, hour, minute));
      try {
        readyJournals(5);
        useUIStore.getState().resetHome();
        renderWithProviders(<TheCore />);

        expect(screen.getByRole('heading', { level: 1 })).toBe(screen.getByTestId('hero-product-title'));
        expect(screen.getByTestId('hero-product-title')).toHaveTextContent(greeting);
        expect(screen.getByTestId('hero-welcome-eyebrow')).toHaveTextContent(/^12月31日.*周四$/);
      } finally {
        vi.useRealTimers();
      }
    });

    it('gives the save button the shared action-button motion', () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      renderWithProviders(<TheCore />);

      const saveButton = screen.getByTestId('write-submit-button');
      expect(saveButton).toHaveClass('li-action-btn');
      expect(saveButton).toHaveAttribute('data-action-state', 'idle');
    });

    it('gives the submit-as-new button the same motion after a fragment key conflict', async () => {
      mockUseCreateFragment.mockReturnValue({
        mutateAsync: vi.fn().mockRejectedValue(Object.assign(new Error('conflict'), { code: 'E0206' })),
        isPending: false,
      });
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      renderWithProviders(<TheCore />);
      fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: '同一条碎片' } });
      fireEvent.click(screen.getByTestId('write-submit-button'));

      const freshButton = await screen.findByTestId('capture-fresh-key-submit-button');
      expect(freshButton).toHaveClass('li-action-btn');
      expect(freshButton).toHaveAttribute('data-action-state', 'idle');
    });

    it('lets words be typed right after the cover, and enters Zen only with the first one', () => {
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      readyJournals(5);
      useUIStore.getState().resetHome();
      renderWithProviders(<TheCore />);
      fireEvent.click(document.querySelector('.hero-screen-layer')!);

      const editor = screen.getByLabelText('Journal content');
      expect(editor).toHaveFocus();
      expect(useUIStore.getState().isEtherDissolve).toBe(false);
      fireEvent.change(editor, { target: { value: '早' } });
      expect(useUIStore.getState().isEtherDissolve).toBe(true);
      vi.unstubAllGlobals();
    });

    it('still opens on the Hero cover screen even when a cached draft exists, and restores silently without a jump-prone notice bar', async () => {
      readyJournals(5);
      window.localStorage.clear();
      useUIStore.getState().setHomeActivated(true);

      const firstRender = renderWithProviders(<TheCore />);
      fireEvent.change(screen.getByLabelText('Journal content'), {
        target: { value: '未保存草稿不应跳过封面，也不应弹出占位提示条。' },
      });
      firstRender.unmount();

      useJournalDraftStore.getState().reset();
      useUIStore.getState().resetHome();

      renderWithProviders(<TheCore />);

      expect(document.querySelector('.hero-screen-layer')).toBeInTheDocument();
      expect(screen.getByTestId('hero-weave-prompt')).toHaveTextContent('点击任意处开始记录');
      expect(useUIStore.getState().homeActivated).toBe(false);

      fireEvent.click(document.querySelector('.hero-screen-layer')!);

      await waitFor(() => {
        expect(screen.getByLabelText('Journal content')).toHaveValue(
          '未保存草稿不应跳过封面，也不应弹出占位提示条。',
        );
      });
      expect(screen.queryByTestId('draft-recovered-notice')).not.toBeInTheDocument();
      window.localStorage.clear();
    });

    it('resetHome returns to the cover screen and exits zen mode', () => {
      useUIStore.getState().setHomeActivated(true);
      useUIStore.getState().enterEtherDissolve();

      useUIStore.getState().resetHome();

      expect(useUIStore.getState().homeActivated).toBe(false);
      expect(useUIStore.getState().isEtherDissolve).toBe(false);
    });

    it('shows the quiet fragment badge before any structured capture input', () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      const badge = screen.getByTestId('capture-mode-badge');
      expect(badge).toHaveTextContent('记碎片');
      expect(screen.queryByTestId('capture-fragment-mode-hint')).not.toBeInTheDocument();
    });

    it('explains fragment immutability before saving once plain text is typed', () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().setContent('一条随手记的碎片');

      renderWithProviders(<TheCore />);

      expect(screen.getByTestId('capture-fragment-mode-hint')).toHaveTextContent(
        '按碎片保存，存后正文不可改',
      );
    });

    it('switches the badge to journal mode once the title gets input', () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().updateMetadata({ title: 'Structured entry' });

      renderWithProviders(<TheCore />);

      const badge = screen.getByTestId('capture-mode-badge');
      expect(badge).toHaveTextContent('记日志');
      expect(screen.queryByTestId('capture-fragment-mode-hint')).not.toBeInTheDocument();
    });

    it('switches the badge to journal mode for non-title metadata fields too', () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().updateMetadata({ location: 'Hangzhou, China' });

      renderWithProviders(<TheCore />);

      expect(screen.getByTestId('capture-mode-badge')).toHaveTextContent('记日志');
    });

    it('keeps the fragment badge when only plain content exists', () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().setContent('just a quick thought');

      renderWithProviders(<TheCore />);

      expect(screen.getByTestId('capture-mode-badge')).toHaveTextContent('记碎片');
    });

    it('places the zen glow layer outside the editor card and toggles it with zen mode', async () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);

      renderWithProviders(<TheCore />);

      const glow = screen.getByTestId('zen-glow-layer');
      expect(glow.className).not.toContain('zen-glow-layer--active');
      // The glow is a sibling BEHIND the glass card, never clipped by it.
      expect(glow.closest('.ether-editor-card')).toBeNull();

      fireEvent.focus(screen.getByLabelText('Journal content'));

      await waitFor(() => {
        expect(useUIStore.getState().isEtherDissolve).toBe(true);
        expect(glow.className).toContain('zen-glow-layer--active');
      });

      fireEvent.mouseDown(document.body);

      await waitFor(() => {
        expect(useUIStore.getState().isEtherDissolve).toBe(false);
        expect(glow.className).not.toContain('zen-glow-layer--active');
      });
    });

    describe('write bar', () => {
      const openWriteBar = () => {
        readyJournals(5);
        useUIStore.getState().setHomeActivated(true);
        useJournalDraftStore.getState().setContent('一段正文');
        renderWithProviders(<TheCore />);
        return {
          metadata: screen.getByRole('button', { name: '元数据' }),
          attachments: screen.getByRole('button', { name: '附件' }),
          save: screen.getByTestId('write-submit-button'),
        };
      };

      it('lights the toggles through the shared ghost button and marks the open one', () => {
        const { metadata, attachments } = openWriteBar();
        for (const button of [metadata, attachments]) {
          expect(button).toHaveClass('li-ghost-btn');
          expect(button).toHaveAttribute('data-active', 'false');
          expect(button.className).not.toContain('color-ether-surface-ghost');
        }
        fireEvent.click(metadata);
        expect(metadata).toHaveAttribute('data-active', 'true');
        fireEvent.click(attachments);
        expect(attachments).toHaveAttribute('data-active', 'true');
        expect(metadata).toHaveAttribute('data-active', 'false');
      });

      it('hovers the save button in CSS, only while it can be pressed', () => {
        const { save } = openWriteBar();
        expect(save.className).toContain('enabled:hover:');
        expect(save.style.borderColor).toBe('');
        expect(save.style.background).toBe('');
      });

      it('shows single-line labels on phones instead of hiding them', () => {
        const bar = openWriteBar();
        for (const [button, label] of [[bar.metadata, '元数据'], [bar.attachments, '附件'], [bar.save, '记碎片']] as const) {
          expect(button).toHaveTextContent(label);
          expect(button.querySelector('[class*="sr-only"]')).toBeNull();
          expect(button).toHaveClass('whitespace-nowrap', 'max-sm:h-12');
        }
      });

      it('reserves room for both wordings of a toggle, so its neighbour never moves', () => {
        const { metadata } = openWriteBar();
        const wordings = () => {
          const label = metadata.querySelector('[data-other-label]')!;
          return [label.textContent, label.getAttribute('data-other-label')].sort();
        };
        expect(metadata).toHaveClass('sm:min-w-21');
        const closed = wordings();
        fireEvent.click(metadata);
        expect(metadata).toHaveTextContent('收起');
        expect(wordings()).toEqual(closed);
      });

      it('counts attachments down as soon as one is removed', () => {
        const { attachments } = openWriteBar();
        fireEvent.click(attachments);
        const files = ['a.txt', 'b.txt'].map((name) => new File([name], name, { type: 'text/plain' }));
        fireEvent.change(screen.getByLabelText('上传附件'), { target: { files } });
        expect(attachments).toHaveTextContent('(2)');
        fireEvent.click(screen.getAllByRole('button', { name: '删除附件' })[0]);
        expect(attachments).toHaveTextContent('(1)');
        fireEvent.click(screen.getByRole('button', { name: '删除附件' }));
        expect(attachments).not.toHaveTextContent(/\(\d+\)/);
      });

      it('reports a failed save below the card, clear of the word count and buttons', async () => {
        mockUseCreateFragment.mockReturnValue({
          mutateAsync: vi.fn().mockRejectedValue(Object.assign(new Error('conflict'), { code: 'E0206' })),
          isPending: false,
        });
        const { save } = openWriteBar();
        fireEvent.click(save);
        const conflict = await screen.findByTestId('capture-dedupe-conflict-banner');
        const status = screen.getByTestId('write-save-status');
        expect(status).toContainElement(conflict);
        expect(status.closest('.ether-editor-card')).toBeNull();
        expect(document.querySelector('.ether-action-tray [aria-live]')).toBeNull();
      });

      it('saves from the foot of the metadata panel', async () => {
        const mutateAsync = vi.fn().mockResolvedValue({ id: 'from-panel' });
        mockUseCreateJournal.mockReturnValue({ mutateAsync, isPending: false });
        const { metadata } = openWriteBar();
        fireEvent.click(metadata);
        const panelSave = screen.getByTestId('metadata-mobile-save-button');
        expect(panelSave).toHaveTextContent('记碎片');
        fireEvent.change(document.querySelector('#metadata-title')!, { target: { value: '标题' } });
        expect(panelSave).toHaveTextContent('保存日志');
        fireEvent.click(panelSave);
        await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ title: '标题' })));
      });

      it('never shortens the card label or the mode badge; the summary between them gives way', () => {
        openWriteBar();
        act(() => useJournalDraftStore.getState().updateMetadata({ title: '冬夜' }));
        const label = screen.getByTestId('new-thread-label');
        expect(label).toHaveClass('whitespace-nowrap', 'shrink-0');
        expect(label).not.toHaveClass('truncate');
        expect(label.parentElement).toHaveClass('justify-between', 'gap-2');
        expect(screen.getByTestId('capture-mode-badge')).toHaveClass('shrink-0');
        expect(screen.getByTestId('collapsed-metadata-summary')).toHaveClass('min-w-0');
      });
    });

    it('dynamically switches submit label between Fragment and Journal and exposes collapsed metadata summary with clear', () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      useJournalDraftStore.getState().setContent('随手记一条碎片');

      renderWithProviders(<TheCore />);

      const submitBtn = screen.getByTestId('write-submit-button');
      expect(submitBtn).toHaveTextContent('记碎片');
      expect(screen.queryByTestId('collapsed-metadata-summary')).not.toBeInTheDocument();

      act(() => {
        useJournalDraftStore.getState().updateMetadata({ title: '冬夜漫步', location: '上海' });
      });

      expect(submitBtn).toHaveTextContent('记日志');
      expect(screen.getByTestId('collapsed-metadata-summary')).toHaveTextContent('2');

      fireEvent.click(screen.getByTestId('clear-structured-metadata'));
      expect(submitBtn).toHaveTextContent('记碎片');
      expect(screen.queryByTestId('collapsed-metadata-summary')).not.toBeInTheDocument();
    });

    it('clears pending retry state without navigating when a late fragment retry returns deleted=true', async () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      const createFragment = vi.fn().mockResolvedValue({
        id: 'deleted-frag',
        rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md',
        date: '2026-12-24',
        deduplicated: true,
        deleted: true,
        dedupe_check: 'complete',
        dedupe_unreadable_count: 0,
        unapplied_attachments_count: 0,
        unapplied_attachments: [],
        retained_attachment_count: 0,
        attachments: [],
        warnings: [],
      });
      mockUseCreateFragment.mockReturnValue({
        mutateAsync: createFragment,
        isPending: false,
      });

      renderWithProviders(<TheCore />);

      const textarea = screen.getByLabelText('Journal content');
      fireEvent.change(textarea, { target: { value: '曾被删除的碎片重试' } });
      fireEvent.click(screen.getByTestId('write-submit-button'));

      await waitFor(() => expect(createFragment).toHaveBeenCalledTimes(1));
      await waitFor(() => {
        expect(screen.getByLabelText('Journal content')).toHaveValue('');
      });
      const notice = screen.getByTestId('capture-deleted-notice');
      expect(notice).toHaveTextContent('这条记录此前已被删除，已清除待重试队列，未重新写回。');
      expect(notice.querySelector('a[href="/deleted"]')).not.toBeNull();
      expect(screen.getByTestId('current-pathname')).toHaveTextContent('/');
    });

    it('locks the fragment idempotency key when a 200 response body is truncated (MALFORMED_RESPONSE)', async () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      const seenMessageIds: string[] = [];
      const createFragment = vi
        .fn()
        .mockImplementationOnce(async (payload: { sourceMessageId: string }) => {
          seenMessageIds.push(payload.sourceMessageId);
          const err = Object.assign(new Error('truncated'), {
            name: 'ApiClientError',
            status: 200,
            code: 'MALFORMED_RESPONSE',
          });
          throw err;
        })
        .mockImplementationOnce(async (payload: { sourceMessageId: string }) => {
          seenMessageIds.push(payload.sourceMessageId);
          return {
            id: 'frag-ok',
            rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md',
            date: '2026-12-24',
            deduplicated: true,
            dedupe_check: 'complete',
            dedupe_unreadable_count: 0,
            unapplied_attachments_count: 0,
            unapplied_attachments: [],
            retained_attachment_count: 0,
            attachments: [],
            warnings: [],
          };
        });
      mockUseCreateFragment.mockReturnValue({
        mutateAsync: createFragment,
        isPending: false,
      });

      renderWithProviders(<TheCore />);

      const textarea = screen.getByLabelText('Journal content');
      fireEvent.change(textarea, { target: { value: '截断 200 重试不能存两条' } });
      fireEvent.click(screen.getByTestId('write-submit-button'));
      await waitFor(() => expect(createFragment).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByTestId('write-submit-button'));
      await waitFor(() => expect(createFragment).toHaveBeenCalledTimes(2));

      expect(seenMessageIds).toHaveLength(2);
      expect(seenMessageIds[1]).toBe(seenMessageIds[0]);
    });

    it('preserves newer draft edits when an in-flight late fragment retry returns deleted=true', async () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      let resolveFragment!: (value: unknown) => void;
      const createFragment = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveFragment = resolve;
          }),
      );
      mockUseCreateFragment.mockReturnValue({
        mutateAsync: createFragment,
        isPending: false,
      });

      renderWithProviders(<TheCore />);

      fireEvent.change(screen.getByLabelText('Journal content'), {
        target: { value: '旧重试内容' },
      });
      fireEvent.click(screen.getByTestId('write-submit-button'));
      await waitFor(() => expect(createFragment).toHaveBeenCalledTimes(1));

      // User starts typing fresh content while the previous retry is still resolving
      act(() => {
        useJournalDraftStore.getState().setContent('刚写的新灵感，不能被清掉');
      });

      await act(async () => {
        resolveFragment({
          id: 'deleted-frag',
          rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md',
          date: '2026-12-24',
          deduplicated: true,
          deleted: true,
          dedupe_check: 'complete',
          dedupe_unreadable_count: 0,
          unapplied_attachments_count: 0,
          unapplied_attachments: [],
          retained_attachment_count: 0,
          attachments: [],
          warnings: [],
        });
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(screen.getByTestId('capture-deleted-notice')).toHaveTextContent(
          '之前的待重试记录已移入已删除，已解除重试锁定并保留你刚刚新写的内容，可直接作为新记录提交。',
        );
      });
      expect(screen.getByLabelText('Journal content')).toHaveValue('刚写的新灵感，不能被清掉');
    });

    it('does not pull the user back from /recall when a save completes during Layout exit fade (A5)', async () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      let resolveFragment!: (value: unknown) => void;
      const createFragment = vi.fn(
        () =>
          new Promise((resolve) => {
            resolveFragment = resolve;
          }),
      );
      mockUseCreateFragment.mockReturnValue({
        mutateAsync: createFragment,
        isPending: false,
      });

      // Keeping <TheCore /> mounted while pathname changes to /recall mirrors
      // Layout.tsx's 620ms exit fade animation window.
      renderWithProviders(
        <>
          <TheCore />
          <Link to="/recall">Leave to Recall</Link>
        </>,
        ['/home'],
      );

      fireEvent.change(screen.getByLabelText('Journal content'), {
        target: { value: '离页过渡中完成保存不能把人拉回日记' },
      });
      fireEvent.click(screen.getByTestId('write-submit-button'));
      await waitFor(() => expect(createFragment).toHaveBeenCalledTimes(1));

      fireEvent.click(screen.getByRole('link', { name: 'Leave to Recall' }));
      expect(screen.getByTestId('current-pathname')).toHaveTextContent('/recall');

      await act(async () => {
        resolveFragment({
          id: 'frag-a5',
          rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md',
          date: '2026-12-24',
          deduplicated: false,
          dedupe_check: 'complete',
          dedupe_unreadable_count: 0,
          unapplied_attachments_count: 0,
          unapplied_attachments: [],
          retained_attachment_count: 0,
          attachments: [],
          warnings: [],
        });
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(useJournalDraftStore.getState().leftSaveOutcome).toMatchObject({
          to: '/journal/2026/12/life-index_2026-12-24_001',
        });
      });
      expect(screen.getByTestId('current-pathname')).toHaveTextContent('/recall');
    });

    it('clears the completed fragment snapshot even when navigating from /home to / during save', async () => {
      readyJournals(5);
      useUIStore.getState().setHomeActivated(true);
      const seenMessageIds: string[] = [];
      let resolveFirst!: (value: unknown) => void;
      const createFragment = vi
        .fn()
        .mockImplementationOnce(
          (payload: { sourceMessageId: string }) => new Promise((resolve) => {
            seenMessageIds.push(payload.sourceMessageId);
            resolveFirst = resolve;
          }),
        )
        .mockImplementationOnce(async (payload: { sourceMessageId: string }) => {
          seenMessageIds.push(payload.sourceMessageId);
          return {
            id: 'frag-2',
            rel_path: 'Journals/2026/12/life-index_2026-12-24_002.md',
            date: '2026-12-24',
            deduplicated: false,
            dedupe_check: 'complete',
            dedupe_unreadable_count: 0,
            unapplied_attachments_count: 0,
            unapplied_attachments: [],
            retained_attachment_count: 0,
            attachments: [],
            warnings: [],
          };
        });
      mockUseCreateFragment.mockReturnValue({
        mutateAsync: createFragment,
        isPending: false,
      });

      renderWithProviders(
        <>
          <TheCore />
          <Link to="/">Brand Home</Link>
        </>,
        ['/home'],
      );

      fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: '第一篇碎片' } });
      fireEvent.click(screen.getByTestId('write-submit-button'));
      await waitFor(() => expect(createFragment).toHaveBeenCalledTimes(1));

      // Click brand link from /home -> / while first save is in flight (same mounted component).
      fireEvent.click(screen.getByRole('link', { name: 'Brand Home' }));
      expect(screen.getByTestId('current-pathname')).toHaveTextContent('/');

      await act(async () => {
        resolveFirst({
          id: 'frag-1',
          rel_path: 'Journals/2026/12/life-index_2026-12-24_001.md',
          date: '2026-12-24',
          deduplicated: false,
          dedupe_check: 'complete',
          dedupe_unreadable_count: 0,
          unapplied_attachments_count: 0,
          unapplied_attachments: [],
          retained_attachment_count: 0,
          attachments: [],
          warnings: [],
        });
        await Promise.resolve();
      });

      // Next draft on `/` must get a brand-new idempotency key, never reusing frag-1's.
      fireEvent.change(screen.getByLabelText('Journal content'), { target: { value: '第二篇全新碎片' } });
      fireEvent.click(screen.getByTestId('write-submit-button'));
      await waitFor(() => expect(createFragment).toHaveBeenCalledTimes(2));

      expect(seenMessageIds).toHaveLength(2);
      expect(seenMessageIds[1]).not.toBe(seenMessageIds[0]);
    });
  });
});
