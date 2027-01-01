import { describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { HostAgentStreamPanel } from './HostAgentStreamPanel';
import type { HostAgentStreamPhase } from '@/hooks/useHostAgent';
import { APIClientError } from '@/lib/api-client';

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

  it('shows the reason the host sent, but never raw client-side error text', () => {
    renderPanel({
      status: 'error',
      phase: 'error',
      error: new APIClientError('Host Agent 流在完成前中断。', 'HOST_AGENT_STREAM_ERROR', 200),
    });
    expect(screen.getByTestId('host-agent-stream-error')).toHaveTextContent('Host Agent 流在完成前中断。');

    cleanup();
    renderPanel({ status: 'error', phase: 'error', error: new Error('Failed to fetch') });
    expect(screen.getByTestId('host-agent-stream-error')).toHaveTextContent('The Host Agent could not complete this request.');
    expect(screen.queryByText('Failed to fetch')).not.toBeInTheDocument();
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
