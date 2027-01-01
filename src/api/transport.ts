/**
 * Thin browser transport helpers for GUI 1.0 surfaces the generated JSON
 * client does not cover: the ask SSE relay, multipart capture uploads, and
 * media file URLs. Zero business logic, zero intelligence — the host agent
 * plans, the GUI presents, this file only moves bytes.
 */
import {
  ApiClientError,
  V1_ENDPOINTS,
  normalizeAttachmentRelPath,
  parseApiResponse,
} from './generated';
import type { AskStreamRequest } from './generated';

// ── Ask SSE relay (POST /api/ask/stream) ───────────────────────────────────

/** Payload of an `event: error` frame relayed from the Host Agent stream. */
export interface AskSseErrorData {
  code?: string;
  message?: string;
  [key: string]: unknown;
}

/** One parsed SSE frame: its event type plus the JSON-decoded data payload. */
export type AskSseEvent =
  | { type: 'error'; data: AskSseErrorData }
  | { type: string; data: unknown };

export interface AskSseHandlers {
  /** Invoked once per data-bearing frame with its event type and payload. */
  onEvent: (eventType: string, data: unknown) => void;
}

export interface AskSseOptions {
  signal?: AbortSignal;
  /** Injectable fetch for deterministic tests. */
  fetchImpl?: typeof fetch;
}

function stripSseFieldValue(value: string): string {
  return value.startsWith(' ') ? value.slice(1) : value;
}

function emitSseFrame(frame: string, onEvent: (eventType: string, data: unknown) => void): void {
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
  if (dataLines.length === 0) return;
  const rawData = dataLines.join('\n'); // multi-line data joins with \n per spec
  let data: unknown = rawData;
  try {
    data = JSON.parse(rawData) as unknown;
  } catch {
    // Non-JSON payload passes through verbatim as a raw string.
  }
  onEvent(eventType, data);
}

/**
 * Emit every complete frame in the buffer and return the unparsed remainder.
 *
 * Normalization holds back a lone trailing CR: it may be the first half of a
 * CRLF pair whose LF lands in the next chunk, so converting it early would
 * fabricate a frame boundary.
 */
function drainSseFrames(
  buffer: string,
  onEvent: (eventType: string, data: unknown) => void,
  flush = false,
): string {
  let normalized = buffer.replace(/\r\n/g, '\n');
  let pendingCr = '';
  if (!flush && normalized.endsWith('\r')) {
    pendingCr = '\r';
    normalized = normalized.slice(0, -1);
  }
  normalized = normalized.replace(/\r/g, '\n');
  const frames = normalized.split('\n\n');
  const remainder = frames.pop() ?? '';
  for (const frame of frames) emitSseFrame(frame, onEvent);
  if (flush && remainder.length > 0) emitSseFrame(remainder, onEvent);
  return flush ? '' : remainder + pendingCr;
}

/**
 * Relay one ask query to the Host Agent over the backend's SSE stream.
 *
 * Frames are parsed across arbitrary chunk boundaries (chunk splits may fall
 * mid-frame), `: ping` heartbeats are ignored, and an AbortSignal cancels the
 * fetch and the body reader cleanly. Non-2xx answers surface as
 * ApiClientError carrying the standard envelope's code/message.
 */
export async function streamAskSse(
  request: AskStreamRequest,
  handlers: AskSseHandlers,
  options: AskSseOptions = {},
): Promise<void> {
  const doFetch = options.fetchImpl ?? fetch;
  const endpoint = V1_ENDPOINTS.postAskStream;
  const response = await doFetch(endpoint.path, {
    method: endpoint.method,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(request),
    credentials: 'same-origin',
    signal: options.signal,
  });

  if (!response.ok) {
    // Non-streaming failures answer with the standard JSON error envelope.
    await parseApiResponse<never>(response);
    throw new ApiClientError(
      `HTTP ${response.status}: ${response.statusText}`,
      response.status,
      'HTTP_ERROR',
    );
  }
  if (!response.body) {
    throw new ApiClientError('Ask stream returned no body.', response.status, 'EMPTY_STREAM');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      buffer = drainSseFrames(buffer, handlers.onEvent);
    }
    buffer += decoder.decode();
    drainSseFrames(buffer, handlers.onEvent, true);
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

export interface OrbitCompanionConfig {
  provider: 'openai' | 'anthropic' | string;
  model: string;
  base_url: string;
  api_key_set: boolean;
  provider_configured: boolean;
  reasoning_effort?: OrbitReasoningEffort | string;
  config_path?: string;
}

export interface OrbitCompanionConfigUpdate {
  provider: 'openai' | 'anthropic';
  model: string;
  base_url?: string;
  api_key?: string;
  clear_api_key?: boolean;
  reasoning_effort?: OrbitReasoningEffort;
}

export async function getOrbitCompanionConfig(): Promise<OrbitCompanionConfig> {
  const response = await fetch('/api/ask/orbit-config', {
    method: 'GET',
    credentials: 'same-origin',
  });
  return parseApiResponse<OrbitCompanionConfig>(response);
}

export async function putOrbitCompanionConfig(
  payload: OrbitCompanionConfigUpdate,
): Promise<OrbitCompanionConfig> {
  const response = await fetch('/api/ask/orbit-config', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    credentials: 'same-origin',
  });
  return parseApiResponse<OrbitCompanionConfig>(response);
}

export async function resetOrbitConversations(): Promise<{ cleared?: number | boolean }> {
  const response = await fetch('/api/ask/orbit-reset', {
    method: 'POST',
    credentials: 'same-origin',
  });
  return parseApiResponse<{ cleared?: number | boolean }>(response);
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
