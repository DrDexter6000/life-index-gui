import { describe, expect, it, vi, beforeEach } from 'vitest';
import { journalAPI } from '@/lib/api-client';

// ── Mock fetch for API method tests ────────────────────────────────────────

function mockFetchResponse(data: unknown, status = 200) {
  const envelope = {
    ok: status < 400 && data !== null,
    data: status < 400 ? data : null,
    error:
      status >= 400 || data === null
        ? { code: 'TEST_ERROR', message: 'test error' }
        : null,
  };
  return {
    ok: envelope.ok,
    status,
    statusText: 'OK',
    json: () => Promise.resolve(envelope),
    text: () => Promise.resolve(JSON.stringify(envelope)),
  } as Response;
}

// ── API method tests ───────────────────────────────────────────────────────

/**
 * 机器护栏：create 必须以 multipart/form-data 提交、绝不退回 JSON。
 *
 * 这道测试守护 TA-3.1 修复的契约：后端 POST /journals 是 multipart-only，
 * 前端 create 无论是否带附件都必须走 FormData。若有人把 create 改回
 * apiClient.post('/journals', data) 发 application/json，本测试会立刻红掉。
 */
describe('journalAPI.create', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('submits as FormData (not JSON) when there are no attachments', async () => {
    let capturedUrl = '';
    let capturedMethod = '';
    let capturedBody: unknown = null;
    const capturedHeaders = new Headers();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, opts) => {
      capturedUrl = url as string;
      capturedMethod = opts?.method as string;
      capturedBody = opts?.body ?? null;
      const headers = opts?.headers as HeadersInit | undefined;
      if (headers) {
        new Headers(headers).forEach((value, key) => capturedHeaders.set(key, value));
      }
      return mockFetchResponse({ id: 'journal-no-attachment-001' }) as Response;
    });

    const result = await journalAPI.create({
      title: '无附件日志',
      content: '内容',
      date: '2026-06-11',
      location: 'Hangzhou, China',
      weather: 'Clear',
    });

    expect(capturedUrl).toBe('/api/v1/journals');
    expect(capturedMethod).toBe('POST');
    expect(capturedBody).toBeInstanceOf(FormData);

    const body = capturedBody as FormData;
    expect(body.get('title')).toBe('无附件日志');
    expect(body.get('content')).toBe('内容');
    expect(body.get('date')).toBe('2026-06-11');
    expect(body.get('location')).toBe('Hangzhou, China');
    expect(body.get('weather')).toBe('Clear');
    expect(body.getAll('files')).toHaveLength(0);

    // Browser must set Content-Type with multipart boundary; do not send application/json.
    expect(capturedHeaders.get('content-type')).not.toBe('application/json');
    expect(capturedHeaders.get('accept')).toBe('application/json');

    expect(result.id).toBe('journal-no-attachment-001');
  });

  it('appends files to the same FormData body when attachments are provided', async () => {
    let capturedBody: unknown = null;

    const file = new File(['attachment bytes'], 'photo.jpg', { type: 'image/jpeg' });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, opts) => {
      capturedBody = opts?.body ?? null;
      return mockFetchResponse({ id: 'journal-with-attachment-001' }) as Response;
    });

    const result = await journalAPI.create({
      title: '带附件日志',
      content: '内容',
      date: '2026-06-11',
      attachments: [file],
    });

    expect(capturedBody).toBeInstanceOf(FormData);
    const body = capturedBody as FormData;
    expect(body.get('title')).toBe('带附件日志');
    expect(body.getAll('files')).toHaveLength(1);
    expect(body.get('files')).toBeInstanceOf(File);

    expect(result.id).toBe('journal-with-attachment-001');
  });
});

describe('journalAPI.search', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('maps the count of matches outside the filters', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      mockFetchResponse({ results: [], total: 0, outside_filters: 3 }) as Response
    ));

    expect((await journalAPI.search({ query: 'river' })).outsideFilters).toBe(3);
  });

  it('maps CLI match fidelity fields and approximate-match status', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      mockFetchResponse({
        results: [
          {
            id: '2026/04/life-index_2026-04-19_001',
            title: 'River walk',
            date: '2026-04-19',
            match_level: 'partial',
            confidence: 'low',
            matched_wordings: ['river', '河边'],
            matched_in: ['title', 'body'],
          },
        ],
        total: 1,
        no_confident_match: true,
      }) as Response
    ));

    const result = await journalAPI.search({ query: 'river' });

    expect(result.noConfidentMatch).toBe(true);
    expect(result.results[0]).toMatchObject({
      matchLevel: 'partial',
      confidence: 'low',
      matchedWordings: ['river', '河边'],
      matchedIn: ['title', 'body'],
    });
  });

  it('preserves finite numeric confidence and keeps null matched_wordings distinct from empty array', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      mockFetchResponse({
        results: [
          {
            id: '2026/04/life-index_2026-04-20_001',
            display_label: 'Fallback label',
            date: '2026-04-20',
            confidence: 0.42,
            matched_wordings: null,
          },
        ],
        total: 1,
      }) as Response
    ));

    const result = await journalAPI.search({ query: 'river' });

    expect(result.results[0].title).toBe('Fallback label');
    expect(result.results[0].confidence).toBe(0.42);
    expect(result.results[0].matchedWordings).toBeUndefined();
  });

  it('maps backend entityExpansion meta into the typed search response', async () => {
    const entityExpansion = {
      applied: true,
      expansions: [
        {
          from: 'Ally',
          to: ['Alice'],
          via: 'alias',
          entity_id: 'actor-alice',
          primary_name: 'Alice',
        },
        {
          from: '女儿',
          to: ['Alice', 'Ally'],
          via: 'relation',
          entity_id: 'actor-alice',
          primary_name: 'Alice',
        },
      ],
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => (
      mockFetchResponse({
        results: [
          {
            id: '2026/04/life-index_2026-04-19_001',
            title: 'Entity Result',
            date: '2026-04-19',
            abstract: null,
            topics: [],
            moods: [],
            people: [],
            tags: [],
            location: null,
            project: null,
          },
        ],
        total: 1,
        meta: { entityExpansion },
      }) as Response
    ));

    const result = await journalAPI.search({ query: 'Ally' });

    expect(result.entityExpansion).toEqual(entityExpansion);
    expect(result.meta?.entityExpansion).toEqual(entityExpansion);
    expect(result.entityExpansion?.expansions[0]?.to).toEqual(['Alice']);
    expect(result.entityExpansion?.expansions[1]?.to).toEqual(['Alice', 'Ally']);
  });
});

describe('journalAPI.update', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('sends plain edits as JSON and edits with new photos as one upload', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => mockFetchResponse({ success: true }));
    const id = 'Journals/2026/12/life-index_2026-12-21_001.md';

    await journalAPI.update(id, { date: '2026-12-20', removeAttachments: ['attachments/2026/12/a.jpg'] });
    const [jsonUrl, jsonInit] = fetchMock.mock.calls[0];
    expect(jsonUrl).toBe('/api/v1/journals/2026/12/life-index_2026-12-21_001');
    expect(jsonInit?.method).toBe('PUT');
    expect(JSON.parse(jsonInit?.body as string)).toEqual({
      date: '2026-12-20',
      removeAttachments: ['attachments/2026/12/a.jpg'],
    });

    const photo = new File(['bytes'], '海边.jpg', { type: 'image/jpeg' });
    await journalAPI.update(id, { title: 'T', attachments: [photo] });
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('/api/v1/journals/2026/12/life-index_2026-12-21_001/edit');
    expect(init?.method).toBe('POST');
    const body = init?.body as FormData;
    expect(JSON.parse(body.get('patch') as string)).toEqual({ title: 'T' });
    expect((body.get('files') as File).name).toBe('海边.jpg');
  });
});
