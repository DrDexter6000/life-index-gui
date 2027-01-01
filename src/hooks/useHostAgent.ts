import { useMutation, useQuery } from '@tanstack/react-query';
import { createContext, createElement, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  hostAgentAPI,
  type HostAgentMetadataProposalRequest,
  type HostAgentQueryResponse,
  type HostAgentStreamEvent,
} from '@/lib/api-client';
import { getHostAgentCapability } from '@/lib/health-status';

export type HostAgentStreamStatus = 'idle' | 'connecting' | 'streaming' | 'complete' | 'error' | 'cancelled';
export type HostAgentStreamPhase =
  | 'idle'
  | 'connecting'
  | 'planning'
  | 'calling_host_agent'
  | 'searching'
  | 'answering'
  | 'complete'
  | 'error'
  | 'cancelled';

export const DEFAULT_HOST_AGENT_STREAM_TIMEOUT_MS = 600_000;

type HostAgentTerminalState = 'final' | 'error' | 'cancelled' | 'timeout';

interface ActiveHostAgentRequest {
  sequence: number;
  turnId: string;
  controller: AbortController;
  terminal: HostAgentTerminalState | null;
}

export interface HostAgentConversationTurn {
  id: string;
  query: string;
  startedAt?: number;
  elapsedMs?: number;
  status: HostAgentStreamStatus;
  phase: HostAgentStreamPhase;
  statusMessage: string | null;
  evidencePreview: HostAgentQueryResponse['evidence'];
  deltaText: string;
  finalResponse: HostAgentQueryResponse | null;
  error: Error | null;
  events: HostAgentStreamEvent[];
}

interface HostAgentConversationSnapshot {
  conversationId: string;
  turns: HostAgentConversationTurn[];
  status: HostAgentStreamStatus;
  phase: HostAgentStreamPhase;
  statusMessage: string | null;
  evidencePreview: HostAgentQueryResponse['evidence'];
  deltaText: string;
  finalResponse: HostAgentQueryResponse | null;
  error: Error | null;
  events: HostAgentStreamEvent[];
}

type SerializedConversationSnapshot = Omit<HostAgentConversationSnapshot, 'error'> & {
  errorMessage: string | null;
};

const CONVERSATION_STORAGE_KEY = 'li:host-agent-conversation';

let conversationSequence = 0;
let turnSequence = 0;

function createConversationId(): string {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  conversationSequence += 1;
  return `host-conv-${Date.now().toString(36)}-${conversationSequence}`;
}

function createTurnId(): string {
  turnSequence += 1;
  return `host-turn-${Date.now().toString(36)}-${turnSequence}`;
}

// ── Conversation persistence (module cache + sessionStorage backup) ─────────
// Navigating to a citation unmounts Recall; without persistence, pressing Back
// landed on an empty AI+ thread. The module cache survives route unmounts, the
// sessionStorage backup additionally survives a full page reload. Both are
// wiped by reset() (新对话) and by resetHostAgentConversationPersistence() so
// tests stay isolated.

let conversationCache: HostAgentConversationSnapshot | null = null;

const CANCELLED_AFTER_UNMOUNT_MESSAGE = 'Host Agent request cancelled.';

/**
 * An in-flight stream dies with its component (the unmount cleanup aborts the
 * request), so a persisted `connecting`/`streaming` status is restored honestly
 * as `cancelled` instead of a progress panel that would never update.
 */
function sanitizeRestoredSnapshot(
  snapshot: HostAgentConversationSnapshot,
): HostAgentConversationSnapshot {
  if (snapshot.status !== 'connecting' && snapshot.status !== 'streaming') {
    return snapshot;
  }
  return {
    ...snapshot,
    status: 'cancelled',
    phase: 'cancelled',
    error: new Error(CANCELLED_AFTER_UNMOUNT_MESSAGE),
    finalResponse: null,
    turns: snapshot.turns.map((turn) => (
      turn.status === 'connecting' || turn.status === 'streaming'
        ? {
          ...turn,
          status: 'cancelled' as const,
          phase: 'cancelled' as const,
          error: new Error(CANCELLED_AFTER_UNMOUNT_MESSAGE),
          finalResponse: null,
        }
        : turn
    )),
  };
}

function serializeSnapshot(snapshot: HostAgentConversationSnapshot): SerializedConversationSnapshot {
  const { error, ...rest } = snapshot;
  return { ...rest, errorMessage: error?.message ?? null };
}

function deserializeSnapshot(raw: string): HostAgentConversationSnapshot | null {
  try {
    const parsed = JSON.parse(raw) as Partial<SerializedConversationSnapshot>;
    if (
      typeof parsed.conversationId !== 'string'
      || !Array.isArray(parsed.turns)
      || typeof parsed.status !== 'string'
      || typeof parsed.phase !== 'string'
    ) {
      return null;
    }
    return sanitizeRestoredSnapshot({
      conversationId: parsed.conversationId,
      turns: parsed.turns as HostAgentConversationTurn[],
      status: parsed.status,
      phase: parsed.phase,
      statusMessage: typeof parsed.statusMessage === 'string' ? parsed.statusMessage : null,
      evidencePreview: Array.isArray(parsed.evidencePreview) ? parsed.evidencePreview : [],
      deltaText: typeof parsed.deltaText === 'string' ? parsed.deltaText : '',
      finalResponse: parsed.finalResponse ?? null,
      error: typeof parsed.errorMessage === 'string' && parsed.errorMessage.length > 0
        ? new Error(parsed.errorMessage)
        : null,
      events: Array.isArray(parsed.events) ? parsed.events : [],
    });
  } catch {
    return null;
  }
}

function readPersistedSnapshot(): HostAgentConversationSnapshot | null {
  if (conversationCache) return sanitizeRestoredSnapshot(conversationCache);
  try {
    const raw = window.sessionStorage.getItem(CONVERSATION_STORAGE_KEY);
    return raw ? deserializeSnapshot(raw) : null;
  } catch {
    return null;
  }
}

function persistConversationSnapshot(snapshot: HostAgentConversationSnapshot): void {
  conversationCache = snapshot;
  try {
    window.sessionStorage.setItem(
      CONVERSATION_STORAGE_KEY,
      JSON.stringify(serializeSnapshot(snapshot)),
    );
  } catch {
    // Private browsing / blocked storage: module cache still covers route unmounts.
  }
}

/**
 * Clear the persisted AI+ conversation (module cache + sessionStorage backup).
 * Exported for 新对话 reset() and for test isolation.
 */
export function resetHostAgentConversationPersistence(): void {
  conversationCache = null;
  try {
    window.sessionStorage.removeItem(CONVERSATION_STORAGE_KEY);
  } catch {
    // Storage unavailable: module cache clear above is sufficient.
  }
}

export const hostAgentKeys = {
  all: ['host-agent'] as const,
  health: () => [...hostAgentKeys.all, 'health'] as const,
  metadataProposal: () => [...hostAgentKeys.all, 'metadata-proposal'] as const,
  stream: () => [...hostAgentKeys.all, 'stream'] as const,
};

export function mapHostAgentStreamPhase(rawPhase?: string | null): HostAgentStreamPhase {
  const normalized = (rawPhase ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!normalized) return 'planning';
  if (normalized.includes('cancel')) return 'cancelled';
  if (normalized.includes('error') || normalized.includes('fail')) return 'error';
  if (normalized.includes('complete') || normalized.includes('done')) return 'complete';
  if (normalized.includes('connect')) return 'connecting';
  if (normalized.includes('call') || normalized.includes('host_agent') || normalized.includes('runtime')) {
    return 'calling_host_agent';
  }
  if (normalized.includes('search') || normalized.includes('evidence') || normalized.includes('retriev')) {
    return 'searching';
  }
  if (normalized.includes('answer') || normalized.includes('synth') || normalized.includes('write')) {
    return 'answering';
  }
  return 'planning';
}

export function useHostAgentHealth(enabled = true) {
  return useQuery({
    queryKey: hostAgentKeys.health(),
    queryFn: () => hostAgentAPI.getHealth(),
    staleTime: 10 * 1000,
    refetchInterval: (query) => {
      if (import.meta.env.MODE === 'test') return false;
      const data = query.state.data;
      return data?.ready ? 60 * 1000 : 15 * 1000;
    },
    retry: 1,
    enabled,
  });
}

export function useHostAgentCapability() {
  const { data, isLoading, isError } = useHostAgentHealth();
  return getHostAgentCapability(data, {
    isLoading,
    isError,
  });
}

export function useHostAgentMetadataProposal() {
  return useMutation({
    mutationKey: hostAgentKeys.metadataProposal(),
    mutationFn: (request: HostAgentMetadataProposalRequest) => hostAgentAPI.proposeMetadata(request),
  });
}

function useHostAgentStreamState() {
  // Restore the persisted conversation exactly once per mount (module cache
  // first, sessionStorage after a full reload) so Back after a citation keeps
  // the thread. A one-shot useState keeps the restore off the render path.
  const [restored] = useState(readPersistedSnapshot);

  const [conversationId, setConversationId] = useState(() => restored?.conversationId ?? createConversationId());
  const [turns, setTurns] = useState<HostAgentConversationTurn[]>(() => restored?.turns ?? []);
  const [status, setStatus] = useState<HostAgentStreamStatus>(() => restored?.status ?? 'idle');
  const [phase, setPhase] = useState<HostAgentStreamPhase>(() => restored?.phase ?? 'idle');
  const [statusMessage, setStatusMessage] = useState<string | null>(() => restored?.statusMessage ?? null);
  const [evidencePreview, setEvidencePreview] = useState<HostAgentQueryResponse['evidence']>(() => restored?.evidencePreview ?? []);
  const [deltaText, setDeltaText] = useState(() => restored?.deltaText ?? '');
  const [finalResponse, setFinalResponse] = useState<HostAgentQueryResponse | null>(() => restored?.finalResponse ?? null);
  const [error, setError] = useState<Error | null>(() => restored?.error ?? null);
  const [events, setEvents] = useState<HostAgentStreamEvent[]>(() => restored?.events ?? []);
  // The conversation "new chat" just put away, kept until the next question.
  const [previous, setPrevious] = useState<HostAgentConversationSnapshot | null>(null);
  const activeRequestRef = useRef<ActiveHostAgentRequest | null>(null);
  const requestSequenceRef = useRef(0);

  // Mirror the live conversation into the persistence layer on every change so
  // an unmount (citation navigation) or reload keeps the full thread available.
  useEffect(() => {
    if (turns.length === 0) return;
    persistConversationSnapshot({
      conversationId,
      turns,
      status,
      phase,
      statusMessage,
      evidencePreview,
      deltaText,
      finalResponse,
      error,
      events,
    });
  }, [conversationId, turns, status, phase, statusMessage, evidencePreview, deltaText, finalResponse, error, events]);

  const start = useCallback(async (rawQuery: string) => {
    const query = rawQuery.trim();
    if (!query) return;
    setPrevious(null);

    const superseded = activeRequestRef.current;
    if (superseded && superseded.terminal === null) {
      superseded.terminal = 'cancelled';
      superseded.controller.abort();
      const cancellationError = new Error('Host Agent request cancelled by a newer request.');
      setTurns((current) => current.map((turn) => (
        turn.id === superseded.turnId
          ? {
            ...turn,
            status: 'cancelled',
            phase: 'cancelled',
            error: cancellationError,
          }
          : turn
      )));
    } else {
      superseded?.controller.abort();
    }

    requestSequenceRef.current += 1;
    const sequence = requestSequenceRef.current;
    const controller = new AbortController();
    const turnId = createTurnId();
    const startedAt = Date.now();
    const request: ActiveHostAgentRequest = {
      sequence,
      turnId,
      controller,
      terminal: null,
    };
    activeRequestRef.current = request;
    const nextTurn: HostAgentConversationTurn = {
      id: turnId,
      query,
      startedAt,
      status: 'connecting',
      phase: 'connecting',
      statusMessage: null,
      evidencePreview: [],
      deltaText: '',
      finalResponse: null,
      error: null,
      events: [],
    };

    const updateTurn = (patch: Partial<HostAgentConversationTurn>) => {
      if (activeRequestRef.current?.sequence !== sequence || controller.signal.aborted) return;
      setTurns((current) => current.map((turn) => (
        turn.id === turnId ? { ...turn, ...patch } : turn
      )));
    };

    const isCurrent = () => (
      activeRequestRef.current?.sequence === sequence && !controller.signal.aborted
    );

    const terminalErrorForEvent = (data: unknown): Error => {
      if (data && typeof data === 'object') {
        const eventData = data as { code?: unknown; error?: { code?: unknown } };
        const code = typeof eventData.code === 'string'
          ? eventData.code
          : typeof eventData.error?.code === 'string'
            ? eventData.error.code
            : '';
        if (code && /^[A-Za-z0-9_.:-]{1,80}$/.test(code)) {
          return new Error(`Host Agent stream error: ${code}`);
        }
      }
      return new Error('Host Agent stream error.');
    };

    const finishWithError = (terminal: 'error' | 'cancelled' | 'timeout', nextError: Error) => {
      if (!isCurrent() || request.terminal !== null) return;
      request.terminal = terminal;
      setError(nextError);
      setFinalResponse(null);
      setPhase(terminal === 'cancelled' ? 'cancelled' : 'error');
      setStatus(terminal === 'cancelled' ? 'cancelled' : 'error');
      updateTurn({
        status: terminal === 'cancelled' ? 'cancelled' : 'error',
        phase: terminal === 'cancelled' ? 'cancelled' : 'error',
        elapsedMs: Math.max(0, Date.now() - startedAt),
        error: nextError,
        finalResponse: null,
        events: collected,
      });
    };

    setStatus('connecting');
    setPhase('connecting');
    setStatusMessage(null);
    setEvidencePreview([]);
    setDeltaText('');
    setFinalResponse(null);
    setError(null);
    setEvents([]);
    setTurns((current) => [...current, nextTurn]);

    const collected: HostAgentStreamEvent[] = [];
    let accumulatedDeltaText = '';
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    try {
      timeoutId = globalThis.setTimeout(() => {
        if (request.terminal === null && isCurrent()) {
          finishWithError('timeout', new Error('Host Agent stream timed out before a final response.'));
          controller.abort();
        }
      }, DEFAULT_HOST_AGENT_STREAM_TIMEOUT_MS);

      for await (const event of hostAgentAPI.stream(query, {
        signal: controller.signal,
        conversationId,
      })) {
        if (!isCurrent() || request.terminal !== null) break;
        collected.push(event);
        setEvents([...collected]);
        updateTurn({ events: [...collected] });

        if (event.type === 'status') {
          const nextPhase = mapHostAgentStreamPhase(event.data.phase);
          setStatus('streaming');
          setPhase(nextPhase);
          setStatusMessage(event.data.message ?? event.data.phase ?? null);
          updateTurn({
            status: 'streaming',
            phase: nextPhase,
            statusMessage: event.data.message ?? event.data.phase ?? null,
          });
        }

        if (event.type === 'evidence') {
          setStatus('streaming');
          setPhase('searching');
          setEvidencePreview(event.data);
          updateTurn({ status: 'streaming', phase: 'searching', evidencePreview: event.data });
        }

        if (event.type === 'delta') {
          setStatus('streaming');
          setPhase('answering');
          accumulatedDeltaText += event.data.text;
          setDeltaText(accumulatedDeltaText);
          updateTurn({ status: 'streaming', phase: 'answering', deltaText: accumulatedDeltaText });
        }

        if (event.type === 'error') {
          finishWithError('error', terminalErrorForEvent(event.data));
          break;
        }

        if (event.type === 'final') {
          request.terminal = 'final';
          setFinalResponse(event.data);
          setEvidencePreview(event.data.evidence);
          setPhase('complete');
          setStatus('complete');
          updateTurn({
            status: 'complete',
            phase: 'complete',
            elapsedMs: Math.max(0, Date.now() - startedAt),
            finalResponse: event.data,
            evidencePreview: event.data.evidence,
            events: [...collected],
          });
          break;
        }
      }

      if (request.terminal === null && isCurrent()) {
        finishWithError('error', new Error('Host Agent stream ended before a final response.'));
      }
    } catch (err) {
      if (!isCurrent() || request.terminal !== null) return;
      const error = err instanceof Error ? err : new Error(String(err));
      if (controller.signal.aborted) {
        finishWithError('cancelled', new Error('Host Agent request cancelled.'));
      } else {
        finishWithError('error', error);
      }
    } finally {
      if (timeoutId !== null) globalThis.clearTimeout(timeoutId);
      if (activeRequestRef.current?.sequence === sequence) {
        activeRequestRef.current = null;
      }
    }
  }, [conversationId]);

  /** Ask the latest interrupted question again, replacing its failed turn. */
  const retry = useCallback(async () => {
    const last = turns[turns.length - 1];
    if (!last || (last.status !== 'error' && last.status !== 'cancelled')) return;
    setTurns((current) => current.filter((turn) => turn.id !== last.id));
    await start(last.query);
  }, [start, turns]);

  const cancel = useCallback(() => {
    const active = activeRequestRef.current;
    if (!active || active.terminal !== null) return;
    active.terminal = 'cancelled';
    active.controller.abort();
    requestSequenceRef.current += 1;
    activeRequestRef.current = null;
    const cancellationError = new Error('Host Agent request cancelled.');
    setError(cancellationError);
    setFinalResponse(null);
    setPhase('cancelled');
    setStatus('cancelled');
    setTurns((current) => current.map((turn) => (
      turn.id === active.turnId
        ? {
          ...turn,
          status: 'cancelled',
          phase: 'cancelled',
          error: cancellationError,
          finalResponse: null,
        }
        : turn
    )));
  }, []);

  const show = useCallback((snapshot: HostAgentConversationSnapshot) => {
    setConversationId(snapshot.conversationId);
    setTurns(snapshot.turns);
    setStatus(snapshot.status);
    setPhase(snapshot.phase);
    setStatusMessage(snapshot.statusMessage);
    setEvidencePreview(snapshot.evidencePreview);
    setDeltaText(snapshot.deltaText);
    setFinalResponse(snapshot.finalResponse);
    setError(snapshot.error);
    setEvents(snapshot.events);
  }, []);

  const reset = useCallback(() => {
    activeRequestRef.current?.controller.abort();
    requestSequenceRef.current += 1;
    activeRequestRef.current = null;
    setPrevious(conversationCache && sanitizeRestoredSnapshot(conversationCache));
    resetHostAgentConversationPersistence();
    show({
      conversationId: createConversationId(),
      turns: [],
      status: 'idle',
      phase: 'idle',
      statusMessage: null,
      evidencePreview: [],
      deltaText: '',
      finalResponse: null,
      error: null,
      events: [],
    });
  }, [show]);

  /** Undo the last reset. Possible until a new question is asked. */
  const restorePrevious = useCallback(() => {
    if (!previous) return;
    show(previous);
    setPrevious(null);
  }, [previous, show]);

  useEffect(() => () => {
    activeRequestRef.current?.controller.abort();
    requestSequenceRef.current += 1;
    activeRequestRef.current = null;
  }, []);

  return {
    conversationId,
    turns,
    status,
    phase,
    statusMessage,
    evidencePreview,
    evidenceCount: evidencePreview.length,
    deltaText,
    finalResponse,
    error,
    events,
    start,
    retry,
    cancel,
    reset,
    canRestorePrevious: previous !== null,
    restorePrevious,
  };
}

type HostAgentStream = ReturnType<typeof useHostAgentStreamState>;

const HostAgentStreamContext = createContext<HostAgentStream | null>(null);

/** Holds the AI+ conversation above the pages, so an answer goes on while another page is open. */
export function HostAgentStreamProvider({ children }: { children?: ReactNode }) {
  return createElement(HostAgentStreamContext.Provider, { value: useHostAgentStreamState() }, children);
}

export function useHostAgentStream(): HostAgentStream {
  const stream = useContext(HostAgentStreamContext);
  if (!stream) throw new Error('useHostAgentStream needs a HostAgentStreamProvider above it.');
  return stream;
}
