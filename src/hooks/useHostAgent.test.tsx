import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement, type ReactNode } from 'react';
import {
  DEFAULT_HOST_AGENT_STREAM_TIMEOUT_MS,
  HostAgentStreamProvider,
  hostAgentKeys,
  resetHostAgentConversationPersistence,
  useHostAgentHealth,
  useHostAgentMetadataProposal,
  useHostAgentStream,
} from '@/hooks/useHostAgent';
import { hostAgentAPI, type HostAgentStreamEvent } from '@/lib/api-client';

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(HostAgentStreamProvider, null, children),
    );
  };
}

function mockFetchSuccess(data: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    json: () => Promise.resolve({ ok: true, data, error: null }),
  } as Response;
}

function mockFetchBare(data: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    text: () => Promise.resolve(JSON.stringify(data)),
  } as Response;
}

const unavailableHealth = {
  state: 'not_configured',
  configured: false,
  ready: false,
  reason: 'host_agent_not_configured',
};

const partialFinal = {
  schema_version: 'gui.host_agent.query_response.v1',
  request_id: 'req-1',
  conversation_id: 'conv-1',
  source: 'host-agent',
  mode: 'PARTIAL',
  reason: 'sleep trajectory has zero observations',
  query: '最近晚睡趋势怎么样？',
  answer: {
    mode: 'PARTIAL',
    reason: 'sleep trajectory has zero observations',
    summary: '没有足够证据确认晚睡趋势。',
    insights: [],
    gap: 'sleep observations missing',
    suggestions: [],
  },
  evidence: [],
  tool_trace: [{ tool: 'trajectory', status: 'ok' }],
};

async function* streamEvents(): AsyncGenerator<HostAgentStreamEvent> {
  yield { type: 'status', data: { phase: 'planning', message: 'Reading Skill' } };
  yield { type: 'delta', data: { text: '没有足够证据' } };
  yield { type: 'delta', data: { text: '确认晚睡趋势。' } };
  yield { type: 'final', data: partialFinal };
}

describe('hostAgentKeys', () => {
  it('uses host-agent scopes for runtime-neutral handoff state', () => {
    expect(hostAgentKeys.health()).toEqual(['host-agent', 'health']);
    expect(hostAgentKeys.metadataProposal()).toEqual(['host-agent', 'metadata-proposal']);
    expect(hostAgentKeys.stream()).toEqual(['host-agent', 'stream']);
  });
});

describe('useHostAgentHealth', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches and normalizes health through /api/ask/health', async () => {
    let capturedUrl = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      capturedUrl = url as string;
      return mockFetchBare(unavailableHealth);
    });

    const { result } = renderHook(() => useHostAgentHealth(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(capturedUrl).toBe('/api/ask/health');
    expect(result.current.data?.mode).toBe('UNAVAILABLE');
    expect(result.current.data?.reason).toBe('host_agent_not_configured');
    expect(result.current.data).toMatchObject({
      schema_version: 'gui.host_agent.health.v1',
      running: false,
      ready: false,
      degraded: true,
      state: 'not_configured',
      configured: false,
      checks: [],
    });
  });

  it('stays idle and performs no health fetch when disabled', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(mockFetchBare(unavailableHealth));

    const { result } = renderHook(() => useHostAgentHealth(false), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.current.fetchStatus).toBe('idle');
  });
});

describe('useHostAgentMetadataProposal', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('posts draft metadata requests through the host-agent handoff endpoint', async () => {
    let capturedUrl = '';
    let capturedBody: unknown = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      capturedUrl = url as string;
      capturedBody = init?.body ? JSON.parse(String(init.body)) : null;
      return mockFetchSuccess({
        schema_version: 'gui.host_agent.metadata_proposal.v1',
        request_id: 'req-1',
        mode: 'PROPOSED',
        reason: 'semantic-fields-proposed-by-host-agent',
        fields: {
          title: {
            value: 'SkyVision 项目周会',
            field_source: 'agent_semantic',
            confidence: 0.86,
          },
        },
        warnings: [],
      });
    });

    const { result } = renderHook(() => useHostAgentMetadataProposal(), {
      wrapper: createWrapper(),
    });

    let proposal;
    await act(async () => {
      proposal = await result.current.mutateAsync({
        draft: {
          title: '',
          content: '今天和 Morgan、David 讨论 SkyVision 项目。',
          date: '2026-06-21',
          existing_metadata: { project: 'Manual Project' },
        },
        policy: { preserve_user_fields: true },
      });
    });

    expect(capturedUrl).toBe('/api/host-agent/metadata/propose');
    expect(capturedBody).toEqual({
      draft: {
        title: '',
        content: '今天和 Morgan、David 讨论 SkyVision 项目。',
        date: '2026-06-21',
        existing_metadata: { project: 'Manual Project' },
      },
      policy: { preserve_user_fields: true },
    });
    expect(proposal?.fields.title.value).toBe('SkyVision 项目周会');
  });
});

describe('useHostAgentStream', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    resetHostAgentConversationPersistence();
  });

  it('does not start a stream until explicitly started', () => {
    const streamSpy = vi.spyOn(hostAgentAPI, 'stream').mockImplementation(streamEvents);

    const { result } = renderHook(() => useHostAgentStream(), {
      wrapper: createWrapper(),
    });

    expect(result.current.status).toBe('idle');
    expect(result.current.turns).toEqual([]);
    expect(streamSpy).not.toHaveBeenCalled();
  });

  it('reuses a conversation id across turns and keeps prior turn answers', async () => {
    const conversationIds: Array<string | undefined> = [];
    vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* (_query, options) {
      conversationIds.push(options?.conversationId);
      yield* streamEvents();
    });

    const { result } = renderHook(() => useHostAgentStream(), {
      wrapper: createWrapper(),
    });
    const initialConversationId = result.current.conversationId;

    await act(async () => {
      await result.current.start('最近晚睡趋势怎么样？');
    });
    await act(async () => {
      await result.current.start('那跟上个月比呢？');
    });

    await waitFor(() => expect(result.current.status).toBe('complete'));
    expect(result.current.conversationId).toBe(initialConversationId);
    expect(conversationIds).toEqual([initialConversationId, initialConversationId]);
    expect(result.current.turns).toHaveLength(2);
    expect(result.current.turns[0].finalResponse?.mode).toBe('PARTIAL');
    expect(result.current.turns[0].finalResponse?.reason).toBe('sleep trajectory has zero observations');
    expect(result.current.turns[1].query).toBe('那跟上个月比呢？');
  });

  it('maps calling_host_agent status events to a visible UI phase while waiting for delta', async () => {
    let releaseStream!: () => void;
    const holdStream = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* () {
      yield {
        type: 'status',
        data: {
          phase: 'calling_host_agent',
          message: 'Calling configured host agent runtime.',
        },
      };
      await holdStream;
      yield { type: 'final', data: partialFinal };
    });

    const { result } = renderHook(() => useHostAgentStream(), {
      wrapper: createWrapper(),
    });

    let startPromise!: Promise<void>;
    act(() => {
      startPromise = result.current.start('刚刚记录了什么？');
    });

    await waitFor(() => expect(result.current.phase).toBe('calling_host_agent'));
    expect(result.current.status).toBe('streaming');
    expect(result.current.statusMessage).toBe('Calling configured host agent runtime.');
    expect(result.current.deltaText).toBe('');
    expect(result.current.turns[0].phase).toBe('calling_host_agent');

    await act(async () => {
      releaseStream();
      await startPromise;
    });
    await waitFor(() => expect(result.current.status).toBe('complete'));
  });

  it('accepts the first final as the only terminal event', async () => {
    vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* () {
      yield { type: 'final', data: partialFinal };
      yield {
        type: 'error',
        data: { code: 'LATE_ERROR', message: 'late error must be ignored' },
      } as HostAgentStreamEvent;
      yield { type: 'delta', data: { text: 'late delta must be ignored' } };
    });

    const { result } = renderHook(() => useHostAgentStream(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await result.current.start('first final wins');
    });

    expect(result.current.status).toBe('complete');
    expect(result.current.finalResponse?.reason).toBe(partialFinal.reason);
    expect(result.current.events).toHaveLength(1);
    expect(result.current.events[0]?.type).toBe('final');
  });

  it('treats an upstream error as terminal and never accepts a later final', async () => {
    vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* () {
      yield {
        type: 'error',
        data: { code: 'RUNTIME_UNAVAILABLE', message: 'runtime unavailable' },
      } as HostAgentStreamEvent;
      yield { type: 'final', data: partialFinal };
    });

    const { result } = renderHook(() => useHostAgentStream(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await result.current.start('error first');
    });

    expect(result.current.status).toBe('error');
    expect(result.current.finalResponse).toBeNull();
    expect(result.current.error?.message).toContain('RUNTIME_UNAVAILABLE');
    expect(result.current.events).toHaveLength(1);
    expect(result.current.events[0]?.type).toBe('error');
  });

  it('does not report a clean disconnect without a final as success', async () => {
    vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* () {
      yield { type: 'status', data: { phase: 'answering', message: 'partial' } };
    });

    const { result } = renderHook(() => useHostAgentStream(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await result.current.start('disconnect before final');
    });

    expect(result.current.status).toBe('error');
    expect(result.current.finalResponse).toBeNull();
    expect(result.current.error?.message).toContain('final response');
  });

  it('retries an interrupted turn in place, in the same conversation', async () => {
    let attempt = 0;
    const stream = vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* () {
      attempt += 1;
      if (attempt === 2) {
        yield { type: 'status', data: { phase: 'answering', message: 'partial' } };
        return;
      }
      yield { type: 'final', data: partialFinal };
    });
    const { result } = renderHook(() => useHostAgentStream(), { wrapper: createWrapper() });

    await act(async () => { await result.current.start('first question'); });
    await act(async () => { await result.current.start('interrupted question'); });
    expect(result.current.turns.map((turn) => turn.status)).toEqual(['complete', 'error']);

    await act(async () => { await result.current.retry(); });

    expect(result.current.turns.map((turn) => [turn.query, turn.status])).toEqual([
      ['first question', 'complete'],
      ['interrupted question', 'complete'],
    ]);
    expect(stream.mock.calls[2]).toEqual([
      'interrupted question',
      expect.objectContaining({ conversationId: result.current.conversationId }),
    ]);

    // Nothing left to retry: a finished answer is never asked again.
    await act(async () => { await result.current.retry(); });
    expect(stream).toHaveBeenCalledTimes(3);
  });

  it('retries a cancelled turn', async () => {
    let attempt = 0;
    vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* (_query, options) {
      attempt += 1;
      if (attempt === 1) {
        await new Promise((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      yield { type: 'final', data: partialFinal };
    });
    const { result } = renderHook(() => useHostAgentStream(), { wrapper: createWrapper() });

    act(() => { void result.current.start('stopped question'); });
    act(() => { result.current.cancel(); });
    expect(result.current.turns[0].status).toBe('cancelled');

    await act(async () => { await result.current.retry(); });
    expect(result.current.turns).toHaveLength(1);
    expect(result.current.turns[0].status).toBe('complete');
  });

  it('ignores late events from an aborted prior request', async () => {
    let releaseOld!: () => void;
    const oldGate = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    const oldFinal = { ...partialFinal, request_id: 'old', reason: 'old answer' };
    const newFinal = { ...partialFinal, request_id: 'new', reason: 'new answer' };
    let call = 0;
    vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* () {
      call += 1;
      if (call === 1) {
        await oldGate;
        yield { type: 'final', data: oldFinal };
        return;
      }
      yield { type: 'final', data: newFinal };
    });

    const { result } = renderHook(() => useHostAgentStream(), {
      wrapper: createWrapper(),
    });

    let oldPromise!: Promise<void>;
    act(() => {
      oldPromise = result.current.start('old request');
    });
    await waitFor(() => expect(call).toBe(1));

    await act(async () => {
      await result.current.start('new request');
    });
    expect(result.current.finalResponse?.request_id).toBe('new');

    await act(async () => {
      releaseOld();
      await oldPromise;
    });

    expect(result.current.finalResponse?.request_id).toBe('new');
    expect(result.current.turns.at(-1)?.finalResponse?.request_id).toBe('new');
  });

  it('exposes explicit cancel that aborts the active request', async () => {
    let observedSignal: AbortSignal | undefined;
    vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* (_query, options) {
      observedSignal = options?.signal;
      await new Promise<void>((resolve) => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
      yield* [] as HostAgentStreamEvent[];
    });

    const { result } = renderHook(() => useHostAgentStream(), {
      wrapper: createWrapper(),
    });

    let startPromise!: Promise<void>;
    act(() => {
      startPromise = result.current.start('cancel me');
    });
    await waitFor(() => expect(observedSignal).toBeDefined());

    act(() => {
      result.current.cancel();
    });
    await act(async () => {
      await startPromise;
    });

    expect(observedSignal?.aborted).toBe(true);
    expect(result.current.status).toBe('cancelled');
    expect(result.current.turns[0]?.status).toBe('cancelled');
  });

  it('ends an unfinished request honestly at the bounded timeout', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* (_query, options) {
        await new Promise<void>((resolve) => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
        yield* [] as HostAgentStreamEvent[];
      });

      const { result } = renderHook(() => useHostAgentStream(), {
        wrapper: createWrapper(),
      });

      let startPromise!: Promise<void>;
      act(() => {
        startPromise = result.current.start('timeout me');
      });
      await act(async () => {
        await Promise.resolve();
        vi.advanceTimersByTime(DEFAULT_HOST_AGENT_STREAM_TIMEOUT_MS);
        await startPromise;
      });

      expect(result.current.status).toBe('error');
      expect(result.current.finalResponse).toBeNull();
      expect(result.current.error?.message).toContain('timed out');
    } finally {
      vi.useRealTimers();
    }
  });

  it('persists completed turns across unmount/remount and reset wipes the store', async () => {
    const streamSpy = vi.spyOn(hostAgentAPI, 'stream').mockImplementation(streamEvents);

    const first = renderHook(() => useHostAgentStream(), { wrapper: createWrapper() });
    const conversationId = first.result.current.conversationId;
    await act(async () => {
      await first.result.current.start('最近晚睡趋势怎么样？');
    });
    expect(first.result.current.turns).toHaveLength(1);
    first.unmount();

    // The sessionStorage backup must exist for full-page reloads too.
    expect(window.sessionStorage.getItem('li:host-agent-conversation')).toContain('最近晚睡趋势怎么样？');

    const remounted = renderHook(() => useHostAgentStream(), { wrapper: createWrapper() }).result;
    expect(remounted.current.turns).toHaveLength(1);
    expect(remounted.current.turns[0].query).toBe('最近晚睡趋势怎么样？');
    expect(remounted.current.turns[0].finalResponse?.mode).toBe('PARTIAL');
    expect(remounted.current.conversationId).toBe(conversationId);
    expect(remounted.current.status).toBe('complete');

    act(() => {
      remounted.current.reset();
    });
    expect(remounted.current.turns).toHaveLength(0);
    expect(window.sessionStorage.getItem('li:host-agent-conversation')).toBeNull();

    // A brand-new mount starts an empty conversation, not the wiped thread.
    const fresh = renderHook(() => useHostAgentStream(), { wrapper: createWrapper() }).result;
    expect(fresh.current.turns).toHaveLength(0);
    expect(fresh.current.status).toBe('idle');
    streamSpy.mockRestore();
  });

  it('brings the last conversation back until a new question is asked', async () => {
    const streamSpy = vi.spyOn(hostAgentAPI, 'stream').mockImplementation(streamEvents);
    const { result } = renderHook(() => useHostAgentStream(), { wrapper: createWrapper() });
    await act(async () => {
      await result.current.start('去年冬天去了哪里？');
    });
    const { conversationId } = result.current;

    act(() => result.current.reset());
    expect(result.current.turns).toHaveLength(0);
    expect(result.current.canRestorePrevious).toBe(true);
    act(() => result.current.restorePrevious());
    expect(result.current.turns.map((turn) => turn.query)).toEqual(['去年冬天去了哪里？']);
    expect(result.current.conversationId).toBe(conversationId);
    expect(result.current.status).toBe('complete');
    expect(result.current.canRestorePrevious).toBe(false);

    act(() => result.current.reset());
    await act(async () => {
      await result.current.start('换个话题');
    });
    expect(result.current.canRestorePrevious).toBe(false);
    expect(result.current.turns.map((turn) => turn.query)).toEqual(['换个话题']);
    streamSpy.mockRestore();
  });

  it('goes on answering while another page is open', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const streamSpy = vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* () {
      yield { type: 'status', data: { phase: 'calling_host_agent', message: 'Calling configured host agent runtime.' } };
      await gate;
      yield { type: 'final', data: partialFinal };
    });
    const seen: { current: ReturnType<typeof useHostAgentStream> | null } = { current: null };
    function AskPage() {
      seen.current = useHostAgentStream();
      return null;
    }
    const app = render(createElement(AskPage), { wrapper: createWrapper() });
    act(() => void seen.current?.start('还没答完的问题'));
    await waitFor(() => expect(seen.current?.status).toBe('streaming'));

    app.rerender(null);
    seen.current = null;
    await act(async () => {
      finish();
      await gate;
    });
    app.rerender(createElement(AskPage));

    await waitFor(() => expect(seen.current?.status).toBe('complete'));
    expect(seen.current?.turns.map((turn) => turn.query)).toEqual(['还没答完的问题']);
    streamSpy.mockRestore();
  });

  it('restores an in-flight turn as cancelled instead of a frozen progress panel', async () => {
    let releaseStream!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    const streamSpy = vi.spyOn(hostAgentAPI, 'stream').mockImplementation(async function* () {
      yield { type: 'status', data: { phase: 'calling_host_agent', message: 'Calling configured host agent runtime.' } };
      await gate;
      yield { type: 'final', data: partialFinal };
    });

    const first = renderHook(() => useHostAgentStream(), { wrapper: createWrapper() });
    let startPromise!: Promise<void>;
    act(() => {
      startPromise = first.result.current.start('还没答完的问题');
    });
    await waitFor(() => expect(first.result.current.status).toBe('streaming'));

    // The whole app goes away, as when the page is reloaded.
    first.unmount();

    const remounted = renderHook(() => useHostAgentStream(), { wrapper: createWrapper() }).result;
    expect(remounted.current.turns).toHaveLength(1);
    expect(remounted.current.turns[0].status).toBe('cancelled');
    expect(remounted.current.status).toBe('cancelled');

    await act(async () => {
      releaseStream();
      await startPromise;
    });
    streamSpy.mockRestore();
  });
});
