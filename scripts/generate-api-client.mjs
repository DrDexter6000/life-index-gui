#!/usr/bin/env node
/**
 * Deterministic TypeScript API client generator (zero external dependencies).
 *
 * Reads the committed openapi.json (exported from backend.main:app by
 * scripts/export-openapi.py) and emits src/api/generated.ts:
 *
 * 1. ApiErrorPayload / ApiEnvelope<T>  — the backend response envelope
 *    (backend/models/response.py APIResponse).
 * 2. TypeScript types for every components.schemas entry referenced by the
 *    GUI 1.0 surface (/api/v1/*, /api/ask/*, /api/system/config), requests and
 *    responses alike, translated from OpenAPI 3.1 (anyOf nullable unions ->
 *    T | null, arrays, enums, additionalProperties, $ref, required vs
 *    optional).  APIResponse[T] wrappers are skipped: ApiEnvelope<T> is them.
 * 3. V1_ENDPOINTS — every v1.0 operation as { path, method } (HEAD skipped).
 * 4. ApiClientError + typed apiRequest<TResponse> runtime helpers.
 * 5. Typed convenience functions for the v1.0 JSON endpoints, each returning
 *    the type of its operation's 200 schema (the envelope's `data`).  The
 *    shapes live in the routers' response_model declarations, nowhere here.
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

// Names for free-form (dict[str, Any]) payloads, which have no component schema
// to be named after.  Names only: each shape is read from the operation.
const FREE_FORM_PAYLOAD_NAMES = {
  getV1MediaInspectByFilePath: 'MediaInspectData',
  getV1ReaderDigest: 'ReaderDigestData',
  postV1JournalsByJournalIdConfirm: 'JournalMutationData',
  postV1ReaderDigestLink: 'ReaderDigestLinkData',
  putV1JournalsByJournalId: 'JournalMutationData',
};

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
  const lines = description
    .replaceAll('*/', '*\\/')
    .split('\n')
    .map((line) => `${indent} * ${line}`.trimEnd());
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
      const property = schema.properties[propName];
      const optional = required.has(propName) ? '' : '?';
      const key = isIdentifier(propName) ? propName : JSON.stringify(propName);
      const member = `${key}${optional}: ${schemaToTsType(property, usedKeys)};`;
      return `${docComment(property.description, '  ') || '  '}${member}`;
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

// ── response payload types ─────────────────────────────────────────────────

/** An APIResponse[T] component, which ApiEnvelope<T> already represents. */
function isEnvelopeSchema(schemaKey, schema) {
  return /^APIResponse(_|$)/.test(schemaKey)
    && Boolean(schema?.properties?.ok && schema.properties.data);
}

/**
 * The schema of what a caller receives from one operation: the envelope's
 * `data` without its null arm, or the bare 200 body (GET /api/ask/health).
 * A missing or shapeless schema fails generation.
 */
function responsePayloadSchema(key, operation, components) {
  const body = operation.responses?.['200']?.content?.['application/json']?.schema;
  if (!body) throw new Error(`${key}: openapi.json has no 200 application/json schema`);

  let payload = body;
  if (typeof body.$ref === 'string') {
    const schemaKey = refSchemaKey(body.$ref);
    const component = components[schemaKey];
    if (isEnvelopeSchema(schemaKey, component)) {
      const data = component.properties.data;
      const arms = (data.anyOf ?? [data]).filter((arm) => arm.type !== 'null');
      payload = arms.length === 1 ? arms[0] : {};
    }
  }
  if (schemaToTsType(payload) === 'unknown') {
    throw new Error(`${key}: 200 schema is generic; declare a typed response_model on the route`);
  }
  return payload;
}

/** Return type per convenience function, plus the free-form aliases to declare. */
function deriveResponseTypes(endpoints, components) {
  const byKey = new Map(endpoints.map((entry) => [entry.key, entry]));
  const types = new Map();
  const aliases = new Map();
  for (const key of CONVENIENCE_ENDPOINT_KEYS) {
    const { method, path, operation } = byKey.get(key);
    const payload = responsePayloadSchema(key, operation, components);
    const aliasName = FREE_FORM_PAYLOAD_NAMES[key];
    if (aliasName) {
      const type = schemaToTsType(payload);
      const alias = aliases.get(aliasName) ?? { type, routes: [] };
      if (alias.type !== type) {
        throw new Error(`${aliasName}: operations sharing this name disagree on the payload shape`);
      }
      alias.routes.push(`${method.toUpperCase()} ${path}`);
      aliases.set(aliasName, alias);
      types.set(key, aliasName);
    } else if (typeof payload.$ref === 'string') {
      types.set(key, tsTypeName(refSchemaKey(payload.$ref)));
    } else {
      throw new Error(
        `${key}: anonymous 200 payload; use a named response model or add it to FREE_FORM_PAYLOAD_NAMES`,
      );
    }
  }
  return { types, aliases };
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
`;

const buildConvenienceSection = (responseType) => `\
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
export async function getV1SystemHandshake(options?: ApiRequestOptions): Promise<${responseType('getV1SystemHandshake')}> {
  const endpoint = V1_ENDPOINTS.getV1SystemHandshake;
  return apiRequest<${responseType('getV1SystemHandshake')}>(endpoint.path, { ...options, method: endpoint.method });
}

/** Read the desktop-only runtime configuration posture. */
export async function getSystemConfig(options?: ApiRequestOptions): Promise<${responseType('getSystemConfig')}> {
  const endpoint = V1_ENDPOINTS.getSystemConfig;
  return apiRequest<${responseType('getSystemConfig')}>(endpoint.path, { ...options, method: endpoint.method });
}

/** Update the process-local Host Agent URL (desktop backend only). */
export async function putSystemConfig(
  body: SystemConfigUpdateRequest,
  options?: ApiRequestOptions,
): Promise<${responseType('putSystemConfig')}> {
  const endpoint = V1_ENDPOINTS.putSystemConfig;
  return apiRequest<${responseType('putSystemConfig')}>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** List recent entries; optionally merge digests for one month range. */
export async function getV1ReaderEntries(
  params: ReaderEntriesParams = {},
  options?: ApiRequestOptions,
): Promise<${responseType('getV1ReaderEntries')}> {
  const query = new URLSearchParams();
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  if (params.month !== undefined) query.set('month', params.month);
  if (params.include_digests !== undefined) query.set('include_digests', String(params.include_digests));
  const endpoint = V1_ENDPOINTS.getV1ReaderEntries;
  return apiRequest<${responseType('getV1ReaderEntries')}>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** List recoverable deleted entries (journal list --deleted). */
export async function getV1ReaderDeleted(
  params: { limit?: number; offset?: number } = {},
  options?: ApiRequestOptions,
): Promise<${responseType('getV1ReaderDeleted')}> {
  const query = new URLSearchParams();
  if (params.limit !== undefined) query.set('limit', String(params.limit));
  if (params.offset !== undefined) query.set('offset', String(params.offset));
  const endpoint = V1_ENDPOINTS.getV1ReaderDeleted;
  return apiRequest<${responseType('getV1ReaderDeleted')}>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** Read one journal entry (exactly one of rel_path / entry_id). */
export async function getV1ReaderJournal(
  params: ReaderJournalParams,
  options?: ApiRequestOptions,
): Promise<${responseType('getV1ReaderJournal')}> {
  const query = new URLSearchParams();
  if (params.rel_path !== undefined) query.set('rel_path', params.rel_path);
  if (params.entry_id !== undefined) query.set('entry_id', params.entry_id);
  const endpoint = V1_ENDPOINTS.getV1ReaderJournal;
  return apiRequest<${responseType('getV1ReaderJournal')}>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** Batch-fetch up to 50 entries; each item gains backlink_state. */
export async function postV1ReaderBatchGet(
  body: BatchGetRequest,
  options?: ApiRequestOptions,
): Promise<${responseType('postV1ReaderBatchGet')}> {
  const endpoint = V1_ENDPOINTS.postV1ReaderBatchGet;
  return apiRequest<${responseType('postV1ReaderBatchGet')}>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Show one digest revision (exactly one of date / digest_id). */
export async function getV1ReaderDigest(
  params: ReaderDigestParams,
  options?: ApiRequestOptions,
): Promise<${responseType('getV1ReaderDigest')}> {
  const query = new URLSearchParams();
  if (params.date !== undefined) query.set('date', params.date);
  if (params.digest_id !== undefined) query.set('digest_id', params.digest_id);
  if (params.revision !== undefined) query.set('revision', String(params.revision));
  const endpoint = V1_ENDPOINTS.getV1ReaderDigest;
  return apiRequest<${responseType('getV1ReaderDigest')}>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** Link/unlink entries into a digest (E0903 lost-update maps to 409). */
export async function postV1ReaderDigestLink(
  body: DigestLinkRequest,
  options?: ApiRequestOptions,
): Promise<${responseType('postV1ReaderDigestLink')}> {
  const endpoint = V1_ENDPOINTS.postV1ReaderDigestLink;
  return apiRequest<${responseType('postV1ReaderDigestLink')}>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Read-only EXIF/metadata probe for one attachment. */
export async function getV1MediaInspect(
  filePath: string,
  options?: ApiRequestOptions,
): Promise<${responseType('getV1MediaInspectByFilePath')}> {
  const normalized = normalizeAttachmentRelPath(filePath);
  const encodedPath = normalized.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.getV1MediaInspectByFilePath;
  const url = endpoint.path.replace('{file_path}', encodedPath);
  return apiRequest<${responseType('getV1MediaInspectByFilePath')}>(url, { ...options, method: endpoint.method });
}

/** Run compact deterministic search and return the projected payload. */
export async function postV1SearchQuery(
  body: SearchQueryRequest,
  options?: ApiRequestOptions,
): Promise<${responseType('postV1SearchQuery')}> {
  const endpoint = V1_ENDPOINTS.postV1SearchQuery;
  return apiRequest<${responseType('postV1SearchQuery')}>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Return canonical index-tree facet menus (discover ensures freshness). */
export async function getV1SearchIndexTreeDiscover(
  params: IndexTreeDiscoverParams = {},
  options?: ApiRequestOptions,
): Promise<${responseType('getV1SearchIndexTreeDiscover')}> {
  const query = new URLSearchParams();
  if (params.date_from !== undefined) query.set('date_from', params.date_from);
  if (params.date_to !== undefined) query.set('date_to', params.date_to);
  for (const facet of params.facet ?? []) query.append('facet', facet);
  const endpoint = V1_ENDPOINTS.getV1SearchIndexTreeDiscover;
  return apiRequest<${responseType('getV1SearchIndexTreeDiscover')}>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** Deterministic structured navigation over host/user-selected values. */
export async function postV1SearchIndexTreeNavigate(
  body: IndexTreeNavigateRequest,
  options?: ApiRequestOptions,
): Promise<${responseType('postV1SearchIndexTreeNavigate')}> {
  const endpoint = V1_ENDPOINTS.postV1SearchIndexTreeNavigate;
  return apiRequest<${responseType('postV1SearchIndexTreeNavigate')}>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Single-call brief view (session or day). */
export async function getV1Brief(
  params: BriefParams = {},
  options?: ApiRequestOptions,
): Promise<${responseType('getV1Brief')}> {
  const query = new URLSearchParams();
  if (params.view !== undefined) query.set('view', params.view);
  if (params.date !== undefined) query.set('date', params.date);
  const endpoint = V1_ENDPOINTS.getV1Brief;
  return apiRequest<${responseType('getV1Brief')}>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/** One month's journal-count heatmap from a single aggregate call. */
export async function getV1BriefHeatmap(
  params: { month: string },
  options?: ApiRequestOptions,
): Promise<${responseType('getV1BriefHeatmap')}> {
  const query = new URLSearchParams();
  query.set('month', params.month);
  const endpoint = V1_ENDPOINTS.getV1BriefHeatmap;
  return apiRequest<${responseType('getV1BriefHeatmap')}>(endpoint.path + toQueryString(query), {
    ...options,
    method: endpoint.method,
  });
}

/**
 * Three-state ask-relay connection status. NOTE: this endpoint answers with
 * a bare payload (no ApiEnvelope), so it opts into allowBarePayload.
 */
export async function getAskHealth(options?: ApiRequestOptions): Promise<${responseType('getAskHealth')}> {
  const endpoint = V1_ENDPOINTS.getAskHealth;
  return apiRequest<${responseType('getAskHealth')}>(endpoint.path, {
    ...options,
    method: endpoint.method,
    allowBarePayload: true,
  });
}

/** Desktop-only remote transport channel capability matrix. */
export async function getV1RemoteChannels(options?: ApiRequestOptions): Promise<${responseType('getV1RemoteChannels')}> {
  const endpoint = V1_ENDPOINTS.getV1RemoteChannels;
  return apiRequest<${responseType('getV1RemoteChannels')}>(endpoint.path, { ...options, method: endpoint.method });
}

/** Pair a new remote transport channel via one-time code + QR. */
export async function postV1RemotePair(
  body: RemotePairRequest,
  options?: ApiRequestOptions,
): Promise<${responseType('postV1RemotePair')}> {
  const endpoint = V1_ENDPOINTS.postV1RemotePair;
  return apiRequest<${responseType('postV1RemotePair')}>(endpoint.path, { ...options, method: endpoint.method, body });
}

/** Revoke all pending pairing codes and active sessions (desktop-only control surface). */
export async function postV1RemoteRevoke(options?: ApiRequestOptions): Promise<${responseType('postV1RemoteRevoke')}> {
  const endpoint = V1_ENDPOINTS.postV1RemoteRevoke;
  return apiRequest<${responseType('postV1RemoteRevoke')}>(endpoint.path, { ...options, method: endpoint.method });
}

/** Apply one metadata/content edit patch to an existing journal entry. */
export async function putV1Journals(
  journalId: string,
  body: JournalEditPayload,
  options?: ApiRequestOptions,
): Promise<${responseType('putV1JournalsByJournalId')}> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.putV1JournalsByJournalId;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<${responseType('putV1JournalsByJournalId')}>(url, { ...options, method: endpoint.method, body });
}

/** Apply Save-First confirmation edits (related entries / location / weather). */
export async function postV1JournalsConfirm(
  journalId: string,
  body: JournalConfirmPayload,
  options?: ApiRequestOptions,
): Promise<${responseType('postV1JournalsByJournalIdConfirm')}> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.postV1JournalsByJournalIdConfirm;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<${responseType('postV1JournalsByJournalIdConfirm')}>(url, { ...options, method: endpoint.method, body });
}

/** Preview delete impact and fetch the exact file_sha256 (zero writes). */
export async function postV1JournalsDeletePreview(
  journalId: string,
  options?: ApiRequestOptions,
): Promise<${responseType('postV1JournalsByJournalIdDeletePreview')}> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.postV1JournalsByJournalIdDeletePreview;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<${responseType('postV1JournalsByJournalIdDeletePreview')}>(url, { ...options, method: endpoint.method });
}

/** Move one journal or fragment into recoverable deleted storage. */
export async function postV1JournalsDelete(
  journalId: string,
  body: JournalDeleteApplyPayload,
  options?: ApiRequestOptions,
): Promise<${responseType('postV1JournalsByJournalIdDelete')}> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.postV1JournalsByJournalIdDelete;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<${responseType('postV1JournalsByJournalIdDelete')}>(url, { ...options, method: endpoint.method, body });
}

/** Restore one deleted journal or fragment byte-for-byte. */
export async function postV1JournalsRestore(
  journalId: string,
  body: JournalRestorePayload = { dry_run: false },
  options?: ApiRequestOptions,
): Promise<${responseType('postV1JournalsByJournalIdRestore')}> {
  const encodedId = journalId.split('/').map(encodeURIComponent).join('/');
  const endpoint = V1_ENDPOINTS.postV1JournalsByJournalIdRestore;
  const url = endpoint.path.replace('{journal_id}', encodedId);
  return apiRequest<${responseType('postV1JournalsByJournalIdRestore')}>(url, { ...options, method: endpoint.method, body });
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
  meta?: Record<string, unknown> | null;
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

  const endpointEntries = operations.map(({ path, method, operation }) => {
    const key = endpointKey(method, path);
    return { key, path, method, operation };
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

  const { types, aliases } = deriveResponseTypes(endpointEntries, componentSchemas);
  const responseType = (key) => {
    if (!types.has(key)) throw new Error(`no response type derived for ${key}`);
    return types.get(key);
  };

  const declaredKeys = [...usedSchemaKeys]
    .filter((key) => !isEnvelopeSchema(key, componentSchemas[key]))
    .sort((a, b) => tsTypeName(a).localeCompare(tsTypeName(b)) || a.localeCompare(b));
  const declaredNames = [...declaredKeys.map(tsTypeName), ...aliases.keys()];
  const duplicates = declaredNames.filter((name, index) => declaredNames.indexOf(name) !== index);
  if (duplicates.length > 0) {
    // TypeScript would silently merge two interfaces of the same name.
    throw new Error(`duplicate TypeScript type names: ${duplicates.join(', ')}`);
  }
  const schemaDeclarations = declaredKeys
    .map((key) => schemaDeclaration(key, componentSchemas[key], usedSchemaKeys))
    .join('\n');
  const aliasDeclarations = [...aliases]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, { type, routes }]) =>
      `/** ${routes.join(', ')}: payload passed through verbatim. */\nexport type ${name} = ${type};\n`,
    )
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
    '// ── Free-form response payloads (named per operation) ──────────────────────',
    '',
    aliasDeclarations,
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
    buildConvenienceSection(responseType),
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
    const committed = readFileSync(OUTPUT_PATH, 'utf8').replace(/\r\n/g, '\n');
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
