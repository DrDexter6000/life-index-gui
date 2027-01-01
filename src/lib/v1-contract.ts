/**
 * CLI v2.0.0 / GUI 1.0 contract adapter SSOT.
 *
 * Pure normalization helpers bridging the generated `/api/v1/*` client payloads
 * (`src/api/generated.ts`) to GUI presentation models without duplicating
 * locator, timezone, backlink, or brief parsing across routes.
 */
import { stripTitleHeading } from './journal-heading';
import { countEntryWords } from './word-count';
import type {
  BriefData,
  MediaInspectData,
  ReaderDigestData,
  ReaderJournalData,
  SearchQueryResultEntry,
} from '@/api/generated';
import type {
  BacklinksStatus,
  EntryKind,
  JournalAttachment,
  JournalDetail,
  JournalSummary,
  LinkedEntryRef,
} from '@/lib/api-client';

const DIGEST_PATH_RE = /(?:^|\/)digest_(\d{4}-\d{2}-\d{2})(?:\.md)?$/i;
const DIGEST_ROUTE_RE = /^digest\/(\d{4}-\d{2}-\d{2})$/i;
const ISO_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function asStringArray(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((item) => item.length > 0);
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function asNumberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

// ── Real-time local timestamp & date helpers ──────────────────────────────

/**
 * Format a Date as RFC 3339 / ISO-8601 with the browser's real local timezone
 * offset (e.g. `2026-12-22T15:30:00+08:00`), never stripping to UTC `Z` unless
 * the local offset is actually UTC+00:00.
 */
export function formatLocalIsoTimestamp(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');

  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absMinutes = Math.abs(offsetMinutes);
  const offsetHours = String(Math.floor(absMinutes / 60)).padStart(2, '0');
  const offsetMins = String(absMinutes % 60).padStart(2, '0');

  return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}${sign}${offsetHours}:${offsetMins}`;
}

/** Format a Date as `YYYY-MM-DD` in the user's local timezone. */
export function formatLocalArchiveDate(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Generate a stable client-side idempotency message ID for mobile capture. */
export function createCaptureMessageId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const randomPart = Math.random().toString(16).slice(2, 10);
  return `gui-${Date.now().toString(16)}-${randomPart}`;
}

// ── Entry locator & routing SSOT ──────────────────────────────────────────

export function normalizeEntryKind(raw: unknown): EntryKind | undefined {
  if (raw === 'fragment' || raw === 'journal' || raw === 'digest') return raw;
  return undefined;
}

export function extractDateFromDigestLocator(value: string): string | null {
  const trimmed = value.replace(/\\/g, '/').trim();
  const digestMatch = DIGEST_PATH_RE.exec(trimmed);
  if (digestMatch) return digestMatch[1];
  const routeMatch = DIGEST_ROUTE_RE.exec(trimmed);
  if (routeMatch) return routeMatch[1];
  return null;
}

export function isDigestLocator(value: string): boolean {
  return extractDateFromDigestLocator(value) !== null;
}

/**
 * Convert a CLI `rel_path` (e.g. `Journals/2026/12/life-index_2026-12-21_001.md`)
 * into the clean journal-store subpath (`2026/12/life-index_2026-12-21_001`) used
 * by GUI routes and `PUT /api/v1/journals/{journal_id}` / `/confirm`.
 */
export function toJournalStoreSubpath(relPathOrRouteId: string): string {
  let normalized = relPathOrRouteId.replace(/\\/g, '/').trim();
  while (normalized.startsWith('/')) normalized = normalized.slice(1);
  if (/^journals\//i.test(normalized)) {
    normalized = normalized.slice('Journals/'.length);
  }
  if (/\.md$/i.test(normalized)) {
    normalized = normalized.slice(0, -'.md'.length);
  }
  return normalized;
}

/**
 * Canonicalize any journal/fragment archive rel_path or GUI route id into
 * `Journals/...md` with POSIX slashes and no leading `./`.
 */
export function toCanonicalJournalRelPath(relPathOrRouteId: string): string {
  let normalized = relPathOrRouteId.replace(/\\/g, '/').trim().replace(/\/+/g, '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  while (normalized.startsWith('/')) normalized = normalized.slice(1);
  if (!normalized) return '';
  if (/^journals\//i.test(normalized)) {
    normalized = `Journals/${normalized.slice('journals/'.length)}`;
  } else {
    normalized = `Journals/${normalized}`;
  }
  if (/\.md$/i.test(normalized)) {
    normalized = `${normalized.slice(0, -3)}.md`;
  } else {
    normalized = `${normalized}.md`;
  }
  return normalized;
}

/** Case-insensitive canonical key for matching archive rel_paths across CLI/GUI payloads. */
export function archiveRelPathKey(raw: string): string {
  return toCanonicalJournalRelPath(raw).toLowerCase();
}

/** Convert an entry locator (`rel_path` preferred, fallback `id`) into a route ID. */
export function toJournalRouteId(locator: {
  rel_path?: string | null;
  relPath?: string | null;
  id?: string | null;
  date?: string | null;
  entryKind?: EntryKind | string | null;
  entry_kind?: EntryKind | string | null;
}): string {
  const relPath = asNonEmptyString(locator.rel_path) ?? asNonEmptyString(locator.relPath);
  const kind = normalizeEntryKind(locator.entryKind ?? locator.entry_kind);

  if (kind === 'digest' || (relPath && isDigestLocator(relPath))) {
    const digestDate =
      (relPath ? extractDateFromDigestLocator(relPath) : null)
      ?? asNonEmptyString(locator.date)?.match(ISO_DATE_PREFIX_RE)?.[1]
      ?? asNonEmptyString(locator.id);
    if (digestDate) {
      return `digest/${digestDate}`;
    }
  }

  if (relPath) {
    return toJournalStoreSubpath(relPath);
  }
  return asNonEmptyString(locator.id) ?? '';
}

/** Build a canonical in-app href for any journal, fragment, or digest entry. */
export function buildEntryHref(entry: {
  id?: string | null;
  rel_path?: string | null;
  relPath?: string | null;
  date?: string | null;
  entryKind?: EntryKind | string | null;
  entry_kind?: EntryKind | string | null;
}): string {
  const relPath = asNonEmptyString(entry.rel_path) ?? asNonEmptyString(entry.relPath);
  const kind = normalizeEntryKind(entry.entryKind ?? entry.entry_kind);
  const digestDate =
    (relPath ? extractDateFromDigestLocator(relPath) : null)
    ?? (entry.id ? extractDateFromDigestLocator(entry.id) : null)
    ?? (kind === 'digest' ? asNonEmptyString(entry.date)?.match(ISO_DATE_PREFIX_RE)?.[1] ?? null : null);

  if (kind === 'digest' || digestDate) {
    const dateToken = digestDate ?? asNonEmptyString(entry.id) ?? '';
    return `/journal/digest/${encodeURIComponent(dateToken)}?kind=digest&date=${encodeURIComponent(dateToken)}`;
  }

  const routeId = toJournalRouteId(entry);
  return `/journal/${routeId}`;
}

/**
 * Decide whether a `/journal/*` route parameter addresses a digest, a `rel_path`,
 * or a bare 32-hex `entry_id` (returned by `POST /api/v1/journals`).
 */
export function parseJournalRouteLocator(
  routeId: string,
  searchParams?: URLSearchParams | null,
):
  | { kind: 'digest'; date?: string; digest_id?: string }
  | { kind: 'entry'; rel_path: string }
  | { kind: 'entry'; entry_id: string } {
  const requestedKind = searchParams?.get('kind');
  const requestedDate = asNonEmptyString(searchParams?.get('date'));
  const digestDate = requestedDate ?? extractDateFromDigestLocator(routeId);

  if (requestedKind === 'digest' || digestDate) {
    if (digestDate && ISO_DATE_PREFIX_RE.test(digestDate)) {
      return { kind: 'digest', date: digestDate.slice(0, 10) };
    }
    return { kind: 'digest', digest_id: routeId };
  }

  const cleaned = routeId.replace(/\\/g, '/').trim();
  if (cleaned.includes('/') || cleaned.endsWith('.md')) {
    const subpath = toJournalStoreSubpath(cleaned);
    return { kind: 'entry', rel_path: `Journals/${subpath}.md` };
  }

  return { kind: 'entry', entry_id: cleaned };
}

// ── Attachment normalization ──────────────────────────────────────────────

function inferContentType(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.heic')) return 'image/heic';
  if (lower.endsWith('.heif')) return 'image/heif';
  if (lower.endsWith('.mp4')) return 'video/mp4';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  return 'application/octet-stream';
}

function normalizeAttachments(raw: unknown): JournalAttachment[] {
  if (!Array.isArray(raw)) return [];
  const result: JournalAttachment[] = [];

  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) {
      const relPath = item.trim();
      const filename = relPath.split('/').pop() ?? relPath;
      result.push({
        relPath,
        filename,
        contentType: inferContentType(filename),
        sizeBytes: null,
      });
      continue;
    }
    if (!isRecord(item)) continue;
    const relPath =
      asNonEmptyString(item.rel_path)
      ?? asNonEmptyString(item.relPath)
      ?? asNonEmptyString(item.path);
    if (!relPath) continue;
    const filename =
      asNonEmptyString(item.filename)
      ?? asNonEmptyString(item.original_name)
      ?? relPath.split('/').pop()
      ?? relPath;
    const contentType =
      asNonEmptyString(item.content_type)
      ?? asNonEmptyString(item.contentType)
      ?? inferContentType(filename);
    const sizeBytes = asNumberOrNull(item.size ?? item.size_bytes ?? item.sizeBytes);
    result.push({ relPath, filename, contentType, sizeBytes });
  }

  return result;
}

// ── Linked entries & strict 3-state backlinks ─────────────────────────────

function parseLinkedEntryRef(item: unknown): LinkedEntryRef | null {
  if (typeof item === 'string' && item.trim().length > 0) {
    const raw = item.trim();
    const digestDate = extractDateFromDigestLocator(raw);
    if (digestDate) {
      return {
        id: `digest/${digestDate}`,
        relPath: raw,
        title: `Digest · ${digestDate}`,
        date: digestDate,
        entryKind: 'digest',
      };
    }
    const routeId = toJournalStoreSubpath(raw);
    const dateMatch = raw.match(/(\d{4}-\d{2}-\d{2})/);
    const fallbackTitle = routeId.split('/').pop() ?? routeId;
    return {
      id: routeId,
      relPath: raw,
      title: fallbackTitle,
      date: dateMatch?.[1],
      entryKind: 'journal',
    };
  }
  if (!isRecord(item)) return null;
  const relPath =
    asNonEmptyString(item.rel_path)
    ?? asNonEmptyString(item.relPath)
    ?? asNonEmptyString(item.path);
  const rawId = asNonEmptyString(item.id) ?? asNonEmptyString(item.digest_id);
  const date =
    asNonEmptyString(item.date)?.match(ISO_DATE_PREFIX_RE)?.[1]
    ?? relPath?.match(/(\d{4}-\d{2}-\d{2})/)?.[1];
  const entryKind =
    normalizeEntryKind(item.entry_kind ?? item.entryKind)
    ?? (relPath && isDigestLocator(relPath) ? 'digest' : undefined);
  const routeId = toJournalRouteId({
    rel_path: relPath,
    id: rawId,
    date,
    entryKind,
  });
  if (!routeId) return null;
  const title =
    asNonEmptyString(item.title)
    ?? asNonEmptyString(item.display_label)
    ?? (entryKind === 'digest' && date ? `Digest · ${date}` : routeId.split('/').pop() ?? routeId);

  return {
    id: routeId,
    relPath: relPath ?? undefined,
    title,
    date,
    entryKind,
  };
}

function normalizeLinkedEntryList(raw: unknown): LinkedEntryRef[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(parseLinkedEntryRef)
    .filter((entry): entry is LinkedEntryRef => entry !== null);
}

/**
 * Map CLI `backlink_state` + native `backlinked_by_items` / raw `backlinked_by`
 * into strict 3-state UI status.
 * NEVER coerces `null` / `index_missing` into `'empty'`.
 */
export function resolveBacklinksState(
  rawBacklinkedBy: unknown,
  backendBacklinkState: unknown,
  relationIndexStatus?: unknown,
  rawBacklinkedByItems?: unknown,
): { status: BacklinksStatus; items: LinkedEntryRef[] } {
  if (
    backendBacklinkState === 'index_missing'
    || relationIndexStatus === 'missing'
    || relationIndexStatus === 'unavailable'
    || rawBacklinkedByItems === null
    || (rawBacklinkedByItems === undefined && rawBacklinkedBy === null)
  ) {
    return { status: 'unindexed', items: [] };
  }
  const source = Array.isArray(rawBacklinkedByItems)
    ? rawBacklinkedByItems
    : rawBacklinkedBy;
  if (Array.isArray(source)) {
    const items = normalizeLinkedEntryList(source);
    return {
      status: items.length > 0 ? 'resolved' : 'empty',
      items,
    };
  }
  return { status: 'unindexed', items: [] };
}

// ── Reader Journal & Digest normalizers ───────────────────────────────────

export function normalizeReaderJournal(raw: ReaderJournalData): JournalDetail {
  const metadata = isRecord(raw.metadata) ? raw.metadata : {};
  const relPath = asNonEmptyString(raw.rel_path) ?? asNonEmptyString(metadata.rel_path);
  const rawId = asNonEmptyString(raw.id) ?? asNonEmptyString(metadata.id);
  const entryKind = normalizeEntryKind(raw.entry_kind ?? metadata.kind) ?? 'journal';

  const dateRaw =
    asNonEmptyString(raw.date)
    ?? asNonEmptyString(metadata.date)
    ?? asNonEmptyString(metadata.expressed_at)
    ?? '';
  const date = dateRaw.match(ISO_DATE_PREFIX_RE)?.[1] ?? dateRaw;

  const content = typeof raw.content === 'string' ? raw.content : '';
  const title =
    asNonEmptyString(raw.title)
    ?? asNonEmptyString(metadata.title)
    ?? asNonEmptyString(raw.display_label)
    ?? (entryKind === 'fragment' && content.trim() ? content.trim().slice(0, 48) : date || 'Untitled');

  const backlinks = resolveBacklinksState(
    raw.backlinked_by,
    raw.backlink_state,
    raw.relation_index_status,
    raw.backlinked_by_items,
  );

  // Same text and rule as the editor: the CLI's own count includes the title line.
  const wordCount = content
    ? countEntryWords(stripTitleHeading(content, title).body)
    : asNumberOrNull(raw.word_count ?? raw.wordCount) ?? 0;

  const rawRelated = raw.related_entries ?? metadata.related_entries;
  const relatedEntries = asStringArray(rawRelated);

  return {
    id: toJournalRouteId({ rel_path: relPath, id: rawId, date, entryKind }),
    entryId: rawId ?? undefined,
    relPath: relPath ?? undefined,
    title,
    date,
    content,
    abstract: asNonEmptyString(raw.abstract) ?? asNonEmptyString(metadata.abstract) ?? asNonEmptyString(metadata.summary),
    topics: asStringArray(raw.topics ?? metadata.topic ?? metadata.topics),
    moods: asStringArray(raw.moods ?? metadata.mood ?? metadata.moods),
    people: asStringArray(raw.people ?? metadata.people),
    tags: asStringArray(raw.tags ?? metadata.tags),
    location: asNonEmptyString(raw.location) ?? asNonEmptyString(metadata.location),
    weather: asNonEmptyString(raw.weather) ?? asNonEmptyString(metadata.weather),
    project: asNonEmptyString(raw.project) ?? asNonEmptyString(metadata.project),
    links: asStringArray(raw.links ?? metadata.links),
    wordCount,
    attachments: normalizeAttachments(raw.attachments ?? metadata.attachments),
    entryKind,
    backlinkedBy: backlinks.items,
    backlinksStatus: backlinks.status,
    relatedEntries,
    relatedEntryRefs: normalizeLinkedEntryList(raw.related_entries_items),
    deletedRelatedEntries: asStringArray(raw.deleted_related_entries),
    sourceFragments: [],
  };
}

export function normalizeReaderDigest(raw: ReaderDigestData): JournalDetail {
  const digest = isRecord(raw.digest) ? raw.digest : raw;
  const descriptive = isRecord(digest.descriptive) ? digest.descriptive : {};
  const metadata = isRecord(digest.metadata)
    ? digest.metadata
    : isRecord(raw.metadata)
      ? raw.metadata
      : {};
  const dateRaw =
    asNonEmptyString(digest.date)
    ?? asNonEmptyString(raw.date)
    ?? asNonEmptyString(metadata.date)
    ?? '';
  const date = dateRaw.match(ISO_DATE_PREFIX_RE)?.[1] ?? dateRaw;
  const relPath =
    asNonEmptyString(digest.rel_path)
    ?? asNonEmptyString(raw.rel_path)
    ?? asNonEmptyString(metadata.rel_path);
  const digestId =
    asNonEmptyString(digest.id)
    ?? asNonEmptyString(digest.digest_id)
    ?? asNonEmptyString(raw.digest_id)
    ?? asNonEmptyString(raw.id);
  const content =
    (typeof digest.body === 'string' && digest.body)
    || (typeof digest.content === 'string' && digest.content)
    || (typeof raw.content === 'string' && raw.content)
    || (typeof raw.body === 'string' && raw.body)
    || (typeof raw.markdown === 'string' && raw.markdown)
    || (typeof descriptive.abstract === 'string' && descriptive.abstract)
    || (typeof raw.summary === 'string' && raw.summary)
    || '';

  const title =
    asNonEmptyString(descriptive.title)
    ?? asNonEmptyString(digest.title)
    ?? asNonEmptyString(raw.title)
    ?? asNonEmptyString(metadata.title)
    ?? (date ? `Digest · ${date}` : 'Nightly Digest');

  const sourceFragments = normalizeLinkedEntryList(
    raw.source_items
    ?? digest.inputs
    ?? raw.source_fragments
    ?? raw.sources
    ?? metadata.source_fragments
    ?? metadata.sources,
  );
  const rawRelated =
    digest.related_entries
    ?? raw.related_entries
    ?? metadata.related_entries
    ?? raw.links;
  const relatedEntries = asStringArray(rawRelated);
  const backlinks = resolveBacklinksState(
    raw.backlinked_by !== undefined ? raw.backlinked_by : digest.backlinked_by,
    raw.backlink_state !== undefined ? raw.backlink_state : digest.backlink_state,
    raw.relation_index_status !== undefined ? raw.relation_index_status : digest.relation_index_status,
    raw.backlinked_by_items !== undefined ? raw.backlinked_by_items : digest.backlinked_by_items,
  );

  return {
    id: date ? `digest/${date}` : (digestId ?? 'digest'),
    entryId: digestId ?? undefined,
    relPath: relPath ?? undefined,
    title,
    date,
    content,
    abstract:
      asNonEmptyString(descriptive.abstract)
      ?? asNonEmptyString(digest.abstract)
      ?? asNonEmptyString(raw.abstract)
      ?? asNonEmptyString(raw.summary)
      ?? asNonEmptyString(metadata.abstract),
    topics: asStringArray(
      descriptive.topic ?? descriptive.topics ?? digest.topics ?? raw.topics ?? metadata.topic ?? metadata.topics,
    ),
    moods: asStringArray(
      descriptive.mood ?? descriptive.moods ?? digest.moods ?? raw.moods ?? metadata.mood ?? metadata.moods,
    ),
    people: asStringArray(
      descriptive.people ?? digest.people ?? raw.people ?? metadata.people,
    ),
    tags: asStringArray(
      descriptive.tags ?? digest.tags ?? raw.tags ?? metadata.tags,
    ),
    location:
      asNonEmptyString(descriptive.location)
      ?? asNonEmptyString(digest.location)
      ?? asNonEmptyString(raw.location)
      ?? asNonEmptyString(metadata.location),
    weather:
      asNonEmptyString(descriptive.weather)
      ?? asNonEmptyString(digest.weather)
      ?? asNonEmptyString(raw.weather)
      ?? asNonEmptyString(metadata.weather),
    project:
      asNonEmptyString(descriptive.project)
      ?? asNonEmptyString(digest.project)
      ?? asNonEmptyString(raw.project)
      ?? asNonEmptyString(metadata.project),
    links: asStringArray(metadata.links),
    wordCount: countEntryWords(stripTitleHeading(content, title).body),
    attachments: normalizeAttachments(digest.attachments ?? raw.attachments ?? metadata.attachments),
    entryKind: 'digest',
    backlinkedBy: backlinks.items,
    backlinksStatus: backlinks.status,
    sourceFragments,
    relatedEntries,
    relatedEntryRefs: normalizeLinkedEntryList(raw.related_entries_items),
    deletedRelatedEntries: asStringArray(
      digest.deleted_related_entries ?? raw.deleted_related_entries,
    ),
    digestRevision:
      asNumberOrNull(digest.revision ?? raw.displayed_revision ?? raw.revision ?? metadata.revision)
      ?? undefined,
    digestFileSha256:
      asNonEmptyString(digest.file_sha256)
      ?? asNonEmptyString(raw.file_sha256)
      ?? asNonEmptyString(raw.sha256)
      ?? undefined,
  };
}

export function normalizeDigestListItem(raw: unknown): JournalSummary | null {
  if (!isRecord(raw)) return null;
  const relPath = asNonEmptyString(raw.rel_path);
  const dateRaw = asNonEmptyString(raw.date) ?? '';
  const date = dateRaw.match(ISO_DATE_PREFIX_RE)?.[1] ?? dateRaw;
  const digestId = asNonEmptyString(raw.digest_id) ?? asNonEmptyString(raw.id);
  const routeId = toJournalRouteId({
    rel_path: relPath,
    id: digestId,
    date,
    entryKind: 'digest',
  }) || (date ? `digest/${date}` : digestId ?? '');
  if (!routeId) return null;
  const title =
    asNonEmptyString(raw.display_label)
    ?? asNonEmptyString(raw.title)
    ?? (date ? `Digest · ${date}` : routeId);
  const abstract = asNonEmptyString(raw.abstract);
  const rawExcerpt = (asNonEmptyString(raw.excerpt) ?? abstract ?? '').slice(0, 160).trim();
  const excerpt = rawExcerpt && rawExcerpt !== title ? rawExcerpt : '';
  return {
    id: routeId,
    relPath: relPath ?? undefined,
    title,
    date,
    abstract,
    excerpt,
    topics: [],
    moods: [],
    people: [],
    tags: [],
    location: null,
    project: null,
    entryKind: 'digest',
  };
}

export interface DeletedEntryItem {
  id: string;
  relPath: string;
  title: string;
  date: string;
  entryKind: EntryKind;
  deletedAt: string | null;
}

export function normalizeDeletedEntryItem(raw: unknown): DeletedEntryItem | null {
  if (!isRecord(raw)) return null;
  const relPath = asNonEmptyString(raw.rel_path);
  if (!relPath) return null;
  const rawId = asNonEmptyString(raw.id);
  const dateRaw = asNonEmptyString(raw.date) ?? '';
  const date = dateRaw.match(ISO_DATE_PREFIX_RE)?.[1] ?? dateRaw;
  const entryKind = normalizeEntryKind(raw.entry_kind) ?? 'journal';
  const routeId = toJournalRouteId({
    rel_path: relPath,
    id: rawId,
    date,
    entryKind,
  });
  const title =
    asNonEmptyString(raw.display_label)
    ?? asNonEmptyString(raw.title)
    ?? relPath.split('/').pop()?.replace(/\.md$/i, '')
    ?? relPath;
  return {
    id: routeId || relPath,
    relPath,
    title,
    date,
    entryKind,
    deletedAt: asNonEmptyString(raw.deleted_at),
  };
}

// ── Search compact entry normalizer ───────────────────────────────────────

/** Excerpts are shown as plain text, so Markdown markers would leak literally. */
export function stripMarkdownMarkers(text: string): string {
  return text
    .replace(/(^|\s)#{1,6}\s+/g, '$1')
    .replace(/(^|\n)\s*>\s?/g, '$1')
    // Tables: drop the |---|---| row (it may be cut short, or already on one line), then the cell borders.
    .replace(/[|｜]\s*:?-+:?(?=\s*(?:[|｜]|$|\n|\.{3}|…))/g, ' ')
    .replace(/(^|\n)[ \t]*-{3,}[ \t]*(?=\n|$)/g, '$1')
    .replace(/\s*[|｜]\s*/g, ' ')
    .replace(/\*\*|__/g, '')
    .replace(/`+/g, '')
    .trim();
}

/**
 * One line of plain prose from a CLI snippet, without the title the card already shows.
 * CLI v2.1.0 snippets are lossless (TOKENIZER_VERSION=3), so the author's spacing is
 * kept verbatim: only `<mark>` tags, the title heading and Markdown markers go.
 */
function cleanSearchSnippet(raw: string, title: string): string {
  const { body } = stripTitleHeading(raw.replace(/<\/?mark>/gi, ''), title);
  return stripMarkdownMarkers(body).replace(/\s+/g, ' ');
}

export function normalizeSearchEntry(raw: SearchQueryResultEntry): JournalSummary {
  const relPath = asNonEmptyString(raw.rel_path);
  const rawId = asNonEmptyString(raw.id);
  const entryKind =
    normalizeEntryKind(raw.entry_kind)
    ?? (relPath && isDigestLocator(relPath) ? 'digest' : 'journal');
  const dateRaw = asNonEmptyString(raw.date) ?? '';
  const date = dateRaw.match(ISO_DATE_PREFIX_RE)?.[1] ?? dateRaw;
  const routeId = toJournalRouteId({
    rel_path: relPath,
    id: rawId,
    date,
    entryKind,
  });
  const rawSnippet = asNonEmptyString(raw.snippet);
  const abstract = asNonEmptyString(raw.abstract);
  const displayLabel = asNonEmptyString(raw.display_label);
  const snippet = rawSnippet
    ? cleanSearchSnippet(rawSnippet, asNonEmptyString(raw.title) ?? displayLabel ?? '') || null
    : null;
  const title =
    asNonEmptyString(raw.title)
    ?? displayLabel
    ?? abstract?.slice(0, 48)
    ?? snippet?.slice(0, 48)
    ?? routeId;
  const rawExcerpt = (snippet ?? abstract ?? '').slice(0, 140).trim();
  const excerpt = rawExcerpt && rawExcerpt !== title ? rawExcerpt : '';

  return {
    id: routeId,
    relPath: relPath ?? undefined,
    title,
    date,
    abstract,
    excerpt,
    topics: asStringArray(raw.topics),
    moods: asStringArray(raw.moods),
    people: asStringArray(raw.people),
    tags: asStringArray(raw.tags),
    location: asNonEmptyString(raw.location),
    project: asNonEmptyString(raw.project),
    entryKind,
    attachmentCount:
      typeof raw.attachment_count === 'number'
      && Number.isInteger(raw.attachment_count)
      && raw.attachment_count >= 0
        ? raw.attachment_count
        : undefined,
    matchLevel: asNonEmptyString(raw.match_level) ?? undefined,
    confidence:
      typeof raw.confidence === 'number' && Number.isFinite(raw.confidence)
        ? raw.confidence
        : asNonEmptyString(raw.confidence) ?? undefined,
    matchedWordings: Array.isArray(raw.matched_wordings) ? asStringArray(raw.matched_wordings) : undefined,
    matchedIn: Array.isArray(raw.matched_in) ? asStringArray(raw.matched_in) : undefined,
  };
}

// ── Media Inspect (m18.attachment-inspect.v1) normalizer ──────────────────

export interface NormalizedMediaInspect {
  filename: string | null;
  sizeBytes: number | null;
  contentType: string | null;
  width: number | null;
  height: number | null;
  format: string | null;
  hasExif: boolean;
  captureTimeIso: string | null;
  timezoneAuthority: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  gps: { latitude: number; longitude: number; altitude: number | null } | null;
  warnings: string[];
}

export function normalizeMediaInspect(raw: MediaInspectData): NormalizedMediaInspect {
  const file = isRecord(raw.file) ? raw.file : {};
  const image = isRecord(raw.image) ? raw.image : {};
  const exif = isRecord(raw.exif) ? raw.exif : {};
  const gpsRaw = isRecord(exif.gps) ? exif.gps : null;
  const lat = gpsRaw ? asNumberOrNull(gpsRaw.latitude ?? gpsRaw.lat) : null;
  const lon = gpsRaw ? asNumberOrNull(gpsRaw.longitude ?? gpsRaw.lon) : null;
  const alt = gpsRaw ? asNumberOrNull(gpsRaw.altitude ?? gpsRaw.alt) : null;

  return {
    filename: asNonEmptyString(file.filename ?? file.name),
    sizeBytes: asNumberOrNull(file.size ?? file.size_bytes),
    contentType: asNonEmptyString(file.content_type ?? file.mime_type),
    width: asNumberOrNull(image.width),
    height: asNumberOrNull(image.height),
    format: asNonEmptyString(image.format),
    hasExif: Boolean(exif.has_exif),
    captureTimeIso: asNonEmptyString(exif.capture_time_iso ?? exif.datetime_original),
    timezoneAuthority: asNonEmptyString(exif.timezone_authority),
    cameraMake: asNonEmptyString(exif.camera_make ?? exif.make),
    cameraModel: asNonEmptyString(exif.camera_model ?? exif.model),
    gps: lat !== null && lon !== null ? { latitude: lat, longitude: lon, altitude: alt } : null,
    warnings: asStringArray(raw.warnings),
  };
}

// ── Brief (brief.v1) normalizer ───────────────────────────────────────────

export interface BriefOnThisDayItem {
  id: string;
  href: string;
  title: string;
  excerpt: string | null;
  date: string;
  year: string;
  monthAbbr: string;
  day: string;
  entryKind: EntryKind;
  location: string | null;
  moods: string[];
}

export interface NormalizedBriefView {
  date: string | null;
  onThisDay: BriefOnThisDayItem[];
  ingestedTodayCount: number | null;
  recentlyTouchedDigests: string[];
  recent7DayDates: Set<string>;
  recent7DayCounts: Map<string, number>;
  recent7DayEntryCount: number | null;
  incompleteSections: string[];
  unreadableCount: number;
}

export function normalizeBriefView(raw: BriefData): NormalizedBriefView {
  const calendar = isRecord(raw.calendar) ? raw.calendar : {};
  const digestStatus = isRecord(raw.digest_status) ? raw.digest_status : {};
  const recent7 = isRecord(raw.recent_7_days) ? raw.recent_7_days : {};
  const onThisDaySection = isRecord(raw.on_this_day) ? raw.on_this_day : {};
  const archiveActivity = isRecord(raw.archive_activity) ? raw.archive_activity : {};

  const rawOtdItems = Array.isArray(onThisDaySection.matches)
    ? onThisDaySection.matches
    : Array.isArray(onThisDaySection.items)
      ? onThisDaySection.items
      : Array.isArray(onThisDaySection.entries)
        ? onThisDaySection.entries
        : [];

  const onThisDay: BriefOnThisDayItem[] = [];
  for (const item of rawOtdItems) {
    if (!isRecord(item)) continue;
    const relPath = asNonEmptyString(item.rel_path) ?? asNonEmptyString(item.path);
    const id = asNonEmptyString(item.id);
    const dateRaw = asNonEmptyString(item.date) ?? '';
    const date = dateRaw.match(ISO_DATE_PREFIX_RE)?.[1] ?? dateRaw;
    const entryKind =
      normalizeEntryKind(item.entry_kind)
      ?? (relPath && isDigestLocator(relPath) ? 'digest' : 'journal');
    const parsedDate = date ? new Date(`${date}T12:00:00`) : null;
    const validDate = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null;
    const href = buildEntryHref({ id, rel_path: relPath, date, entryKind });
    const routeId = toJournalRouteId({ id, rel_path: relPath, date, entryKind }) || href;
    const title =
      asNonEmptyString(item.title)
      ?? asNonEmptyString(item.display_label)
      ?? asNonEmptyString(item.snippet)?.slice(0, 48)
      ?? routeId;

    onThisDay.push({
      id: routeId,
      href,
      title,
      excerpt: asNonEmptyString(item.abstract) ?? asNonEmptyString(item.snippet) ?? asNonEmptyString(item.summary),
      date,
      year: validDate ? String(validDate.getFullYear()) : date.slice(0, 4),
      monthAbbr: validDate ? validDate.toLocaleString('en', { month: 'short' }).toUpperCase() : '',
      day: validDate ? String(validDate.getDate()).padStart(2, '0') : date.slice(8, 10),
      entryKind,
      location: asNonEmptyString(item.location),
      moods: asStringArray(item.moods ?? item.mood),
    });
  }

  const recent7DayDates = new Set<string>();
  const recent7DayCounts = new Map<string, number>();
  const rawRecentItems = Array.isArray(recent7.items)
    ? recent7.items
    : Array.isArray(recent7.entries)
      ? recent7.entries
      : Array.isArray(recent7.days)
        ? recent7.days
        : [];
  for (const item of rawRecentItems) {
    if (typeof item === 'string') {
      const m = item.match(ISO_DATE_PREFIX_RE);
      if (m) {
        recent7DayDates.add(m[1]);
        recent7DayCounts.set(m[1], Math.max(recent7DayCounts.get(m[1]) ?? 0, 1));
      }
      continue;
    }
    if (!isRecord(item)) continue;
    const d = asNonEmptyString(item.date ?? item.day);
    const count = asNumberOrNull(item.count ?? item.entry_count);
    if (d && (count === null || count > 0)) {
      const m = d.match(ISO_DATE_PREFIX_RE);
      if (m) {
        recent7DayDates.add(m[1]);
        recent7DayCounts.set(
          m[1],
          count !== null ? count : (recent7DayCounts.get(m[1]) ?? 0) + 1,
        );
      }
    }
  }

  const digestDateCandidates: unknown[] = [
    ...(Array.isArray(digestStatus.recently_touched) ? digestStatus.recently_touched : []),
    ...(Array.isArray(digestStatus.backlog_pending_dates) ? digestStatus.backlog_pending_dates : []),
    ...(Array.isArray(digestStatus.stale_dates) ? digestStatus.stale_dates : []),
  ];
  const recentlyTouchedDigests = [...new Set(
    digestDateCandidates
      .map((entry) => {
        if (typeof entry === 'string') return entry;
        if (isRecord(entry)) {
          return asNonEmptyString(entry.date) ?? asNonEmptyString(entry.rel_path) ?? asNonEmptyString(entry.digest_id) ?? '';
        }
        return '';
      })
      .filter((s) => s.length > 0),
  )];

  const unreadableSets = [
    digestStatus.unreadable_paths,
    recent7.unreadable_paths,
    archiveActivity.unreadable_paths,
    onThisDaySection.unreadable_paths,
  ];
  const unreadableCount = unreadableSets.reduce<number>(
    (acc, list) => acc + (Array.isArray(list) ? list.length : 0),
    0,
  );

  return {
    date: asNonEmptyString(calendar.date),
    onThisDay,
    ingestedTodayCount: asNumberOrNull(digestStatus.ingested_today_count),
    recentlyTouchedDigests,
    recent7DayDates,
    recent7DayCounts,
    recent7DayEntryCount:
      asNumberOrNull(recent7.total_count ?? recent7.count)
      ?? (rawRecentItems.length > 0 ? rawRecentItems.length : null),
    incompleteSections: Array.isArray(raw.incomplete_sections) ? raw.incomplete_sections : [],
    unreadableCount,
  };
}
