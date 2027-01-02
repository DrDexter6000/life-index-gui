import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { ApiClientError } from '@/api';
import type { PublicLinkStatus } from '@/lib/api-client';
import zh from '@/i18n/zh.json';
import { usePublicLinkSession } from './usePublicLinkSession';

const mocks = vi.hoisted(() => ({
  getStatus: vi.fn(),
  start: vi.fn(),
  events: vi.fn(),
  stop: vi.fn(),
}));

vi.mock('@/lib/api-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api-client')>();
  return {
    ...actual,
    publicLinkAPI: {
      ...actual.publicLinkAPI,
      getStatus: mocks.getStatus,
      start: mocks.start,
      events: mocks.events,
      stop: mocks.stop,
    },
  };
});

const idle: PublicLinkStatus = {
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

function starting(jobId: string): PublicLinkStatus {
  return { ...idle, starting: true, startJobId: jobId, phase: 'waiting_for_tunnel' };
}

function running(jobId: string): PublicLinkStatus {
  return {
    ...idle,
    running: true,
    startJobId: jobId,
    phase: 'ready',
    tunnelUrl: `https://${jobId}.trycloudflare.com`,
  };
}

function failed(jobId: string, code: string): PublicLinkStatus {
  return { ...idle, startJobId: jobId, phase: 'failed', error: { code, message: 'Raw backend text.' } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** SSE stream that reports `jobId` as starting and stays open until aborted. */
function holdStreamOpen(jobId: string) {
  const signals: AbortSignal[] = [];
  mocks.events.mockImplementation(async function* (options: { signal: AbortSignal }) {
    signals.push(options.signal);
    yield { type: 'status', data: starting(jobId) };
    await new Promise<void>((resolve) => {
      options.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    throw new DOMException('Aborted', 'AbortError');
  });
  return signals;
}

function renderSession() {
  return renderHook(({ isOpen }) => usePublicLinkSession({ isOpen }), {
    initialProps: { isOpen: true },
  });
}

/** Render and let the on-open status request settle. */
async function renderLoadedSession() {
  const rendered = renderSession();
  await act(async () => {});
  return rendered;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getStatus.mockResolvedValue(idle);
  mocks.stop.mockResolvedValue(idle);
  mocks.events.mockImplementation(async function* () {});
});

describe('usePublicLinkSession job-scoped stop', () => {
  it('stops the starting job by id and closes its event stream', async () => {
    const signals = holdStreamOpen('job-1');
    mocks.getStatus.mockResolvedValue(starting('job-1'));
    const { result } = await renderLoadedSession();
    expect(result.current.generating).toBe(true);

    await act(() => result.current.stop());

    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(mocks.stop).toHaveBeenCalledWith({ jobId: 'job-1' });
    expect(signals[0].aborted).toBe(true);
    expect(result.current.generating).toBe(false);
    expect(result.current.stopping).toBe(false);
  });

  it('stops a running tunnel by id', async () => {
    mocks.getStatus.mockResolvedValue(running('job-9'));
    const { result } = await renderLoadedSession();

    await act(() => result.current.stop());

    expect(mocks.stop).toHaveBeenCalledWith({ jobId: 'job-9' });
    expect(result.current.status.running).toBe(false);
  });

  it('sends no job id when the server never reported one', async () => {
    mocks.getStatus.mockResolvedValue({ ...running('x'), startJobId: null });
    const { result } = await renderLoadedSession();

    await act(() => result.current.stop());

    expect(mocks.stop).toHaveBeenCalledWith({ jobId: null });
  });

  it('keeps following a newer job that the scoped stop left alone', async () => {
    mocks.getStatus.mockResolvedValue(running('job-old'));
    mocks.stop.mockResolvedValue(starting('job-newer'));
    const { result } = await renderLoadedSession();

    await act(() => result.current.stop());

    expect(result.current.status.startJobId).toBe('job-newer');
    expect(mocks.events).toHaveBeenCalledTimes(1);
  });
});

describe('usePublicLinkSession cancelling an in-flight start', () => {
  it('waits for start() and then stops exactly the job it created', async () => {
    const start = deferred<PublicLinkStatus>();
    mocks.start.mockReturnValue(start.promise);
    const { result } = await renderLoadedSession();

    act(() => void result.current.start());
    expect(result.current.generating).toBe(true);
    act(() => void result.current.stop());

    expect(mocks.stop).not.toHaveBeenCalled();
    expect(result.current.stopping).toBe(true);
    expect(result.current.generating).toBe(true);

    await act(async () => start.resolve(starting('job-2')));

    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(mocks.stop).toHaveBeenCalledWith({ jobId: 'job-2' });
    expect(mocks.events).not.toHaveBeenCalled();
    expect(result.current.status.starting).toBe(false);
    expect(result.current.generating).toBe(false);
    expect(result.current.stopping).toBe(false);
  });

  it('never reuses the id of an earlier attempt that is still on screen', async () => {
    mocks.getStatus.mockResolvedValue(failed('job-old', 'PUBLIC_LINK_START_FAILED'));
    const start = deferred<PublicLinkStatus>();
    mocks.start.mockReturnValue(start.promise);
    const { result } = await renderLoadedSession();

    act(() => void result.current.start());
    act(() => void result.current.stop());
    await act(async () => start.resolve(starting('job-new')));

    expect(mocks.stop).toHaveBeenCalledTimes(1);
    expect(mocks.stop).toHaveBeenCalledWith({ jobId: 'job-new' });
  });

  it('does not call stop when start() reports that nothing was launched', async () => {
    const start = deferred<PublicLinkStatus>();
    mocks.start.mockReturnValue(start.promise);
    const { result } = await renderLoadedSession();

    act(() => void result.current.start());
    act(() => void result.current.stop());
    await act(async () => start.resolve(failed('job-3', 'PUBLIC_LINK_CLOUDFLARED_MISSING')));

    expect(mocks.stop).not.toHaveBeenCalled();
    expect(result.current.errorText).toBeNull();
    expect(result.current.generating).toBe(false);
    expect(result.current.stopping).toBe(false);
  });

  /** Cancel a start whose request then fails: the job id is never learned. */
  async function cancelFailedStart(serverState: () => void) {
    const start = deferred<PublicLinkStatus>();
    mocks.start.mockReturnValue(start.promise);
    const rendered = await renderLoadedSession();
    serverState();

    act(() => void rendered.result.current.start());
    act(() => void rendered.result.current.stop());
    await act(async () => start.reject(new Error('network lost')));

    expect(mocks.stop).not.toHaveBeenCalled();
    expect(mocks.getStatus).toHaveBeenCalledTimes(2);
    expect(rendered.result.current.stopping).toBe(false);
    return rendered;
  }

  it('shows the live job instead of stopping blindly when the start request fails', async () => {
    const { result } = await cancelFailedStart(() => {
      mocks.getStatus.mockResolvedValue(running('job-unknown'));
    });

    expect(result.current.status.running).toBe(true);
    expect(result.current.errorText).toBeNull();
    expect(result.current.generating).toBe(false);

    // Now that it is on screen, the user can end exactly that job.
    await act(() => result.current.stop());
    expect(mocks.stop).toHaveBeenCalledWith({ jobId: 'job-unknown' });
  });

  it('keeps following a job that is still starting after the start request fails', async () => {
    const signals = holdStreamOpen('job-live');
    const { result } = await cancelFailedStart(() => {
      mocks.getStatus.mockResolvedValue(starting('job-live'));
    });

    expect(result.current.generating).toBe(true);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);
  });

  it('settles idle when the failed start launched nothing', async () => {
    const { result } = await cancelFailedStart(() => {});

    expect(result.current.status.running).toBe(false);
    expect(result.current.errorText).toBeNull();
    expect(result.current.generating).toBe(false);
  });

  it('reports the failure when the server state cannot be read either', async () => {
    const { result } = await cancelFailedStart(() => {
      mocks.getStatus.mockRejectedValue('unreadable');
    });

    expect(result.current.errorText).toBe(zh.publicLinkStopFailed);
    expect(result.current.generating).toBe(false);
  });

  it('keeps the live job visible and retryable when the stop request fails', async () => {
    holdStreamOpen('job-4');
    const start = deferred<PublicLinkStatus>();
    mocks.start.mockReturnValue(start.promise);
    mocks.stop.mockRejectedValueOnce(new Error('stop exploded'));
    const { result } = await renderLoadedSession();

    act(() => void result.current.start());
    act(() => void result.current.stop());
    await act(async () => start.resolve(starting('job-4')));

    expect(result.current.errorText).toBe('stop exploded');
    expect(result.current.generating).toBe(true);
    expect(result.current.stopping).toBe(false);
    expect(mocks.events).toHaveBeenCalledTimes(1);

    await act(() => result.current.stop());
    expect(mocks.stop).toHaveBeenLastCalledWith({ jobId: 'job-4' });
    expect(result.current.errorText).toBeNull();
  });

  it('ignores a second stop while the first is still in flight', async () => {
    const stop = deferred<PublicLinkStatus>();
    mocks.getStatus.mockResolvedValue(running('job-5'));
    mocks.stop.mockReturnValue(stop.promise);
    const { result } = await renderLoadedSession();

    act(() => void result.current.stop());
    act(() => void result.current.stop());
    await act(async () => stop.resolve(idle));

    expect(mocks.stop).toHaveBeenCalledTimes(1);
  });
});

describe('usePublicLinkSession errors', () => {
  it('localizes PUBLIC_LINK_PORT_IN_USE returned by start()', async () => {
    mocks.start.mockResolvedValue(failed('job-6', 'PUBLIC_LINK_PORT_IN_USE'));
    const { result } = await renderLoadedSession();

    await act(() => result.current.start());

    expect(result.current.errorText).toBe(zh.publicLinkErrorPortInUse);
    expect(result.current.generating).toBe(false);
  });

  it('localizes PUBLIC_LINK_PORT_IN_USE arriving over the event stream', async () => {
    mocks.start.mockResolvedValue(starting('job-7'));
    mocks.events.mockImplementation(async function* () {
      yield { type: 'error', data: failed('job-7', 'PUBLIC_LINK_PORT_IN_USE') };
    });
    const { result } = await renderLoadedSession();

    await act(() => result.current.start());

    expect(result.current.errorText).toBe(zh.publicLinkErrorPortInUse);
    expect(result.current.generating).toBe(false);
  });

  it('reports an error event that carries no payload', async () => {
    mocks.start.mockResolvedValue(starting('job-8'));
    mocks.events.mockImplementation(async function* () {
      yield { type: 'error', data: idle };
    });
    const { result } = await renderLoadedSession();

    await act(() => result.current.start());

    expect(result.current.errorText).toBe(zh.publicLinkStartFailed);
  });

  it('localizes a coded request error and passes unknown ones through', async () => {
    mocks.start.mockRejectedValueOnce(new ApiClientError('disabled', 403, 'PUBLIC_LINK_OPS_DISABLED'));
    const { result } = await renderLoadedSession();

    await act(() => result.current.start());
    expect(result.current.errorText).toBe(zh.publicLinkErrorOpsDisabled);
    expect(result.current.generating).toBe(false);

    mocks.start.mockRejectedValueOnce(new ApiClientError('schema broke', 500, 'SCHEMA_ERROR'));
    await act(() => result.current.start());
    expect(result.current.errorText).toBe('schema broke');
  });

  it('surfaces a failed status load without inventing a session', async () => {
    mocks.getStatus.mockRejectedValue('unreadable');
    const { result } = await renderLoadedSession();

    expect(result.current.errorText).toBe(zh.publicLinkStatusFailed);
    expect(result.current.status.running).toBe(false);
    expect(result.current.generating).toBe(false);
  });

  it.each([
    'REMOTE_STATE_READ_FAILED',
    'REMOTE_STATE_CORRUPT',
    'REMOTE_STATE_WRITE_FAILED',
    'REMOTE_STATE_LOCK_TIMEOUT',
  ])('localizes %s from a refused start and from an unsaved revocation', async (code) => {
    mocks.start.mockRejectedValueOnce(new ApiClientError('Raw backend text.', 503, code));
    mocks.stop.mockResolvedValue({ ...idle, error: { code, message: 'Raw backend text.' } });
    const { result } = await renderLoadedSession();

    await act(() => result.current.start());
    expect(result.current.errorText).toBe(zh.publicLinkErrorRemoteState);

    await act(() => result.current.stop());
    expect(result.current.errorText).toBe(zh.publicLinkErrorRemoteState);
  });

  it('keeps the running tunnel on screen when stopping it fails', async () => {
    mocks.getStatus.mockResolvedValue(running('job-10'));
    mocks.stop.mockRejectedValue('no detail');
    const { result } = await renderLoadedSession();

    await act(() => result.current.stop());

    expect(result.current.status.running).toBe(true);
    expect(result.current.errorText).toBe(zh.publicLinkStopFailed);
  });
});

describe('usePublicLinkSession close and unmount', () => {
  it('aborts the stream on close and resubscribes on reopen', async () => {
    const signals = holdStreamOpen('job-11');
    mocks.getStatus.mockResolvedValue(starting('job-11'));
    const { rerender, unmount } = await renderLoadedSession();
    expect(signals).toHaveLength(1);

    rerender({ isOpen: false });
    expect(signals[0].aborted).toBe(true);

    rerender({ isOpen: true });
    await waitFor(() => expect(signals).toHaveLength(2));
    expect(signals[1].aborted).toBe(false);

    unmount();
    expect(signals[1].aborted).toBe(true);
    expect(mocks.stop).not.toHaveBeenCalled();
  });

  it.each(['close', 'unmount'])('ignores a start() that resolves after %s', async (detach) => {
    const start = deferred<PublicLinkStatus>();
    mocks.start.mockReturnValue(start.promise);
    const { result, rerender, unmount } = await renderLoadedSession();

    act(() => void result.current.start());
    if (detach === 'close') rerender({ isOpen: false });
    else unmount();
    await act(async () => start.resolve(starting('job-12')));

    // Leaving the dialog detaches the UI; it is not a cancel.
    expect(mocks.stop).not.toHaveBeenCalled();
    expect(mocks.events).not.toHaveBeenCalled();
    if (detach === 'close') {
      expect(result.current.status.starting).toBe(false);
      expect(result.current.generating).toBe(false);
    }
  });

  it('still cancels the job when the dialog closes while the cancel is waiting', async () => {
    const start = deferred<PublicLinkStatus>();
    mocks.start.mockReturnValue(start.promise);
    const { result, rerender } = await renderLoadedSession();

    act(() => void result.current.start());
    act(() => void result.current.stop());
    rerender({ isOpen: false });
    await act(async () => start.resolve(starting('job-13')));

    expect(mocks.stop).toHaveBeenCalledWith({ jobId: 'job-13' });
    expect(mocks.events).not.toHaveBeenCalled();
    expect(result.current.stopping).toBe(false);
  });

  it.each(['resolves', 'rejects'])(
    'leaves the reopened view alone when an earlier stop %s late',
    async (outcome) => {
      const oldStop = deferred<PublicLinkStatus>();
      mocks.stop.mockReturnValue(oldStop.promise);
      mocks.getStatus
        .mockResolvedValueOnce(running('job-16'))
        .mockResolvedValue(starting('job-17'));
      const signals = holdStreamOpen('job-17');
      const { result, rerender } = await renderLoadedSession();

      act(() => void result.current.stop());
      rerender({ isOpen: false });
      rerender({ isOpen: true });
      await waitFor(() => expect(signals).toHaveLength(1));

      await act(async () => {
        if (outcome === 'resolves') oldStop.resolve(idle);
        else oldStop.reject(new Error('stop exploded'));
      });

      expect(signals[0].aborted).toBe(false);
      expect(result.current.status.startJobId).toBe('job-17');
      expect(result.current.generating).toBe(true);
      expect(result.current.errorText).toBeNull();
      expect(result.current.stopping).toBe(false);
    },
  );

  it('ignores a status response that arrives after close', async () => {
    const status = deferred<PublicLinkStatus>();
    mocks.getStatus.mockReturnValue(status.promise);
    const { result, rerender } = renderSession();

    rerender({ isOpen: false });
    await act(async () => status.resolve(starting('job-14')));

    expect(result.current.status.starting).toBe(false);
    expect(mocks.events).not.toHaveBeenCalled();
  });

  it('replaces a stale running tunnel with the server state on reopen', async () => {
    mocks.getStatus.mockResolvedValueOnce(running('job-15')).mockResolvedValue(idle);
    const { result, rerender } = await renderLoadedSession();
    expect(result.current.status.running).toBe(true);

    rerender({ isOpen: false });
    rerender({ isOpen: true });

    await waitFor(() => expect(result.current.status.running).toBe(false));
  });
});
