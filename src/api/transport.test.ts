import { describe, expect, it, vi } from 'vitest';
import { TextDecoder as NodeTextDecoder } from 'node:util';
import { ApiClientError, apiRequest, getAskHealth } from './generated';
import {
  buildMediaFileUrl,
  isMediaFileUrl,
  postMultipart,
  readSseEvents,
} from './transport';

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

function asFetch(mock: ReturnType<typeof vi.fn>): typeof fetch {
  return mock as unknown as typeof fetch;
}

const abortError = () => new DOMException('The operation was aborted.', 'AbortError');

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

  it('falls back to SERVER_ERROR when a 5xx error body is not JSON', async () => {
    const fetchImpl = vi.fn(async () =>
      ({ ok: false, status: 502, statusText: 'Bad Gateway', text: async () => '' }) as unknown as Response,
    );
    const pending = postMultipart('/api/v1/journals', new FormData(), { fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toMatchObject({ code: 'SERVER_ERROR', status: 502 });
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

  const health = { state: 'ready', configured: true, ready: true, runtime: 'node' };

  it('passes the bare GET /api/ask/health payload through getAskHealth', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, health));
    await expect(getAskHealth({ fetchImpl: asFetch(fetchImpl) })).resolves.toEqual(health);
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it('passes a bare payload through only with allowBarePayload', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse(200, health));
    await expect(
      apiRequest('/api/ask/health', { allowBarePayload: true, fetchImpl: asFetch(fetchImpl) }),
    ).resolves.toEqual(health);
    await expect(
      apiRequest('/api/ask/health', { fetchImpl: asFetch(fetchImpl) }),
    ).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE', status: 200 });
  });

  it.each([
    ['HTML', '<html></html>'],
    ['empty', ''],
    ['null', 'null'],
    ['array', '[]'],
    ['string', '"ready"'],
  ])('rejects a %s 2xx body even with allowBarePayload', async (_label, body) => {
    const fetchImpl = vi.fn(async () => new Response(body, { status: 200 }));
    const pending = getAskHealth({ fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toBeInstanceOf(ApiClientError);
    await expect(pending).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE', status: 200 });
  });

  it.each([
    ['non-JSON', '<html></html>'],
    ['empty', ''],
    ['non-envelope JSON', '{"items":[]}'],
    ['array', '[]'],
    ['missing data field', '{"ok":true,"error":null}'],
    ['missing error field', '{"ok":true,"data":{"items":[]}}'],
    ['ok: false without error object', '{"ok":false,"data":null,"error":null}'],
    ['ok: false with string error', '{"ok":false,"data":null,"error":"oops"}'],
    ['ok: false with array error', '{"ok":false,"data":null,"error":[]}'],
    ['ok: false with boolean error', '{"ok":false,"data":null,"error":true}'],
    ['ok: true with array meta', '{"ok":true,"data":{"items":[]},"error":null,"meta":[]}'],
  ])('fails closed on a %s 2xx body', async (_label, body) => {
    const fetchImpl = vi.fn(async () => new Response(body, { status: 200 }));
    const pending = apiRequest('/api/v1/broken', { fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toBeInstanceOf(ApiClientError);
    await expect(pending).rejects.toMatchObject({ code: 'MALFORMED_RESPONSE', status: 200 });
  });

  it('classifies non-envelope 4xx as HTTP_ERROR and non-envelope 5xx as SERVER_ERROR', async () => {
    const fetch422 = vi.fn(async () => new Response('invalid', { status: 422, statusText: 'Unprocessable' }));
    await expect(
      apiRequest('/api/v1/reader/entries', { fetchImpl: asFetch(fetch422) }),
    ).rejects.toMatchObject({ code: 'HTTP_ERROR', status: 422 });

    const fetch502 = vi.fn(async () => new Response('<html>502</html>', { status: 502, statusText: 'Bad Gateway' }));
    await expect(
      apiRequest('/api/v1/reader/entries', { fetchImpl: asFetch(fetch502) }),
    ).rejects.toMatchObject({ code: 'SERVER_ERROR', status: 502 });
  });

  it('attributes envelope errors to the API and unusable answers to the transport', async () => {
    const envelope = vi.fn(async () =>
      jsonResponse(503, { ok: false, data: null, error: { code: 'ANY_CODE', message: 'm' } }),
    );
    await expect(
      apiRequest('/api/v1/reader/entries', { fetchImpl: asFetch(envelope) }),
    ).rejects.toMatchObject({ source: 'api' });

    for (const response of [new Response('<html>502</html>', { status: 502 }), new Response('', { status: 200 })]) {
      const fetchImpl = vi.fn(async () => response);
      await expect(
        apiRequest('/api/v1/reader/entries', { fetchImpl: asFetch(fetchImpl) }),
      ).rejects.toMatchObject({ source: 'transport' });
    }
  });

  it('fails closed on ok: true with a non-null error', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(200, { ok: true, data: { items: [] }, error: { code: 'E0500', message: '部分失败' } }),
    );
    const pending = apiRequest('/api/v1/reader/entries', { fetchImpl: asFetch(fetchImpl) });
    await expect(pending).rejects.toBeInstanceOf(ApiClientError);
    await expect(pending).rejects.toMatchObject({ code: 'E0500', message: '部分失败', status: 200 });
  });

  it('fills in defaults for a structured error without code or message', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse(500, { ok: false, data: null, error: { code: '' } }),
    );
    await expect(
      apiRequest('/api/v1/reader/entries', { fetchImpl: asFetch(fetchImpl) }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_ERROR', message: 'Unknown error', status: 500 });
  });

  it('lets an abort during the body read surface as AbortError', async () => {
    const fetchImpl = vi.fn(async () =>
      ({ ok: true, status: 200, statusText: 'OK', text: () => Promise.reject(abortError()) }) as unknown as Response,
    );
    await expect(
      apiRequest('/api/v1/reader/entries', { fetchImpl: asFetch(fetchImpl) }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

// ── readSseEvents ──────────────────────────────────────────────────────────

/** Streaming response whose reader records cancel/release. */
function trackedSse(chunks: string[]) {
  const encoder = new TextEncoder();
  const queue = chunks.map((chunk) => encoder.encode(chunk));
  const reader = {
    read: vi.fn(async () => {
      const value = queue.shift();
      return value === undefined ? { done: true, value } : { done: false, value };
    }),
    cancel: vi.fn(async () => {}),
    releaseLock: vi.fn(),
  };
  const response = { ok: true, status: 200, body: { getReader: () => reader } } as unknown as Response;
  return { reader, response };
}

async function collect(response: Response) {
  const events: Array<{ type: string; data: unknown }> = [];
  for await (const event of readSseEvents(response)) events.push(event);
  return events;
}

describe('readSseEvents', () => {
  it.each([
    ['between CR and LF of a line end', ['event: delta\r', '\ndata: {"a":1}\r\n\r\n']],
    ['inside the blank-line separator', ['event: delta\r\ndata: {"a":1}\r\n\r', '\n']],
    ['after the first CR', ['event: delta\r\ndata: {"a":1}\r', '\n\r\n']],
  ])('keeps one frame when CRLF is split %s', async (_label, chunks) => {
    const { response } = trackedSse(chunks);
    await expect(collect(response)).resolves.toEqual([{ type: 'delta', data: { a: 1 } }]);
  });

  it('parses frames split across arbitrary chunk boundaries', async () => {
    const { response } = trackedSse([
      'event: delta\ndata: {"tex',
      't": "你"}\n\ndata: {"b":2}\n\nevent: done\ndata',
      ': null\n\n',
    ]);
    await expect(collect(response)).resolves.toEqual([
      { type: 'delta', data: { text: '你' } },
      { type: 'message', data: { b: 2 } }, // no event field -> default "message"
      { type: 'done', data: null },
    ]);
  });

  it('ignores ": ping" comment heartbeats', async () => {
    const { response } = trackedSse([
      ': ping\n\n',
      'event: token\ndata: "hi"\n\n: ping\n\nevent: done\ndata: {}\n\n',
    ]);
    await expect(collect(response)).resolves.toEqual([
      { type: 'token', data: 'hi' },
      { type: 'done', data: {} },
    ]);
  });

  it('joins multi-line data fields with newlines before JSON parsing', async () => {
    const { response } = trackedSse(['event: patch\ndata: {"parts":\ndata: [1,\ndata: 2]}\n\n']);
    await expect(collect(response)).resolves.toEqual([{ type: 'patch', data: { parts: [1, 2] } }]);
  });

  it('emits a trailing frame that lacks the final blank line', async () => {
    const { response } = trackedSse(['event: done\ndata: {"ok":true}']);
    await expect(collect(response)).resolves.toEqual([{ type: 'done', data: { ok: true } }]);
  });

  it('passes non-JSON data payloads through as raw strings', async () => {
    const { response } = trackedSse(['event: notice\ndata: plain text\n\n']);
    await expect(collect(response)).resolves.toEqual([{ type: 'notice', data: 'plain text' }]);
  });

  it('releases the reader when an abort rejects a pending read', async () => {
    const { reader, response } = trackedSse([]);
    reader.read
      .mockResolvedValueOnce({ done: false, value: new TextEncoder().encode('data: 1\n\n') })
      .mockRejectedValueOnce(abortError());
    const events = readSseEvents(response);
    await expect(events.next()).resolves.toMatchObject({ value: { type: 'message', data: 1 } });
    await expect(events.next()).rejects.toMatchObject({ name: 'AbortError' });
    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(reader.releaseLock).toHaveBeenCalledOnce();
  });

  it('tags its own failures as transport errors', async () => {
    const { response } = trackedSse(['data: nope\n\n']);
    await expect(readSseEvents(response, { strictJson: true }).next()).rejects.toMatchObject({
      source: 'transport',
    });
    const empty = readSseEvents({ status: 200, body: null } as unknown as Response);
    await expect(empty.next()).rejects.toMatchObject({ source: 'transport' });
  });

  it('rejects malformed JSON under strictJson, after the events ahead of it', async () => {
    const { reader, response } = trackedSse(['data: 1\n\ndata: {not-json}\n\n']);
    const events = readSseEvents(response, { strictJson: true });
    await expect(events.next()).resolves.toMatchObject({ value: { type: 'message', data: 1 } });
    const failure = events.next();
    await expect(failure).rejects.toBeInstanceOf(ApiClientError);
    await expect(failure).rejects.toMatchObject({ code: 'HOST_AGENT_MALFORMED_EVENT', status: 200 });
    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(reader.releaseLock).toHaveBeenCalledOnce();
  });

  it('uses the caller-supplied malformed error code', async () => {
    const { response } = trackedSse(['data: nope\n\n']);
    const events = readSseEvents(response, { strictJson: true, malformedErrorCode: 'CUSTOM' });
    await expect(events.next()).rejects.toMatchObject({ code: 'CUSTOM' });
  });

  it('cancels and releases the reader when the consumer returns early', async () => {
    const { reader, response } = trackedSse(['data: 1\n\n', 'data: 2\n\n']);
    const events = readSseEvents(response);
    await events.next();
    expect(reader.cancel).not.toHaveBeenCalled();
    await events.return(undefined);
    expect(reader.read).toHaveBeenCalledOnce();
    expect(reader.cancel).toHaveBeenCalledOnce();
    expect(reader.releaseLock).toHaveBeenCalledOnce();
  });

  it('throws EMPTY_STREAM when there is no body', async () => {
    const events = readSseEvents({ status: 200, body: null } as unknown as Response);
    await expect(events.next()).rejects.toMatchObject({ code: 'EMPTY_STREAM', status: 200 });
  });
});
