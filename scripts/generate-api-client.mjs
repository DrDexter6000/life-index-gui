#!/usr/bin/env node
/**
 * Deterministic TypeScript API client generator (zero external dependencies).
 *
 * Reads the committed openapi.json (exported from backend.main:app by
 * scripts/export-openapi.py) and emits src/api/generated.ts:
 *
 * 1. ApiErrorPayload / ApiEnvelope<T>  — the backend response envelope
 *    (backend/models/response.py APIResponse).
 * 2. TypeScript interfaces for every components.schemas entry referenced by
 *    the GUI 1.0 surface (/api/v1/*, /api/ask/*, /api/system/config),
 *    translated from OpenAPI 3.1 (anyOf nullable unions -> T | null,
 *    arrays, enums, additionalProperties, $ref, required vs optional).
 * 3. V1_ENDPOINTS — every v1.0 operation as { path, method } (HEAD skipped).
 * 4. ApiClientError + typed apiRequest<TResponse> runtime helpers.
 * 5. Response payload types + typed convenience functions for the v1.0 JSON
 *    endpoints (shapes pinned by the backend feature routers).
 *
 * Output is byte-stable: sorted schemas/routes, no timestamps, LF endings.
 *
 * Usage:
 *   node scripts/generate-api-client.mjs           # (re)write src/api/generated.ts
 *   node scripts/generate-api-client.mjs --check   # exit 0 iff file matches
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPENAPI_PATH = path.join(REPO_ROOT, 'openapi.json');
const OUTPUT_PATH = path.join(REPO_ROOT, 'src', 'api', 'generated.ts');

const V1_PATH_PREFIXES = ['/api/v1/', '/api/ask/'];
const V1_PATH_EXACT = ['/api/system/config'];
const HTTP_METHODS = ['get', 'post', 'put', 'delete', 'patch'];
// Routes registered as api_route(methods=["GET","HEAD"]) expose HEAD as a
// duplicate of GET; the client list only needs the canonical operation.
const SKIPPED_METHODS = ['head', 'options', 'trace'];

// ── small helpers ──────────────────────────────────────────────────────────

function pascalCase(segment) {
  return segment
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
}

/** /api/v1/journals/{journal_id}/confirm + POST -> postV1JournalsByJournalIdConfirm */
function endpointKey(method, path) {
  const tail = path.replace(/^\/api\//, '');
  let key = method.toLowerCase();
  for (const part of tail.split('/').filter(Boolean)) {
    const param = part.match(/^\{(.+)\}$/);
    key += param ? `By${pascalCase(param[1])}` : pascalCase(part);
  }
  return key;
}

function isIdentifier(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name);
}

/**
 * backend pydantic models declared inside feature modules surface as
 * `backend__features__search__router__IndexTreeFilter`; strip the module
 * prefix so clients see the plain class name.
 */
function tsTypeName(schemaKey) {
  const stripped = schemaKey.replace(/^backend__(?:features|routers)__[a-z_]+__router__/, '');
  if (!isIdentifier(stripped)) {
    throw new Error(`schema key is not a valid TypeScript identifier: ${schemaKey}`);
  }
  return stripped;
}

function refSchemaKey(ref) {
  const prefix = '#/components/schemas/';
  if (!ref.startsWith(prefix)) {
    throw new Error(`unsupported $ref outside components/schemas: ${ref}`);
  }
  return ref.slice(prefix.length);
}

function docComment(description, indent = '') {
  if (!description) return '';
  const lines = description.split('\n').map((line) => `${indent} * ${line}`.trimEnd());
  return [`${indent}/**`, ...lines, `${indent} */`, indent].join('\n');
}

// ── OpenAPI 3.1 JSON schema -> TypeScript ──────────────────────────────────

function unionMembers(members) {
  const unique = [...new Set(members)];
  // Canonical nullable form: concrete members first, `null` last (T | null).
  const concrete = unique.filter((member) => member !== 'null');
  const hasNull = concrete.length !== unique.length;
  const all = hasNull ? [...concrete, 'null'] : concrete;
  if (all.length === 1) return all[0];
  return all.join(' | ');
}

function schemaToTsType(schema, usedKeys, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return 'unknown';
  if (typeof schema.$ref === 'string') return tsTypeName(refSchemaKey(schema.$ref));

  if (Array.isArray(schema.type)) {
    return unionMembers(schema.type.map((type) => schemaToTsType({ ...schema, type }, usedKeys, seen)));
  }
  if (Array.isArray(schema.anyOf) || Array.isArray(schema.oneOf)) {
    const members = (schema.anyOf ?? schema.oneOf).map((member) =>
      schemaToTsType(member, usedKeys, seen),
    );
    return unionMembers(members);
  }
  if (Array.isArray(schema.allOf)) {
    const members = schema.allOf.map((member) => schemaToTsType(member, usedKeys, seen));
    return [...new Set(members)].join(' & ');
  }
  if (Array.isArray(schema.enum)) {
    return unionMembers(schema.enum.map(jsonLiteralToTs));
  }
  if ('const' in schema) return jsonLiteralToTs(schema.const);

  switch (schema.type) {
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      const itemType = schemaToTsType(schema.items, usedKeys, seen);
      const needsParens = itemType.includes(' | ');
      return `${needsParens ? `(${itemType})` : itemType}[]`;
    }
    case 'object':
      return objectToTsType(schema, usedKeys, seen);
    default:
      // Untyped (OpenAPI free-form) schemas stay honest: unknown.
      return 'unknown';
  }
}

function objectToTsType(schema, usedKeys, seen) {
  const propertyNames = Object.keys(schema.properties ?? {});
  if (propertyNames.length === 0) {
    if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
      return `Record<string, ${schemaToTsType(schema.additionalProperties, usedKeys, seen)}>`;
    }
    return 'Record<string, unknown>';
  }
  const required = new Set(schema.required ?? []);
  const members = propertyNames.map((name) => {
    const optional = required.has(name) ? '' : '?';
    const key = isIdentifier(name) ? name : JSON.stringify(name);
    return `${key}${optional}: ${schemaToTsType(schema.properties[name], usedKeys, seen)};`;
  });
  const additional = schema.additionalProperties;
  if (additional === true) {
    members.push('[key: string]: unknown;');
  } else if (additional && typeof additional === 'object') {
    members.push(`[key: string]: ${schemaToTsType(additional, usedKeys, seen)};`);
  }
  return `{ ${members.join(' ')} }`;
}

function jsonLiteralToTs(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  throw new Error(`unsupported enum/const literal: ${typeof value}`);
}

/** Emit one named interface (or type alias) for a components.schemas entry. */
function schemaDeclaration(schemaKey, schema, usedKeys) {
  const name = tsTypeName(schemaKey);
  const doc = docComment(
    schema.description
      ?? (schemaKey.startsWith('Body_')
        ? `FastAPI multipart/form body descriptor for ${schemaKey} (file parts travel as FormData).`
        : ''),
  );
  const propertyNames = Object.keys(schema.properties ?? {});
  if (schema.type === 'object' && propertyNames.length > 0) {
    const required = new Set(schema.required ?? []);
    const members = propertyNames.map((propName) => {
      const optional = required.has(propName) ? '' : '?';
      const key = isIdentifier(propName) ? propName : JSON.stringify(propName);
      const type = schemaToTsType(schema.properties[propName], usedKeys);
      return `  ${key}${optional}: ${type};`;
    });
    const additional = schema.additionalProperties;
    if (additional === true) members.push('  [key: string]: unknown;');
    else if (additional && typeof additional === 'object') {
      members.push(`  [key: string]: ${schemaToTsType(additional, usedKeys)};`);
    }
    return `${doc}export interface ${name} {\n${members.join('\n')}\n}\n`;
  }
  return `${doc}export type ${name} = ${schemaToTsType(schema, usedKeys)};\n`;
}

// ── extraction from openapi.json ───────────────────────────────────────────

function isV1Surface(path) {
  return V1_PATH_EXACT.includes(path) || V1_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function collectV1Operations(schema) {
  const operations = [];
  for (const [path, pathItem] of Object.entries(schema.paths ?? {})) {
    if (!isV1Surface(path)) continue;
    for (const [method, operation] of Object.entries(pathItem)) {
      if (typeof method !== 'string' || typeof operation !== 'object') continue;
      if (!HTTP_METHODS.includes(method) || SKIPPED_METHODS.includes(method)) continue;
      operations.push({ path, method, operation });
    }
  }
  operations.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
  return operations;
}

function collectUsedSchemaKeys(schema, operations) {
  const used = new Set();
  const visit = (node, stack) => {
    if (!node || typeof node !== 'object' || stack.size > 32) return;
    if (stack.has(node)) return;
    stack.add(node);
    if (typeof node.$ref === 'string') {
      const key = refSchemaKey(node.$ref);
      if (!used.has(key)) {
        used.add(key);
        visit(schema.components?.schemas?.[key], stack);
      }
    }
    for (const value of Object.values(node)) visit(value, stack);
    stack.delete(node);
  };
  for (const { operation } of operations) visit(operation, new Set());
  return used;
}

// ── generated file sections ────────────────────────────────────────────────

const RUNTIME_SECTION = `\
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
 * \`../../../attachments/2026/12/x.png\`). Leaving leading \`..\` segments in a
 * URL causes RFC 3986 path resolution to fold them and silently reroute the
 * request off \`/api/v1/media/*\`. Strips leading \`.\` / \`..\` / \`/\` segments
 * and rejects any remaining \`..\` traversal or empty path.
 */
export function normalizeAttachmentRelPath(relPath: string): string {
  const normalized = relPath.replace(/\\\\/g, '/').trim();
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

  constructor(message: string, status: number, code: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function apiClientErrorFrom(
  response: Response,
  envelope: Record<string, unknown> | null,
): ApiClientError {
  const error = envelope?.error;
  if (isRecord(error) && typeof error.code === 'string' && typeof error.message === 'string') {
    const details = isRecord(error.details) ? error.details : undefined;
    return new ApiClientError(error.message, response.status, error.code, details);
  }
  return new ApiClientError(
    'HTTP ' + response.status + ': ' + response.statusText,
    response.status,
    'HTTP_ERROR',
  );
}

/**
 * Read one backend response and unwrap the ApiEnvelope.
 *
 * Throws ApiClientError when the HTTP status is not ok or the envelope
 * carries ok === false. Endpoints that answer without an envelope (only
 * GET /api/ask/health) pass their bare payload through unchanged.
 */
export async function parseApiResponse<TResponse>(response: Response): Promise<TResponse> {
  const text = await response.text().catch(() => '');
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text) as unknown;
    } catch {
      payload = null;
    }
  }
  // A record only counts as an envelope when it carries the APIResponse
  // boolean "ok"; bare payloads (GET /api/ask/health) pass through.
  const envelope = isRecord(payload) && typeof payload.ok === 'boolean' ? payload : null;

  if (!response.ok || (envelope !== null && envelope.ok === false)) {
    throw apiClientErrorFrom(response, envelope);
  }
  if (envelope !== null) return envelope.data as TResponse;
  return payload as TResponse;
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** JSON request body; serialized with Content-Type: application/json. */
  body?: unknown;
  signal?: AbortSignal;
  /** Injectable fetch for deterministic tests. */
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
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
  return parseApiResponse<TResponse>(response);
}
`;

const RESPONSE_TYPES_SECTION = `\
// ── Response payloads (shapes pinned by the backend feature routers) ───────
//
// The v1.0 routers return JSONResponse without response_model, so these
// shapes come from the router implementations, not from openapi.json.
// CLI payloads are validated additively and pass through verbatim: pinned
// fields are typed, everything else stays reachable via index signatures.

/** backend/core/handshake.py run_handshake() terminal probe error. */
export interface SystemHandshakeErrorDetail {
  code: string;
  message: string;
  returncode?: number;
  detail?: string;
  [key: string]: unknown;
}

export type SystemHandshakeStatus =
  | 'ok'
  | 'degraded'
  | 'incompatible'
  | 'unavailable'
  | 'unhealthy';

/** CLI v2.1.0 startup handshake result (reader-first: version then health). */
export interface SystemHandshakeData {
  status: SystemHandshakeStatus;
  cli_available: boolean;
  compatible: boolean;
  upgrade_required: boolean;
  package_version: string | null;
  repo_version: string | null;
  onboarding_schema_version: string | null;
  minimum_repo_version: string;
  health_status: 'healthy' | 'degraded' | 'unhealthy' | null;
  checks: Record<string, unknown>[];
  health: Record<string, unknown> | null;
  capabilities?: {
    journal_delete?: boolean;
    [key: string]: boolean | undefined;
  };
  error: SystemHandshakeErrorDetail | null;
}

/** backend/features/system/router.py _current_config_payload(). */
export interface SystemConfigData {
  listener_mode: 'desktop' | 'remote';
  host_agent_configured: boolean;
  host_agent_url: string | null;
  remote_ai_disabled: boolean;
}

/** backend/core/contracts.py classify_backlinks() — strict 3-state contract. */
export type ReaderBacklinkState = 'linked' | 'empty' | 'index_missing';

/** CLI journal entry annotated with the derived backlink classification. */
export interface ReaderJournalEntry {
  backlink_state: ReaderBacklinkState;
  [key: string]: unknown;
}

/** GET /api/v1/reader/entries — recent items plus month-scoped digests. */
export interface ReaderEntriesData {
  items: Record<string, unknown>[];
  digests: Record<string, unknown>[];
  total_matches: number;
  has_more: boolean;
  sort: unknown;
}

/** GET /api/v1/reader/deleted — recoverable deleted entries in reverse delete order. */
export interface ReaderDeletedEntriesData {
  items: Record<string, unknown>[];
  total_matches: number;
  total_found: number;
  has_more: boolean;
  sort: string;
}

export interface JournalDeleteAttachmentKept {
  rel_path: string;
  reason: string;
  used_by?: string[];
}

export interface JournalDeleteReference {
  rel_path: string;
  entry_kind: string;
}

/** POST /api/v1/journals/{id}/delete/preview and /delete — CLI §4.6 payload. */
export interface JournalDeleteData {
  rel_path: string;
  id?: string | null;
  title?: string | null;
  display_label?: string | null;
  date?: string | null;
  entry_kind?: string;
  file_sha256?: string | null;
  attachments?: {
    moves?: string[];
    kept?: JournalDeleteAttachmentKept[];
  };
  referenced_by?: JournalDeleteReference[];
  unreadable_paths?: string[];
  recoverable?: boolean;
  restore_command?: string | null;
  dry_run?: boolean;
  applied?: boolean;
  deleted_at?: string | null;
  write_outcome?: string | null;
  index_status?: string | null;
  side_effects_status?: string | null;
  side_effects?: Record<string, unknown>[];
  [key: string]: unknown;
}

/** POST /api/v1/journals/{id}/restore — CLI §4.6 restore payload. */
export interface JournalRestoreData {
  rel_path: string;
  id?: string | null;
  title?: string | null;
  display_label?: string | null;
  date?: string | null;
  entry_kind?: string;
  attachments?: string[];
  missing_attachments?: string[];
  dry_run?: boolean;
  applied?: boolean;
  write_outcome?: string | null;
  index_status?: string | null;
  side_effects_status?: string | null;
  side_effects?: Record<string, unknown>[];
  [key: string]: unknown;
}

/** GET /api/v1/reader/journal — CLI journal dict + derived backlink_state. */
export interface ReaderJournalData {
  backlink_state: ReaderBacklinkState;
  [key: string]: unknown;
}

/** POST /api/v1/reader/batch-get — CLI batch payload; items gain backlink_state. */
export interface ReaderBatchGetData {
  items: ReaderJournalEntry[];
  [key: string]: unknown;
}

/** GET /api/v1/reader/digest — digest payload passes through verbatim. */
export type ReaderDigestData = Record<string, unknown>;

/** POST /api/v1/reader/digest/link — CLI write payload passes through verbatim. */
export type ReaderDigestLinkData = Record<string, unknown>;

/** GET /api/v1/media/inspect/{file_path} — m18 inspect payload, verbatim. */
export type MediaInspectData = Record<string, unknown>;

/** POST /api/v1/search/query compact projection (search/router.py _ENTRY_FIELDS). */
export interface SearchQueryResultEntry {
  entry_kind?: unknown;
  id?: unknown;
  rel_path?: unknown;
  title?: unknown;
  display_label?: string | null;
  date?: unknown;
  snippet?: unknown;
  abstract?: unknown;
  topics?: unknown;
  moods?: unknown;
  people?: unknown;
  tags?: unknown;
  location?: unknown;
  project?: unknown;
  attachment_count?: number | null;
  match_level?: string | null;
  confidence?: string | number | null;
  matched_wordings?: string[];
  matched_in?: string[];
}

export interface SearchQueryData {
  results: SearchQueryResultEntry[];
  total: number;
  compact: true;
  no_confident_match?: boolean;
  entity_expansion?: unknown;
  outside_filters?: unknown;
  warnings?: unknown;
  meta?: unknown;
}

/**
 * index-tree discover/navigate payloads pass through verbatim
 * (m31.index_tree.v1, additive validation only).
 */
export interface IndexTreeData {
  schema_version: string;
  entries?: Record<string, unknown>[];
  digests?: Record<string, unknown>[];
  freshness?: Record<string, unknown>;
  [key: string]: unknown;
}

/** GET /api/v1/brief — brief.v1 payload verbatim + derived field. */
export interface BriefData {
  schema_version: string;
  incomplete_sections: string[];
  [key: string]: unknown;
}

export interface BriefHeatmapDay {
  date: string;
  count: number;
}

/** GET /api/v1/brief/heatmap — projected aggregate buckets (no fabricated zeros). */
export interface BriefHeatmapData {
  month: string;
  since: string;
  until: string;
  days: BriefHeatmapDay[];
  active_days: number;
  total_days_in_month: number;
}

/**
 * GET /api/ask/health — bare payload WITHOUT the ApiEnvelope wrapper
 * (backend/features/ask/router.py ask_health()).
 */
export interface AskHealthData {
  state: 'ready' | 'not_configured' | 'configured_unreachable' | 'disabled_on_channel';
  configured: boolean;
  ready: boolean;
  reason?: string;
  runtime?: unknown;
}

export interface RemoteChannelInfo {
  available?: boolean;
  serve_configured?: boolean;
  https_url?: string | null;
  supports_pwa: boolean;
  supports_ai_plus: boolean;
  recommended?: boolean;
  note?: string;
}

/** GET /api/v1/remote/channels — transport channel capability matrix. */
export interface RemoteChannelsData {
  tailscale_serve: RemoteChannelInfo;
  cloudflare_quick_tunnel: RemoteChannelInfo;
  custom_https: RemoteChannelInfo;
}

/** POST /api/v1/remote/pair — one-time pairing code + QR handoff. */
export interface RemotePairData {
  channel: 'tailscale_serve' | 'custom_https';
  origin: string;
  pair_url: string;
  one_time_code: string;
  expires_in_seconds: number;
  qr_data_url: string;
  supports_ai_plus: boolean;
}

export interface RemoteRevokeData {
  revoked: true;
}

/** PUT /api/v1/journals/{id} and /confirm — CLI write response, verbatim. */
export type JournalMutationData = Record<string, unknown>;
`;

const CONVENIENCE_SECTION = `\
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
 * a bare payload (no ApiEnvelope); apiRequest passes it through.
 */
export async function getAskHealth(options?: ApiRequestOptions): Promise<AskHealthData> {
  const endpoint = V1_ENDPOINTS.getAskHealth;
  return apiRequest<AskHealthData>(endpoint.path, { ...options, method: endpoint.method });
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

/** Revoke all pairing codes (desktop-only control surface). */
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
`;

const ENVELOPE_SECTION = `\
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
  meta?: Record<string, unknown>;
}
`;

// Convenience wrappers keyed by the V1_ENDPOINTS key they call; validated
// against the freshly extracted endpoint list so a backend route rename
// fails generation loudly instead of drifting silently.
const CONVENIENCE_ENDPOINT_KEYS = [
  'getV1SystemHandshake',
  'getSystemConfig',
  'putSystemConfig',
  'getV1ReaderEntries',
  'getV1ReaderDeleted',
  'getV1ReaderJournal',
  'postV1ReaderBatchGet',
  'getV1ReaderDigest',
  'postV1ReaderDigestLink',
  'getV1MediaInspectByFilePath',
  'postV1SearchQuery',
  'getV1SearchIndexTreeDiscover',
  'postV1SearchIndexTreeNavigate',
  'getV1Brief',
  'getV1BriefHeatmap',
  'getAskHealth',
  'getV1RemoteChannels',
  'postV1RemotePair',
  'postV1RemoteRevoke',
  'putV1JournalsByJournalId',
  'postV1JournalsByJournalIdConfirm',
  'postV1JournalsByJournalIdDeletePreview',
  'postV1JournalsByJournalIdDelete',
  'postV1JournalsByJournalIdRestore',
];

function buildGeneratedFile(schema) {
  const operations = collectV1Operations(schema);
  if (operations.length === 0) {
    throw new Error('openapi.json exposes no /api/v1/*, /api/ask/* or /api/system/config operations');
  }

  const usedSchemaKeys = collectUsedSchemaKeys(schema, operations);
  const componentSchemas = schema.components?.schemas ?? {};
  for (const key of usedSchemaKeys) {
    if (!(key in componentSchemas)) {
      throw new Error(`openapi.json references missing component schema: ${key}`);
    }
  }

  const endpointEntries = operations.map(({ path, method }) => {
    const key = endpointKey(method, path);
    return { key, path, method };
  });
  const keys = endpointEntries.map((entry) => entry.key);
  if (new Set(keys).size !== keys.length) {
    throw new Error('endpoint key collision — generated V1_ENDPOINTS keys are not unique');
  }
  const endpointEntriesText = endpointEntries
    .map((entry) => `  ${entry.key}: { path: ${JSON.stringify(entry.path)}, method: ${JSON.stringify(entry.method.toUpperCase())} },`)
    .join('\n');

  const missing = CONVENIENCE_ENDPOINT_KEYS.filter((key) => !keys.includes(key));
  if (missing.length > 0) {
    throw new Error(`V1_ENDPOINTS is missing keys referenced by convenience functions: ${missing.join(', ')}`);
  }

  const schemaDeclarations = [...usedSchemaKeys]
    .sort((a, b) => tsTypeName(a).localeCompare(tsTypeName(b)) || a.localeCompare(b))
    .map((key) => schemaDeclaration(key, componentSchemas[key], usedSchemaKeys))
    .join('\n');

  return [
    '// AUTO-GENERATED FILE — DO NOT EDIT MANUALLY.',
    '// Source of truth: openapi.json (exported from backend.main:app by',
    '// scripts/export-openapi.py). Regenerate with:',
    '//   node scripts/generate-api-client.mjs',
    '// Any hand edit is discarded on the next generation and fails --check.',
    '',
    ENVELOPE_SECTION,
    '// ── Component schemas referenced by the GUI 1.0 surface ───────────────────',
    '',
    schemaDeclarations,
    '// ── V1 endpoint table ──────────────────────────────────────────────────────',
    '',
    '/** Every GUI 1.0 operation: /api/v1/*, /api/ask/*, /api/system/config. */',
    'export interface V1Endpoint {',
    '  readonly path: string;',
    "  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';",
    '}',
    '',
    `export const V1_ENDPOINTS = {\n${endpointEntriesText}\n} as const satisfies Record<string, V1Endpoint>;`,
    '',
    'export type V1EndpointKey = keyof typeof V1_ENDPOINTS;',
    '',
    RUNTIME_SECTION,
    RESPONSE_TYPES_SECTION,
    CONVENIENCE_SECTION,
  ].join('\n');
}

// ── CLI ────────────────────────────────────────────────────────────────────

function main() {
  const checkMode = process.argv.includes('--check');
  const schema = JSON.parse(readFileSync(OPENAPI_PATH, 'utf8'));
  if (typeof schema.openapi !== 'string' || !schema.openapi.startsWith('3.')) {
    throw new Error('openapi.json is not an OpenAPI 3.x document');
  }
  const generated = buildGeneratedFile(schema);

  if (checkMode) {
    const committed = readFileSync(OUTPUT_PATH, 'utf8');
    if (committed === generated) {
      console.log('src/api/generated.ts is up to date');
      return 0;
    }
    console.error('FAIL: src/api/generated.ts is out of date with openapi.json');
    console.error('run: node scripts/generate-api-client.mjs');
    return 1;
  }

  mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, generated, 'utf8');
  console.log(`wrote ${path.relative(REPO_ROOT, OUTPUT_PATH)} (${generated.length} bytes)`);
  return 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
