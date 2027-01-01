import { z, ZodError } from 'zod';
import {
  V1_ENDPOINTS,
  getAskHealth,
  getV1Brief,
  getV1BriefHeatmap,
  getV1MediaInspect,
  getV1ReaderDeleted,
  getV1ReaderDigest,
  getV1ReaderEntries,
  getV1ReaderJournal,
  getV1SystemHandshake,
  postMultipart,
  postV1JournalsConfirm,
  postV1JournalsDelete,
  postV1JournalsDeletePreview,
  postV1JournalsRestore,
  postV1ReaderBatchGet,
  postV1ReaderDigestLink,
  postV1SearchQuery,
  putV1Journals,
  type BriefData,
  type BriefHeatmapData,
  type DigestLinkRequest,
  type JournalConfirmPayload,
  type JournalDeleteData,
  type JournalRestoreData,
  type SystemHandshakeData,
} from '@/api';
import {
  normalizeBriefView,
  normalizeDeletedEntryItem,
  normalizeDigestListItem,
  normalizeMediaInspect,
  normalizeReaderDigest,
  normalizeReaderJournal,
  normalizeSearchEntry,
  parseJournalRouteLocator,
  toJournalRouteId,
  toJournalStoreSubpath,
  type DeletedEntryItem,
  type NormalizedBriefView,
  type NormalizedMediaInspect,
} from '@/lib/v1-contract';
import {
  APIResponseSchema,
  DashboardResponseSchema,
  EntityExpansionSchema,
  HealthCheckSchema,
  VersionCheckSchema,
  DataAuditSchema,
  IndexCheckSchema,
  VerifyDiagnosticsSchema,
  CacheDryRunSchema,
  IndexTreeDiscoverResponseSchema,
  IndexTreeEnsureResponseSchema,
  IndexTreeNavigateResponseSchema,
  IndexTreeShadowResponseSchema,
  HostAgentHealthResponseSchema,
  HostAgentQueryResponseSchema,
  HostAgentMetadataProposalSchema,
  HostAgentStreamEventSchema,
  PublicLinkEventSchema,
  PublicLinkStatusSchema,
  MaintenanceAuditResponseSchema,
  MaintenancePlanResponseSchema,
  MaintenanceRepairResponseSchema,
  isValidMaintenanceAudit,
} from '@/lib/schemas';
import { toStructuredError, type StructuredError } from '@/lib/error-messages';

const API_BASE_URL = '/api';

export interface APIError {
  message: string;
  code: string;
  status: number;
}

export class APIClientError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;

  constructor(message: string, code: string, status: number, details?: Record<string, unknown>) {
    super(message);
    this.name = 'APIClientError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** Parse data with a Zod schema, mapping validation errors to friendly APIClientError. */
function parseData<T>(schema: z.ZodType<T>, data: unknown): T {
  try {
    return schema.parse(data);
  } catch (err) {
    if (err instanceof ZodError) {
      const issues = err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(', ');
      if (import.meta.env.DEV) {
        console.error('Schema validation failed:', issues);
      }
      throw new APIClientError(
        '遇到了一点小插曲，请稍后再试',
        'SCHEMA_ERROR',
        500,
      );
    }
    throw err;
  }
}

function parseSseFrame<T>(frame: string, schema: z.ZodType<T>): T | null {
  if (!frame.trim()) return null;

  const lines = frame.split('\n');
  let eventType = 'message';
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith('event: ')) {
      eventType = line.slice(7);
    } else if (line.startsWith('event:')) {
      eventType = line.slice(6);
    } else if (line.startsWith('data: ')) {
      dataLines.push(line.slice(6));
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5));
    }
  }
  if (dataLines.length === 0) return null;

  let parsedData: unknown;
  try {
    parsedData = JSON.parse(dataLines.join('\n'));
  } catch {
    throw new APIClientError(
      'Host Agent returned a malformed stream event.',
      'HOST_AGENT_MALFORMED_EVENT',
      200,
    );
  }
  return parseData(schema, {
    type: eventType,
    data: parsedData,
  });
}

async function* parseSseStream<T>(response: Response, schema: z.ZodType<T>): AsyncGenerator<T> {
  if (!response.body) return;

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const drainFrames = (flush = false): string[] => {
    buffer = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const parts = buffer.split('\n\n');
    if (flush) {
      buffer = '';
      return parts;
    }
    buffer = parts.pop() ?? '';
    return parts;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (const frame of drainFrames()) {
        const event = parseSseFrame(frame, schema);
        if (event) yield event;
      }
    }

    buffer += decoder.decode();
    for (const frame of drainFrames(true)) {
      const event = parseSseFrame(frame, schema);
      if (event) yield event;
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

/** Unwrap the backend envelope, validating shape and throwing on errors. */
async function unwrap(response: Response): Promise<unknown> {
  if (!response.ok) {
    // A response with a status code means the network worked and the server
    // replied with an error. Recover the structured error envelope so the
    // real backend code/message survives instead of being mislabeled as a
    // network failure. (Genuine network failures reject `fetch` and never
    // reach here.)
    const errorBody = await response.json().catch(() => null);
    const parsedError = errorBody ? APIResponseSchema.safeParse(errorBody) : null;
    if (parsedError?.success && parsedError.data.error) {
      throw new APIClientError(
        parsedError.data.error.message ?? 'Unknown error',
        parsedError.data.error.code ?? 'UNKNOWN_ERROR',
        response.status,
        parsedError.data.error.details as Record<string, unknown> | undefined,
      );
    }
    throw new APIClientError(
      `HTTP ${response.status}: ${response.statusText}`,
      'SERVER_ERROR',
      response.status,
    );
  }

  const body = await response.json();
  const parsed = APIResponseSchema.safeParse(body);
  if (!parsed.success) {
    if (import.meta.env.DEV) {
      console.error('Malformed API response envelope:', parsed.error.issues);
    }
    throw new APIClientError(
      '遇到了一点小插曲，请稍后再试',
      'MALFORMED_RESPONSE',
      response.status,
    );
  }

  const envelope = parsed.data;

  if (!envelope.ok || envelope.error) {
    throw new APIClientError(
      envelope.error?.message ?? 'Unknown error',
      envelope.error?.code ?? 'UNKNOWN_ERROR',
      response.status,
      envelope.error?.details as Record<string, unknown> | undefined,
    );
  }

  return envelope.data;
}

export const apiClient = {
  async get(path: string, options?: RequestInit): Promise<unknown> {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'GET',
      headers: {
        'Accept': 'application/json',
        ...options?.headers,
      },
      ...options,
    });
    return unwrap(response);
  },

  async post(path: string, body: unknown, options?: RequestInit): Promise<unknown> {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...options?.headers,
      },
      body: JSON.stringify(body),
      ...options,
    });
    return unwrap(response);
  },

  async put(path: string, body: unknown, options?: RequestInit): Promise<unknown> {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        ...options?.headers,
      },
      body: JSON.stringify(body),
      ...options,
    });
    return unwrap(response);
  },

  async delete(path: string, options?: RequestInit): Promise<unknown> {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'DELETE',
      headers: {
        'Accept': 'application/json',
        ...options?.headers,
      },
      ...options,
    });
    return unwrap(response);
  },
};

// ── Journal & Capture API (CLI v2.0.0 /api/v1/*) ──────────────────────────

export interface CreateFragmentRequest {
  text: string;
  expressedAt: string;
  date: string;
  sourceChannel: 'gui';
  sourceMessageId: string;
  location?: string;
  weather?: string;
  replyTo?: Array<{ id?: string; rel_path?: string }>;
  attachments?: File[];
}

export interface CreateFragmentResponse {
  id: string;
  rel_path?: string | null;
  date?: string | null;
  expressed_at?: string | null;
  ingested_at?: string | null;
  deduplicated: boolean;
  deleted?: boolean;
  write_outcome?: string | null;
  index_status?: string | null;
  stored_text?: string | null;
  attachments: unknown[];
  attachment_exif?: unknown[];
  dedupe_check?: 'complete' | 'incomplete' | 'not_requested' | string;
  dedupe_unreadable_count: number;
  unapplied_attachments_count: number;
  unapplied_attachments: string[];
  dedupe_warning?: string | null;
  retained_attachment_count: number;
  warnings: unknown[];
}

export interface RelatedCandidate {
  candidate_id?: number | string;
  rel_path: string;
  title?: string;
  date?: string;
  score?: number;
  reason?: string;
  abstract?: string;
  snippet?: string;
}

export const captureAPI = {
  /** Capture one quick fragment via POST /api/v1/fragments with lossless files & idempotency key. */
  createFragment: async (data: CreateFragmentRequest): Promise<CreateFragmentResponse> => {
    const formData = new FormData();
    formData.append('text', data.text);
    formData.append('expressed_at', data.expressedAt);
    formData.append('date', data.date);
    formData.append('source_channel', data.sourceChannel);
    formData.append('source_message_id', data.sourceMessageId);
    if (data.location) formData.append('location', data.location);
    if (data.weather) formData.append('weather', data.weather);
    if (data.replyTo?.length) formData.append('reply_to_json', JSON.stringify(data.replyTo));
    data.attachments?.forEach((file) => formData.append('files', file));

    return postMultipart<CreateFragmentResponse>(V1_ENDPOINTS.postV1Fragments.path, formData);
  },
};

export const journalAPI = {
  /** List recent entries via GET /api/v1/reader/entries */
  getAll: async (limit?: number): Promise<JournalSummary[]> => {
    const raw = await getV1ReaderEntries({ limit: limit ?? 20 });
    return (raw.items ?? []).map((item) => normalizeSearchEntry(item));
  },

  /** Get a single journal, fragment, or digest via CLI v2.0.0 reader endpoints */
  getById: async (id: string, searchParams?: URLSearchParams | null): Promise<JournalDetail> => {
    const locator = parseJournalRouteLocator(id, searchParams);
    if (locator.kind === 'digest') {
      const digestRaw = await getV1ReaderDigest({
        date: locator.date,
        digest_id: locator.digest_id,
      });
      return normalizeReaderDigest(digestRaw);
    }
    const raw = await getV1ReaderJournal(locator);
    return normalizeReaderJournal(raw);
  },

  /** Batch-read journals, fragments, and digests with at most 50 locators per request. */
  batchGet: async (locators: {
    relPaths?: string[];
    entryIds?: string[];
  }): Promise<JournalDetail[]> => {
    const requests = [
      ...(locators.relPaths ?? []).map((rel_path) => ({ rel_path })),
      ...(locators.entryIds ?? []).map((entry_id) => ({ entry_id })),
    ];
    const journals: JournalDetail[] = [];

    for (let offset = 0; offset < requests.length; offset += 50) {
      const chunk = requests.slice(offset, offset + 50);
      const raw = await postV1ReaderBatchGet({
        rel_paths: chunk.flatMap((locator) => ('rel_path' in locator ? [locator.rel_path] : [])),
        entry_ids: chunk.flatMap((locator) => ('entry_id' in locator ? [locator.entry_id] : [])),
      });
      journals.push(...raw.items.map((item) => normalizeReaderJournal(item)));
    }

    return journals;
  },

  /** Create a new structured journal entry via POST /api/v1/journals (Save-First) */
  create: async (data: CreateJournalRequest): Promise<CreateJournalResponse> => {
    const formData = new FormData();
    formData.append('title', data.title);
    formData.append('content', data.content);
    formData.append('date', data.date);
    if (data.location) formData.append('location', data.location);
    if (data.weather) formData.append('weather', data.weather);
    if (data.topic) formData.append('topic', data.topic);
    if (data.mood) formData.append('mood', data.mood);
    if (data.people) formData.append('people', data.people);
    if (data.project) formData.append('project', data.project);
    if (data.abstract) formData.append('abstract', data.abstract);
    if (data.tags) formData.append('tags', data.tags);
    if (data.links) formData.append('links', data.links);
    data.attachments?.forEach((file) => formData.append('files', file));

    const raw = await postMultipart<Record<string, unknown>>(V1_ENDPOINTS.postV1Journals.path, formData);
    const parsed = parseData(CreateJournalResponseSchema, raw);
    const normalizedId = toJournalRouteId({
      rel_path: typeof raw.rel_path === 'string' ? raw.rel_path : undefined,
      id: typeof raw.id === 'string' ? raw.id : parsed.id,
    });
    return {
      ...parsed,
      id: normalizedId || parsed.id,
      relPath: typeof raw.rel_path === 'string' ? raw.rel_path : undefined,
      journalPath: typeof raw.journal_path === 'string' ? raw.journal_path : parsed.journalPath,
      needsConfirmation:
        typeof raw.needs_confirmation === 'boolean'
          ? raw.needs_confirmation
          : parsed.needsConfirmation,
      confirmationMessage:
        typeof raw.confirmation_message === 'string' ? raw.confirmation_message : undefined,
      relatedCandidates: Array.isArray(raw.related_candidates)
        ? (raw.related_candidates as RelatedCandidate[])
        : [],
      attachmentsFailedCount:
        typeof raw.attachments_failed_count === 'number' ? raw.attachments_failed_count : 0,
      locationAutoFilled: Boolean(raw.location_auto_filled),
      weatherAutoFilled: Boolean(raw.weather_auto_filled),
      writeOutcome: typeof raw.write_outcome === 'string' ? raw.write_outcome : undefined,
      indexStatus: typeof raw.index_status === 'string' ? raw.index_status : undefined,
    };
  },

  /** Edit an existing journal entry via PUT /api/v1/journals/{journal_id} */
  update: async (id: string, data: UpdateJournalRequest): Promise<Record<string, unknown>> => {
    const subpath = toJournalStoreSubpath(id);
    const { attachments, ...patch } = data;
    if (!attachments?.length) return putV1Journals(subpath, patch);
    // New files and the text edit travel together, so they are stored as one write.
    const formData = new FormData();
    formData.append('patch', JSON.stringify(patch));
    attachments.forEach((file) => formData.append('files', file));
    const encodedId = subpath.split('/').map(encodeURIComponent).join('/');
    return postMultipart(
      V1_ENDPOINTS.postV1JournalsByJournalIdEdit.path.replace('{journal_id}', encodedId),
      formData,
    );
  },

  /** Apply Save-First confirmation edits via POST /api/v1/journals/{journal_id}/confirm */
  confirm: async (id: string, payload: JournalConfirmPayload): Promise<Record<string, unknown>> => {
    const subpath = toJournalStoreSubpath(id);
    return postV1JournalsConfirm(subpath, payload);
  },

  /** Preview delete impact and fetch file_sha256 without writing anything (CLI §4.6). */
  previewDelete: async (id: string): Promise<JournalDeleteData> => {
    const subpath = toJournalStoreSubpath(id);
    return postV1JournalsDeletePreview(subpath);
  },

  /** Move one journal or fragment into recoverable deleted storage (CLI §4.6). */
  delete: async (id: string, expectedSha256: string): Promise<JournalDeleteData> => {
    const subpath = toJournalStoreSubpath(id);
    return postV1JournalsDelete(subpath, { expected_sha256: expectedSha256 });
  },

  /** Restore one deleted journal or fragment byte-for-byte (CLI §4.6). */
  restore: async (id: string, dryRun = false): Promise<JournalRestoreData> => {
    const subpath = toJournalStoreSubpath(id);
    return postV1JournalsRestore(subpath, { dry_run: dryRun });
  },

  /** List recoverable deleted entries via GET /api/v1/reader/deleted. */
  listDeleted: async (
    params: { limit?: number; offset?: number } = {},
  ): Promise<DeletedEntriesResponse> => {
    const raw = await getV1ReaderDeleted({
      limit: params.limit ?? 20,
      offset: params.offset ?? 0,
    });
    const items = (raw.items ?? [])
      .map(normalizeDeletedEntryItem)
      .filter((item): item is DeletedEntryItem => item !== null);
    return {
      items,
      totalMatches: raw.total_matches ?? items.length,
      totalFound: raw.total_found ?? items.length,
      hasMore: Boolean(raw.has_more),
      sort: raw.sort || 'deleted_at_desc',
    };
  },

  /** Compact deterministic search via POST /api/v1/search/query */
  search: async (params: SearchParams): Promise<SearchResponse> => {
    const raw = await postV1SearchQuery({
      query: params.query ?? '',
      topics: params.topics,
      moods: params.moods,
      people: params.people,
      entry_kinds: params.entryKinds,
      has_attachments: params.hasAttachments ? true : undefined,
      date_from: params.dateStart,
      date_to: params.dateEnd,
      level: params.level,
      limit: params.limit,
    });
    const results = (raw.results ?? []).map(normalizeSearchEntry);
    const rawEntityExpansion =
      (raw.meta && typeof raw.meta === 'object' && 'entityExpansion' in raw.meta
        ? (raw.meta as Record<string, unknown>).entityExpansion
        : undefined)
      ?? raw.entity_expansion;
    const entityExpansion = rawEntityExpansion
      ? parseData(EntityExpansionSchema, rawEntityExpansion)
      : undefined;
    const warnings = Array.isArray(raw.warnings)
      ? raw.warnings.map((w) => (typeof w === 'string' ? w : JSON.stringify(w)))
      : undefined;

    return {
      results,
      total: raw.total ?? results.length,
      noConfidentMatch: raw.no_confident_match === true,
      page: 1,
      perPage: results.length,
      meta: raw.meta && typeof raw.meta === 'object' ? (raw.meta as Record<string, unknown>) : undefined,
      ...(entityExpansion ? { entityExpansion } : {}),
      ...(warnings && warnings.length > 0 ? { warnings } : {}),
      ...(typeof raw.outside_filters === 'number' ? { outsideFilters: raw.outside_filters } : {}),
    };
  },
};

export interface DigestListParams {
  limit?: number;
  offset?: number;
  dateFrom?: string;
  dateTo?: string;
}

export interface DigestListResponse {
  items: JournalSummary[];
  total: number;
  limit: number;
  offset: number;
  hasMore: boolean;
}

export const digestAPI = {
  list: async (params: DigestListParams = {}): Promise<DigestListResponse> => {
    const query = new URLSearchParams();
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    if (params.offset !== undefined) query.set('offset', String(params.offset));
    if (params.dateFrom) query.set('date_from', params.dateFrom);
    if (params.dateTo) query.set('date_to', params.dateTo);
    const qs = query.toString();
    const raw = await apiClient.get(
      `${V1_ENDPOINTS.getV1ReaderDigests.path.replace(/^\/api/, '')}${qs ? `?${qs}` : ''}`,
    );
    const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const rawItems = Array.isArray(record.items) ? record.items : [];
    const items = rawItems
      .map(normalizeDigestListItem)
      .filter((item): item is JournalSummary => item !== null);
    return {
      items,
      total: typeof record.total === 'number' ? record.total : items.length,
      limit: typeof record.limit === 'number' ? record.limit : (params.limit ?? 20),
      offset: typeof record.offset === 'number' ? record.offset : (params.offset ?? 0),
      hasMore: Boolean(record.has_more),
    };
  },
  show: async (params: { date?: string; digest_id?: string; revision?: number }): Promise<JournalDetail> => {
    const raw = await getV1ReaderDigest(params);
    return normalizeReaderDigest(raw);
  },
  link: async (body: DigestLinkRequest): Promise<Record<string, unknown>> => {
    return postV1ReaderDigestLink(body);
  },
};

export const briefAPI = {
  get: async (params: { view?: 'session' | 'day'; date?: string } = {}): Promise<{
    raw: BriefData;
    view: NormalizedBriefView;
  }> => {
    const raw = await getV1Brief(params);
    return { raw, view: normalizeBriefView(raw) };
  },
  getHeatmap: async (month: string): Promise<BriefHeatmapData> => {
    return getV1BriefHeatmap({ month });
  },
};

export const mediaAPI = {
  inspect: async (relPath: string): Promise<NormalizedMediaInspect> => {
    const raw = await getV1MediaInspect(relPath);
    return normalizeMediaInspect(raw);
  },
};

export const systemAPI = {
  getHandshake: async (): Promise<SystemHandshakeData> => {
    return getV1SystemHandshake();
  },
};

// ── Dashboard API ──────────────────────────────────────────────────────────

export const dashboardAPI = {
  getDashboard: async (options: DashboardRequest = {}): Promise<DashboardResponse> => {
    const params = new URLSearchParams();
    if (options.month) params.set('month', options.month);
    if (options.top !== undefined) params.set('top', String(options.top));
    const query = params.toString();
    const raw = await apiClient.get(`/dashboard${query ? `?${query}` : ''}`);
    return parseData(DashboardResponseSchema, raw);
  },

  getRecent: async (limit?: number): Promise<JournalSummary[]> => {
    return journalAPI.getAll(limit);
  },

  getGeocode: async (lat: number, lng: number): Promise<string> => {
    const params = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    const raw = await apiClient.get(`/geocode?${params.toString()}`);
    return typeof raw === 'string' ? raw.trim() : '';
  },

  getIpGeocode: async (): Promise<string> => {
    const raw = await apiClient.get('/geocode/ip');
    return typeof raw === 'string' ? raw.trim() : '';
  },

  getWeather: async (location: string, date?: string, lang?: string): Promise<string> => {
    const params = new URLSearchParams({ location });
    if (date) params.set('date', date);
    if (lang) params.set('lang', lang);
    const raw = await apiClient.get(`/weather?${params.toString()}`);
    return typeof raw === 'string' ? raw.trim() : '';
  },
};

// ── Types ─────────────────────────────────────────────────────────────────

export type EntryKind = 'journal' | 'fragment' | 'digest';

export interface LinkedEntryRef {
  id: string;
  relPath?: string;
  title: string;
  date?: string;
  entryKind?: EntryKind;
}

export type BacklinksStatus = 'resolved' | 'empty' | 'unindexed';

export interface JournalSummary {
  id: string;
  relPath?: string;
  title: string;
  date: string;
  abstract: string | null;
  /** Display excerpt — derived from abstract or title */
  excerpt?: string;
  topics: string[];
  moods: string[];
  people: string[];
  tags: string[];
  location: string | null;
  project: string | null;
  entryKind?: EntryKind;
  attachmentCount?: number;
  matchLevel?: string;
  confidence?: string | number;
  matchedWordings?: string[];
  matchedIn?: string[];
}

export interface JournalDetail {
  id: string;
  entryId?: string;
  relPath?: string;
  title: string;
  date: string;
  content: string;
  abstract: string | null;
  topics: string[];
  moods: string[];
  people: string[];
  tags?: string[];
  location: string | null;
  weather: string | null;
  project: string | null;
  links: string[];
  wordCount: number;
  attachments: JournalAttachment[];
  entryKind?: EntryKind;
  backlinkedBy?: LinkedEntryRef[];
  backlinksStatus?: BacklinksStatus;
  sourceFragments?: LinkedEntryRef[];
  relatedEntries?: string[];
  /** Titles/dates for `relatedEntries`, resolved by the backend. */
  relatedEntryRefs?: LinkedEntryRef[];
  /** Subset of `relatedEntries` that currently live in recoverable deleted storage. */
  deletedRelatedEntries?: string[];
  digestRevision?: number;
  digestFileSha256?: string;
}

export type DeletedJournalSummary = DeletedEntryItem;

export interface DeletedEntriesResponse {
  items: DeletedJournalSummary[];
  totalMatches: number;
  totalFound: number;
  hasMore: boolean;
  sort: string;
}

export interface JournalAttachment {
  relPath: string;
  filename: string;
  contentType: string;
  sizeBytes: number | null;
}

export interface CreateJournalRequest {
  title: string;
  content: string;
  date: string;
  location?: string;
  weather?: string;
  topic?: string;
  mood?: string;
  people?: string;
  project?: string;
  abstract?: string;
  tags?: string;
  links?: string;
  attachments?: File[];
}

export const CreateJournalResponseSchema = z.object({
  id: z.string().optional(),
  raw: z.string().optional(),
  journalPath: z.string().optional(),
  relPath: z.string().optional(),
  needsConfirmation: z.boolean().optional(),
  confirmationMessage: z.string().optional(),
  relatedCandidates: z.array(z.any()).optional(),
  attachmentsFailedCount: z.number().optional(),
  locationAutoFilled: z.boolean().optional(),
  weatherAutoFilled: z.boolean().optional(),
  writeOutcome: z.string().optional(),
  indexStatus: z.string().optional(),
  confirmation: z
    .object({
      message: z.string().optional(),
      choices: z.array(z.string()).optional(),
    })
    .passthrough()
    .optional(),
}).passthrough();

export type CreateJournalResponse = z.infer<typeof CreateJournalResponseSchema> & {
  relatedCandidates?: RelatedCandidate[];
};

export interface UpdateJournalRequest {
  title?: string;
  date?: string;
  contentAppend?: string;
  contentReplace?: string;
  /** Body the edit started from; the backend refuses to overwrite a newer one. */
  expectedContent?: string;
  location?: string;
  weather?: string;
  topic?: string;
  mood?: string;
  people?: string;
  project?: string;
  abstract?: string;
  tags?: string;
  links?: string;
  /** Paths to detach; the files themselves stay in the archive. */
  removeAttachments?: string[];
  attachments?: File[];
  addRelatedEntries?: string[];
  removeRelatedEntries?: string[];
}

export interface SearchParams {
  query?: string;
  topics?: string[];
  moods?: string[];
  people?: string[];
  entryKinds?: Array<'journal' | 'fragment'>;
  hasAttachments?: boolean;
  dateStart?: string;
  dateEnd?: string;
  level?: number;
  limit?: number;
}

export interface SearchResponse {
  results: JournalSummary[];
  total: number;
  noConfidentMatch?: boolean;
  page: number;
  perPage: number;
  meta?: Record<string, unknown>;
  entityExpansion?: EntityExpansion;
  warnings?: string[];
  /** Entries that match the words but were excluded by the filters. */
  outsideFilters?: number;
}

export type EntityExpansion = z.infer<typeof EntityExpansionSchema>;

export interface DashboardRequest {
  month?: string;
  top?: number;
}

export type DashboardResponse = z.infer<typeof DashboardResponseSchema>;
export type DashboardDailyActivity = DashboardResponse['daily_activity'][number];
export type DashboardFacetValue = DashboardResponse['facets']['topics'][number];

// ── Health API ────────────────────────────────────────────────────────────

export interface HealthResponse {
  status: string;
  cli_available: boolean;
  compatible: boolean;
  package_version?: string | null;
  repo_version?: string | null;
  health?: {
    status?: string;
    [key: string]: unknown;
  } | null | undefined;
  error?: Record<string, unknown> | null;
}

export type VersionResponse = z.infer<typeof VersionCheckSchema>;

export interface DataAuditResponse {
  success: boolean;
  schema_version?: string;
  data?: {
    file_count?: number;
    anomalies?: Array<Record<string, unknown>>;
    distribution?: Record<string, unknown>;
    [key: string]: unknown;
  } | null;
  error?: string;
}

export interface IndexCheckResponse {
  healthy?: boolean;
  success?: boolean;
  fts_count?: number;
  vector_count?: number;
  file_count?: number;
  manifest?: Record<string, unknown>;
  freshness?: Record<string, unknown>;
  issues?: Array<string | Record<string, unknown>>;
  error?: string;
}

export interface VerifyDiagnosticsResponse {
  success?: boolean;
  total_journals?: number;
  checks?: Array<Record<string, unknown>>;
  issues_count?: number;
  suggestion?: string;
  issues?: Array<string | Record<string, unknown>>;
  error?: string;
}

export interface CacheDryRunResponse {
  success?: boolean;
  dry_run?: boolean;
  cache_version?: {
    would_rebuild?: boolean;
    reasons?: string[];
    [key: string]: unknown;
  };
  error?: string;
}

// ── Index Tree types (canonical read-only evidence navigation) ───────────

export type IndexTreeFacet = 'topic' | 'people' | 'project' | string;
export interface IndexTreeRangeParams {
  dateFrom?: string;
  dateTo?: string;
}
export interface IndexTreeDiscoverParams extends IndexTreeRangeParams {
  facets?: IndexTreeFacet[];
}
export interface IndexTreeNavigateFilter {
  facet: IndexTreeFacet;
  values: string[];
}
export interface IndexTreeNavigateParams extends IndexTreeRangeParams {
  filters?: IndexTreeNavigateFilter[];
  entityNeighbors?: string[];
  entityRelations?: string[];
  entityMaxHops?: number;
}
export type IndexTreeDiscoverResponse = z.infer<typeof IndexTreeDiscoverResponseSchema>;
export type IndexTreeNavigateResponse = z.infer<typeof IndexTreeNavigateResponseSchema>;
export type IndexTreeEnsureResponse = z.infer<typeof IndexTreeEnsureResponseSchema>;
export type IndexTreeShadowResponse = z.infer<typeof IndexTreeShadowResponseSchema>;
export type HostAgentHealthResponse = z.infer<typeof HostAgentHealthResponseSchema>;
export type HostAgentQueryResponse = z.infer<typeof HostAgentQueryResponseSchema>;
export type HostAgentMetadataProposal = z.infer<typeof HostAgentMetadataProposalSchema>;
export type HostAgentStreamEvent = z.infer<typeof HostAgentStreamEventSchema>;
export type PublicLinkStatus = z.infer<typeof PublicLinkStatusSchema>;
export type PublicLinkEvent = z.infer<typeof PublicLinkEventSchema>;

export interface HostAgentMetadataProposalRequest {
  request_id?: string;
  draft: {
    title: string;
    content: string;
    date: string;
    existing_metadata: Record<string, unknown>;
  };
  policy: {
    preserve_user_fields: boolean;
  };
}

// ── Health API ────────────────────────────────────────────────────────────

export const healthAPI = {
  /** Fetch CLI health status for degraded-state diagnostics */
  getHealth: async (options?: RequestInit): Promise<HealthResponse> => {
    const raw = await apiClient.get('/health', options);
    return parseData(HealthCheckSchema, raw);
  },

  /** Fetch GUI/CLI version compatibility metadata. */
  getVersion: async (): Promise<VersionResponse> => {
    const raw = await apiClient.get('/version');
    return parseData(VersionCheckSchema, raw);
  },

  /** Fetch CLI data-audit diagnostics for data cleanliness report */
  getDataAudit: async (): Promise<DataAuditResponse> => {
    const raw = await apiClient.get('/health/data-audit');
    return parseData(DataAuditSchema, raw);
  },
};

export interface IndexRebuildResponse {
  success: boolean;
  rebuild: boolean;
  fts: {
    success?: boolean;
    total?: number;
    added?: number;
    updated?: number;
    removed?: number;
    error?: string | null;
    [key: string]: unknown;
  } | null;
  index_b: {
    success?: boolean;
    fresh?: boolean;
    artifact?: string;
    [key: string]: unknown;
  } | null;
  warnings: string[];
  duration_seconds?: number | null;
}

export const indexDiagnosticsAPI = {
  /** Fetch CLI index --check --json diagnostics */
  getIndexCheck: async (): Promise<IndexCheckResponse> => {
    const raw = await apiClient.get('/index/check');
    return parseData(IndexCheckSchema, raw);
  },

  /** Fetch CLI verify --json integrity diagnostics */
  getVerify: async (): Promise<VerifyDiagnosticsResponse> => {
    const raw = await apiClient.get('/index/verify');
    return parseData(VerifyDiagnosticsSchema, raw);
  },

  /** Fetch CLI index --cache-dry-run cache metadata diagnostics */
  getCacheDryRun: async (): Promise<CacheDryRunResponse> => {
    const raw = await apiClient.get('/index/cache-dry-run');
    return parseData(CacheDryRunSchema, raw);
  },

  /** Execute desktop-only serialized CLI index rebuild via POST /api/index/rebuild */
  rebuild: async (rebuild = true): Promise<IndexRebuildResponse> => {
    const raw = await apiClient.post('/index/rebuild', { rebuild });
    const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    return {
      success: Boolean(record.success),
      rebuild: Boolean(record.rebuild ?? rebuild),
      fts: record.fts && typeof record.fts === 'object' ? (record.fts as IndexRebuildResponse['fts']) : null,
      index_b: record.index_b && typeof record.index_b === 'object' ? (record.index_b as IndexRebuildResponse['index_b']) : null,
      warnings: Array.isArray(record.warnings) ? record.warnings.map(String) : [],
      duration_seconds: typeof record.duration_seconds === 'number' ? record.duration_seconds : null,
    };
  },
};

function buildIndexTreeRangeQuery(params: IndexTreeRangeParams = {}): URLSearchParams {
  const query = new URLSearchParams();
  if (params.dateFrom) query.set('from', params.dateFrom);
  if (params.dateTo) query.set('to', params.dateTo);
  return query;
}

export const indexTreeAPI = {
  /** Fetch canonical facet menus; host/user selects values, CLI executes only. */
  discover: async (params: IndexTreeDiscoverParams = {}): Promise<IndexTreeDiscoverResponse> => {
    const query = buildIndexTreeRangeQuery(params);
    params.facets?.forEach((facet) => query.append('facet', facet));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    const raw = await apiClient.get(`/index-tree/discover${suffix}`);
    return parseData(IndexTreeDiscoverResponseSchema, raw);
  },

  /** Navigate deterministic evidence pointers from explicit selected values. */
  navigate: async (params: IndexTreeNavigateParams): Promise<IndexTreeNavigateResponse> => {
    const raw = await apiClient.post('/index-tree/navigate', params);
    return parseData(IndexTreeNavigateResponseSchema, raw);
  },

  /** Fetch freshness/fallback state for stale index-b ranges. */
  ensure: async (params: IndexTreeRangeParams = {}): Promise<IndexTreeEnsureResponse> => {
    const query = buildIndexTreeRangeQuery(params);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    const raw = await apiClient.get(`/index-tree/ensure${suffix}`);
    return parseData(IndexTreeEnsureResponseSchema, raw);
  },

  /** Fetch shadow diagnostics only; this must not feed default search ranking */
  getShadow: async (query: string): Promise<IndexTreeShadowResponse> => {
    const raw = await apiClient.get(`/index-tree/shadow?query=${encodeURIComponent(query)}`);
    return parseData(IndexTreeShadowResponseSchema, raw);
  },
};

function normalizeHostAgentRuntime(runtime: unknown): {
  kind: string;
  interface_version: string;
} | undefined {
  if (typeof runtime === 'string' && runtime.trim()) {
    return { kind: runtime.trim(), interface_version: 'v1' };
  }
  if (!runtime || typeof runtime !== 'object' || Array.isArray(runtime)) return undefined;

  const value = runtime as Record<string, unknown>;
  return {
    kind: typeof value.kind === 'string' && value.kind.trim()
      ? value.kind.trim()
      : 'external-host-agent',
    interface_version: typeof value.interface_version === 'string' && value.interface_version.trim()
      ? value.interface_version.trim()
      : 'v1',
  };
}

export const hostAgentAPI = {
  /** Fetch runtime-neutral host-agent handoff health. */
  getHealth: async (): Promise<HostAgentHealthResponse> => {
    const raw = await getAskHealth();
    const runtime = normalizeHostAgentRuntime(raw.runtime);
    return parseData(HostAgentHealthResponseSchema, {
      schema_version: 'gui.host_agent.health.v1',
      running: raw.ready,
      ready: raw.ready,
      degraded: !raw.ready,
      mode: raw.ready ? 'READY' : 'UNAVAILABLE',
      reason: raw.reason ?? raw.state,
      state: raw.state,
      configured: raw.configured,
      ...(runtime ? { runtime } : {}),
      checks: [],
    });
  },

  /** Request host-agent metadata proposals; GUI may safely fill unchanged empty draft fields only. */
  proposeMetadata: async (
    request: HostAgentMetadataProposalRequest,
  ): Promise<HostAgentMetadataProposal> => {
    const raw = await apiClient.post('/host-agent/metadata/propose', request);
    return parseData(HostAgentMetadataProposalSchema, raw);
  },

  /** Stream a host-agent query over the backend-mediated handoff interface. */
  stream: async function* (
    query: string,
    options?: { signal?: AbortSignal; conversationId?: string },
  ): AsyncGenerator<HostAgentStreamEvent> {
    const body: { query: string; module: 'search'; conversation_id?: string } = {
      query: query.trim(),
      module: 'search',
    };
    if (options?.conversationId) {
      body.conversation_id = options.conversationId;
    }

    const response = await fetch(V1_ENDPOINTS.postAskStream.path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'text/event-stream',
      },
      body: JSON.stringify(body),
      credentials: 'same-origin',
      signal: options?.signal,
    });

    if (!response.ok || !response.body) {
      throw new APIClientError(
        `HTTP ${response.status}: ${response.statusText}`,
        'SERVER_ERROR',
        response.status,
      );
    }

    for await (const event of parseSseStream(response, HostAgentStreamEventSchema)) {
      if (event.type === 'error') {
        const errorData = event.data as
          | { code?: string; message?: string }
          | { error?: { code?: string; message?: string } };
        const code =
          ('error' in errorData && errorData.error?.code)
          || ('code' in errorData && errorData.code)
          || 'HOST_AGENT_ERROR';
        const message =
          ('error' in errorData && errorData.error?.message)
          || ('message' in errorData && errorData.message)
          || 'Host agent error';
        throw new APIClientError(String(message), String(code), 200);
      }

      yield event;
    }
  },
};

export const publicLinkAPI = {
  getStatus: async (): Promise<PublicLinkStatus> => {
    const raw = await apiClient.get('/public-link/status');
    return parseData(PublicLinkStatusSchema, raw);
  },

  start: async (req: { acceptRisk: true; frontendPort?: number }): Promise<PublicLinkStatus> => {
    const raw = await apiClient.post('/public-link/start', {
      accept_risk: req.acceptRisk,
      frontend_port: req.frontendPort,
    });
    return parseData(PublicLinkStatusSchema, raw);
  },

  events: async function* (options?: { signal?: AbortSignal }): AsyncGenerator<PublicLinkEvent> {
    const response = await fetch(`${API_BASE_URL}/public-link/events`, {
      method: 'GET',
      headers: {
        'Accept': 'text/event-stream',
      },
      signal: options?.signal,
    });

    if (!response.ok || !response.body) {
      throw new APIClientError(
        `HTTP ${response.status}: ${response.statusText}`,
        'SERVER_ERROR',
        response.status,
      );
    }

    for await (const event of parseSseStream(response, PublicLinkEventSchema)) {
      yield event;
    }
  },

  stop: async (): Promise<PublicLinkStatus> => {
    const raw = await apiClient.post('/public-link/stop', {});
    return parseData(PublicLinkStatusSchema, raw);
  },

  /** Exchange a one-time code for an HttpOnly session cookie. */
  exchange: async (req: { code: string }): Promise<{ redirectTo: string }> => {
    const response = await fetch('/auth/exchange', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({ code: req.code }),
    });
    const raw = await unwrap(response);
    return parseData(z.object({ redirectTo: z.string() }), raw);
  },
};

// ── Maintenance API (M33 — Data Doctor Repair UI) ────────────────────────

export type MaintenanceAuditResponse = z.infer<typeof MaintenanceAuditResponseSchema>;
export type MaintenancePlanResponse = z.infer<typeof MaintenancePlanResponseSchema>;
export type MaintenanceRepairResponse = z.infer<typeof MaintenanceRepairResponseSchema>;

export interface MaintenanceRepairApplyRequest {
  issueId: string;
  /** Type-level gate: the backend rejects anything but an explicit `true`. */
  confirmed: true;
  /** Opaque single-use token minted by GET /api/maintenance/repair/dry-run. */
  dryRunProof: string;
}

/**
 * Parse a maintenance payload. A recognizable CLI failure envelope that does
 * not match the success schema — e.g. the adapter fallback
 * `{success: false, error: "maintenance-repair-dry-run-unavailable"}` — is
 * surfaced as a structured APIClientError carrying the CLI code instead of an
 * opaque SCHEMA_ERROR.
 */
function parseMaintenanceData<T>(schema: z.ZodType<T>, raw: unknown, fallbackCode: string): T {
  const parsed = schema.safeParse(raw);
  if (parsed.success) {
    return parsed.data;
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>;
    const failure: StructuredError | null =
      record.success === false
        ? (toStructuredError(record.error, fallbackCode) ?? { code: fallbackCode, message: '' })
        : toStructuredError(record.error, fallbackCode);
    if (failure) {
      throw new APIClientError(failure.message, failure.code, 200, record);
    }
  }
  return parseData(schema, raw);
}

/**
 * Turn a parsed maintenance payload that carries a failure envelope into an
 * APIClientError with the structured code. Shared by every maintenance read
 * that must fail closed on `success === false` or a non-null `error`.
 */
function maintenanceFailureError(
  data: { success?: boolean; error?: unknown },
  fallbackCode: string,
): APIClientError {
  const failure =
    toStructuredError(data.error, fallbackCode) ?? { code: fallbackCode, message: '' };
  return new APIClientError(failure.message, failure.code, 200, data as Record<string, unknown>);
}

export const maintenanceAPI = {
  /**
   * Fetch CLI maintenance audit diagnostics via GET /api/maintenance/audit.
   * Fails closed: a payload with `success === false` or any non-null `error`
   * rejects with an APIClientError carrying the structured code, so every
   * consumer (health page, index diagnostics, post-check) sees an error
   * instead of "no issues".
   */
  getAudit: async (domain?: string): Promise<MaintenanceAuditResponse> => {
    const qs = domain ? `?domain=${encodeURIComponent(domain)}` : '';
    const raw = await apiClient.get(`/maintenance/audit${qs}`);
    const data = parseMaintenanceData(MaintenanceAuditResponseSchema, raw, 'AUDIT_FAILED');
    if (!isValidMaintenanceAudit(data)) {
      throw maintenanceFailureError(data, 'AUDIT_FAILED');
    }
    return data;
  },

  /** Fetch CLI maintenance plan for a specific issue via GET /api/maintenance/plan?issueId=... */
  getPlan: async (issueId: string): Promise<MaintenancePlanResponse> => {
    const raw = await apiClient.get(`/maintenance/plan?issueId=${encodeURIComponent(issueId)}`);
    return parseMaintenanceData(MaintenancePlanResponseSchema, raw, 'REPAIR_PLAN_FAILED');
  },

  /** Fetch CLI maintenance repair dry-run preview via GET /api/maintenance/repair/dry-run?issueId=... */
  repairDryRun: async (issueId: string): Promise<MaintenanceRepairResponse> => {
    const raw = await apiClient.get(`/maintenance/repair/dry-run?issueId=${encodeURIComponent(issueId)}`);
    return parseMaintenanceData(MaintenanceRepairResponseSchema, raw, 'DRY_RUN_FAILED');
  },

  /**
   * Execute confirmed CLI maintenance repair via POST /api/maintenance/repair/apply.
   * Authorization is the single-use dry-run proof; a backend or CLI rejection
   * rejects with an APIClientError (code + message) — never a success payload.
   */
  repairApply: async (req: MaintenanceRepairApplyRequest): Promise<MaintenanceRepairResponse> => {
    const raw = await apiClient.post('/maintenance/repair/apply', {
      issueId: req.issueId,
      confirmed: req.confirmed,
      dryRunProof: req.dryRunProof,
    });
    return parseMaintenanceData(MaintenanceRepairResponseSchema, raw, 'REPAIR_APPLY_FAILED');
  },
};
