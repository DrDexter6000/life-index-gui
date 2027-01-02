// AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.
// Source of truth: openapi.json (exported from backend.main:app by
// scripts/export-openapi.py). Regenerate with:
//   node scripts/generate-api-client.mjs
// Any hand edit is discarded on the next generation and fails --check.

// ── Response envelope (backend/models/response.py APIResponse) ─────────────

export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: ApiErrorPayload | null;
  meta?: Record<string, unknown> | null;
}

// ── Component schemas referenced by the GUI 1.0 surface ───────────────────

/**
 * Ask relay connection status: a bare payload WITHOUT the API envelope.
 */
export interface AskHealthData {
  configured: boolean;
  ready: boolean;
  reason?: string;
  runtime?: unknown;
  state: "ready" | "not_configured" | "configured_unreachable" | "disabled_on_channel";
}

export interface AskStreamRequest {
  context?: Record<string, unknown>;
  conversation_id?: string | null;
  module?: string;
  query: string;
  request_id?: string | null;
}

/**
 * Mixed path/id locators for one ``journal batch-get`` call.
 */
export interface BatchGetRequest {
  entry_ids?: string[];
  rel_paths?: string[];
}

/**
 * FastAPI multipart/form body descriptor for Body_create_fragment_api_v1_fragments_post (file parts travel as FormData).
 */
export interface Body_create_fragment_api_v1_fragments_post {
  attachment_descriptions_json?: string | null;
  date?: string | null;
  expressed_at?: string | null;
  files?: string[] | null;
  location?: string | null;
  occurred?: string | null;
  place_json?: string | null;
  reply_to_json?: string | null;
  source_channel?: string | null;
  source_message_id?: string | null;
  text?: string | null;
  weather?: string | null;
}

/**
 * FastAPI multipart/form body descriptor for Body_create_journal_api_v1_journals_post (file parts travel as FormData).
 */
export interface Body_create_journal_api_v1_journals_post {
  abstract?: string | null;
  content?: string | null;
  date?: string | null;
  files?: string[] | null;
  links?: string | null;
  location?: string | null;
  mood?: string | null;
  people?: string | null;
  project?: string | null;
  tags?: string | null;
  title?: string | null;
  topic?: string | null;
  weather?: string | null;
}

/**
 * FastAPI multipart/form body descriptor for Body_edit_journal_with_files_api_v1_journals__journal_id__edit_post (file parts travel as FormData).
 */
export interface Body_edit_journal_with_files_api_v1_journals__journal_id__edit_post {
  files?: string[] | null;
  patch?: string;
}

/**
 * ``brief.v1`` payload verbatim plus the derived ``incomplete_sections``.
 */
export interface BriefData {
  incomplete_sections: string[];
  schema_version: string;
  [key: string]: unknown;
}

/**
 * Projected aggregate buckets (days without a bucket are absent).
 */
export interface BriefHeatmapData {
  active_days: number;
  days: BriefHeatmapDay[];
  month: string;
  since: string;
  total_days_in_month: number;
  until: string;
}

/**
 * One CLI-reported day bucket.
 */
export interface BriefHeatmapDay {
  count: number;
  date: string;
}

/**
 * Optimistic-concurrency digest link mutation request.
 */
export interface DigestLinkRequest {
  add?: string[];
  date: string;
  expected_file_sha256?: string | null;
  expected_revision?: number | null;
  remove?: string[];
}

/**
 * ``POST /v1/fragments`` payload.
 */
export interface FragmentCaptureData {
  attachment_exif: unknown[];
  attachments: unknown[];
  date: string | null;
  dedupe_check: string;
  dedupe_unreadable_count: number;
  dedupe_warning: string | null;
  deduplicated: boolean;
  deleted: boolean;
  expressed_at: string | null;
  id: string | number | null;
  index_status: string | null;
  ingested_at: string | null;
  rel_path: string | null;
  retained_attachment_count: number;
  stored_text: string | null;
  unapplied_attachments: string[];
  unapplied_attachments_count: number;
  warnings: unknown[] | string;
  write_outcome: string | null;
  [key: string]: unknown;
}

export interface HTTPValidationError {
  detail?: ValidationError[];
}

/**
 * index-tree discover / navigate payload (``m31.index_tree.v1``), verbatim.
 */
export interface IndexTreeData {
  command?: string;
  data?: IndexTreeInnerData;
  generated_at?: string;
  schema_version: string;
  success?: boolean;
  [key: string]: unknown;
}

/**
 * One ``facet=value1||value2`` navigation filter.
 */
export interface IndexTreeFilter {
  facet: string;
  values?: string[];
}

/**
 * Inner ``data`` object of an ``m31.index_tree.v1`` CLI payload.
 */
export interface IndexTreeInnerData {
  digests?: Record<string, unknown>[];
  entries?: Record<string, unknown>[];
  entry_pointers?: string[];
  facets?: Record<string, unknown>;
  freshness?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Body of ``POST /v1/search/index-tree/navigate``.
 */
export interface IndexTreeNavigateRequest {
  date_from?: string | null;
  date_to?: string | null;
  filters?: IndexTreeFilter[];
}

/**
 * ``POST /v1/journals`` payload (Save-First).
 */
export interface JournalCaptureData {
  attachments_failed_count: number;
  attachments_processed: unknown[];
  confirmation: unknown;
  confirmation_message: string | null;
  id: string | number | null;
  index_status: string | null;
  journal_path: string | null;
  location_auto_filled: boolean | null;
  needs_confirmation: boolean | string | null;
  rel_path: string | null;
  related_candidates: unknown[] | Record<string, unknown> | null;
  retained_attachment_count: number;
  weather_auto_filled: boolean | null;
  write_outcome: string | null;
  [key: string]: unknown;
}

/**
 * Explicit opt-in Save-First confirmation edits for a created journal.
 */
export interface JournalConfirmPayload {
  location?: string | null;
  related_entries?: string[] | null;
  weather?: string | null;
}

/**
 * Confirmed delete payload carrying the exact ``file_sha256`` from preview.
 */
export interface JournalDeleteApplyPayload {
  expected_sha256: string;
}

/**
 * An attachment that stays because something else still uses it.
 */
export interface JournalDeleteAttachmentKept {
  reason: string;
  rel_path: string;
  used_by?: string[];
  [key: string]: unknown;
}

/**
 * Attachment impact of a delete.
 */
export interface JournalDeleteAttachments {
  kept?: JournalDeleteAttachmentKept[];
  moves?: string[];
  [key: string]: unknown;
}

/**
 * CLI delete preview / apply payload.
 */
export interface JournalDeleteData {
  applied?: boolean;
  attachments?: JournalDeleteAttachments;
  date?: string | null;
  deleted_at?: string | null;
  display_label?: string | null;
  dry_run?: boolean;
  entry_kind?: string;
  file_sha256?: string | null;
  id?: string | null;
  index_status?: string | null;
  recoverable?: boolean;
  referenced_by?: JournalDeleteReference[];
  rel_path: string;
  restore_command?: string | null;
  side_effects?: Record<string, unknown>[];
  side_effects_status?: string | null;
  title?: string | null;
  unreadable_paths?: string[];
  write_outcome?: string | null;
  [key: string]: unknown;
}

/**
 * An entry that links to the one being deleted.
 */
export interface JournalDeleteReference {
  entry_kind: string;
  rel_path: string;
  [key: string]: unknown;
}

/**
 * One structured journal edit patch (absent fields are left untouched).
 */
export interface JournalEditPayload {
  abstract?: string | null;
  addAttachments?: string[] | null;
  addRelatedEntries?: string[] | null;
  contentAppend?: string | null;
  contentReplace?: string | null;
  date?: string | null;
  expectedContent?: string | null;
  links?: string | null;
  location?: string | null;
  mood?: string | null;
  people?: string | null;
  project?: string | null;
  removeAttachments?: string[] | null;
  removeRelatedEntries?: string[] | null;
  tags?: string | null;
  title?: string | null;
  topic?: string | null;
  weather?: string | null;
}

/**
 * CLI restore payload.
 */
export interface JournalRestoreData {
  applied?: boolean;
  attachments?: string[];
  date?: string | null;
  display_label?: string | null;
  dry_run?: boolean;
  entry_kind?: string;
  id?: string | null;
  index_status?: string | null;
  missing_attachments?: string[];
  rel_path: string;
  side_effects?: Record<string, unknown>[];
  side_effects_status?: string | null;
  title?: string | null;
  write_outcome?: string | null;
  [key: string]: unknown;
}

/**
 * Restore payload; defaults to ``apply`` (``dry_run=False``).
 */
export interface JournalRestorePayload {
  dry_run?: boolean;
}

/**
 * Non-secret Orbit companion provider config, relayed verbatim.
 */
export interface OrbitCompanionConfig {
  api_key_set: boolean;
  base_url: string;
  config_path?: string;
  model: string;
  provider: string;
  provider_configured: boolean;
  reasoning_effort?: string;
  [key: string]: unknown;
}

export interface OrbitConfigRelayRequest {
  api_key?: string | null;
  base_url?: string | null;
  clear_api_key?: boolean;
  model: string;
  provider?: string;
  reasoning_effort?: string;
}

/**
 * Result of clearing Orbit's in-memory conversations, relayed verbatim.
 */
export interface OrbitResetData {
  cleared?: boolean | number;
  [key: string]: unknown;
}

export type ReaderBacklinkState = "index_missing" | "empty" | "linked";

/**
 * CLI batch payload; every item gains ``backlink_state``.
 */
export interface ReaderBatchGetData {
  items: ReaderJournalEntry[];
  [key: string]: unknown;
}

/**
 * Recoverable deleted entries in reverse delete order.
 */
export interface ReaderDeletedEntriesData {
  has_more: boolean;
  items: Record<string, unknown>[];
  sort: string;
  total_found: number;
  total_matches: number;
}

/**
 * One page of day digests.
 */
export interface ReaderDigestsData {
  has_more: boolean;
  items: Record<string, unknown>[];
  limit: number;
  offset: number;
  scan: unknown;
  total: number;
}

/**
 * Recent items plus month-scoped digests.
 */
export interface ReaderEntriesData {
  digests: Record<string, unknown>[];
  has_more: boolean;
  items: Record<string, unknown>[];
  sort: unknown;
  total_matches: number;
}

/**
 * CLI journal dict plus the derived ``backlink_state``.
 */
export interface ReaderJournalData {
  backlink_state: ReaderBacklinkState;
  [key: string]: unknown;
}

/**
 * CLI journal entry annotated with the derived backlink classification.
 */
export interface ReaderJournalEntry {
  backlink_state: ReaderBacklinkState;
  [key: string]: unknown;
}

/**
 * Capabilities of one transport channel.
 */
export interface RemoteChannelInfo {
  available: boolean;
  https_url?: string | null;
  note: string;
  recommended: boolean;
  serve_configured?: boolean;
  supports_ai_plus: boolean;
  supports_pwa: boolean;
}

/**
 * Transport channel capability matrix.
 */
export interface RemoteChannelsData {
  cloudflare_quick_tunnel: RemoteChannelInfo;
  custom_https: RemoteChannelInfo;
  session_summary: RemoteSessionSummary;
  tailscale_serve: RemoteChannelInfo;
}

/**
 * One-time pairing code plus QR handoff.
 */
export interface RemotePairData {
  active_sessions: number;
  channel: "tailscale_serve" | "custom_https";
  code_ttl_seconds: number;
  /**
   * Code expiry as Unix epoch seconds.
   */
  expires_at: number;
  one_time_code: string;
  origin: string;
  pairing_url: string;
  qr_data_url: string;
}

export interface RemotePairRequest {
  channel: "tailscale_serve" | "custom_https";
  code_ttl_seconds?: number;
  custom_origin?: string | null;
}

/**
 * Pending codes cleared and sessions revoked.
 */
export interface RemoteRevokeData {
  revoked: true;
  revoked_codes: number;
  revoked_sessions: number;
}

/**
 * Live RemoteSession counters from the shared session store.
 */
export interface RemoteSessionSummary {
  active_codes: number;
  active_sessions: number;
}

/**
 * Projected compact search payload.
 */
export interface SearchQueryData {
  compact?: true;
  entity_expansion?: unknown;
  has_more: boolean;
  meta?: unknown;
  no_confident_match?: boolean;
  outside_filters?: unknown;
  results: SearchQueryResultEntry[];
  total: number;
  total_matches: number;
  warnings?: unknown;
}

/**
 * Body of ``POST /v1/search/query`` (compact deterministic search).
 */
export interface SearchQueryRequest {
  date_from?: string | null;
  date_to?: string | null;
  entry_kinds?: string[] | null;
  has_attachments?: boolean;
  level?: number;
  limit?: number;
  moods?: string[] | null;
  offset?: number;
  people?: string[] | null;
  query?: string;
  tags?: string[] | null;
  topics?: string[] | null;
}

/**
 * One compact result: exactly the ``_ENTRY_FIELDS`` projection.
 */
export interface SearchQueryResultEntry {
  abstract?: unknown;
  attachment_count?: number | null;
  confidence?: string | number | null;
  date?: unknown;
  display_label?: string | null;
  entry_kind?: unknown;
  id?: unknown;
  location?: unknown;
  match_level?: string | null;
  matched_in?: string[];
  matched_wordings?: string[];
  moods?: unknown;
  people?: unknown;
  project?: unknown;
  rel_path?: unknown;
  snippet?: unknown;
  tags?: unknown;
  title?: unknown;
  topics?: unknown;
}

/**
 * Desktop-only GUI runtime configuration posture.
 */
export interface SystemConfigData {
  host_agent_configured: boolean;
  host_agent_url: string | null;
  listener_mode: "desktop" | "remote";
  remote_ai_disabled: boolean;
}

/**
 * Desktop-only runtime update for the configured external Host Agent URL.
 */
export interface SystemConfigUpdateRequest {
  host_agent_url?: string | null;
}

/**
 * Additive CLI subcommands probed through ``--help``.
 */
export interface SystemHandshakeCapabilities {
  journal_delete?: boolean;
  [key: string]: unknown;
}

/**
 * CLI startup handshake result (reader-first: version, then health).
 */
export interface SystemHandshakeData {
  capabilities?: SystemHandshakeCapabilities;
  checks: Record<string, unknown>[];
  cli_available: boolean;
  compatible: boolean;
  error: SystemHandshakeErrorDetail | null;
  health: Record<string, unknown> | null;
  health_status: "healthy" | "degraded" | "unhealthy" | null;
  minimum_repo_version: string;
  onboarding_schema_version: string | null;
  package_version: string | null;
  repo_version: string | null;
  status: SystemHandshakeStatus;
  upgrade_required: boolean;
}

/**
 * ``run_handshake()`` terminal or health-probe error.
 */
export interface SystemHandshakeErrorDetail {
  code: string;
  detail?: string;
  message: string;
  returncode?: number;
  [key: string]: unknown;
}

export type SystemHandshakeStatus = "ok" | "degraded" | "incompatible" | "unavailable" | "unhealthy";

export interface ValidationError {
  ctx?: Record<string, unknown>;
  input?: unknown;
  loc: (string | number)[];
  msg: string;
  type: string;
}

// ── Free-form response payloads (named per operation) ──────────────────────

/** PUT /api/v1/journals/{journal_id}, POST /api/v1/journals/{journal_id}/confirm: payload passed through verbatim. */
export type JournalMutationData = Record<string, unknown>;

/** GET /api/v1/media/inspect/{file_path}: payload passed through verbatim. */
export type MediaInspectData = Record<string, unknown>;

/** GET /api/v1/reader/digest: payload passed through verbatim. */
export type ReaderDigestData = Record<string, unknown>;

/** POST /api/v1/reader/digest/link: payload passed through verbatim. */
export type ReaderDigestLinkData = Record<string, unknown>;

// ── V1 endpoint table ──────────────────────────────────────────────────────

/** Every GUI 1.0 operation: /api/v1/*, /api/ask/*, /api/system/config. */
export interface V1Endpoint {
  readonly path: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
}

export const V1_ENDPOINTS = {
  getAskHealth: { path: "/api/ask/health", method: "GET" },
  getAskOrbitConfig: { path: "/api/ask/orbit-config", method: "GET" },
  putAskOrbitConfig: { path: "/api/ask/orbit-config", method: "PUT" },
  postAskOrbitReset: { path: "/api/ask/orbit-reset", method: "POST" },
  postAskStream: { path: "/api/ask/stream", method: "POST" },
  getSystemConfig: { path: "/api/system/config", method: "GET" },
  putSystemConfig: { path: "/api/system/config", method: "PUT" },
  getV1Brief: { path: "/api/v1/brief", method: "GET" },
  getV1BriefHeatmap: { path: "/api/v1/brief/heatmap", method: "GET" },
  postV1Fragments: { path: "/api/v1/fragments", method: "POST" },
  postV1Journals: { path: "/api/v1/journals", method: "POST" },
  putV1JournalsByJournalId: { path: "/api/v1/journals/{journal_id}", method: "PUT" },
  postV1JournalsByJournalIdConfirm: { path: "/api/v1/journals/{journal_id}/confirm", method: "POST" },
  postV1JournalsByJournalIdDelete: { path: "/api/v1/journals/{journal_id}/delete", method: "POST" },
  postV1JournalsByJournalIdDeletePreview: { path: "/api/v1/journals/{journal_id}/delete/preview", method: "POST" },
  postV1JournalsByJournalIdEdit: { path: "/api/v1/journals/{journal_id}/edit", method: "POST" },
  postV1JournalsByJournalIdRestore: { path: "/api/v1/journals/{journal_id}/restore", method: "POST" },
  getV1MediaFileByFilePath: { path: "/api/v1/media/file/{file_path}", method: "GET" },
  getV1MediaInspectByFilePath: { path: "/api/v1/media/inspect/{file_path}", method: "GET" },
  postV1ReaderBatchGet: { path: "/api/v1/reader/batch-get", method: "POST" },
  getV1ReaderDeleted: { path: "/api/v1/reader/deleted", method: "GET" },
  getV1ReaderDigest: { path: "/api/v1/reader/digest", method: "GET" },
  postV1ReaderDigestLink: { path: "/api/v1/reader/digest/link", method: "POST" },
  getV1ReaderDigests: { path: "/api/v1/reader/digests", method: "GET" },
  getV1ReaderEntries: { path: "/api/v1/reader/entries", method: "GET" },
  getV1ReaderJournal: { path: "/api/v1/reader/journal", method: "GET" },
  getV1RemoteChannels: { path: "/api/v1/remote/channels", method: "GET" },
  postV1RemotePair: { path: "/api/v1/remote/pair", method: "POST" },
  postV1RemoteRevoke: { path: "/api/v1/remote/revoke", method: "POST" },
  getV1SearchIndexTreeDiscover: { path: "/api/v1/search/index-tree/discover", method: "GET" },
  postV1SearchIndexTreeNavigate: { path: "/api/v1/search/index-tree/navigate", method: "POST" },
  postV1SearchQuery: { path: "/api/v1/search/query", method: "POST" },
  getV1SystemHandshake: { path: "/api/v1/system/handshake", method: "GET" },
} as const satisfies Record<string, V1Endpoint>;

export type V1EndpointKey = keyof typeof V1_ENDPOINTS;

// ── Runtime helpers ────────────────────────────────────────────────────────

/** Narrow an unknown JSON value to a plain object record. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toQueryString(query: URLSearchParams): string {
  const text = query.toString();
  return text.length > 0 ? '?' + text : '';
}

/**
 * Normalize a CLI-reported attachment rel_path into an archive-relative path.
 *
 * The CLI may report paths relative to an entry directory (e.g.
 * `../../../attachments/2026/12/x.png`). Leaving leading `..` segments in a
 * URL causes RFC 3986 path resolution to fold them and silently reroute the
 * request off `/api/v1/media/*`. Strips leading `.` / `..` / `/` segments
 * and rejects any remaining `..` traversal or empty path.
 */
export function normalizeAttachmentRelPath(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').trim();
  const segments = normalized.split('/').filter((segment) => segment.length > 0);
  while (segments.length > 0 && (segments[0] === '.' || segments[0] === '..')) {
    segments.shift();
  }
  if (segments.length === 0) {
    throw new Error('Attachment relative path must not be empty');
  }
  if (segments.some((segment) => segment === '..' || segment === '.')) {
    throw new Error('Attachment relative path must not contain traversal segments');
  }
  return segments.join('/');
}

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  /**
   * Who authored the failure: 'host-agent' for an error frame inside a live
   * stream (its message is meant for the reader), 'api' for a backend error
   * envelope, 'transport' when no usable answer arrived.
   */
  readonly source?: 'transport' | 'host-agent' | 'api';

  constructor(
    message: string,
    status: number,
    code: string,
    details?: Record<string, unknown>,
    source?: 'transport' | 'host-agent' | 'api',
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.source = source;
  }
}

function apiClientErrorFrom(
  response: Response,
  envelope: Record<string, unknown> | null,
): ApiClientError {
  const error = envelope?.error;
  if (isRecord(error)) {
    const code = typeof error.code === 'string' && error.code.length > 0 ? error.code : 'UNKNOWN_ERROR';
    const message =
      typeof error.message === 'string' && error.message.length > 0 ? error.message : 'Unknown error';
    const details = isRecord(error.details) ? error.details : undefined;
    return new ApiClientError(message, response.status, code, details, 'api');
  }
  const fallbackCode = response.status >= 500 ? 'SERVER_ERROR' : 'HTTP_ERROR';
  return new ApiClientError(
    'HTTP ' + response.status + ': ' + response.statusText,
    response.status,
    fallbackCode,
    undefined,
    'transport',
  );
}

function malformedResponse(status: number): ApiClientError {
  return new ApiClientError(
    '遇到了一点小插曲，请稍后再试',
    status,
    'MALFORMED_RESPONSE',
    undefined,
    'transport',
  );
}

export interface ParseApiResponseOptions {
  /**
   * Return a 2xx JSON object that is not an ApiEnvelope as is. Only
   * GET /api/ask/health answers this way.
   */
  allowBarePayload?: boolean;
}

/**
 * Read one backend response and unwrap the ApiEnvelope.
 *
 * Fails closed with ApiClientError when the HTTP status is not ok, when the
 * envelope carries ok === false or a non-null error, and when a 2xx body is
 * not an envelope (MALFORMED_RESPONSE), unless allowBarePayload is set and the
 * body is a JSON object.
 */
export async function parseApiResponse<TResponse>(
  response: Response,
  options?: ParseApiResponseOptions,
): Promise<TResponse> {
  const text = await response.text().catch((error: unknown) => {
    // An abort while reading the body is a cancellation, not a bad payload.
    if (isRecord(error) && error.name === 'AbortError') throw error;
    return '';
  });
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = null;
    }
  }
  // A record only counts as an envelope when it carries the APIResponse
  // boolean "ok".
  const envelope = isRecord(payload) && typeof payload.ok === 'boolean' ? payload : null;

  if (!response.ok) {
    throw apiClientErrorFrom(response, envelope);
  }
  if (envelope !== null) {
    if (isRecord(envelope.error)) {
      throw apiClientErrorFrom(response, envelope);
    }
    if (
      envelope.ok === true &&
      Object.prototype.hasOwnProperty.call(envelope, 'data') &&
      Object.prototype.hasOwnProperty.call(envelope, 'error') &&
      envelope.error === null &&
      (envelope.meta === undefined || envelope.meta === null || isRecord(envelope.meta))
    ) {
      return envelope.data as TResponse;
    }
    throw malformedResponse(response.status);
  }
  if (options?.allowBarePayload === true && isRecord(payload)) return payload as TResponse;
  throw malformedResponse(response.status);
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** JSON request body; serialized with Content-Type: application/json. */
  body?: unknown;
  signal?: AbortSignal;
  /** Injectable fetch for deterministic tests. */
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
  /** Forwarded to parseApiResponse. */
  allowBarePayload?: boolean;
}

/** Send credentials: 'same-origin' JSON traffic and unwrap the envelope. */
export async function apiRequest<TResponse>(
  url: string,
  options: ApiRequestOptions = {},
): Promise<TResponse> {
  const doFetch = options.fetchImpl ?? fetch;
  const response = await doFetch(url, {
    method: options.method ?? 'GET',
    headers: {
      Accept: 'application/json',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...options.headers,
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    credentials: 'same-origin',
    signal: options.signal,
  });
  return parseApiResponse<TResponse>(response, { allowBarePayload: options.allowBarePayload });
}

// ── Typed convenience functions (GUI 1.0 v1.0 JSON endpoints) ──────────────
//
// Thin one-to-one wrappers over the backend feature routers. Multipart-only
// capture endpoints (POST /api/v1/fragments, POST /api/v1/journals) and the
// binary media routes intentionally live in ./transport (FormData / bytes).

export interface ReaderEntriesParams {
  limit?: number;
  offset?: number;
  month?: string;
  include_digests?: boolean;
}

export interface ReaderJournalParams {
  rel_path?: string;
  entry_id?: string;
}

export interface ReaderDigestParams {
  date?: string;
  digest_id?: string;
  revision?: number;
}

export interface IndexTreeDiscoverParams {
  date_from?: string;
  date_to?: string;
  facet?: string[];
}

export interface BriefParams {
  view?: 'session' | 'day';
  date?: string;
}

/** Run the CLI v2.1.0 startup handshake (version floor, then health). */
export async function getV1SystemHandshake(options?: ApiRequestOptions): Promise<SystemHandshakeData> {
  const endpoint = V1_ENDPOINTS.getV1SystemHandshake;
  return apiRequest<SystemHandshakeData>(endpoint.path, { ...options, method: endpoint.method });
}

/** Read the desktop-only runtime configuration posture. */
export async function getSystemConfig(options?: ApiRequestOptions): Promise<SystemConfigData> {
  const endpoint = V1_ENDPOINTS.getSystemConfig;
  return apiRequest<SystemConfigData>(endpoint.path, { ...options, method: endpoint.method });
}

/** Update the process-local Host Agent URL (desktop backend only). */
export async function putSystemConfig(
  body: SystemConfigUpdateRequest,
  options?: ApiRequestOptions,
): Promise<SystemConfigData> {
  const endpoint = V1_ENDPOINTS.putSystemConfig;
  return apiRequest<SystemConfigData>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** List recent entries; optionally merge digests for one month range. */
export async function getV1ReaderEntries(
  params: ReaderEntriesParams = {},
  options?: ApiRequestOptions,
): Promise<ReaderEntriesData> {
  const query = new URLSearchParams();
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  if (params.month !== undefined) query.set('month', params.month);
  if (params.include_digests !== undefined) query.set('include_digests', String(params.include_digests));
  const endpoint = V1_ENDPOINTS.getV1ReaderEntries;
  return apiRequest<ReaderEntriesData>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** List recoverable deleted entries (journal list --deleted). */
export async function getV1ReaderDeleted(
  params: { limit?: number; offset?: number } = {},
  options?: ApiRequestOptions,
): Promise<ReaderDeletedEntriesData> {
  const query = new URLSearchParams();
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const endpoint = V1_ENDPOINTS.getV1ReaderDeleted;
  return apiRequest<ReaderDeletedEntriesData>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** Read one journal entry (exactly one of rel_path / entry_id). */
export async function getV1ReaderJournal(
  params: ReaderJournalParams,
  options?: ApiRequestOptions,
): Promise<ReaderJournalData> {
  const query = new URLSearchParams();
  if (params.rel_path !== undefined) query.set('rel_path', params.rel_path);
  if (params.entry_id !== undefined) query.set('entry_id', params.entry_id);
  const endpoint = V1_ENDPOINTS.getV1ReaderJournal;
  return apiRequest<ReaderJournalData>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** Batch-fetch up to 50 entries; each item gains backlink_state. */
export async function postV1ReaderBatchGet(
  body: BatchGetRequest,
  options?: ApiRequestOptions,
): Promise<ReaderBatchGetData> {
  const endpoint = V1_ENDPOINTS.postV1ReaderBatchGet;
  return apiRequest<ReaderBatchGetData>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Show one digest revision (exactly one of date / digest_id). */
export async function getV1ReaderDigest(
  params: ReaderDigestParams,
  options?: ApiRequestOptions,
): Promise<ReaderDigestData> {
  const query = new URLSearchParams();
  if (params.date !== undefined) query.set('date', params.date);
  if (params.digest_id !== undefined) query.set('digest_id', params.digest_id);
  if (params.revision !== undefined) query.set('revision', String(params.revision));
  const endpoint = V1_ENDPOINTS.getV1ReaderDigest;
  return apiRequest<ReaderDigestData>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** Link/unlink entries into a digest (E0903 lost-update maps to 409). */
export async function postV1ReaderDigestLink(
  body: DigestLinkRequest,
  options?: ApiRequestOptions,
): Promise<ReaderDigestLinkData> {
  const endpoint = V1_ENDPOINTS.postV1ReaderDigestLink;
  return apiRequest<ReaderDigestLinkData>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Read-only EXIF/metadata probe for one attachment. */
export async function getV1MediaInspect(
  filePath: string,
  options?: ApiRequestOptions,
): Promise<MediaInspectData> {
  const normalized = normalizeAttachmentRelPath(filePath);
  const encodedPath = normalized.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.getV1MediaInspectByFilePath;
  const url = endpoint.path.replace('{file_path}', encodedPath);
  return apiRequest<MediaInspectData>(url, { ...options, method: endpoint.method });
}

/** Run compact deterministic search and return the projected payload. */
export async function postV1SearchQuery(
  body: SearchQueryRequest,
  options?: ApiRequestOptions,
): Promise<SearchQueryData> {
  const endpoint = V1_ENDPOINTS.postV1SearchQuery;
  return apiRequest<SearchQueryData>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Return canonical index-tree facet menus (discover ensures freshness). */
export async function getV1SearchIndexTreeDiscover(
  params: IndexTreeDiscoverParams = {},
  options?: ApiRequestOptions,
): Promise<IndexTreeData> {
  const query = new URLSearchParams();
  if (params.date_from !== undefined) query.set('date_from', params.date_from);
  if (params.date_to !== undefined) query.set('date_to', params.date_to);
  for (const facet of params.facet ?? []) query.append('facet', facet);
  const endpoint = V1_ENDPOINTS.getV1SearchIndexTreeDiscover;
  return apiRequest<IndexTreeData>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** Deterministic structured navigation over host/user-selected values. */
export async function postV1SearchIndexTreeNavigate(
  body: IndexTreeNavigateRequest,
  options?: ApiRequestOptions,
): Promise<IndexTreeData> {
  const endpoint = V1_ENDPOINTS.postV1SearchIndexTreeNavigate;
  return apiRequest<IndexTreeData>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Single-call brief view (session or day). */
export async function getV1Brief(
  params: BriefParams = {},
  options?: ApiRequestOptions,
): Promise<BriefData> {
  const query = new URLSearchParams();
  if (params.view !== undefined) query.set('view', params.view);
  if (params.date !== undefined) query.set('date', params.date);
  const endpoint = V1_ENDPOINTS.getV1Brief;
  return apiRequest<BriefData>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** One month's journal-count heatmap from a single aggregate call. */
export async function getV1BriefHeatmap(
  params: { month: string },
  options?: ApiRequestOptions,
): Promise<BriefHeatmapData> {
  const query = new URLSearchParams();
  query.set('month', params.month);
  const endpoint = V1_ENDPOINTS.getV1BriefHeatmap;
  return apiRequest<BriefHeatmapData>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/**
 * Three-state ask-relay connection status. NOTE: this endpoint answers with
 * a bare payload (no ApiEnvelope), so it opts into allowBarePayload.
 */
export async function getAskHealth(options?: ApiRequestOptions): Promise<AskHealthData> {
  const endpoint = V1_ENDPOINTS.getAskHealth;
  return apiRequest<AskHealthData>(endpoint.path, {
    ...options,
    method: endpoint.method,
    allowBarePayload: true,
  });
}

/** Desktop-only remote transport channel capability matrix. */
export async function getV1RemoteChannels(options?: ApiRequestOptions): Promise<RemoteChannelsData> {
  const endpoint = V1_ENDPOINTS.getV1RemoteChannels;
  return apiRequest<RemoteChannelsData>(endpoint.path, { ...options, method: endpoint.method });
}

/** Pair a new remote transport channel via one-time code + QR. */
export async function postV1RemotePair(
  body: RemotePairRequest,
  options?: ApiRequestOptions,
): Promise<RemotePairData> {
  const endpoint = V1_ENDPOINTS.postV1RemotePair;
  return apiRequest<RemotePairData>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Revoke all pending pairing codes and active sessions (desktop-only control surface). */
export async function postV1RemoteRevoke(options?: ApiRequestOptions): Promise<RemoteRevokeData> {
  const endpoint = V1_ENDPOINTS.postV1RemoteRevoke;
  return apiRequest<RemoteRevokeData>(endpoint.path, { ...options, method: endpoint.method });
}

/** Apply one metadata/content edit patch to an existing journal entry. */
export async function putV1Journals(
  journalId: string,
  body: JournalEditPayload,
  options?: ApiRequestOptions,
): Promise<JournalMutationData> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.putV1JournalsByJournalId;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<JournalMutationData>(url, { ...options, method: endpoint.method, body });
}

/** Apply Save-First confirmation edits (related entries / location / weather). */
export async function postV1JournalsConfirm(
  journalId: string,
  body: JournalConfirmPayload,
  options?: ApiRequestOptions,
): Promise<JournalMutationData> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.postV1JournalsByJournalIdConfirm;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<JournalMutationData>(url, { ...options, method: endpoint.method, body });
}

/** Preview delete impact and fetch the exact file_sha256 (zero writes). */
export async function postV1JournalsDeletePreview(
  journalId: string,
  options?: ApiRequestOptions,
): Promise<JournalDeleteData> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.postV1JournalsByJournalIdDeletePreview;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<JournalDeleteData>(url, { ...options, method: endpoint.method });
}

/** Move one journal or fragment into recoverable deleted storage. */
export async function postV1JournalsDelete(
  journalId: string,
  body: JournalDeleteApplyPayload,
  options?: ApiRequestOptions,
): Promise<JournalDeleteData> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.postV1JournalsByJournalIdDelete;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<JournalDeleteData>(url, { ...options, method: endpoint.method, body });
}

/** Restore one deleted journal or fragment byte-for-byte. */
export async function postV1JournalsRestore(
  journalId: string,
  body: JournalRestorePayload = { dry_run: false },
  options?: ApiRequestOptions,
): Promise<JournalRestoreData> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.postV1JournalsByJournalIdRestore;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<JournalRestoreData>(url, { ...options, method: endpoint.method, body });
}
