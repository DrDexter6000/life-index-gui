import { describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { HostAgentStreamPanel } from './HostAgentStreamPanel';
import type { HostAgentStreamPhase } from '@/hooks/useHostAgent';
import { ApiClientError } from '@/api';
import { hostAgentAPI } from '@/lib/api-client';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      const map: Record<string, string> = {
        hostAgentStreamThinking: 'Live reasoning',
        hostAgentStreamThinkingPending: 'Waiting for Host Agent reasoning...',
        hostAgentStreamWarming: 'Preparing answer',
        hostAgentStreamStageStatus: 'Preparing stream',
        hostAgentStreamStageScaffold: 'Planning query',
        hostAgentStreamStageCallingHostAgent: 'Calling Host Agent',
        hostAgentStreamStageEvidence: 'Searching evidence',
        hostAgentStreamStageAnswer: 'Writing answer',
        hostAgentStreamEvidenceFound: `Found ${values?.count ?? 0} evidence`,
        hostAgentStreamNoEvidence: 'No evidence yet',
        hostAgentStreamElapsed: `${values?.seconds ?? 0}s elapsed`,
        hostAgentThinkingToggle: 'Thinking process',
        hostAgentStreamErrorTitle: 'Stream failed',
        hostAgentStreamErrorBody: 'The Host Agent could not complete this request.',
        hostAgentStreamCancelledTitle: 'Stream cancelled',
        hostAgentStreamCancelledBody: 'The Host Agent request was cancelled before it completed.',
      };
      return map[key] ?? key;
    },
  }),
}));

function renderPanel(overrides: Partial<ComponentProps<typeof HostAgentStreamPanel>> = {}) {
  render(
    <HostAgentStreamPanel
      status="streaming"
      phase="planning"
      statusMessage={null}
      evidencePreview={[]}
      evidenceCount={0}
      deltaText=""
      error={null}
      {...overrides}
    />,
  );
}

const GENERIC_BODY = 'The Host Agent could not complete this request.';

/** What the real stream client throws for one SSE payload. */
async function streamFailure(sse: string): Promise<Error> {
  const reader = {
    read: vi.fn()
      .mockResolvedValueOnce({ done: false, value: new TextEncoder().encode(sse) })
      .mockResolvedValue({ done: true, value: undefined }),
    cancel: vi.fn().mockResolvedValue(undefined),
    releaseLock: vi.fn(),
  };
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    { ok: true, status: 200, statusText: 'OK', body: { getReader: () => reader } } as unknown as Response,
  );
  try {
    await hostAgentAPI.stream('q').next();
  } catch (error) {
    return error as Error;
  } finally {
    fetchSpy.mockRestore();
  }
  throw new Error('the stream did not fail');
}

describe('HostAgentStreamPanel', () => {
  it('shows the calling-host-agent stage and status message once without duplicating it in the phase rail', () => {
    renderPanel({
      phase: 'calling_host_agent' as HostAgentStreamPhase,
      statusMessage: 'Calling configured host agent runtime.',
    });

    const panel = screen.getByTestId('host-agent-stream-panel');
    const phaseRail = screen.getByTestId('host-agent-stream-phase-rail');
    expect(within(panel).getByText('Calling Host Agent')).toBeInTheDocument();
    expect(within(phaseRail).queryByText('Calling configured host agent runtime.')).not.toBeInTheDocument();
    expect(within(phaseRail).getByText('0s elapsed')).toBeInTheDocument();
    expect(screen.getByTestId('host-agent-stream-delta')).toHaveTextContent('Calling configured host agent runtime.');
  });

  it('shows evidence progress while preserving live delta output', () => {
    renderPanel({
      phase: 'searching',
      statusMessage: 'Reading five cited journal entries.',
      evidenceCount: 5,
      deltaText: 'I have found the relevant entries.',
    });

    const panel = screen.getByTestId('host-agent-stream-panel');
    expect(within(panel).getByText('Searching evidence')).toBeInTheDocument();
    expect(within(panel).getByText('Found 5 evidence')).toBeInTheDocument();
    expect(screen.getByTestId('host-agent-stream-delta')).toHaveTextContent('I have found the relevant entries.');
  });

  it('accumulates total elapsed time across phase changes instead of resetting to 0', () => {
    vi.useFakeTimers();
    try {
      const startedAt = Date.now();
      const { rerender } = render(
        <HostAgentStreamPanel
          status="streaming"
          phase="planning"
          statusMessage={null}
          startedAt={startedAt}
          evidencePreview={[]}
          evidenceCount={0}
          deltaText=""
          error={null}
        />,
      );

      act(() => {
        vi.advanceTimersByTime(4000);
      });
      expect(screen.getByTestId('host-agent-stream-phase-rail')).toHaveTextContent('4s elapsed');

      rerender(
        <HostAgentStreamPanel
          status="streaming"
          phase="answering"
          statusMessage={null}
          startedAt={startedAt}
          evidencePreview={[]}
          evidenceCount={3}
          deltaText=""
          error={null}
        />,
      );

      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.getByTestId('host-agent-stream-phase-rail')).toHaveTextContent('7s elapsed');
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['error', 'cancelled'] as const)('offers a retry after %s only when one is possible', (status) => {
    const onRetry = vi.fn();
    renderPanel({ status, phase: status, onRetry });
    fireEvent.click(screen.getByTestId('host-agent-stream-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);

    cleanup();
    renderPanel({ status, phase: status });
    expect(screen.queryByTestId('host-agent-stream-retry')).not.toBeInTheDocument();
  });

  it.each([
    'HOST_AGENT_STREAM_ERROR',
    'SOME_NEW_HOST_CODE',
    // A host frame may reuse a transport-sounding code; its origin decides, not its name.
    'SCHEMA_ERROR',
  ])('shows the reason carried by a host-agent error frame (%s)', async (code) => {
    const error = await streamFailure(
      `event: error\ndata: {"code":"${code}","message":"Host Agent 流在完成前中断。"}\n\n`,
    );
    renderPanel({ status: 'error', phase: 'error', error });
    expect(screen.getByTestId('host-agent-stream-error')).toHaveTextContent('Host Agent 流在完成前中断。');
  });

  it('never shows the text of a stream the client could not read', async () => {
    const error = await streamFailure('event: final\ndata: {not-json}\n\n');
    renderPanel({ status: 'error', phase: 'error', error });
    expect(screen.getByTestId('host-agent-stream-error')).toHaveTextContent(GENERIC_BODY);
    expect(screen.queryByText(error.message)).not.toBeInTheDocument();
  });

  it.each([
    ['an unknown transport code', new ApiClientError('socket reset', 200, 'BRAND_NEW_CODE', undefined, 'transport')],
    ['an API envelope error', new ApiClientError('upstream refused', 200, 'BRAND_NEW_CODE', undefined, 'api')],
    ['an untagged client error', new ApiClientError('socket reset', 200, 'HOST_AGENT_STREAM_ERROR')],
    ['a network failure', new Error('Failed to fetch')],
  ])('falls back to the translated body for %s', (_label, error) => {
    renderPanel({ status: 'error', phase: 'error', error });
    expect(screen.getByTestId('host-agent-stream-error')).toHaveTextContent(GENERIC_BODY);
    expect(screen.queryByText(error.message)).not.toBeInTheDocument();
  });

  it('shows cancellation as a terminal neutral state', () => {
    renderPanel({
      status: 'cancelled',
      phase: 'cancelled',
      error: new Error('Host Agent request cancelled.'),
    });

    expect(screen.getByTestId('host-agent-stream-cancelled')).toHaveTextContent('Stream cancelled');
    expect(screen.queryByTestId('host-agent-stream-panel')).not.toBeInTheDocument();
  });
});
