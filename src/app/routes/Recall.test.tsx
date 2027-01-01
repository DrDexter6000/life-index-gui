import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import Recall from './Recall';
import { AI_PLUS_FEATURE_ENABLES } from '@/lib/health-status';
import { HostAgentStreamProvider, resetHostAgentConversationPersistence } from '@/hooks/useHostAgent';
import type { HostAgentConversationTurn, HostAgentStreamPhase, HostAgentStreamStatus } from '@/hooks/useHostAgent';
import { hostAgentAPI } from '@/lib/api-client';
import type { HostAgentHealthResponse, HostAgentQueryResponse } from '@/lib/api-client';

function LocationProbe() {
  const location = useLocation();
  return <span data-testid="location-search">{location.search}</span>;
}

const mockJournalSearchReturn = {
  data: null as {
    results: Array<Record<string, unknown>>;
    total: number;
    entityExpansion?: Record<string, unknown>;
    outsideFilters?: number;
    noConfidentMatch?: boolean;
    warnings?: string[];
    meta?: Record<string, unknown>;
  } | null,
  isLoading: false,
  isError: false,
  error: null as Error | null,
  refetch: vi.fn(),
};

const readyHealth: HostAgentHealthResponse = {
  schema_version: 'gui.host_agent.health.v1',
  running: true,
  ready: true,
  degraded: false,
  mode: 'READY',
  reason: 'ready',
  runtime: { kind: 'external-host-agent', interface_version: 'v1' },
  checks: [],
};

const mockHostHealthReturn = {
  data: null as HostAgentHealthResponse | null,
  isLoading: false,
  isError: false,
};

const mockHostStreamReturn = {
  conversationId: 'host-conv-test',
  turns: [] as HostAgentConversationTurn[],
  status: 'idle' as HostAgentStreamStatus,
  phase: 'idle' as HostAgentStreamPhase,
  statusMessage: null as string | null,
  evidencePreview: [] as HostAgentQueryResponse['evidence'],
  evidenceCount: 0,
  deltaText: '',
  finalResponse: null as HostAgentQueryResponse | null,
  error: null as Error | null,
  events: [] as Array<Record<string, unknown>>,
  start: vi.fn(),
  cancel: vi.fn(),
  retry: vi.fn(),
  reset: vi.fn(),
};

function hostResponse(
  mode: string,
  summary: string,
  evidence: HostAgentQueryResponse['evidence'] = [],
  reason = 'host returned evidence status',
): HostAgentQueryResponse {
  return {
    schema_version: 'gui.host_agent.query_response.v1',
    request_id: 'req-1',
    conversation_id: 'host-conv-test',
    source: 'host-agent',
    mode,
    reason,
    query: 'host query',
    answer: {
      mode,
      reason,
      summary,
      insights: [],
      gap: mode === 'PARTIAL' ? 'not enough evidence for the full answer' : null,
      suggestions: [],
    },
    evidence,
    tool_trace: [{ tool: 'aggregate', status: 'ok' }],
  };
}

function completedTurn(
  id: string,
  query: string,
  finalResponse: HostAgentQueryResponse,
): HostAgentConversationTurn {
  return {
    id,
    query,
    status: 'complete',
    phase: 'complete',
    statusMessage: null,
    evidencePreview: finalResponse.evidence,
    deltaText: finalResponse.answer?.summary ?? '',
    finalResponse,
    error: null,
    events: [{ type: 'final', data: finalResponse }],
  };
}

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) => {
      const map: Record<string, string> = {
        recallSubtitle: 'Search by keyword, date, or mood',
        recallTitleCn: '穿梭至某个时空坐标...',
        recallTitleEn: 'Warp to a space-time coordinate',
        searchPlaceholder: 'Search keywords...',
        searchSubmit: 'Search',
        hostAgentQueryCancel: 'Cancel',
        noResults: 'No matching results found',
        noResultsHint: 'Try different keywords',
        noResultsOutsideFilters: `${vars?.count} outside the filters`,
        loadFailed: 'Load Failed',
        checkNetwork: 'Check your network connection and retry',
        retry: 'Retry',
        searchModeKeyword: 'Keyword',
        searchModeAI: 'AI+',
        recallFilterToggle: 'Filters',
        recallApproxMatchLead: 'Closest matches',
        recallApproxMatchBanner: 'No exact match found — showing the closest related entries.',
        recallApproxMatchBadge: 'Approximate',
        searchDateStart: 'From / 起始日期',
        searchDateEnd: 'To / 结束日期',
        recallTabKeyword: 'Keyword',
        recallTabAI: 'AI+',
        recallResultsShownTotal: 'Showing {{shown}} / total {{total}}',
        recallResultsTotal: '{{total}} in total',
        recallLoadMore: 'Load more',
        hostAgentQueryPlaceholder: 'Ask about your journal...',
        hostAgentQuerySubmit: 'Ask',
        recallAgentInputHint: 'Enter to send · Shift+Enter for new line',
        hostAgentQueryEmpty: 'Enter a question to ask the Host Agent',
        recallResetConversation: 'New Chat',
        hostAgentHealthLoading: 'Connecting...',
        hostAgentUnavailable: 'Host agent unavailable',
        hostAgentTabUnavailable: 'AI+ unavailable - Host Agent not connected',
        hostAgentStreamThinking: 'Thinking through evidence',
        hostAgentStreamThinkingPending: 'Waiting for Host Agent reasoning...',
        hostAgentStreamThinkingUnavailable: 'Host Agent did not provide displayable reasoning for this turn.',
        hostAgentStreamWarming: 'Preparing answer',
        hostAgentStreamStageStatus: 'Preparing stream',
        hostAgentStreamStageEvidence: 'Searching evidence',
        hostAgentStreamStageScaffold: 'Planning query',
        hostAgentStreamStageCallingHostAgent: 'Calling Host Agent',
        hostAgentStreamStageAnswer: 'Writing answer',
        hostAgentStreamEvidenceFound: 'Found {{count}} evidence',
        hostAgentStreamNoEvidence: 'No evidence yet',
        hostAgentStreamElapsed: '{{seconds}}s elapsed',
        hostAgentStreamErrorTitle: 'Stream failed',
        hostAgentStreamErrorBody: 'The Host Agent could not complete this request.',
        hostAgentThinkingToggle: 'Thinking process',
        entityExpansionTitle: 'Entity graph expansion',
        entityExpansionAlias: 'Alias: {{from}} -> {{to}}',
        entityExpansionRelation: 'Relation: {{from}} -> {{to}}',
        entityExpansionGeneric: 'Entity graph expansion',
        entityExpansionMore: '+{{count}} more',
      };
      return (map[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_match, name) => String(vars?.[name] ?? ''));
    },
    lang: 'en',
  }),
}));

vi.mock('@/hooks/useIndexTree', () => ({
  useIndexTreeDiscover: () => ({
    data: {
      data: {
        facets: {
          topic: { values: [{ value: 'life', count: 3, sample_entry_pointers: [] }] },
          people: { values: [{ value: 'Alice', count: 2, sample_entry_pointers: [] }] },
        },
      },
    },
    isLoading: false,
    isError: false,
  }),
}));

let lastSearchHookParams: Record<string, unknown> | null = null;
let lastSearchHookEnabled = true;
let lastDigestHookParams: Record<string, unknown> | null = null;
let mockDigestListReturn: {
  data?: { items: Array<Record<string, unknown>>; total: number; limit: number; offset: number; hasMore: boolean };
  isLoading: boolean;
  isError: boolean;
  refetch: ReturnType<typeof vi.fn>;
} = {
  data: { items: [], total: 0, limit: 20, offset: 0, hasMore: false },
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
};

vi.mock('@/hooks/useJournals', () => ({
  useJournalSearch: (params?: Record<string, unknown>, enabled = true) => {
    lastSearchHookParams = params ?? null;
    lastSearchHookEnabled = enabled;
    return mockJournalSearchReturn;
  },
  useDigestList: (params?: Record<string, unknown>, enabled = true) => {
    if (enabled) lastDigestHookParams = params ?? null;
    return mockDigestListReturn;
  },
}));

vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return {
    ...actual,
    journalAPI: {
      ...actual.journalAPI,
      batchGet: vi.fn(() => new Promise(() => {})),
    },
  };
});

// Delegating mock: most tests drive the deterministic mockHostStreamReturn,
// while the citation round-trip regression flips the flag to exercise the REAL
// useHostAgentStream (and its conversation persistence).
let useRealHostAgentStreamForTest = false;

vi.mock('@/hooks/useHostAgent', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useHostAgent')>();
  return {
    ...actual,
    useHostAgentHealth: () => mockHostHealthReturn,
    useHostAgentStream: (...args: Parameters<typeof actual.useHostAgentStream>) =>
      useRealHostAgentStreamForTest
        ? actual.useHostAgentStream(...args)
        : mockHostStreamReturn,
  };
});

function BackProbe() {
  const navigate = useNavigate();
  return (
    <button type="button" data-testid="back-probe" onClick={() => navigate(-1)}>
      back
    </button>
  );
}

describe('Recall', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    AI_PLUS_FEATURE_ENABLES.groundedQuery = true;
    AI_PLUS_FEATURE_ENABLES.smartMetadata = false;
    mockJournalSearchReturn.data = null;
    mockJournalSearchReturn.isLoading = false;
    mockJournalSearchReturn.isError = false;
    mockJournalSearchReturn.error = null;
    mockHostHealthReturn.data = null;
    mockHostHealthReturn.isLoading = false;
    mockHostHealthReturn.isError = false;
    mockHostStreamReturn.conversationId = 'host-conv-test';
    mockHostStreamReturn.turns = [];
    mockHostStreamReturn.status = 'idle';
    mockHostStreamReturn.phase = 'idle';
    mockHostStreamReturn.statusMessage = null;
    mockHostStreamReturn.evidencePreview = [];
    mockHostStreamReturn.evidenceCount = 0;
    mockHostStreamReturn.deltaText = '';
    mockHostStreamReturn.finalResponse = null;
    mockHostStreamReturn.error = null;
    mockHostStreamReturn.events = [];
    mockHostStreamReturn.start.mockReset();
    mockHostStreamReturn.cancel.mockReset();
    mockHostStreamReturn.reset.mockReset();
  });

  afterEach(() => {
    AI_PLUS_FEATURE_ENABLES.groundedQuery = false;
    AI_PLUS_FEATURE_ENABLES.smartMetadata = false;
  });

  it('keeps keyword tab as the default usable lane', () => {
    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('tab-keyword')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('Search keywords...')).toBeInTheDocument();
  });

  it('labels the complete filter drawer and leaves each mode to its placeholder (no hint line)', () => {
    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    expect(screen.getByRole('button', { name: /Filters/ })).toBeInTheDocument();
    // The hint line repeated the placeholder; it stays gone on all three tabs,
    // and nothing sits between the tabs and the query form.
    expect(screen.queryByTestId('recall-mode-hint')).not.toBeInTheDocument();
    // role="tablist" sits on the tab row itself: the query form must be its direct next sibling.
    expect(screen.getByRole('tablist').nextElementSibling).toBe(screen.getByTestId('keyword-query-form'));

    fireEvent.click(screen.getByTestId('tab-digest'));
    expect(screen.queryByTestId('recall-mode-hint')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tab-agent'));
    expect(screen.queryByTestId('recall-mode-hint')).not.toBeInTheDocument();
  });

  it('opens a graceful Orbit AI+ offline guide with host-agent pairing link when Host Agent is not ready', () => {
    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    const agentTab = screen.getByTestId('tab-agent');
    expect(agentTab).toHaveAttribute('data-agent-ready', 'false');
    fireEvent.click(agentTab);
    expect(screen.getByTestId('agent-unavailable')).toBeInTheDocument();
    expect(screen.getByTestId('agent-offline-guide-link')).toHaveAttribute('href', '/maintenance/host-agent');
  });

  it('enables AI+ when Host Agent health is ready', () => {
    mockHostHealthReturn.data = readyHealth;

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('tab-agent')).toHaveAttribute('data-agent-ready', 'true');
  });

  it('shows graceful offline guide when Host Agent health reports degraded/not ready', () => {
    mockHostHealthReturn.data = {
      ...readyHealth,
      ready: false,
      degraded: true,
      mode: 'NOT_READY',
      reason: 'background_rebuild',
    };

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));
    expect(screen.getByTestId('agent-unavailable')).toBeInTheDocument();
  });

  it('sends Host Agent queries through useHostAgentStream', () => {
    mockHostHealthReturn.data = readyHealth;

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));
    fireEvent.change(screen.getByTestId('agent-query-input'), {
      target: { value: '今年 SkyVision Africa 有几篇？' },
    });
    fireEvent.click(screen.getByTestId('agent-submit'));

    expect(mockHostStreamReturn.start).toHaveBeenCalledWith('今年 SkyVision Africa 有几篇？');
  });

  it.each([
    ['idle', 'idle'],
    ['connecting', 'pending'],
    ['streaming', 'pending'],
    ['complete', 'idle'],
  ] as const)('marks the AI+ submit button while the stream is %s as %s', (status, actionState) => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.status = status;

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('tab-agent'));

    const submit = screen.getByTestId('agent-submit');
    expect(submit).toHaveClass('li-action-btn');
    expect(submit).toHaveAttribute('data-action-state', actionState);
  });

  it('exposes an explicit cancel control while the Host Agent stream is active', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.status = 'streaming';

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));
    fireEvent.click(screen.getByTestId('agent-cancel'));

    expect(mockHostStreamReturn.cancel).toHaveBeenCalledTimes(1);
  });

  it('renders live reasoning text without the retired stage harness', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.status = 'streaming';
    mockHostStreamReturn.phase = 'answering';
    mockHostStreamReturn.statusMessage = 'Reading aggregate output';
    mockHostStreamReturn.deltaText = '今年 SkyVision Africa ';
    mockHostStreamReturn.evidencePreview = [
      {
        id: '2026/02/life-index_2026-02-22_002',
        rel_path: 'Journals/2026/02/life-index_2026-02-22_002.md',
        title: 'SkyVision 无人机项目周会',
        date: '2026-02-22',
      },
    ];
    mockHostStreamReturn.evidenceCount = 1;
    mockHostStreamReturn.turns = [
      {
        id: 'turn-streaming',
        query: '今年 SkyVision Africa 有几篇？',
        status: 'streaming',
        phase: 'answering',
        statusMessage: 'Reading aggregate output',
        evidencePreview: mockHostStreamReturn.evidencePreview,
        deltaText: mockHostStreamReturn.deltaText,
        finalResponse: null,
        error: null,
        events: [],
      },
    ];

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));
    expect(screen.getByTestId('host-agent-stream-panel')).toBeInTheDocument();
    expect(screen.queryByTestId('host-agent-stream-stages')).not.toBeInTheDocument();
    expect(screen.getByTestId('host-agent-live-thinking')).toHaveTextContent('今年 SkyVision Africa');
    expect(screen.getByTestId('host-agent-stream-delta')).toHaveTextContent('今年 SkyVision Africa');
    expect(screen.queryByTestId('agent-reset-button')).not.toBeInTheDocument();
  });

  it('shows Host Agent stream status before any delta arrives', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.status = 'streaming';
    mockHostStreamReturn.phase = 'calling_host_agent' as HostAgentStreamPhase;
    mockHostStreamReturn.statusMessage = 'Calling configured host agent runtime.';
    mockHostStreamReturn.deltaText = '';
    mockHostStreamReturn.turns = [
      {
        id: 'turn-status',
        query: '刚刚记录了什么？',
        status: 'streaming',
        phase: 'calling_host_agent' as HostAgentStreamPhase,
        statusMessage: 'Calling configured host agent runtime.',
        evidencePreview: [],
        deltaText: '',
        finalResponse: null,
        error: null,
        events: [],
      },
    ];

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));

    const panel = screen.getByTestId('host-agent-stream-panel');
    expect(panel).toHaveTextContent('Calling Host Agent');
    expect(panel).toHaveTextContent('Calling configured host agent runtime.');
    expect(screen.getByTestId('host-agent-stream-delta')).not.toHaveTextContent('Waiting for Host Agent reasoning');
  });

  it('renders a two-turn Host Agent conversation with badge, reason, and evidence links', () => {
    mockHostHealthReturn.data = readyHealth;
    const first = hostResponse('GROUNDED', '今年 SkyVision Africa 有 1 篇。', [
      {
        id: '2026/02/life-index_2026-02-22_002',
        rel_path: 'Journals/2026/02/life-index_2026-02-22_002.md',
        title: 'SkyVision 无人机项目周会',
        date: '2026-02-22',
      },
    ], 'aggregate counted cited journals');
    const second = hostResponse('GROUNDED', '后续动作是安排无人机样机讨论。', [
      {
        id: '2026/03/life-index_2026-03-05_001',
        rel_path: 'Journals/2026/03/life-index_2026-03-05_001.md',
        title: 'SkyVision follow-up',
        date: '2026-03-05',
      },
    ], 'cited evidence was read earlier in this conversation');
    mockHostStreamReturn.turns = [
      completedTurn('turn-1', '今年 SkyVision Africa 有几篇？', first),
      completedTurn('turn-2', '那后续做了什么？', second),
    ];
    mockHostStreamReturn.status = 'complete';
    mockHostStreamReturn.finalResponse = second;

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));

    const userTurns = screen.getAllByTestId('agent-turn-user');
    const agentTurns = screen.getAllByTestId('agent-turn-agent');
    expect(userTurns).toHaveLength(2);
    expect(agentTurns).toHaveLength(2);
    expect(userTurns[0]).toHaveTextContent('今年 SkyVision Africa 有几篇？');
    expect(userTurns[1]).toHaveTextContent('那后续做了什么？');
    expect(within(agentTurns[0]).getByTestId('host-agent-mode-badge')).toHaveTextContent('hostAgentModeCited');
    expect(within(agentTurns[0]).getByTestId('host-agent-reason')).toHaveTextContent('aggregate counted cited journals');
    expect(within(agentTurns[1]).getByTestId('host-agent-reason')).toHaveTextContent(
      'cited evidence was read earlier in this conversation',
    );
    expect(screen.getByRole('link', { name: 'SkyVision 无人机项目周会' })).toHaveAttribute(
      'href',
      '/journal/2026/02/life-index_2026-02-22_002',
    );
  });

  it('folds completed thinking and wires related continuation queries back to Host Agent stream', () => {
    mockHostHealthReturn.data = readyHealth;
    const finalResponse = hostResponse('GROUNDED', '关于您的这个问题，建议继续追踪报价模型。', [
      {
        id: '2026/02/life-index_2026-02-22_002',
        rel_path: 'Journals/2026/02/life-index_2026-02-22_002.md',
        title: 'SkyVision 无人机项目周会',
        date: '2026-02-22',
        snippet: '会议讨论了 SkyVision Africa 的报价模型。',
      },
    ], 'journal evidence read');
    finalResponse.answer = {
      ...finalResponse.answer!,
      work_summary: '使用 aggregate 计数，读了 1 篇日志。',
      suggestions: ['继续查报价模型后续'],
    };
    mockHostStreamReturn.turns = [
      {
        ...completedTurn('turn-1', '今年 SkyVision Africa 有几篇？', finalResponse),
        deltaText: 'discover: 分类为 count\nnavigate: 读取日志证据\n',
      },
    ];

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));

    const thinking = screen.getByTestId('host-agent-thinking-collapsible');
    expect(thinking).toHaveClass('host-agent-thinking-collapsible');
    expect(screen.getByTestId('agent-query-results')).toHaveClass('host-agent-result-enter');
    expect(thinking).toHaveTextContent('Thinking process');
    expect(thinking.querySelector('summary .material-symbols-outlined')).toHaveTextContent('chevron_right');
    expect(thinking).toHaveTextContent('discover: 分类为 count');
    expect(screen.getByTestId('host-agent-work-summary')).toHaveTextContent('使用 aggregate 计数');

    fireEvent.click(screen.getByRole('button', { name: '继续查报价模型后续' }));

    expect(mockHostStreamReturn.start).toHaveBeenCalledWith('继续查报价模型后续');
  });

  it('lists what was looked up in plain words and never repeats the answer as its own reasoning', () => {
    mockHostHealthReturn.data = readyHealth;
    const summary = '你在 12 月 21 日去了西湖 [西湖漫步](Journals/2026/12/life-index_2026-12-21_001.md)。';
    const finalResponse = hostResponse('GROUNDED', summary, [
      {
        id: '2026/12/life-index_2026-12-21_001',
        rel_path: 'Journals/2026/12/life-index_2026-12-21_001.md',
        title: '西湖漫步',
        date: '2026-12-21',
        snippet: '沿着苏堤走了半圈。',
      },
    ]);
    const streamed = '你在 12 月 21 日去了西湖 [[cite:Journals/2026/12/life-index_2026-12-21_001.md]]。';
    mockHostStreamReturn.turns = [
      {
        ...completedTurn('turn-1', '最近去西湖了吗？', {
          ...finalResponse,
          tool_trace: [{ tool: 'search', round: 1, evidence_count: 4 }, { tool: 'journal_get', round: 2 }],
        }),
        deltaText: streamed,
      },
    ];
    const page = () => (
      <MemoryRouter>
        <Recall />
      </MemoryRouter>
    );
    const { unmount } = render(page());
    fireEvent.click(screen.getByTestId('tab-agent'));
    const thinking = screen.getByTestId('host-agent-thinking-collapsible');
    expect(thinking).toHaveTextContent('recallStepSearch');
    expect(thinking).toHaveTextContent('recallStepRead');
    expect(thinking).not.toHaveTextContent('journal_get');
    expect(thinking).not.toHaveTextContent('西湖');
    unmount();

    mockHostStreamReturn.turns = [
      { ...completedTurn('turn-2', '最近去西湖了吗？', { ...finalResponse, tool_trace: [] }), deltaText: streamed },
    ];
    render(page());
    fireEvent.click(screen.getByTestId('tab-agent'));
    expect(screen.queryByTestId('host-agent-thinking-collapsible')).not.toBeInTheDocument();
  });

  it('does not present transport status trace as completed reasoning', () => {
    mockHostHealthReturn.data = readyHealth;
    const finalResponse = hostResponse('GROUNDED', '关于您的这个问题，日志已找到。', [
      {
        id: '2026/06/life-index_2026-06-22_003.md',
        rel_path: 'Journals/2026/06/life-index_2026-06-22_003.md',
        title: 'GUI 智能层元数据体验整理与搜索验证',
        date: '2026-06-22',
        excerpt: '今天继续梳理 Life Index GUI 智能层。',
      },
    ]);
    mockHostStreamReturn.turns = [
      {
        ...completedTurn('turn-status-only', '刚刚记录了什么？', finalResponse),
        deltaText: '',
        events: [
          { type: 'status', data: { phase: 'calling_host_agent', message: 'Calling configured host agent runtime.' } },
          { type: 'final', data: finalResponse },
        ],
      },
    ];

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));

    const thinking = screen.getByTestId('host-agent-thinking-collapsible');
    expect(thinking).toHaveTextContent('Thinking process');
    expect(thinking).toHaveTextContent('Host Agent did not provide displayable reasoning');
    expect(thinking).not.toHaveTextContent('Calling configured host agent runtime.');
  });

  it('renders UNGROUNDED answers with text and reason instead of hiding the answer', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.status = 'complete';
    mockHostStreamReturn.finalResponse = hostResponse(
      'UNGROUNDED',
      '宿主 agent 给出了答案，但不能标成 grounded。',
      [],
      'citation not read in this conversation',
    );

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));
    expect(screen.getByTestId('host-agent-answer')).toHaveTextContent('宿主 agent 给出了答案');
    expect(screen.getByTestId('host-agent-mode-badge')).toHaveTextContent('hostAgentModeUncited');
    expect(screen.getByTestId('host-agent-reason')).toHaveTextContent('citation not read in this conversation');
    expect(screen.getByTestId('host-agent-evidence-empty')).toHaveTextContent('hostAgentNoCitedEvidence');
  });

  it('keeps the AI+ query input above the conversation results', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.turns = [
      completedTurn('turn-1', '最近晚睡趋势怎么样？', hostResponse('PARTIAL', '证据不足以判断趋势。')),
    ];

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));
    const thread = screen.getByTestId('agent-conversation-thread');
    const form = screen.getByTestId('agent-follow-up-form');
    expect(form.compareDocumentPosition(thread) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the AI+ query form constrained to the recall content width', () => {
    mockHostHealthReturn.data = readyHealth;

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));

    const form = screen.getByTestId('agent-follow-up-form');
    expect(form).toHaveClass('li-workbench');
    expect(form).toHaveClass('recall-query-workbench');
    expect(screen.queryByTestId('agent-reset-button')).not.toBeInTheDocument();
  });

  it('uses an auto-growing multi-line AI+ textarea and resets it to one line after sending', () => {
    mockHostHealthReturn.data = readyHealth;
    const scrollHeightSpy = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(72);
    try {
      render(
        <MemoryRouter>
          <Recall />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByTestId('tab-agent'));

      const input = screen.getByTestId('agent-query-input');
      expect(input.tagName).toBe('TEXTAREA');
      expect(input).toHaveAttribute('rows', '1');
      expect(input).toHaveClass('max-h-32', 'resize-none', 'overflow-y-auto');
      expect(screen.getByTestId('agent-input-hint')).toHaveTextContent(
        'Enter to send · Shift+Enter for new line',
      );

      fireEvent.change(input, { target: { value: '第一行\n第二行\n第三行' } });
      expect(input.style.height).toBe('72px');

      fireEvent.keyDown(input, { key: 'Enter' });
      expect(mockHostStreamReturn.start).toHaveBeenCalledWith('第一行\n第二行\n第三行');
      expect(input).toHaveValue('');
      expect(input.style.height).toBe('');
    } finally {
      scrollHeightSpy.mockRestore();
    }
  });

  it('submits AI+ on Enter, reserves Shift+Enter for new lines, and ignores IME composition Enter', () => {
    mockHostHealthReturn.data = readyHealth;

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('tab-agent'));
    const input = screen.getByTestId('agent-query-input');
    fireEvent.change(input, { target: { value: '第一行' } });

    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    expect(mockHostStreamReturn.start).not.toHaveBeenCalled();

    fireEvent.compositionStart(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mockHostStreamReturn.start).not.toHaveBeenCalled();
    fireEvent.compositionEnd(input);

    const composingEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    fireEvent(input, composingEnter);
    expect(mockHostStreamReturn.start).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: '第一行\n第二行' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mockHostStreamReturn.start).toHaveBeenCalledTimes(1);
    expect(mockHostStreamReturn.start).toHaveBeenCalledWith('第一行\n第二行');
    expect(input).toHaveValue('');
  });

  it('keeps the AI+ input bar and mode tabs vertically steady when the first question creates a conversation', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.turns = [];
    const page = () => (
      <MemoryRouter>
        <Recall />
      </MemoryRouter>
    );

    const view = render(page());
    fireEvent.click(screen.getByTestId('tab-agent'));

    const tablistBefore = screen.getByRole('tablist');
    const fixedControlsBefore = screen.getByTestId('recall-fixed-controls');
    const dockBefore = screen.getByTestId('agent-turn-dock');
    const tablistClassBefore = tablistBefore.className;
    const fixedControlsClassBefore = fixedControlsBefore.className;

    expect(tablistBefore).not.toHaveClass('-mt-2');
    expect(fixedControlsBefore).toHaveClass('recall-fixed-controls--floating');
    expect(dockBefore).toHaveClass('turn-dock', 'invisible');

    mockHostStreamReturn.turns = [
      completedTurn('turn-1', '第一问', hostResponse('GROUNDED', '回答')),
    ];
    mockHostStreamReturn.status = 'complete';
    view.rerender(page());

    const tablistAfter = screen.getByRole('tablist');
    const fixedControlsAfter = screen.getByTestId('recall-fixed-controls');
    const dockAfter = screen.getByTestId('agent-turn-dock');

    expect(tablistAfter.className).toBe(tablistClassBefore);
    expect(tablistAfter.className).not.toContain('-mt-2');
    expect(fixedControlsAfter.className).toBe(fixedControlsClassBefore);
    expect(dockAfter).toBeInTheDocument();
    expect(dockAfter).not.toHaveClass('invisible');
    expect(within(dockAfter).getByTestId('agent-reset-button')).toBeInTheDocument();
  });

  it('styles the Recall filter toggle as a ghost pill with active state', () => {
    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    const toggle = screen.getByTestId('recall-filter-toggle');
    expect(toggle).toHaveClass('li-ghost-btn', 'rounded-full');
    expect(toggle).toHaveAttribute('data-active', 'false');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('data-active', 'true');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('marks keyword result rows with FLIP ids for smooth filter reflow', () => {
    mockJournalSearchReturn.data = {
      results: [
        { id: 'row-a', title: 'Row A', excerpt: 'a', date: '2026-05-01', topics: [], moods: [] },
        { id: 'row-b', title: 'Row B', excerpt: 'b', date: '2026-05-02', topics: [], moods: [] },
      ],
      total: 2,
    };

    render(
      <MemoryRouter initialEntries={['/recall?q=walk']}>
        <Recall />
      </MemoryRouter>,
    );

    const results = screen.getByTestId('keyword-results');
    const flipIds = [...results.querySelectorAll('[data-flip-id]')].map((node) =>
      node.getAttribute('data-flip-id'),
    );
    expect(flipIds).toEqual(['row-a', 'row-b']);
  });

  it('keeps English mobile search controls shrinkable inside the query cards', () => {
    mockHostHealthReturn.data = readyHealth;

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    const keywordForm = screen.getByTestId('keyword-query-form');
    const keywordCard = keywordForm.querySelector('.search-input-card');
    const keywordInput = screen.getByLabelText('Search keywords...');
    const keywordButton = screen.getByRole('button', { name: 'Search' });

    expect(keywordCard).toHaveClass('min-w-0');
    expect(keywordInput).toHaveClass('min-w-0');
    expect(keywordButton).toHaveClass('px-3');
    expect(keywordButton).toHaveClass('sm:px-5');
    expect(keywordButton).toHaveClass('whitespace-nowrap');

    fireEvent.click(screen.getByTestId('tab-agent'));

    const agentForm = screen.getByTestId('agent-follow-up-form');
    const agentCard = agentForm.querySelector('.search-input-card');
    const agentInput = screen.getByTestId('agent-query-input');
    const agentButton = screen.getByTestId('agent-submit');

    expect(agentCard).toHaveClass('min-w-0');
    expect(agentInput).toHaveClass('min-w-0');
    expect(agentButton).toHaveClass('px-3');
    expect(agentButton).toHaveClass('sm:px-5');
    expect(agentButton).toHaveClass('whitespace-nowrap');
  });

  it('pins reset with the AI+ controls and adds bottom clearance for completed turns', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.turns = [
      completedTurn('turn-1', '最近晚睡趋势怎么样？', hostResponse('PARTIAL', '证据不足以判断趋势。')),
    ];

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));
    const fixedControls = screen.getByTestId('recall-fixed-controls');
    const form = screen.getByTestId('agent-follow-up-form');
    const reset = within(form).getByTestId('agent-reset-button');
    expect(fixedControls).toHaveClass('recall-fixed-controls', 'recall-fixed-controls--floating');
    expect(fixedControls).toContainElement(reset);
    expect(within(reset).getByText('restart_alt')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('recall-scroll-pane')).toHaveClass('recall-scroll-pane', 'recall-scroll-pane--under');
    expect(form).toHaveClass('recall-query-workbench');
    expect(screen.getByTestId('agent-conversation-thread')).toBeInTheDocument();
    expect(screen.getByTestId('agent-conversation-thread')).not.toContainElement(reset);

    fireEvent.click(reset);
    expect(mockHostStreamReturn.reset).toHaveBeenCalledTimes(1);
  });

  it('keeps the fixed reset available for existing turns after a stream error', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.status = 'error';
    mockHostStreamReturn.turns = [
      completedTurn('turn-complete', 'Existing question', hostResponse('GROUNDED', 'Existing answer')),
    ];

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));
    expect(within(screen.getByTestId('agent-follow-up-form')).getByTestId('agent-reset-button')).toBeEnabled();
  });

  it('offers retry on the latest interrupted turn only', () => {
    const interrupted = (id: string) => ({
      ...completedTurn(id, `Question ${id}`, hostResponse('GROUNDED', '')),
      status: 'error' as const,
      phase: 'error' as const,
      finalResponse: null,
      error: new Error('Host Agent stream ended before a final response.'),
    });
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.status = 'error';
    mockHostStreamReturn.turns = [interrupted('old'), interrupted('new')];

    render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('tab-agent'));

    const [older, latest] = screen.getAllByTestId('agent-turn');
    expect(within(older).queryByTestId('host-agent-stream-retry')).not.toBeInTheDocument();
    fireEvent.click(within(latest).getByTestId('host-agent-stream-retry'));
    expect(mockHostStreamReturn.retry).toHaveBeenCalledTimes(1);
  });

  it('opens a conversation at its latest question, with earlier ones in the row above', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.turns = ['first', 'second', 'third'].map((id) => (
      completedTurn(id, `Question ${id}`, hostResponse('GROUNDED', `Answer ${id}`))
    ));
    const tops: Record<string, number> = { first: 8, second: 1000, third: 2000 };
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(5000);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
      const id = this.dataset.turnBubble;
      const scrolled = document.querySelector('[data-testid="recall-scroll-pane"]')?.scrollTop ?? 0;
      return new DOMRect(0, id ? tops[id] - scrolled : 0, 100, 40);
    });

    try {
      render(
        <MemoryRouter>
          <Recall />
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByTestId('tab-agent'));

      expect(screen.getByTestId('recall-scroll-pane').scrollTop).toBe(1992);
      const row = screen.getByRole('navigation', { name: 'recallTurnNavLabel' });
      expect(within(row).getAllByRole('button').map((chip) => chip.title)).toEqual([
        'Question first',
        'Question second',
      ]);
      expect(screen.getAllByTestId('agent-turn-user').map((bubble) => bubble.hasAttribute('data-away')))
        .toEqual([true, true, false]);

      // Another tab empties the pane; coming back opens the conversation the same way.
      fireEvent.click(screen.getByTestId('tab-keyword'));
      screen.getByTestId('recall-scroll-pane').scrollTop = 0;
      fireEvent.click(screen.getByTestId('tab-agent'));
      expect(screen.getByTestId('recall-scroll-pane').scrollTop).toBe(1992);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('preserves keyword URL query and date filters', () => {
    render(
      <MemoryRouter initialEntries={['/recall?q=foo']}>
        <Recall />
        <LocationProbe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByText('Filters'));
    fireEvent.change(screen.getByLabelText('From / 起始日期'), {
      target: { value: '2026-05-01' },
    });
    fireEvent.blur(screen.getByLabelText('From / 起始日期'));

    const search = screen.getByTestId('location-search').textContent;
    expect(search).toContain('q=foo');
    expect(search).toContain('start=2026-05-01');
  });

  it('keeps the ranking the CLI returned for words, and sorts by date when only filters are set', () => {
    mockJournalSearchReturn.data = {
      results: [
        { id: 'older', title: 'Older', excerpt: 'o', date: '2026-05-01', topics: [], moods: [] },
        { id: 'newer', title: 'Newer', excerpt: 'n', date: '2026-05-03', topics: [], moods: [] },
      ],
      total: 2,
    };

    const linksAt = (url: string) => {
      const view = render(
        <MemoryRouter initialEntries={[url]}>
          <Recall />
        </MemoryRouter>,
      );
      const links = [...screen.getByTestId('keyword-results').querySelectorAll('a')].map((card) => card.getAttribute('href'));
      view.unmount();
      return links;
    };

    expect(linksAt('/recall?q=test')).toEqual(['/journal/older', '/journal/newer']);
    expect(linksAt('/recall?start=2026-01-01')).toEqual(['/journal/newer', '/journal/older']);
  });

  it('explains a query the CLI cannot read instead of reporting a failed load', () => {
    mockJournalSearchReturn.isError = true;
    mockJournalSearchReturn.error = Object.assign(new Error('raw'), { code: 'E0001' });
    render(
      <MemoryRouter initialEntries={['/recall?q=NOT%20test']}>
        <Recall />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('keyword-syntax-error')).toHaveTextContent('searchSyntaxErrorHint');
    expect(screen.queryByTestId('keyword-error')).not.toBeInTheDocument();
  });

  it.each([
    ["index_stale: 37 fragment(s) need reindexing, run 'life-index index'"],
    ['  Index_Stale: entity graph rebuild pending  '],
  ])('keeps index upkeep notes to itself (%s)', (warning) => {
    mockJournalSearchReturn.data = {
      results: [{ id: 'a', title: 'A', excerpt: 'a', date: '2026-05-01', topics: [], moods: [] }],
      total: 1,
      warnings: [warning],
    };
    render(
      <MemoryRouter initialEntries={['/recall?q=test']}>
        <Recall />
      </MemoryRouter>,
    );
    expect(screen.queryByTestId('keyword-search-warnings')).not.toBeInTheDocument();
  });

  it('still shows the warnings that are meant for the reader', () => {
    mockJournalSearchReturn.data = {
      results: [{ id: 'a', title: 'A', excerpt: 'a', date: '2026-05-01', topics: [], moods: [] }],
      total: 1,
      warnings: [
        "index_stale: 37 fragment(s) need reindexing, run 'life-index index'",
        '3 entries could not be read',
      ],
    };
    render(
      <MemoryRouter initialEntries={['/recall?q=test']}>
        <Recall />
      </MemoryRouter>,
    );
    const warnings = screen.getByTestId('keyword-search-warnings');
    expect(warnings).toHaveTextContent('archivesWarningsTitle (1)');
    expect(warnings).toHaveTextContent('3 entries could not be read');
    expect(warnings).not.toHaveTextContent('index_stale');
  });

  it.each([
    ['query_classification: broad'],
    ['Query_Classification: "navigational"'],
  ])('no longer specially hides the retired warning %s — only index_stale is filtered', (warning) => {
    // CLI v2.1.0 no longer emits `query_classification`, and the GUI's special-case
    // filter for it was retired with the other 2.0.0 shims (CLI v2.1.0 baseline). Should one
    // ever arrive it is an ordinary reader-facing warning: shown and counted, never
    // silently stripped — while `index_stale:` keeps being hidden as index upkeep.
    mockJournalSearchReturn.data = {
      results: [{ id: 'a', title: 'A', excerpt: 'a', date: '2026-05-01', topics: [], moods: [] }],
      total: 1,
      warnings: [warning, "index_stale: 37 fragment(s) need reindexing, run 'life-index index'"],
    };
    render(
      <MemoryRouter initialEntries={['/recall?q=test']}>
        <Recall />
      </MemoryRouter>,
    );
    const warnings = screen.getByTestId('keyword-search-warnings');
    expect(warnings).toHaveTextContent('archivesWarningsTitle (1)');
    expect(warnings).toHaveTextContent(warning);
    expect(warnings).not.toHaveTextContent('index_stale');
  });

  it('says when an empty result has matches outside the filters', () => {
    const renderEmpty = (outsideFilters?: number) => {
      mockJournalSearchReturn.data = { results: [], total: 0, outsideFilters };
      const view = render(
        <MemoryRouter initialEntries={['/recall?q=test&start=2026-01-01']}>
          <Recall />
        </MemoryRouter>,
      );
      const text = screen.getByTestId('keyword-empty').textContent;
      view.unmount();
      return text;
    };

    expect(renderEmpty(3)).toContain('3 outside the filters');
    expect(renderEmpty(0)).toContain('Try different keywords');
    expect(renderEmpty()).toContain('Try different keywords');
  });

  it('highlights only CLI matched_wordings when provided and discloses approximate keyword results', () => {
    mockJournalSearchReturn.data = {
      results: [
        {
          id: 'near',
          title: 'SkyVision notes',
          excerpt: 'Aerial drone planning',
          date: '2026-05-01',
          topics: [],
          moods: [],
          confidence: 'low',
          matchLevel: 'partial',
          matchedWordings: ['aerial'],
        },
        {
          id: 'exact',
          title: 'Other notes',
          excerpt: 'No shared terms',
          date: '2026-05-02',
          topics: [],
          moods: [],
        },
      ],
      total: 2,
      noConfidentMatch: true,
    };

    render(
      <MemoryRouter initialEntries={['/recall?q=SkyVision%20drone']}>
        <Recall />
      </MemoryRouter>,
    );

    const banner = screen.getByTestId('keyword-approx-match-banner');
    expect(banner).toHaveTextContent('No exact match found — showing the closest related entries.');
    expect(banner).toHaveTextContent('Closest matches');
    expect(banner).toHaveClass('border-l-2', 'border-l-[var(--color-cyan)]/65', 'border-b-white/[0.07]');
    expect(banner).not.toHaveClass('rounded-xl');
    expect(banner.className).not.toMatch(/rounded|bg-/);
    expect(screen.getAllByTestId('journal-card-approx-badge')).toHaveLength(1);
    expect(screen.getAllByTestId('search-highlight-mark').map((mark) => mark.textContent)).toEqual([
      'Aerial',
    ]);
  });

  it('skips boolean operators and negated terms in legacy fallback highlighting', () => {
    mockJournalSearchReturn.data = {
      results: [
        {
          id: 'legacy-walk',
          title: '河边散步 NOT 下雨',
          excerpt: '晚风很轻，没有下雨',
          date: '2026-05-03',
          topics: [],
          moods: [],
        },
      ],
      total: 1,
    };

    render(
      <MemoryRouter initialEntries={['/recall?q=' + encodeURIComponent('散步 NOT 下雨')]}>
        <Recall />
      </MemoryRouter>,
    );

    expect(screen.getAllByTestId('search-highlight-mark').map((mark) => mark.textContent)).toEqual([
      '散步',
    ]);
  });

  it('shows localized topic facets while sending the raw topic value to search', () => {
    render(
      <MemoryRouter initialEntries={['/recall?q=walk']}>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
    fireEvent.click(screen.getByText('#Daily Life'));

    expect(screen.queryByText('#life')).not.toBeInTheDocument();
    expect(lastSearchHookParams?.topics).toEqual(['life']);
  });

  it('shows entity graph attribution for keyword search alias and relation expansions', () => {
    mockJournalSearchReturn.data = {
      results: [
        { id: 'result', title: 'Entity Result', excerpt: 'e', date: '2026-05-01', topics: [], moods: [] },
      ],
      total: 1,
      entityExpansion: {
        applied: true,
        expansions: [
          { from: 'Ally', to: ['Alice'], via: 'alias', entity_id: 'actor-alice', primary_name: 'Alice' },
          { from: '女儿', to: ['Alice', 'Ally'], via: 'relation', entity_id: 'actor-alice', primary_name: 'Alice' },
          { from: 'field-note', to: ['Alice'], via: 'unknown', entity_id: 'actor-alice', primary_name: 'Alice' },
          { from: 'self', to: ['Alice'], via: 'self', entity_id: 'actor-alice', primary_name: 'Alice' },
        ],
      },
    };

    render(
      <MemoryRouter initialEntries={['/recall?q=Ally']}>
        <Recall />
      </MemoryRouter>,
    );

    const strip = screen.getByTestId('entity-expansion-strip');
    expect(strip).toHaveTextContent('Entity graph expansion');
    expect(strip).toHaveTextContent('Alias: Ally -> Alice');
    expect(strip).toHaveTextContent('Relation: 女儿 -> Alice, Ally');
    expect(strip).toHaveTextContent('+1 more');
    expect(screen.getAllByRole('link', { name: /Alice/ })[0]).toHaveAttribute(
      'href',
      '/maintenance/entities',
    );
  });

  it('does not show entity graph attribution when keyword search has no expansion', () => {
    mockJournalSearchReturn.data = {
      results: [
        { id: 'result', title: 'Plain Result', excerpt: 'e', date: '2026-05-01', topics: [], moods: [] },
      ],
      total: 1,
    };

    render(
      <MemoryRouter initialEntries={['/recall?q=plain']}>
        <Recall />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('entity-expansion-strip')).not.toBeInTheDocument();
  });

  it('does not render legacy gateway or Agent Bridge user-facing language', () => {
    mockHostHealthReturn.data = readyHealth;
    mockHostStreamReturn.finalResponse = hostResponse('GROUNDED', '这是宿主 agent 的答案。');
    mockHostStreamReturn.status = 'complete';

    const { container } = render(
      <MemoryRouter>
        <Recall />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('tab-agent'));
    const html = container.innerHTML.toLowerCase();
    expect(html).not.toContain('gateway');
    expect(html).not.toContain('agent bridge');
    expect(html).not.toContain('llm');
    expect(html).not.toContain('api key');
  });

  it('exposes merged topic/people facet filters and native journal/fragment entry-kind filter without digest pill', () => {
    mockJournalSearchReturn.data = {
      results: [
        { id: 'f1', title: 'Quick Fragment', excerpt: 'b', date: '2026-05-02', topics: [], moods: [], entryKind: 'fragment' },
      ],
      total: 1,
    };

    render(
      <MemoryRouter initialEntries={['/recall?q=all']}>
        <Recall />
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('recall-index-tree-link')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Filters/i }));
    expect(screen.getByTestId('recall-facet-filters')).toBeInTheDocument();
    expect(screen.queryByTestId('recall-kind-filter-digest')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('recall-kind-filter-fragment'));

    expect(lastSearchHookParams?.entryKinds).toEqual(['fragment']);
    expect(screen.getByText('Quick Fragment')).toBeInTheDocument();
  });

  it('restores the AI+ tab from ?tab=agent on mount and drops the param on Keyword', () => {
    render(
      <MemoryRouter initialEntries={['/recall?tab=agent']}>
        <Recall />
        <LocationProbe />
      </MemoryRouter>,
    );

    expect(screen.getByTestId('tab-agent')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('location-search').textContent).toContain('tab=agent');

    fireEvent.click(screen.getByTestId('tab-keyword'));

    expect(screen.getByTestId('tab-keyword')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('location-search').textContent).not.toContain('tab=');
  });

  it('keeps the AI+ tab and full conversation after a citation round-trip', async () => {
    // Regression: clicking an AI+ citation unmounted Recall; Back landed on an
    // empty Keyword tab with an empty AI+ thread.
    resetHostAgentConversationPersistence();
    useRealHostAgentStreamForTest = true;
    const streamSpy = vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* () {
      yield { type: 'delta', data: { text: '正在核对归档…' } };
      yield {
        type: 'final',
        data: hostResponse('GROUNDED', '今年 SkyVision Africa 有 1 篇。', [
          {
            id: '2026/02/life-index_2026-02-22_002',
            rel_path: 'Journals/2026/02/life-index_2026-02-22_002.md',
            title: 'SkyVision 无人机项目周会',
            date: '2026-02-22',
          },
        ]),
      };
    });

    mockHostHealthReturn.data = readyHealth;

    try {
      render(
        <HostAgentStreamProvider>
          <MemoryRouter initialEntries={['/recall']}>
            <Routes>
              <Route path="/recall" element={<Recall />} />
              <Route path="/journal/*" element={<div data-testid="journal-page">journal</div>} />
            </Routes>
            <BackProbe />
            <LocationProbe />
          </MemoryRouter>
        </HostAgentStreamProvider>,
      );

      // Ask a question on the AI+ tab — the tab lands in the URL.
      fireEvent.click(screen.getByTestId('tab-agent'));
      await waitFor(() => {
        expect(screen.getByTestId('location-search').textContent).toContain('tab=agent');
      });
      fireEvent.change(screen.getByTestId('agent-query-input'), {
        target: { value: '今年 SkyVision Africa 有几篇？' },
      });
      fireEvent.click(screen.getByTestId('agent-submit'));
      await waitFor(() => {
        expect(screen.getAllByTestId('agent-turn-user')[0]).toHaveTextContent('今年 SkyVision Africa 有几篇？');
      });

      // Click the citation — Recall unmounts.
      fireEvent.click(screen.getByRole('link', { name: 'SkyVision 无人机项目周会' }));
      await waitFor(() => {
        expect(screen.getByTestId('journal-page')).toBeInTheDocument();
      });

      // Pressing Back restores /recall?tab=agent with the full thread.
      fireEvent.click(screen.getByTestId('back-probe'));
      await waitFor(() => {
        expect(screen.getByTestId('location-search').textContent).toContain('tab=agent');
      });
      expect(screen.getByTestId('tab-agent')).toHaveAttribute('aria-selected', 'true');
      expect(screen.getAllByTestId('agent-turn-user')[0]).toHaveTextContent('今年 SkyVision Africa 有几篇？');
      expect(screen.getByTestId('host-agent-answer')).toHaveTextContent('今年 SkyVision Africa 有 1 篇。');
    } finally {
      useRealHostAgentStreamForTest = false;
      streamSpy.mockRestore();
      resetHostAgentConversationPersistence();
    }
  });

  it('runs a native entry-kind search without 1970 hack and offers true total + load-more', async () => {
    mockJournalSearchReturn.data = {
      results: Array.from({ length: 20 }, (_, i) => ({
        id: `f-${i + 1}`,
        title: `Fragment ${i + 1}`,
        excerpt: 'e',
        date: '2026-05-02',
        topics: [],
        moods: [],
        entryKind: 'fragment',
      })),
      total: 41,
    };

    render(
      <MemoryRouter initialEntries={['/recall?kind=fragment']}>
        <Recall />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('keyword-results')).toBeInTheDocument();
    });
    expect(lastSearchHookParams?.dateStart).toBeUndefined();
    expect(lastSearchHookParams?.entryKinds).toEqual(['fragment']);
    expect(lastSearchHookParams?.limit).toBe(20);
    expect(screen.getAllByTestId('journal-card-kind-fragment').length).toBe(20);

    expect(screen.getByTestId('keyword-results-total')).toHaveTextContent('41');
    expect(screen.getByTestId('keyword-results-total')).toHaveTextContent('Showing 20');
    expect(screen.getByTestId('keyword-load-more')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('keyword-load-more'));

    await waitFor(() => {
      expect(lastSearchHookParams?.limit).toBe(50);
    });

    // 100 is the most a person is shown: the total stays, the button goes.
    fireEvent.click(screen.getByTestId('keyword-load-more'));
    await waitFor(() => {
      expect(lastSearchHookParams?.limit).toBe(100);
    });
    expect(screen.queryByTestId('keyword-load-more')).not.toBeInTheDocument();
    expect(screen.getByTestId('keyword-results-total')).toHaveTextContent('41');
  });

  it('comes back from an entry to the same place in the same, expanded list', async () => {
    sessionStorage.clear();
    const scrollTo = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: scrollTo });
    mockJournalSearchReturn.data = {
      results: Array.from({ length: 50 }, (_, i) => ({
        id: `j-${i + 1}`,
        title: `Entry ${i + 1}`,
        date: '2026-05-02',
        topics: [],
        moods: [],
        entryKind: 'journal',
      })),
      total: 80,
    };
    render(
      <MemoryRouter initialEntries={['/recall?q=walk']}>
        <Routes>
          <Route path="/recall" element={<Recall />} />
          <Route path="/journal/*" element={<div data-testid="journal-page">journal</div>} />
        </Routes>
        <BackProbe />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByTestId('keyword-load-more'));
    await waitFor(() => expect(lastSearchHookParams?.limit).toBe(50));
    const pane = screen.getByTestId('recall-scroll-pane');
    pane.scrollTop = 900;
    fireEvent.scroll(pane);

    // Straight away, before the position would have been written on its own.
    fireEvent.click(screen.getByText('Entry 40'));
    await screen.findByTestId('journal-page');
    expect(scrollTo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('back-probe'));

    await waitFor(() => expect(scrollTo).toHaveBeenCalledWith({ top: 900, behavior: 'instant' }));
    expect(lastSearchHookParams?.limit).toBe(50);
    delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  });

  it('keeps every filter in sight, and searches the words typed when one changes', async () => {
    render(
      <MemoryRouter initialEntries={['/recall?q=old&kind=fragment&start=2026-12-03&end=2026-12-03&show=50']}>
        <Recall />
        <LocationProbe />
      </MemoryRouter>,
    );
    const chips = screen.getByTestId('recall-active-facet-chips');
    expect(within(chips).getAllByRole('button').map((chip) => chip.textContent)).toEqual([
      '2026-12-03×',
      expect.stringMatching(/fragment×$/i),
    ]);

    fireEvent.change(screen.getByLabelText('Search keywords...'), { target: { value: 'new words' } });
    fireEvent.click(within(chips).getByText('2026-12-03'));
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent('?q=new+words&kind=fragment'));

    // The digest tab has no kinds, but coming back keeps the one that was chosen.
    fireEvent.click(screen.getByTestId('tab-digest'));
    fireEvent.click(screen.getByTestId('tab-keyword'));
    await waitFor(() => expect(lastSearchHookParams?.entryKinds).toEqual(['fragment']));
  });

  it('says how many there are when all of them are shown', () => {
    mockJournalSearchReturn.data = {
      results: [{ id: 'j-1', title: 'Only one', date: '2026-05-02', topics: [], moods: [], entryKind: 'journal' }],
      total: 1,
    };
    render(
      <MemoryRouter initialEntries={['/recall?q=walk']}>
        <Recall />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('keyword-results-total')).toHaveTextContent('1 in total');
    expect(screen.queryByTestId('keyword-load-more')).not.toBeInTheDocument();
  });

  it('routes digest browsing to the dedicated constitutional Digest tab via digest list', async () => {
    lastDigestHookParams = null;
    mockDigestListReturn = {
      data: {
        items: [
          {
            id: 'digest/2026-04-01',
            relPath: 'Journals/2026/04/digest_2026-04-01.md',
            title: '四月一日摘要',
            excerpt: '西湖晨跑与光影集讨论。',
            date: '2026-04-01',
            topics: [],
            moods: [],
            entryKind: 'digest',
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
        hasMore: false,
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    };

    render(
      <MemoryRouter initialEntries={['/recall?kind=digest']}>
        <Recall />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('digest-tab-panel')).toBeInTheDocument();
    });
    expect(screen.getByTestId('digest-results')).toBeInTheDocument();
    expect(screen.getByText('四月一日摘要')).toBeInTheDocument();
    expect(lastDigestHookParams?.limit).toBe(20);
    expect(screen.queryByTestId('recall-kind-filter-digest')).not.toBeInTheDocument();
  });

  it.each(['', '&kind=digest'])('explains a reversed date range and sends no request (%s)', (tab) => {
    lastDigestHookParams = null;
    render(
      <MemoryRouter initialEntries={[`/recall?start=2026-12-20&end=2026-12-01${tab}`]}>
        <Recall />
      </MemoryRouter>,
    );
    // Visible without opening the collapsed filter panel.
    expect(screen.getByTestId('recall-date-range-reversed')).toHaveTextContent('recallDateRangeReversed');
    expect(lastSearchHookEnabled).toBe(false);
    expect(lastDigestHookParams).toBeNull();
  });

  it('toggles the unboxed has-attachments filter (?attachments=1) and surfaces card attachment counts', async () => {
    mockJournalSearchReturn.data = {
      results: [
        {
          id: '2026/12/life-index_2026-12-24_001',
          title: '回家',
          date: '2026-12-24',
          topics: [],
          moods: [],
          entryKind: 'fragment',
          attachmentCount: 2,
        },
      ],
      total: 1,
    };

    render(
      <MemoryRouter initialEntries={['/recall']}>
        <Recall />
        <LocationProbe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByTestId('recall-filter-toggle'));
    const attachToggle = screen.getByTestId('recall-has-attachments-filter');
    expect(attachToggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(attachToggle);
    await waitFor(() => expect(screen.getByTestId('location-search')).toHaveTextContent('?attachments=1'));
    expect(attachToggle).toHaveAttribute('aria-pressed', 'true');
    expect(lastSearchHookParams?.hasAttachments).toBe(true);
    expect(lastSearchHookEnabled).toBe(true);
    expect(screen.getByTestId('journal-card-attachment-count')).toHaveTextContent('2');
  });
});
