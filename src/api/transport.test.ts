import { describe, expect, it, vi } from 'vitest';
import { TextDecoder as NodeTextDecoder } from 'node:util';
import { ApiClientError, apiRequest } from './generated';
import { buildMediaFileUrl, isMediaFileUrl, postMultipart, streamAskSse } from './transport';
import type { AskSseEvent } from './transport';

// jsdom may not provide TextDecoder; the Node implementation is a drop-in.
if (typeof globalThis.TextDecoder === 'undefined') {
  (globalThis as unknown as { TextDecoder: typeof TextDecoder }).TextDecoder =
    NodeTextDecoder as unknown as typeof TextDecoder;
}

// ── fetch doubles ──────────────────────────────────────────────────────────

function jsonResponse(status: number, body: unknown, statusText = ''): Response {
  const text = JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText,
    text: async () => text,
  } as unknown as Response;
}

/** Response whose body streams the given chunks through a fake reader. */
function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const queue = chunks.map((chunk) => encoder.encode(chunk));
  const reader = {
    read: async () => {
      const next = queue.shift();
      if (next === undefined) return { done: true, value: undefined } as const;
      return { done: false, value: next } as const;
    },
    cancel: async () => {},
    releaseLock: () => {},
  };
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    body: { getReader: () => reader },
  } as unknown as Response;
}

function asFetch(mock: ReturnType<typeof vi.fn>): typeof fetch {
  return mock as unknown as typeof fetch;
}

const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

// ── streamAskSse ───────────────────────────────────────────────────────────

describe('streamAskSse', () => {
  it('POSTs JSON with Accept: text/event-stream and same-origin credentials', async () => {
    const fetchImpl = vi.fn(async () => sseResponse(['data: {}\n\n']));
    await streamAskSse({ query: '  今天写了什么  ' }, { onEvent: () => {} }, {
      fetchImpl: asFetch(fetchImpl),
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/ask/stream');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    });
    expect(init.body).toBe(JSON.stringify({ query: '  今天写了什么  ' }));
  });

  it('parses frames split across arbitrary chunk boundaries', async () => {
    const fetchImpl = vi.fn(async () =>
      sseResponse([
        'event: delta\ndata: {"tex',
        't": "你"}\n\ndata: {"b":2}\n\nevent: done\ndata',
        ': null\n\n',
      ]),
    );
    const events: AskSseEvent[] = [];
    await streamAskSse({ query: 'q' }, { onEvent: (eventType, data) => events.push({ type: eventType, data }) }, {
      fetchImpl: asFetch(fetchImpl),
    });
    expect(events).toEqual([
      { type: 'delta', data: { text: '你' } },
      { type: 'message', data: { b: 2 } }, // no event field -> default "message"
      { type: 'done', data: null },
    ]);
  });

  it('ignores ": ping" comment heartbeats', async () => {
    const fetchImpl = vi.fn(async () =>
      sseResponse([': ping\n\n', 'event: token\ndata: "hi"\n\n: ping\n\nevent: done\ndata: {}\n\n']),
    );
    const events: AskSseEvent[] = [];
    await streamAskSse({ query: 'q' }, { onEvent: (eventType, data) => events.push({ type: eventType, data }) }, {
      fetchImpl: asFetch(fetchImpl),
    });
    expect(events).toEqual([
      { type: 'token', data: 'hi' },
      { type: 'done', data: {} },
    ]);
  });

  it('joins multi-line data fields with newlines before JSON parsing', async () => {
    const fetchImpl = vi.fn(async () =>
      sseResponse(['event: patch\ndata: {"parts":\ndata: [1,\ndata: 2]}\n\n']),
    );
    const events: AskSseEvent[] = [];
    await streamAskSse({ query: 'q' }, { onEvent: (eventType, data) => events.push({ type: eventType, data }) }, {
      fetchImpl: asFetch(fetchImpl),
    });
    expect(events).toEqual([{ type: 'patch', data: { parts: [1, 2] } }]);
  });

  it('normalizes CRLF frame separators split across chunks', async () => {
    // The \r of a \r\n\r\n separator lands at the end of chunk 1 and its \n
    // at the start of chunk 2 — the parser must not fabricate a boundary.
    const fetchImpl = vi.fn(async () => sseResponse(['event: delta\r\ndata: {"a":1}\r', '\n\r\n']));
    const events: AskSseEvent[] = [];
    await streamAskSse({ query: 'q' }, { onEvent: (eventType, data) => events.push({ type: eventType, data }) }, {
      fetchImpl: asFetch(fetchImpl),
    });
    expect(events).toEqual([{ type: 'delta', data: { a: 1 } }]);
  });

  it('emits a trailing frame that lacks the final blank line', async () => {
    const fetchImpl = vi.fn(async () => sseResponse(['event: done\ndata: {"ok":true}']));
    const events: AskSseEvent[] = [];
    await streamAskSse({ query: 'q' }, { onEvent: (eventType, data) => events.push({ type: eventType, data }) }, {
      fetchImpl: asFetch(fetchImpl),
    });
    expect(events).toEqual([{ type: 'done', data: { ok: true } }]);
  });

  it('passes non-JSON data payloads through as raw strings', async () => {
    const fetchImpl = vi.fn(async () => sseResponse(['event: notice\ndata: plain text\n\n']));
    const events: AskSseEvent[] = [];
    await streamAskSse({ query: 'q' }, { onEvent: (eventType, data) => events.push({ type: eventType, data }) }, {
      fetchImpl: asFetch(fetchImpl),
    });
    expect(events).toEqual([{ type: 'notice', data: 'plain text' }]);
  });

  it('propagates a fetch-level abort before any response', async () => {
    const controller = new AbortController();
    const events: AskSseEvent[] = [];
    const fetchImpl = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(abortError()), { once: true });
        }),
    );
    const pending = streamAskSse(
      { query: 'q' },
      { onEvent: (eventType, data) => events.push({ type: eventType, data }) },
      { signal: controller.signal, fetchImpl: asFetch(fetchImpl) },
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(events).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('aborts cleanly mid-stream and releases the reader', async () => {
    const controller = new AbortController();
    const events: AskSseEvent[] = [];
    let cancelled = false;
    const encoder = new TextEncoder();
    let firstRead = true;
    const reader = {
      read: () => {
        if (firstRead) {
          firstRead = false;
          const value = encoder.encode('event: delta\ndata: {"a":1}\n\n');
          return Promise.resolve({ done: false as const, value });
        }
        return new Promise<never>((_resolve, reject) => {
          if (controller.signal.aborted) {
            reject(abortError());
            return;
          }
          controller.signal.addEventListener('abort', () => reject(abortError()), { once: true });
        });
      },
      cancel: async () => {
        cancelled = true;
      },
      releaseLock: () => {},
    };
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, statusText: 'OK', body: { getReader: () => reader } }) as unknown as Response);
    const pending = streamAskSse(
      { query: 'q' },
      { onEvent: (eventType, data) => events.push({ type: eventType, data }) },
      { signal: controller.signal, fetchImpl: asFetch(fetchImpl) },
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(events).toEqual([{ type: 'delta', data: { a: 1 } }]);
    expect(cancelled).toBe(true);
  });

  it('throws ApiClientError with the envelope code/message on non-2xx JSON', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        503,
        { ok: false, data: null, error: { code: 'HOST_AGENT_NOT_CONFIGURED', message: 'Host Agent 未配置' } },
        'Service Unavailable',
      ),
    );
    const pending = streamAskSse({ query: 'q' }, { onEvent: () => {} }, { fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toMatchObject({
      name: 'ApiClientError',
      status: 503,
      code: 'HOST_AGENT_NOT_CONFIGURED',
      message: 'Host Agent 未配置',
    });
    await expect(pending).rejects.toBeInstanceOf(ApiClientError);
  });

  it('falls back to HTTP_ERROR when the non-2xx body is not an envelope', async () => {
    const fetchImpl = vi.fn(async () =>
      ({ ok: false, status: 502, statusText: 'Bad Gateway', text: async () => '<html>oops</html>' }) as unknown as Response,
    );
    const pending = streamAskSse({ query: 'q' }, { onEvent: () => {} }, { fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 502 });
  });

  it('throws EMPTY_STREAM when the 2xx response carries no body', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, statusText: 'OK', body: null }) as unknown as Response);
    const pending = streamAskSse({ query: 'q' }, { onEvent: () => {} }, { fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toMatchObject({ code: 'EMPTY_STREAM', status: 200 });
  });
});

// ── postMultipart ──────────────────────────────────────────────────────────

describe('postMultipart', () => {
  it('sends FormData verbatim and never sets a manual Content-Type', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { ok: true, data: { id: 'j1' }, error: null }),
    );
    const formData = new FormData();
    formData.append('title', '日记标题');
    formData.append('content', '正文');
    const data = await postMultipart<{ id: string }>('/api/v1/journals', formData, {
      fetchImpl: asFetch(fetchImpl),
    });
    expect(data).toEqual({ id: 'j1' });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/journals');
    expect(init.method).toBe('POST');
    expect(init.credentials).toBe('same-origin');
    expect(init.body).toBe(formData);
    const headers = init.headers as Record<string, string>;
    expect(headers).toMatchObject({ Accept: 'application/json' });
    expect(Object.keys(headers).some((key) => key.toLowerCase() === 'content-type')).toBe(false);
  });

  it('throws ApiClientError with envelope code/message/details on error envelopes', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        409,
        {
          ok: false,
          data: null,
          error: { code: 'E0903', message: '内容已被修改，请刷新后重试', details: { expected_revision: 3 } },
        },
        'Conflict',
      ),
    );
    const pending = postMultipart('/api/v1/fragments', new FormData(), { fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toBeInstanceOf(ApiClientError);
    await expect(pending).rejects.toMatchObject({
      status: 409,
      code: 'E0903',
      message: '内容已被修改，请刷新后重试',
      details: { expected_revision: 3 },
    });
  });

  it('falls back to HTTP_ERROR when the error body is not JSON', async () => {
    const fetchImpl = vi.fn(async () =>
      ({ ok: false, status: 502, statusText: 'Bad Gateway', text: async () => '' }) as unknown as Response,
    );
    const pending = postMultipart('/api/v1/journals', new FormData(), { fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 502 });
  });
});

// ── buildMediaFileUrl ──────────────────────────────────────────────────────

describe('buildMediaFileUrl', () => {
  it('encodes Chinese and space segments while preserving / separators', () => {
    expect(buildMediaFileUrl('Journals/2026/04/附件 图片.png')).toBe(
      '/api/v1/media/file/Journals/2026/04/%E9%99%84%E4%BB%B6%20%E5%9B%BE%E7%89%87.png',
    );
  });

  it('encodes reserved characters per segment, not the whole path', () => {
    expect(buildMediaFileUrl('Journals/a&b/c#d.png', { variant: 'thumbnail' })).toBe(
      '/api/v1/media/file/Journals/a%26b/c%23d.png?variant=thumbnail',
    );
  });

  it('appends variant and max_px query params', () => {
    expect(buildMediaFileUrl('a/b.png', { variant: 'preview', maxPx: 1400 })).toBe(
      '/api/v1/media/file/a/b.png?variant=preview&max_px=1400',
    );
  });

  it('omits the query string when no options are given', () => {
    expect(buildMediaFileUrl('a/b.png')).toBe('/api/v1/media/file/a/b.png');
  });

  it('strips leading ../ entry-relative prefixes so URLs never reroute off /api/v1/media/file/', () => {
    const url = buildMediaFileUrl('../../../attachments/2026/12/x.png', { variant: 'preview' });
    expect(url).toBe('/api/v1/media/file/attachments/2026/12/x.png?variant=preview');
    expect(new URL(url, 'https://example.test').pathname).toBe(
      '/api/v1/media/file/attachments/2026/12/x.png',
    );
  });

  it('rejects embedded .. traversal segments and empty paths', () => {
    expect(() => buildMediaFileUrl('attachments/../../etc/passwd')).toThrow();
    expect(() => buildMediaFileUrl('   ')).toThrow();
  });
});

// ── isMediaFileUrl ─────────────────────────────────────────────────────────

describe('isMediaFileUrl', () => {
  it('accepts exactly the URLs buildMediaFileUrl produces, query string included', () => {
    expect(isMediaFileUrl(buildMediaFileUrl('attachments/2026/12/report.pdf'))).toBe(true);
    expect(isMediaFileUrl(buildMediaFileUrl('Journals/2026/04/附件 图片.png', { variant: 'preview', maxPx: 800 }))).toBe(true);
    expect(isMediaFileUrl('/api/v1/media/file/attachments/2026/12/report.pdf?variant=preview')).toBe(true);
  });

  it('rejects legacy attachment prefixes, other routes, and foreign-origin copies', () => {
    // The dead pre-v1 prefix must never classify as a media URL again.
    expect(isMediaFileUrl('/api/attachments/2026/12/report.pdf')).toBe(false);
    expect(isMediaFileUrl('/journal/2026/01/01')).toBe(false);
    expect(isMediaFileUrl('/api/v1/media/file')).toBe(false);
    expect(isMediaFileUrl('https://evil.example/api/v1/media/file/a.pdf')).toBe(false);
    expect(isMediaFileUrl('')).toBe(false);
  });
});

// ── apiRequest ─────────────────────────────────────────────────────────────

describe('apiRequest', () => {
  it('unwraps ApiEnvelope data on success with same-origin credentials', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { ok: true, data: { items: [] }, error: null }),
    );
    const data = await apiRequest<{ items: unknown[] }>('/api/v1/reader/entries', {
      fetchImpl: asFetch(fetchImpl),
    });
    expect(data).toEqual({ items: [] });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/v1/reader/entries');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('same-origin');
    expect(init.headers).toMatchObject({ Accept: 'application/json' });
  });

  it('serializes JSON bodies with application/json', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { ok: true, data: {}, error: null }),
    );
    await apiRequest('/api/system/config', {
      method: 'PUT',
      body: { host_agent_url: 'http://127.0.0.1:8790' },
      fetchImpl: asFetch(fetchImpl),
    });
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('PUT');
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json' });
    expect(init.body).toBe(JSON.stringify({ host_agent_url: 'http://127.0.0.1:8790' }));
  });

  it('maps a 409 envelope error to ApiClientError with status/code/details', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        409,
        {
          ok: false,
          data: null,
          error: {
            code: 'E0903',
            message: 'digest 已被其他端修改',
            details: { expected_revision: 7 },
          },
        },
        'Conflict',
      ),
    );
    const pending = apiRequest('/api/v1/reader/digest/link', {
      method: 'POST',
      body: { date: '2026-04-01', add: ['x'] },
      fetchImpl: asFetch(fetchImpl),
    });
    await expect(pending).rejects.toBeInstanceOf(ApiClientError);
    await expect(pending).rejects.toMatchObject({
      status: 409,
      code: 'E0903',
      message: 'digest 已被其他端修改',
      details: { expected_revision: 7 },
    });
  });

  it('maps a 502 envelope error to ApiClientError', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(
        502,
        { ok: false, data: null, error: { code: 'INVALID_CLI_PAYLOAD', message: 'CLI 载荷无效' } },
        'Bad Gateway',
      ),
    );
    const pending = apiRequest('/api/v1/reader/entries', { fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toBeInstanceOf(ApiClientError);
    await expect(pending).rejects.toMatchObject({ status: 502, code: 'INVALID_CLI_PAYLOAD' });
  });

  it('passes bare non-envelope payloads through (GET /api/ask/health)', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { state: 'ready', configured: true, ready: true, runtime: 'node' }),
    );
    const data = await apiRequest<{ state: string }>('/api/ask/health', { fetchImpl: asFetch(fetchImpl) });
    expect(data).toEqual({ state: 'ready', configured: true, ready: true, runtime: 'node' });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('returns null when a 2xx body is not JSON', async () => {
    const fetchImpl = vi.fn(async () =>
      ({ ok: true, status: 200, statusText: 'OK', text: async () => '<html></html>' }) as unknown as Response,
    );
    const data = await apiRequest<null>('/api/v1/broken', { fetchImpl: asFetch(fetchImpl) });
    expect(data).toBeNull();
  });
});
