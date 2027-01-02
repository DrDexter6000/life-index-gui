import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '@/api';
import { getOrbitCompanionConfig } from '@/api/transport';
import { errorMessage } from '@/components/host-agent/host-agent-guide-shared';
import { journalAPI } from './api-client';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('journalAPI.create capture DTO compatibility', () => {
  it('accepts numeric id, null confirmation, and off-contract fields without throwing SCHEMA_ERROR', async () => {
    const body = JSON.stringify({
      ok: true,
      data: {
        id: 7,
        rel_path: '2026/12/life-index_2026-12-21_001.md',
        journal_path: 'Journals/2026/12/life-index_2026-12-21_001.md',
        write_outcome: 'created',
        index_status: 'indexed',
        needs_confirmation: 'maybe',
        confirmation: null,
        confirmation_message: null,
        related_candidates: {},
        attachments_processed: [],
        attachments_failed_count: 0,
        retained_attachment_count: 0,
        location_auto_filled: null,
        weather_auto_filled: null,
      },
      error: null,
    });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => body,
    } as unknown as Response);

    const result = await journalAPI.create({
      title: 'A day out',
      content: 'Walked by the river.',
      date: '2026-12-21',
    });

    expect(result.id).toBe('2026/12/life-index_2026-12-21_001');
    expect(result.relPath).toBe('2026/12/life-index_2026-12-21_001.md');
    expect(result.confirmation).toBeUndefined();
    expect(result.relatedCandidates).toEqual([]);
  });
});

describe('Orbit relay expected-host header encoding', () => {
  it('percent-encodes non-ASCII host URLs into a valid ByteString header', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => JSON.stringify({
        ok: true,
        data: {
          provider: 'openai',
          model: 'deepseek-chat',
          base_url: 'https://api.deepseek.com',
          api_key_set: false,
          provider_configured: false,
        },
        error: null,
      }),
    } as unknown as Response);

    await getOrbitCompanionConfig('http://127.0.0.1:8791/中文');

    const [, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    // Real Headers() throws TypeError if any header value contains characters > 0xFF.
    const headers = new Headers(init.headers);
    expect(headers.get('X-Expected-Host-Agent-Url')).toBe(
      'http://127.0.0.1:8791/%E4%B8%AD%E6%96%87',
    );
  });

  it('localizes 409 HOST_AGENT_CHANGED into English without leaking Chinese backend text', () => {
    const err = new ApiClientError('Host Agent 地址已变更，请刷新后重试。', 409, 'HOST_AGENT_CHANGED');
    expect(errorMessage(err, 'en')).toBe('Host Agent address changed. Refresh and try again.');
    expect(errorMessage(err, 'zh')).toBe('Host Agent 地址已变更，请刷新后重试');
  });
});
