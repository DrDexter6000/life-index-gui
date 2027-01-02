import { useCallback, useEffect, useRef, useState } from 'react';
import { publicLinkAPI, type PublicLinkStatus } from '@/lib/api-client';
import { useTranslation } from '@/hooks/useTranslation';

const PHASE_MESSAGE_KEYS: Record<string, string> = {
  queued: 'publicLinkPhaseQueued',
  launching: 'publicLinkPhaseLaunching',
  waiting_for_tunnel: 'publicLinkPhaseWaitingForTunnel',
  ready: 'publicLinkPhaseReady',
  failed: 'publicLinkPhaseFailed',
};

const ERROR_MESSAGE_KEYS: Record<string, string> = {
  PUBLIC_LINK_START_TIMEOUT: 'publicLinkErrorTimeout',
  PUBLIC_LINK_PORT_IN_USE: 'publicLinkErrorPortInUse',
  PUBLIC_LINK_CLOUDFLARED_MISSING: 'publicLinkErrorCloudflaredMissing',
  PUBLIC_LINK_SCRIPT_MISSING: 'publicLinkErrorScriptMissing',
  PUBLIC_LINK_POWERSHELL_MISSING: 'publicLinkErrorPowershellMissing',
  PUBLIC_LINK_OUTPUT_INVALID: 'publicLinkErrorOutputInvalid',
  PUBLIC_LINK_OPS_DISABLED: 'publicLinkErrorOpsDisabled',
  PUBLIC_LINK_START_FAILED: 'publicLinkErrorStartFailed',
  REMOTE_STATE_READ_FAILED: 'publicLinkErrorRemoteState',
  REMOTE_STATE_CORRUPT: 'publicLinkErrorRemoteState',
  REMOTE_STATE_WRITE_FAILED: 'publicLinkErrorRemoteState',
  REMOTE_STATE_LOCK_TIMEOUT: 'publicLinkErrorRemoteState',
};

const EMPTY_STATUS: PublicLinkStatus = {
  running: false,
  tunnelUrl: null,
  oneTimeUrl: null,
  qrDataUrl: null,
  frontendUrl: null,
  logDir: null,
  processes: [],
  startedAt: null,
  warnings: [],
  starting: false,
  startJobId: null,
  phase: null,
  message: null,
  error: null,
};

/** Untranslated error, so the session effects never depend on `t`. */
interface SessionError {
  code: string;
  message: string;
  fallbackKey: string;
}

function toSessionError(error: unknown, fallbackKey: string): SessionError {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : '';
  return { code, message: error instanceof Error ? error.message : '', fallbackKey };
}

/**
 * Quick Tunnel session state and lifecycle.
 *
 * Staleness is tracked on two independent axes:
 * - `actionRef` moves on every user start/stop, superseding older responses;
 * - `viewRef` moves when the dialog closes or unmounts, detaching the UI
 *   without cancelling anything on the server.
 */
export function usePublicLinkSession({ isOpen }: { isOpen: boolean }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<PublicLinkStatus>(EMPTY_STATUS);
  const [loading, setLoading] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<SessionError | null>(null);
  const eventsControllerRef = useRef<AbortController | null>(null);
  const actionRef = useRef(0);
  const viewRef = useRef(0);
  /** Last server status of the current attempt; null until `start()` reports back. */
  const latestRef = useRef<PublicLinkStatus | null>(null);
  /** The unresolved `start()` request, so a cancel can wait for its job id. */
  const pendingStartRef = useRef<Promise<PublicLinkStatus> | null>(null);
  const stoppingRef = useRef(false);

  const applyStatus = useCallback((nextStatus: PublicLinkStatus) => {
    latestRef.current = nextStatus;
    setStatus(nextStatus);
  }, []);

  const stopEventsStream = useCallback(() => {
    eventsControllerRef.current?.abort();
    eventsControllerRef.current = null;
  }, []);

  const subscribeToEvents = useCallback(async () => {
    stopEventsStream();
    const controller = new AbortController();
    eventsControllerRef.current = controller;
    try {
      for await (const event of publicLinkAPI.events({ signal: controller.signal })) {
        if (controller.signal.aborted) break;
        applyStatus(event.data);
        if (event.type === 'error' || event.data.error) {
          // With an error payload, `status.error` already carries the message.
          if (!event.data.error) {
            setError({ code: '', message: '', fallbackKey: 'publicLinkStartFailed' });
          }
          break;
        }
        if (event.type === 'ready' || event.data.running || !event.data.starting) break;
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(toSessionError(err, 'publicLinkStartFailed'));
    } finally {
      if (eventsControllerRef.current === controller) {
        eventsControllerRef.current = null;
      }
    }
  }, [applyStatus, stopEventsStream]);

  useEffect(() => {
    if (!isOpen) return;

    let detached = false;
    const action = actionRef.current;
    setError(null);
    publicLinkAPI.getStatus()
      .then((nextStatus) => {
        if (detached || actionRef.current !== action) return;
        applyStatus(nextStatus);
        if (nextStatus.starting && !nextStatus.running) void subscribeToEvents();
      })
      .catch((err: unknown) => {
        if (detached || actionRef.current !== action) return;
        setError(toSessionError(err, 'publicLinkStatusFailed'));
      });

    return () => {
      detached = true;
      viewRef.current += 1;
      stopEventsStream();
      // A detached start() never reports back, so its spinner must not linger.
      setLoading(false);
    };
  }, [isOpen, applyStatus, stopEventsStream, subscribeToEvents]);

  const start = useCallback(async () => {
    if (stoppingRef.current) return;
    stopEventsStream();
    const action = ++actionRef.current;
    const view = viewRef.current;
    const isStale = () => actionRef.current !== action || viewRef.current !== view;
    // Any job id still on screen belongs to an earlier attempt.
    latestRef.current = null;
    setLoading(true);
    setError(null);
    const request = publicLinkAPI.start({ acceptRisk: true });
    pendingStartRef.current = request;
    try {
      const nextStatus = await request;
      if (pendingStartRef.current === request) pendingStartRef.current = null;
      if (isStale()) return;
      applyStatus(nextStatus);
      if (nextStatus.starting) await subscribeToEvents();
    } catch (err) {
      if (isStale()) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(toSessionError(err, 'publicLinkStartFailed'));
    } finally {
      if (pendingStartRef.current === request) pendingStartRef.current = null;
      if (!isStale()) setLoading(false);
    }
  }, [applyStatus, stopEventsStream, subscribeToEvents]);

  const stop = useCallback(async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;
    actionRef.current += 1;
    const view = viewRef.current;
    // A stop outlives a closed dialog: the request still reaches the server,
    // but its answer belongs to the view that asked.
    const isDetached = () => viewRef.current !== view;
    const followIfStarting = () => {
      const latest = latestRef.current;
      if (latest?.starting && !latest.running) void subscribeToEvents();
    };
    const adopt = (nextStatus: PublicLinkStatus) => {
      if (isDetached()) return;
      // Anything still in flight from before this answer is now outdated.
      actionRef.current += 1;
      stopEventsStream();
      applyStatus(nextStatus);
      // A job-scoped stop leaves a newer job alone; keep following that one.
      followIfStarting();
    };
    stopEventsStream();
    setStopping(true);
    setError(null);
    try {
      let target = latestRef.current;
      const pendingStart = pendingStartRef.current;
      if (!target?.startJobId && pendingStart) {
        // Cancelled before the server named the job: wait for it, then stop
        // exactly that one.
        const started = await pendingStart.catch(() => null);
        if (!started) {
          // No job is known to be ours, and an unscoped stop could end someone
          // else's. Show what the server has so the user can decide.
          adopt(await publicLinkAPI.getStatus());
          return;
        }
        if (!started.starting && !started.running) return;
        target = started;
        if (!isDetached()) latestRef.current = started;
      }
      adopt(await publicLinkAPI.stop({ jobId: target?.startJobId || null }));
    } catch (err) {
      if (isDetached()) return;
      // The job may well still be alive: show it so the user can retry.
      if (latestRef.current) applyStatus(latestRef.current);
      setError(toSessionError(err, 'publicLinkStopFailed'));
      followIfStarting();
    } finally {
      stoppingRef.current = false;
      setStopping(false);
      setLoading(false);
    }
  }, [applyStatus, stopEventsStream, subscribeToEvents]);

  function messageFor(code: string, message: string, fallbackKey: string): string {
    const key = ERROR_MESSAGE_KEYS[code];
    return key ? t(key) : message || t(fallbackKey);
  }

  const phaseKey = status.phase ? PHASE_MESSAGE_KEYS[status.phase] : undefined;
  const actionError = error ? messageFor(error.code, error.message, error.fallbackKey) : null;
  const errorText = actionError ?? (status.error
    ? messageFor(status.error.code, status.error.message, 'publicLinkStartFailed')
    : null);

  return {
    status,
    loading,
    stopping,
    error: actionError,
    generating: status.starting || (loading && !status.running),
    progressText: phaseKey ? t(phaseKey) : t('publicLinkProgressWaiting'),
    errorText,
    oneTimeCode: status.oneTimeCode ?? status.one_time_code ?? null,
    expiresAt: status.expiresAt ?? status.expires_at ?? null,
    start,
    stop,
  };
}
