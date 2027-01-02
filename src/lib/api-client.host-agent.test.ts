import { describe, expect, it, vi } from 'vitest';
import { hostAgentAPI, journalAPI } from './api-client';

const finalResponse = {
  schema_version: 'gui.host_agent.query_response.v1',
  request_id: 'req-api-cleanup',
  conversation_id: null,
  source: 'host-agent',
  mode: 'PARTIAL',
  reason: 'partial evidence',
  query: 'What did I write?',
  answer: {
    mode: 'PARTIAL',
    reason: 'partial evidence',
    summary: 'Partial answer',
    insights: [],
    gap: 'more evidence needed',
    suggestions: [],
  },
  evidence: [],
  tool_trace: [],
};

describe('hostAgentAPI.getHealth', () => {
  it.each([
    {
      state: 'ready',
      configured: true,
      ready: true,
      runtime: { kind: 'external-host-agent', interface_version: 'v1', future_field: true },
    },
    { state: 'not_configured', configured: false, ready: false, reason: 'host_agent_not_configured' },
    { state: 'configured_unreachable', configured: true, ready: false, reason: 'host_agent_not_ready' },
    { state: 'disabled_on_channel', configured: true, ready: false, reason: 'remote_channel_ai_disabled' },
  ])('maps the bare $state health payload', async (raw) => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: vi.fn().mockResolvedValue(JSON.stringify(raw)),
    } as unknown as Response);

    try {
      const health = await hostAgentAPI.getHealth();

      expect(fetchSpy).toHaveBeenCalledWith('/api/ask/health', expect.objectContaining({
        method: 'GET',
        credentials: 'same-origin',
      }));
      expect(health).toMatchObject({
        schema_version: 'gui.host_agent.health.v1',
        running: raw.ready,
        ready: raw.ready,
        degraded: !raw.ready,
        mode: raw.ready ? 'READY' : 'UNAVAILABLE',
        reason: raw.reason ?? raw.state,
        state: raw.state,
        configured: raw.configured,
        checks: [],
      });
      if (raw.ready) {
        expect(health.runtime).toEqual({ kind: 'external-host-agent', interface_version: 'v1' });
      } else {
        expect(health.runtime).toBeUndefined();
      }
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('hostAgentAPI.stream', () => {
  it('passes the abort signal and cancels the reader when the consumer disconnects', async () => {
    const encoder = new TextEncoder();
    const reader = {
      read: vi.fn()
        .mockResolvedValueOnce({
          done: false,
          value: encoder.encode(`event: final\ndata: ${JSON.stringify(finalResponse)}\n\n`),
        })
        .mockResolvedValue({ done: true, value: undefined }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    const controller = new AbortController();
    const response = {
      ok: true,
      status: 200,
      statusText: 'OK',
      body: { getReader: () => reader },
    } as unknown as Response;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    try {
      const stream = hostAgentAPI.stream('What did I write?', {
        signal: controller.signal,
        conversationId: 'conv-api-cleanup',
      });
      const first = await stream.next();
      expect(first.value?.type).toBe('final');
      await stream.return?.(undefined);

      expect(fetchSpy).toHaveBeenCalledWith(
        '/api/ask/stream',
        expect.objectContaining({
          signal: controller.signal,
          credentials: 'same-origin',
          body: JSON.stringify({
            query: 'What did I write?',
            module: 'search',
            conversation_id: 'conv-api-cleanup',
          }),
        }),
      );
      expect(reader.cancel).toHaveBeenCalledTimes(1);
      expect(reader.releaseLock).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('maps malformed SSE JSON to a structured transport error', async () => {
    const encoder = new TextEncoder();
    const reader = {
      read: vi.fn().mockResolvedValueOnce({
        done: false,
        value: encoder.encode('event: final\ndata: {not-json}\n\n'),
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: { getReader: () => reader },
    } as unknown as Response);

    try {
      const stream = hostAgentAPI.stream('malformed');
      await expect(stream.next()).rejects.toMatchObject({
        code: 'HOST_AGENT_MALFORMED_EVENT',
        status: 200,
        source: 'transport',
      });
      expect(reader.cancel).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });
  it('ignores heartbeat comments while parsing relayed events', async () => {
    const encoder = new TextEncoder();
    const reader = {
      read: vi.fn()
        .mockResolvedValueOnce({
          done: false,
          value: encoder.encode(`: ping\n\nevent: final\ndata: ${JSON.stringify(finalResponse)}\n\n`),
        })
        .mockResolvedValue({ done: true, value: undefined }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: { getReader: () => reader },
    } as unknown as Response);

    try {
      const events = [];
      for await (const event of hostAgentAPI.stream('heartbeat')) events.push(event);

      expect(events).toHaveLength(1);
      expect(events[0]?.type).toBe('final');
      expect(reader.cancel).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('maps relayed error frames to structured API errors', async () => {
    const encoder = new TextEncoder();
    const reader = {
      read: vi.fn().mockResolvedValueOnce({
        done: false,
        value: encoder.encode('event: error\ndata: {"code":"HOST_AGENT_STREAM_ERROR","message":"relay failed"}\n\n'),
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: { getReader: () => reader },
    } as unknown as Response);

    try {
      const stream = hostAgentAPI.stream('error frame');
      await expect(stream.next()).rejects.toMatchObject({
        code: 'HOST_AGENT_STREAM_ERROR',
        message: 'relay failed',
        status: 200,
        source: 'host-agent',
      });
      expect(reader.cancel).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('preserves transport source on BFF-generated SSE error frames', async () => {
    const encoder = new TextEncoder();
    const reader = {
      read: vi.fn().mockResolvedValueOnce({
        done: false,
        value: encoder.encode(
          'event: error\ndata: {"code":"HOST_AGENT_STREAM_ERROR","message":"Host Agent 流在完成前中断。","source":"transport"}\n\n',
        ),
      }),
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      body: { getReader: () => reader },
    } as unknown as Response);

    try {
      const stream = hostAgentAPI.stream('transport error frame');
      await expect(stream.next()).rejects.toMatchObject({
        code: 'HOST_AGENT_STREAM_ERROR',
        status: 200,
        source: 'transport',
      });
      expect(reader.cancel).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('hostAgentAPI.stream failure attribution', () => {
  it.each([
    [
      'an error envelope instead of a stream',
      () => new Response(
        JSON.stringify({ ok: false, data: null, error: { code: 'ANY_NEW_CODE', message: 'm' } }),
        { status: 503 },
      ),
      'api',
    ],
    ['a non-envelope gateway page', () => new Response('<html>502</html>', { status: 502 }), 'transport'],
    [
      'a response without a body',
      () => ({ ok: true, status: 200, statusText: 'OK', body: null }) as unknown as Response,
      'transport',
    ],
  ])('does not blame the host agent for %s', async (_label, respond, source) => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => respond());
    try {
      await expect(hostAgentAPI.stream('q').next()).rejects.toMatchObject({ source });
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('journalAPI.batchGet', () => {
  it('chunks mixed locators at 50 items and normalizes returned journals', async () => {
    const requestBodies: Array<{ rel_paths: string[]; entry_ids: string[] }> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      requestBodies.push(JSON.parse(String(init?.body)));
      const items = requestBodies.length === 1 ? [] : [{
        backlink_state: 'empty',
        id: 'entry-id',
        date: '2026-07-15',
        content: 'Batch content',
        attachments: [],
      }];
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        text: vi.fn().mockResolvedValue(JSON.stringify({ ok: true, data: { items }, error: null })),
      } as unknown as Response;
    });
    const relPaths = Array.from({ length: 50 }, (_, index) => `Journals/entry-${index}.md`);

    try {
      const journals = await journalAPI.batchGet({ relPaths, entryIds: ['entry-id'] });

      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(fetchSpy).toHaveBeenCalledWith('/api/v1/reader/batch-get', expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
      }));
      expect(requestBodies[0]).toEqual({ rel_paths: relPaths, entry_ids: [] });
      expect(requestBodies[1]).toEqual({ rel_paths: [], entry_ids: ['entry-id'] });
      expect(journals).toHaveLength(1);
      expect(journals[0]).toMatchObject({
        id: 'entry-id',
        entryId: 'entry-id',
        content: 'Batch content',
        attachments: [],
      });
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('hostAgentAPI.proposeMetadata', () => {
  it('preserves additive metadata root and nested fields through the API parser', async () => {
    const response = new Response(JSON.stringify({
        ok: true,
        data: {
          schema_version: 'gui.host_agent.metadata_proposal.v1',
          request_id: 'metadata-additive-api-1',
          mode: 'PROPOSED',
          reason: 'additive fixture',
          fields: {
            title: {
              value: 'Title',
              future_nested: { preserve: true },
            },
          },
          warnings: [],
          policy: { preserve_user_fields: true },
          future_root: { provider_neutral: true },
        },
        error: null,
      }), { status: 200 });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    try {
      const parsed = await hostAgentAPI.proposeMetadata({
        draft: { title: '', content: 'Draft', date: '2026-07-15', existing_metadata: {} },
        policy: { preserve_user_fields: true },
      });
      expect(parsed.future_root).toEqual({ provider_neutral: true });
      expect(parsed.fields.title.future_nested).toEqual({ preserve: true });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('rejects an unknown weather field instead of passing it to the UI', async () => {
    const response = new Response(JSON.stringify({
        ok: true,
        data: {
          schema_version: 'gui.host_agent.metadata_proposal.v1',
          request_id: 'metadata-weather-api-1',
          mode: 'PROPOSED',
          reason: 'third-party weather fixture',
          fields: {
            weather: { value: 'sunny' },
          },
          warnings: [],
          policy: { preserve_user_fields: true },
        },
        error: null,
      }), { status: 200 });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    try {
      await expect(
        hostAgentAPI.proposeMetadata({
          draft: { title: '', content: 'Draft', date: '2026-07-15', existing_metadata: {} },
          policy: { preserve_user_fields: true },
        }),
      ).rejects.toMatchObject({ code: 'SCHEMA_ERROR' });
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('rejects metadata proposal v2 instead of inventing a second UI contract', async () => {
    const response = new Response(JSON.stringify({
        ok: true,
        data: {
          schema_version: 'gui.host_agent.metadata_proposal.v2',
          request_id: 'metadata-v2-api-1',
          mode: 'PROPOSED',
          reason: 'unsupported v2 fixture',
          fields: { title: { value: 'Title' } },
          warnings: [],
          policy: { preserve_user_fields: true },
        },
        error: null,
      }), { status: 200 });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response);

    try {
      await expect(
        hostAgentAPI.proposeMetadata({
          draft: { title: '', content: 'Draft', date: '2026-07-15', existing_metadata: {} },
          policy: { preserve_user_fields: true },
        }),
      ).rejects.toMatchObject({ code: 'SCHEMA_ERROR' });
    } finally {
      vi.restoreAllMocks();
    }
  });
});
