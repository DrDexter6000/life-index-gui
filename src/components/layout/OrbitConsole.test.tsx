import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { OrbitConsole } from './OrbitConsole';
import type { FeatureCapability, HostAgentCapability, HostAgentCapabilityStatus } from '@/lib/health-status';

function capability(status: HostAgentCapabilityStatus): HostAgentCapability {
  const feature: FeatureCapability = {
    status,
    ready: status === 'ready',
    enabled: true,
    available: status === 'ready',
    reason: status === 'ready' ? 'ready' : status === 'checking' ? 'health-loading' : 'not-ready',
  };
  return {
    status,
    canSendEvidence: status === 'ready',
    reason: status === 'ready' ? 'ready' : status === 'checking' ? 'health-loading' : 'not-ready',
    features: {
      groundedQuery: feature,
      smartMetadata: feature,
    },
  };
}

function renderConsole(capabilityValue: HostAgentCapability) {
  const onClose = vi.fn();
  const view = render(
    <MemoryRouter>
      <OrbitConsole
        isOpen
        onClose={onClose}
        capability={capabilityValue}
        lang="zh"
        onSetLang={vi.fn()}
        onPublicLinkClick={vi.fn()}
      />
    </MemoryRouter>,
  );
  return { onClose, unmount: view.unmount };
}

// The three connection states map to the same always-present settings row:
// checking -> 'checking', ready -> 'online', unavailable -> 'offline'.
const STATE_SUBTITLES: Array<{ status: HostAgentCapabilityStatus; subtitle: string }> = [
  { status: 'checking', subtitle: '正在检查连接状态…' },
  { status: 'ready', subtitle: '已连接 · 管理服务与模型设置' },
  { status: 'unavailable', subtitle: '尚未连接 · 点此设置你的 AI' },
];

beforeEach(() => {
  vi.clearAllMocks();
});

describe('OrbitConsole', () => {
  it('keeps the AI settings shortcut mounted across checking, online, and offline', () => {
    for (const { status } of STATE_SUBTITLES) {
      const { unmount } = renderConsole(capability(status));
      expect(screen.getByTestId('orbit-console-ai-settings')).toHaveAttribute(
        'href',
        '/maintenance/host-agent',
      );
      unmount();
    }
  });

  it('swaps the settings-row subtitle in place without changing the row height', () => {
    for (const { status, subtitle } of STATE_SUBTITLES) {
      const { unmount } = renderConsole(capability(status));
      const link = screen.getByTestId('orbit-console-ai-settings');
      expect(link).toHaveTextContent('星轨 AI+ 设置');
      expect(link).toHaveTextContent(subtitle);
      // Same fixed two-line height as the Public Link and Language rows, so
      // switching checking -> online -> offline never resizes the menu.
      expect(link.className).toContain('min-h-16');
      unmount();
    }
  });

  it('closes the console when the AI settings shortcut is clicked', () => {
    const { onClose } = renderConsole(capability('unavailable'));
    fireEvent.click(screen.getByTestId('orbit-console-ai-settings'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
