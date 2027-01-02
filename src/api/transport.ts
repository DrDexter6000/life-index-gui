/**
 * Thin browser transport helpers for GUI 1.0 surfaces the generated JSON
 * client does not cover: SSE parsing, multipart capture uploads, and
 * media file URLs. Zero business logic, zero intelligence — the host agent
 * plans, the GUI presents, this file only moves bytes.
 */
import {
  ApiClientError,
  V1_ENDPOINTS,
  normalizeAttachmentRelPath,
  parseApiResponse,
} from './generated';
import type {
  OrbitCompanionConfig,
  OrbitConfigRelayRequest,
  OrbitResetData,
} from './generated';

// ── Server-Sent Events ─────────────────────────────────────────────────────

function stripSseFieldValue(value: string): string {
  return value.startsWith(' ') ? value.slice(1) : value;
}

type SseEvent = { type: string; data: unknown };

export interface ReadSseEventsOptions {
  /** Reject a data payload that is not JSON instead of passing it through. */
  strictJson?: boolean;
  /** ApiClientError code for that rejection. */
  malformedErrorCode?: string;
}

/** Decode one frame; null when it carries no data (comments, heartbeats). */
function emitSseFrame(frame: string, options: ReadSseEventsOptions): SseEvent | null {
  let eventType = 'message';
  const dataLines: string[] = [];
  for (const line of frame.split('\n')) {
    if (line.startsWith(':')) continue; // comment / ": ping" heartbeat
    if (line.startsWith('event:')) {
      eventType = stripSseFieldValue(line.slice('event:'.length));
    } else if (line.startsWith('data:')) {
      dataLines.push(stripSseFieldValue(line.slice('data:'.length)));
    }
    // Other SSE fields (id:, retry:) carry nothing this transport needs.
  }
  if (dataLines.length === 0) return null;
  const rawData = dataLines.join('\n'); // multi-line data joins with \n per spec
  let data: unknown = rawData;
  try {
    data = JSON.parse(rawData) as unknown;
  } catch {
    if (options.strictJson) {
      throw new ApiClientError(
        'Host Agent returned a malformed stream event.',
        200,
        options.malformedErrorCode ?? 'HOST_AGENT_MALFORMED_EVENT',
        undefined,
        'transport',
      );
    }
    // Otherwise a non-JSON payload passes through verbatim as a raw string.
  }
  return { type: eventType, data };
}

/**
 * Split every complete frame off the buffer and keep the unparsed remainder.
 *
 * Normalization holds back a lone trailing CR: it may be the first half of a
 * CRLF pair whose LF lands in the next chunk, so converting it early would
 * fabricate a frame boundary.
 */
function drainSseFrames(buffer: string, flush = false): { frames: string[]; remainder: string } {
  let normalized = buffer.replace(/\r\n/g, '\n');
  let pendingCr = '';
  if (!flush && normalized.endsWith('\r')) {
    pendingCr = '\r';
    normalized = normalized.slice(0, -1);
  }
  normalized = normalized.replace(/\r/g, '\n');
  const frames = normalized.split('\n\n');
  const remainder = frames.pop() ?? '';
  if (!flush) return { frames, remainder: remainder + pendingCr };
  if (remainder.length > 0) frames.push(remainder);
  return { frames, remainder: '' };
}

/**
 * The one SSE parser: yield each data-bearing frame of a streaming response.
 *
 * Frames are parsed across arbitrary chunk boundaries (chunk splits may fall
 * mid-frame), `: ping` heartbeats are ignored, and a trailing frame without a
 * final blank line is still emitted. The body reader is cancelled and released
 * on EOF, error, abort, or when the consumer stops iterating.
 */
export async function* readSseEvents(
  response: Response,
  options: ReadSseEventsOptions = {},
): AsyncGenerator<SseEvent> {
  if (!response.body) {
    throw new ApiClientError(
      'Stream returned no body.',
      response.status,
      'EMPTY_STREAM',
      undefined,
      'transport',
    );
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    let done = false;
    while (!done) {
      const chunk = await reader.read();
      done = chunk.done;
      buffer += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      const drained = drainSseFrames(buffer, done);
      buffer = drained.remainder;
      // Decoded one at a time, so events ahead of a malformed frame still arrive.
      for (const frame of drained.frames) {
        const event = emitSseFrame(frame, options);
        if (event) yield event;
      }
    }
  } finally {
    try {
      await reader.cancel();
    } catch {
      // The fetch body may already be closed by an abort or normal EOF.
    }
    reader.releaseLock?.();
  }
}

export type OrbitReasoningEffort = 'default' | 'low' | 'medium' | 'high' | 'max';

function expectedHostHeaders(expectedHostAgentUrl?: string): Record<string, string> {
  const trimmed = expectedHostAgentUrl?.trim();
  // Fetch headers require ByteString (0x00..0xFF); encodeURI keeps ASCII URLs readable
  // while safely percent-encoding non-ASCII host paths (e.g. Chinese segments).
  return trimmed ? { 'X-Expected-Host-Agent-Url': encodeURI(trimmed) } : {};
}

export async function getOrbitCompanionConfig(
  expectedHostAgentUrl?: string,
): Promise<OrbitCompanionConfig> {
  const endpoint = V1_ENDPOINTS.getAskOrbitConfig;
  const headers = expectedHostHeaders(expectedHostAgentUrl);
  const response = await fetch(endpoint.path, {
    method: endpoint.method,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    credentials: 'same-origin',
  });
  return parseApiResponse<OrbitCompanionConfig>(response);
}

export async function putOrbitCompanionConfig(
  payload: OrbitConfigRelayRequest,
  expectedHostAgentUrl?: string,
): Promise<OrbitCompanionConfig> {
  const endpoint = V1_ENDPOINTS.putAskOrbitConfig;
  const response = await fetch(endpoint.path, {
    method: endpoint.method,
    headers: { 'Content-Type': 'application/json', ...expectedHostHeaders(expectedHostAgentUrl) },
    body: JSON.stringify(payload),
    credentials: 'same-origin',
  });
  return parseApiResponse<OrbitCompanionConfig>(response);
}

export async function resetOrbitConversations(
  expectedHostAgentUrl?: string,
): Promise<OrbitResetData> {
  const endpoint = V1_ENDPOINTS.postAskOrbitReset;
  const headers = expectedHostHeaders(expectedHostAgentUrl);
  const response = await fetch(endpoint.path, {
    method: endpoint.method,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    credentials: 'same-origin',
  });
  return parseApiResponse<OrbitResetData>(response);
}

// ── Multipart capture uploads ──────────────────────────────────────────────

export interface MultipartOptions {
  signal?: AbortSignal;
  /** Injectable fetch for deterministic tests. */
  fetchImpl?: typeof fetch;
}

/**
 * POST multipart/form-data and unwrap the ApiEnvelope.
 *
 * Content-Type is deliberately NOT set: the browser must add the
 * multipart boundary itself, and file bytes must never be re-encoded.
 */
export async function postMultipart<TResponse>(
  url: string,
  formData: FormData,
  options: MultipartOptions = {},
): Promise<TResponse> {
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch(url, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: formData,
    credentials: 'same-origin',
    signal: options.signal,
  });
  return parseApiResponse<TResponse>(response);
}

// ── Media file URLs ────────────────────────────────────────────────────────

export interface MediaFileUrlOptions {
  variant?: 'thumbnail' | 'preview' | 'original';
  maxPx?: number;
}

/**
 * Encode one attachment relPath into a GET /api/v1/media/file/ URL.
 *
 * Each path segment is encodeURIComponent-ed while `/` separators survive,
 * so spaces and non-ASCII filenames stay one clean URL.
 */
export function buildMediaFileUrl(relPath: string, options: MediaFileUrlOptions = {}): string {
  const normalized = normalizeAttachmentRelPath(relPath);
  const encodedPath = normalized.split('/').map(encodeURIComponent).join('/');
  const url = V1_ENDPOINTS.getV1MediaFileByFilePath.path.replace('{file_path}', encodedPath);
  const query = new URLSearchParams();
  if (options.variant !== undefined) query.set('variant', options.variant);
  if (options.maxPx !== undefined) query.set('max_px', String(options.maxPx));
  const queryString = query.toString();
  return queryString.length > 0 ? `${url}?${queryString}` : url;
}

/**
 * True when `url` targets the CLI media-file endpoint (`/api/v1/media/file/…`).
 *
 * The prefix is derived from the same `V1_ENDPOINTS` path constant that
 * `buildMediaFileUrl` fills in, so detector and builder cannot drift apart.
 * Query strings (variant / max_px) do not affect the verdict.
 */
export function isMediaFileUrl(url: string): boolean {
  const mediaBasePath = V1_ENDPOINTS.getV1MediaFileByFilePath.path.replace('{file_path}', '');
  return url.startsWith(mediaBasePath);
}
