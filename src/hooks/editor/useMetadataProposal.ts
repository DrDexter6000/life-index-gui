import { useCallback, useEffect, useRef, useState } from 'react';
import { useHostAgentHealth, useHostAgentMetadataProposal } from '@/hooks/useHostAgent';
import { useSettled } from '@/hooks/useSettled';
import { TITLE_MAX_LENGTH } from '@/lib/journal-heading';
import { AI_PLUS_FEATURE_ENABLES } from '@/lib/health-status';
import {
  isFilledTextEdited,
  isStillFilled,
  type FilledMetadata,
  type JournalMetadata,
} from '@/stores/journal-draft';

export type ProposalFieldValue = string | string[] | null | undefined;
export type ProposalField = {
  value?: ProposalFieldValue;
  field_source?: string;
  confidence?: number;
  rationale?: string;
  evidence_spans?: string[];
};
export type MetadataUnavailableEnvelope = {
  reason?: string | null;
  warnings?: string[];
  diagnostics?: unknown;
};
export type MetadataAgentStatus = 'ready' | 'extracting' | 'filled' | 'partial' | 'reviewed' | 'stale' | 'failed' | 'timeout' | 'offline';
export type ProposalTargetField = 'title' | 'abstract' | 'project' | 'topics' | 'moods' | 'people' | 'tags' | 'links';
export type ProposalFieldOutcome = 'filled' | 'preserved' | 'not-filled';
export type ProposalFieldStatus = ProposalFieldOutcome | 'stale';
export type NormalizedProposalValue = string | string[];
export type CachedMetadataProposal = {
  scope: string;
  contextIdentity: string;
  revisionIdentity: string;
  fields: Record<string, ProposalField>;
  baseValues: Record<ProposalTargetField, NormalizedProposalValue>;
  outcomes: Record<ProposalTargetField, ProposalFieldOutcome>;
  appliedTargets: ProposalTargetField[];
  responseWasFresh: boolean;
  requestId: string | null;
  requestedAt: number;
  savedAt: number;
};
export type MetadataProposalReview = {
  record: CachedMetadataProposal;
};

/** Lets typing finish before an open panel reads the text on its own. */
const AUTO_FILL_SETTLE_MS = 3000;

let metadataProposalSequence = 0;
let lastConsumedMetadataProposalKey: string | null = null;
const METADATA_PROPOSAL_CACHE_TTL_MS = 5 * 60 * 1000;
const metadataProposalCache = new Map<string, CachedMetadataProposal>();

const PROPOSAL_FIELD_TARGETS: Record<string, ProposalTargetField> = {
  title: 'title',
  abstract: 'abstract',
  project: 'project',
  topics: 'topics',
  moods: 'moods',
  people: 'people',
  tags: 'tags',
  links: 'links',
};
export const PROPOSAL_TARGET_FIELDS: readonly ProposalTargetField[] = [
  'title',
  'abstract',
  'project',
  'topics',
  'moods',
  'people',
  'tags',
  'links',
];
export const PROPOSAL_FIELD_LABEL_KEYS: Record<ProposalTargetField, string> = {
  title: 'titleLabel',
  abstract: 'abstractLabel',
  project: 'project',
  topics: 'topics',
  moods: 'moods',
  people: 'people',
  tags: 'tagsLabel',
  links: 'linksLabel',
};

export function formatProposalValue(value: ProposalFieldValue): string {
  if (Array.isArray(value)) return value.join(', ');
  return value ?? '';
}

export function formatDraftValue(value: NormalizedProposalValue): string {
  return Array.isArray(value) ? value.join(', ') : value;
}

export function parseListProposal(value: string): string[] {
  return value
    .split(/[,，、\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function proposalTargetField(fieldName: string): ProposalTargetField | null {
  return PROPOSAL_FIELD_TARGETS[fieldName] ?? null;
}

function proposalPatch(fieldName: string, field: ProposalField): Partial<JournalMetadata> {
  const target = proposalTargetField(fieldName);
  if (!target) return {};

  const value = normalizeProposalFieldValue(target, field.value);
  if (target === 'title') return { title: String(value) };
  if (target === 'abstract') return { abstract: String(value) };
  if (target === 'project') return { project: String(value) };
  if (target === 'topics') return { topics: Array.isArray(value) ? value : parseListProposal(value) };
  if (target === 'moods') return { moods: Array.isArray(value) ? value : parseListProposal(value) };
  if (target === 'people') return { people: Array.isArray(value) ? value : parseListProposal(value) };
  if (target === 'tags') return { tags: Array.isArray(value) ? value : parseListProposal(value) };
  if (target === 'links') return { links: Array.isArray(value) ? value : parseListProposal(value) };
  return {};
}

function normalizeProposalFieldValue(
  target: ProposalTargetField,
  value: ProposalFieldValue,
): NormalizedProposalValue {
  if (target === 'title' || target === 'abstract' || target === 'project') {
    return typeof value === 'string' ? value.trim() : '';
  }
  if (Array.isArray(value)) {
    return value.map((item) => item.trim()).filter(Boolean);
  }
  return parseListProposal(typeof value === 'string' ? value : '');
}

export function metadataFieldValue(metadata: JournalMetadata, target: ProposalTargetField): NormalizedProposalValue {
  if (target === 'title') return normalizeProposalFieldValue(target, metadata.title);
  if (target === 'abstract') return normalizeProposalFieldValue(target, metadata.abstract);
  if (target === 'project') return normalizeProposalFieldValue(target, metadata.project);
  if (target === 'topics') return normalizeProposalFieldValue(target, metadata.topics);
  if (target === 'moods') return normalizeProposalFieldValue(target, metadata.moods);
  if (target === 'people') return normalizeProposalFieldValue(target, metadata.people);
  if (target === 'tags') return normalizeProposalFieldValue(target, metadata.tags);
  return normalizeProposalFieldValue(target, metadata.links);
}

function proposalValuesEqual(left: NormalizedProposalValue | undefined, right: NormalizedProposalValue | undefined): boolean {
  return JSON.stringify(left ?? '') === JSON.stringify(right ?? '');
}

export function proposalValueIsEmpty(value: NormalizedProposalValue): boolean {
  return value.length === 0;
}

function proposalValueCanAutoFill(target: ProposalTargetField, value: NormalizedProposalValue): boolean {
  if (proposalValueIsEmpty(value)) return false;
  return target !== 'title' || (typeof value === 'string' && value.length <= TITLE_MAX_LENGTH);
}

export function snapshotFieldValues(metadata: JournalMetadata): Record<ProposalTargetField, NormalizedProposalValue> {
  return Object.fromEntries(
    PROPOSAL_TARGET_FIELDS.map((target) => [target, metadataFieldValue(metadata, target)]),
  ) as Record<ProposalTargetField, NormalizedProposalValue>;
}

/** The entry as the person left it: fields still holding filled-in values count as empty. */
export function withoutFilledValues(metadata: JournalMetadata, filled: FilledMetadata | null | undefined): JournalMetadata {
  const own = { ...metadata };
  for (const target of PROPOSAL_TARGET_FIELDS) {
    if (isStillFilled(metadata, filled, target)) {
      Object.assign(own, { [target]: Array.isArray(metadata[target]) ? [] : '' });
    }
  }
  return own;
}

export function evaluateMetadataProposal(
  fields: Record<string, ProposalField>,
  baseValues: Record<ProposalTargetField, NormalizedProposalValue>,
  metadata: JournalMetadata,
): {
  patch: Partial<JournalMetadata>;
  outcomes: Record<ProposalTargetField, ProposalFieldOutcome>;
} {
  const patch: Partial<JournalMetadata> = {};
  const outcomes = {} as Record<ProposalTargetField, ProposalFieldOutcome>;

  for (const target of PROPOSAL_TARGET_FIELDS) {
    const baseValue = baseValues[target];
    const currentValue = metadataFieldValue(metadata, target);
    const field = fields[target];
    const proposedValue = normalizeProposalFieldValue(target, field?.value);
    const baseWasEmpty = proposalValueIsEmpty(baseValue);
    const currentStillMatchesBase = proposalValuesEqual(currentValue, baseValue);

    if (field && baseWasEmpty && currentStillMatchesBase && proposalValueCanAutoFill(target, proposedValue)) {
      Object.assign(patch, proposalPatch(target, field));
      outcomes[target] = 'filled';
    } else if (!baseWasEmpty || !currentStillMatchesBase) {
      outcomes[target] = 'preserved';
    } else {
      outcomes[target] = 'not-filled';
    }
  }

  return { patch, outcomes };
}

function supportedProposalFields(fields: Record<string, ProposalField> | undefined): Record<string, ProposalField> {
  const entries = Object.entries(fields ?? {});
  // The API parser rejects unknown field keys before this component receives a
  // proposal.  Keep this defensive boundary all-or-nothing for direct callers
  // so an unexpected key can never be silently dropped beside valid fields.
  if (entries.some(([fieldName]) => !proposalTargetField(fieldName))) return {};

  const supported: Record<string, ProposalField> = {};
  for (const [fieldName, field] of entries) {
    if (!isValidProposalField(field)) continue;
    supported[fieldName] = field;
  }
  return supported;
}

function createMetadataProposalRequestId(): string {
  metadataProposalSequence += 1;
  return `metadata-proposal-${Date.now().toString(36)}-${metadataProposalSequence}`;
}

function metadataProposalDraft(metadata: JournalMetadata, draftContent: string) {
  return {
    title: metadata.title || '',
    content: draftContent,
    date: metadata.date,
    existing_metadata: {
      topic: metadata.topics || [],
      mood: metadata.moods || [],
      people: metadata.people || [],
      project: metadata.project || '',
      location: metadata.location || '',
      weather: metadata.weather || '',
      abstract: metadata.abstract || '',
      tags: metadata.tags || [],
      links: metadata.links || [],
    },
  };
}

function metadataProposalContext(metadata: JournalMetadata, draftContent: string) {
  return {
    content: draftContent,
    date: metadata.date,
  };
}

export function metadataProposalContextIdentity(metadata: JournalMetadata, draftContent: string): string {
  return JSON.stringify(metadataProposalContext(metadata, draftContent));
}

export function metadataProposalRevisionIdentity(metadata: JournalMetadata, draftContent: string): string {
  // Proposal-controlled fields are intentionally excluded. Accepting one field
  // must not stale independent sibling fields from the same request.
  return JSON.stringify({ context: metadataProposalContext(metadata, draftContent) });
}

export function metadataProposalCacheKey(record: Pick<CachedMetadataProposal, 'scope' | 'contextIdentity' | 'revisionIdentity'>): string {
  return JSON.stringify([record.scope, record.contextIdentity, record.revisionIdentity]);
}

function isValidProposalField(field: unknown): field is ProposalField {
  if (!field || typeof field !== 'object' || Array.isArray(field)) return false;
  const candidate = field as Record<string, unknown>;
  const value = candidate.value;
  if (!(value === undefined || value === null || typeof value === 'string'
    || (Array.isArray(value) && value.every((item) => typeof item === 'string')))) {
    return false;
  }
  if (candidate.field_source !== undefined && typeof candidate.field_source !== 'string') return false;
  if (candidate.confidence !== undefined
    && (typeof candidate.confidence !== 'number' || !Number.isFinite(candidate.confidence))) return false;
  if (candidate.rationale !== undefined && typeof candidate.rationale !== 'string') return false;
  if (candidate.evidence_spans !== undefined
    && (!Array.isArray(candidate.evidence_spans)
      || !candidate.evidence_spans.every((span) => typeof span === 'string'))) return false;
  return true;
}

function isValidNormalizedProposalValue(target: ProposalTargetField, value: unknown): value is NormalizedProposalValue {
  if (target === 'title' || target === 'abstract' || target === 'project') {
    return typeof value === 'string';
  }
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isValidCachedMetadataProposal(value: unknown): value is CachedMetadataProposal {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<CachedMetadataProposal>;
  if (typeof record.scope !== 'string' || typeof record.contextIdentity !== 'string'
    || typeof record.revisionIdentity !== 'string' || typeof record.requestId !== 'string' && record.requestId !== null
    || typeof record.requestedAt !== 'number' || !Number.isFinite(record.requestedAt)
    || typeof record.savedAt !== 'number' || !Number.isFinite(record.savedAt)
    || !record.fields || typeof record.fields !== 'object'
    || !record.outcomes || typeof record.outcomes !== 'object' || Array.isArray(record.outcomes)
    || !Array.isArray(record.appliedTargets)
    || !record.appliedTargets.every((target) => PROPOSAL_TARGET_FIELDS.includes(target))
    || typeof record.responseWasFresh !== 'boolean'
    || !record.baseValues || typeof record.baseValues !== 'object' || Array.isArray(record.baseValues)) return false;
  if (!PROPOSAL_TARGET_FIELDS.every((target) => (
    Object.prototype.hasOwnProperty.call(record.baseValues, target)
    && isValidNormalizedProposalValue(target, record.baseValues[target])
  ))) return false;
  if (!PROPOSAL_TARGET_FIELDS.every((target) => (
    record.outcomes?.[target] === 'filled'
    || record.outcomes?.[target] === 'preserved'
    || record.outcomes?.[target] === 'not-filled'
  ))) return false;
  return Object.entries(record.fields).every(([fieldName, field]) => Boolean(proposalTargetField(fieldName)) && isValidProposalField(field));
}

function purgeMetadataProposalCache(now = Date.now()): void {
  for (const [key, record] of metadataProposalCache.entries()) {
    if (!isValidCachedMetadataProposal(record) || metadataProposalExpired(record, now)) {
      metadataProposalCache.delete(key);
    }
  }
}

export function metadataProposalExpired(record: CachedMetadataProposal, now = Date.now()): boolean {
  return now - record.savedAt > METADATA_PROPOSAL_CACHE_TTL_MS || now < record.savedAt;
}

function writeMetadataProposalCache(record: CachedMetadataProposal): void {
  purgeMetadataProposalCache();
  // The drawer is single-owner for a document; replace-on-write keeps this
  // disposable cache bounded to exactly one proposal record globally.
  metadataProposalCache.clear();
  metadataProposalCache.set(metadataProposalCacheKey(record), record);
}

/** Drop the last proposal once its entry is saved or its metadata cleared. */
export function forgetMetadataProposal(): void {
  metadataProposalCache.clear();
}

function readMetadataProposalCache(scope: string): CachedMetadataProposal | null {
  purgeMetadataProposalCache();
  return Array.from(metadataProposalCache.values()).find((record) => record.scope === scope) ?? null;
}

function truncateDiagnostic(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > 180 ? `${trimmed.slice(0, 177)}...` : trimmed;
}

function formatTimingValue(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}s`;
  return `${Math.round(value)}ms`;
}

export function metadataTimingSummary(timings: unknown): string | null {
  if (!timings || typeof timings !== 'object') return null;
  const record = timings as Record<string, unknown>;
  const timingParts = [
    ['宿主', record.runtime_ms],
    ['解析', record.parse_ms],
    ['桥接', record.bridge_total_ms],
    ['后端', record.backend_relay_ms],
  ]
    .map(([label, value]) => {
      const formatted = formatTimingValue(value);
      return formatted ? `${label} ${formatted}` : null;
    })
    .filter((part): part is string => Boolean(part));

  return timingParts.length > 0 ? timingParts.join(' · ') : null;
}

function metadataDiagnosticSummary(diagnostics: unknown): string | null {
  if (!diagnostics || typeof diagnostics !== 'object') return null;
  const record = diagnostics as Record<string, unknown>;
  const parts: string[] = [];

  if (typeof record.stage === 'string' && record.stage.trim()) {
    parts.push(truncateDiagnostic(record.stage));
  }
  if (typeof record.returncode === 'number') {
    parts.push(`exit ${record.returncode}`);
  }
  if (record.timed_out === true) {
    parts.push('timeout');
  }
  if (typeof record.error === 'string' && record.error.trim()) {
    parts.push(truncateDiagnostic(record.error));
  }
  const timings = metadataTimingSummary(record.timings);
  if (timings) {
    parts.push(timings);
  }

  return parts.length > 0 ? parts.join(' · ') : null;
}

export function metadataUnavailableReason(proposal: MetadataUnavailableEnvelope): string {
  const reason = proposal.reason
    ?? proposal.warnings?.find((warning) => warning.trim())
    ?? 'host-agent-metadata-unavailable';
  const diagnostics = metadataDiagnosticSummary(proposal.diagnostics);
  return diagnostics ? `${reason} · ${diagnostics}` : reason;
}

function metadataDiagnosticNeedle(proposal: MetadataUnavailableEnvelope): string {
  const parts: string[] = [];
  if (proposal.reason) parts.push(proposal.reason);
  if (proposal.warnings?.length) parts.push(...proposal.warnings);
  const diagnostics = proposal.diagnostics;
  if (diagnostics && typeof diagnostics === 'object') {
    const record = diagnostics as Record<string, unknown>;
    for (const key of ['stage', 'error', 'error_type', 'returncode']) {
      const value = record[key];
      if (typeof value === 'string' || typeof value === 'number') parts.push(String(value));
    }
    if (record.timed_out === true) parts.push('runtime-timeout');
  }
  return parts.join(' ').toLowerCase();
}

export function metadataIssueStatus(proposal: MetadataUnavailableEnvelope): MetadataAgentStatus {
  const needle = metadataDiagnosticNeedle(proposal);
  if (needle.includes('runtime-timeout') || needle.includes('timed_out')) return 'timeout';
  if (needle.includes('runtime-failed') || needle.includes('parse') || needle.includes('relay')) return 'failed';
  if (needle.includes('unconfigured') || needle.includes('unavailable')) return 'offline';
  return 'failed';
}

export interface UseMetadataProposalOptions {
  metadata: JournalMetadata;
  draftContent: string;
  draftScope: string;
  filled: FilledMetadata | null | undefined;
  onUpdate: (metadata: Partial<JournalMetadata>) => void;
  onFill?: (values: Partial<JournalMetadata>, body?: string) => void;
  onFillingChange?: (filling: boolean) => void;
  /** The panel stays mounted while collapsed, so a running fill still lands. */
  open: boolean;
  autoFill: boolean;
  refillSignal: number;
  smartCapabilityAvailable: boolean;
  fieldScope: 'full' | 'import-review';
}

/**
 * Owns the AI metadata proposal state machine: scope/revision identity,
 * session cache, stale detection, preserve-user-fields auto-fill, fill-on-open,
 * refill expiration when the host is offline, and partial-success outcomes.
 */
export function useMetadataProposal({
  metadata,
  draftContent,
  draftScope,
  filled,
  onUpdate,
  onFill,
  onFillingChange,
  open,
  autoFill,
  refillSignal,
  smartCapabilityAvailable,
  fieldScope,
}: UseMetadataProposalOptions) {
  const isImportReviewScope = fieldScope === 'import-review';
  const [activeProposalRequestId, setActiveProposalRequestId] = useState<string | null>(null);
  const contextIdentity = metadataProposalContextIdentity(metadata, draftContent);
  const revisionIdentity = metadataProposalRevisionIdentity(metadata, draftContent);
  const [proposalReview, setProposalReview] = useState<MetadataProposalReview | null>(() => {
    const record = readMetadataProposalCache(draftScope);
    return record && { record };
  });
  const autoFillAttempted = useRef(false);
  const settledContent = useSettled(draftContent, AUTO_FILL_SETTLE_MS);
  const seenProposalKey = useRef<string | null>(null);
  const requestSnapshotById = useRef(new Map<string, {
    scope: string;
    contextIdentity: string;
    revisionIdentity: string;
    baseValues: Record<ProposalTargetField, NormalizedProposalValue>;
    filled: FilledMetadata | null;
    body: string;
    requestedAt: number;
  }>());

  const { data: hostAgentHealth, isPending: hostAgentAnswerPending } = useHostAgentHealth(!isImportReviewScope);
  const metadataProposal = useHostAgentMetadataProposal();

  const smartMetadataEnabled =
    !isImportReviewScope &&
    AI_PLUS_FEATURE_ENABLES.smartMetadata &&
    smartCapabilityAvailable;
  const smartMetadataReady = Boolean(
    smartMetadataEnabled
    && hostAgentHealth?.running === true
    && hostAgentHealth.ready === true
    && hostAgentHealth.degraded !== true,
  );

  const metadataProposalRequestId =
    typeof metadataProposal.data?.request_id === 'string' ? metadataProposal.data.request_id : null;
  const proposalBelongsToActiveRequest = !activeProposalRequestId
    || (metadataProposalRequestId != null && metadataProposalRequestId === activeProposalRequestId);
  const metadataIssueEnvelope: MetadataUnavailableEnvelope | null =
    proposalBelongsToActiveRequest
    && metadataProposal.data
    && Object.keys(metadataProposal.data.fields ?? {}).length === 0
    && !metadataProposal.isPending
      ? metadataProposal.data
      : metadataProposal.error
        ? { reason: metadataProposal.error.message, diagnostics: { error: metadataProposal.error.message } }
        : null;
  const metadataAgentIssueStatus = metadataIssueEnvelope ? metadataIssueStatus(metadataIssueEnvelope) : null;
  const metadataAgentCanRequest = smartMetadataReady && !metadataProposal.isPending;
  const metadataAgentHasDetails = Boolean(metadataIssueEnvelope || proposalReview);
  const metadataAgentDetailReason = metadataIssueEnvelope ? metadataUnavailableReason(metadataIssueEnvelope) : null;
  const metadataAgentTiming =
    metadataIssueEnvelope?.diagnostics && typeof metadataIssueEnvelope.diagnostics === 'object'
      ? metadataTimingSummary((metadataIssueEnvelope.diagnostics as Record<string, unknown>).timings)
      : null;

  const bodyEdited = filled?.body != null
    ? isFilledTextEdited(filled, draftContent)
    : Boolean(
      proposalReview
      && (!proposalReview.record.responseWasFresh
        || proposalReview.record.scope !== draftScope
        || proposalReview.record.contextIdentity !== contextIdentity
        || proposalReview.record.revisionIdentity !== revisionIdentity),
    );
  const proposalContextStale = Boolean(proposalReview) && bodyEdited;
  // Only what was proposed and is still empty. A field the text says nothing
  // about is not a gap, and listing it made a finished fill look like a failure.
  const unfilledProposalTargets = proposalReview && !proposalContextStale
    ? PROPOSAL_TARGET_FIELDS.filter((target) => (
      proposalValueIsEmpty(metadataFieldValue(metadata, target))
      && !proposalValueIsEmpty(normalizeProposalFieldValue(target, proposalReview.record.fields[target]?.value))
    ))
    : [];
  const appliedProposalCount = proposalReview && !proposalContextStale
    ? proposalReview.record.appliedTargets.length
    : 0;
  const metadataAgentStatus: MetadataAgentStatus = metadataProposal.isPending
    ? 'extracting'
    : metadataAgentIssueStatus
      ?? (bodyEdited && smartMetadataReady
        ? 'stale'
        : proposalReview
          ? appliedProposalCount > 0
            ? unfilledProposalTargets.length > 0 ? 'partial' : 'filled'
            : 'reviewed'
          : filled?.body != null
            ? 'filled'
            : smartMetadataReady ? 'ready' : 'offline');

  useEffect(() => {
    const record = readMetadataProposalCache(draftScope);
    setProposalReview((current) => {
      if (record) {
        if (current?.record.requestId === record.requestId && current.record.savedAt === record.savedAt) {
          return current;
        }
        return { record };
      }
      if (current && current.record.scope === draftScope) return current;
      return null;
    });
  }, [contextIdentity, draftScope, revisionIdentity]);

  const handleRequestProposal = useCallback(() => {
    if (!smartMetadataReady || metadataProposal.isPending) return;
    const ownMetadata = withoutFilledValues(metadata, filled);
    const requestId = createMetadataProposalRequestId();
    setActiveProposalRequestId(requestId);
    seenProposalKey.current = null;
    setProposalReview(null);
    requestSnapshotById.current.clear();
    requestSnapshotById.current.set(requestId, {
      scope: draftScope,
      contextIdentity,
      revisionIdentity,
      baseValues: snapshotFieldValues(ownMetadata),
      filled: filled ?? null,
      body: draftContent,
      requestedAt: Date.now(),
    });
    metadataProposal.mutate({
      request_id: requestId,
      draft: metadataProposalDraft(ownMetadata, draftContent),
      policy: { preserve_user_fields: true },
    });
  }, [contextIdentity, draftContent, draftScope, filled, metadata, metadataProposal, revisionIdentity, smartMetadataReady]);

  // Opening the panel is the request to fill it. Text written after opening is
  // read once it has settled; later edits only suggest filling again.
  useEffect(() => {
    if (!draftContent.trim()) setProposalReview(null);
    if (!open || !draftContent.trim()) {
      autoFillAttempted.current = false;
      return;
    }
    if (!autoFill || autoFillAttempted.current || filled?.body != null) return;
    if (!metadataAgentCanRequest || settledContent !== draftContent) return;
    autoFillAttempted.current = true;
    handleRequestProposal();
  }, [autoFill, draftContent, filled, handleRequestProposal, metadataAgentCanRequest, open, settledContent]);

  // A refill click counts only while the host could still take it. Once the
  // host has answered and cannot (offline, or a fill already running), the
  // click expires: it must not wait and send text written after the click
  // once the host comes back. Only the host's first answer is waited for, so
  // a click that opens the panel on a fresh page is not dropped.
  const refillHandled = useRef(0);
  useEffect(() => {
    if (refillHandled.current === refillSignal || hostAgentAnswerPending) return;
    refillHandled.current = refillSignal;
    if (metadataAgentCanRequest) handleRequestProposal();
  }, [handleRequestProposal, hostAgentAnswerPending, metadataAgentCanRequest, refillSignal]);

  useEffect(() => {
    onFillingChange?.(metadataProposal.isPending);
  }, [metadataProposal.isPending, onFillingChange]);

  useEffect(() => {
    if (isImportReviewScope) return;
    const proposal = metadataProposal.data;
    if (!proposal || proposal.mode !== 'PROPOSED') return;
    const proposalRequestId = typeof proposal.request_id === 'string' ? proposal.request_id : null;
    if (activeProposalRequestId && proposalRequestId !== activeProposalRequestId) return;

    const proposalKey = `${proposalRequestId ?? 'legacy'}:${JSON.stringify(proposal.fields ?? {})}`;
    if (seenProposalKey.current === proposalKey || lastConsumedMetadataProposalKey === proposalKey) return;

    const fields = supportedProposalFields(proposal.fields as Record<string, ProposalField>);
    if (Object.keys(fields).length === 0) return;

    const requestedAt = Date.now();
    const requestSnapshot = proposalRequestId ? requestSnapshotById.current.get(proposalRequestId) : undefined;
    if (proposalRequestId) requestSnapshotById.current.delete(proposalRequestId);
    const baseValues = requestSnapshot?.baseValues ?? snapshotFieldValues(metadata);
    const filledBefore = requestSnapshot?.filled ?? null;
    const recordScope = requestSnapshot?.scope ?? draftScope;
    const recordContextIdentity = requestSnapshot?.contextIdentity ?? contextIdentity;
    const recordRevisionIdentity = requestSnapshot?.revisionIdentity ?? revisionIdentity;
    const recordRequestedAt = requestSnapshot?.requestedAt ?? requestedAt;
    // Text edited while the AI was reading still gets the result; the panel then
    // suggests filling again instead of throwing the wait away.
    const canApply = recordScope === draftScope
      && Boolean(draftContent.trim())
      && requestedAt >= recordRequestedAt
      && requestedAt - recordRequestedAt <= METADATA_PROPOSAL_CACHE_TTL_MS;
    const requestContextIsFresh = canApply
      && recordContextIdentity === contextIdentity
      && recordRevisionIdentity === revisionIdentity;
    const evaluation = evaluateMetadataProposal(fields, baseValues, withoutFilledValues(metadata, filledBefore));
    const patch: Partial<JournalMetadata> = canApply ? evaluation.patch : {};
    if (canApply) {
      // Something the earlier text supported and the new text does not.
      for (const target of PROPOSAL_TARGET_FIELDS) {
        if (evaluation.outcomes[target] !== 'not-filled' || !isStillFilled(metadata, filledBefore, target)) continue;
        if (!proposalValueIsEmpty(normalizeProposalFieldValue(target, fields[target]?.value))) continue;
        Object.assign(patch, { [target]: Array.isArray(metadata[target]) ? [] : '' });
      }
    }
    const appliedTargets = canApply
      ? PROPOSAL_TARGET_FIELDS.filter((target) => evaluation.outcomes[target] === 'filled')
      : [];
    const record: CachedMetadataProposal = {
      scope: recordScope,
      contextIdentity: recordContextIdentity,
      revisionIdentity: recordRevisionIdentity,
      fields,
      baseValues,
      outcomes: evaluation.outcomes,
      appliedTargets,
      responseWasFresh: requestContextIsFresh,
      requestId: proposalRequestId,
      requestedAt: recordRequestedAt,
      savedAt: requestedAt,
    };

    seenProposalKey.current = proposalKey;
    lastConsumedMetadataProposalKey = proposalKey;
    writeMetadataProposalCache(record);
    setProposalReview({ record });
    // An empty result is reported too: this text has been read.
    if (canApply && onFill) {
      onFill(patch, requestSnapshot?.body ?? draftContent);
    } else if (Object.keys(patch).length > 0) {
      onUpdate(patch);
    }
  }, [activeProposalRequestId, contextIdentity, draftContent, draftScope, isImportReviewScope, metadata, metadataProposal.data, onFill, onUpdate, revisionIdentity]);

  return {
    proposalReview,
    proposalContextStale,
    unfilledProposalTargets,
    metadataAgentStatus,
    metadataIssueEnvelope,
    metadataAgentCanRequest,
    metadataAgentHasDetails,
    metadataAgentDetailReason,
    metadataAgentTiming,
    isProposalPending: metadataProposal.isPending,
    handleRequestProposal,
  };
}
