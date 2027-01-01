import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { ApiClientError } from '@/api';
import HostAgentGuide from './HostAgentGuide';

const mocks = vi.hoisted(() => ({
  getAskHealth: vi.fn(),
  getOrbitCompanionConfig: vi.fn(),
  putOrbitCompanionConfig: vi.fn(),
  getSystemConfig: vi.fn(),
  putSystemConfig: vi.fn(),
  getV1RemoteChannels: vi.fn(),
}));

vi.mock('@/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api')>();
  return {
    ...actual,
    getAskHealth: mocks.getAskHealth,
    getOrbitCompanionConfig: mocks.getOrbitCompanionConfig,
    putOrbitCompanionConfig: mocks.putOrbitCompanionConfig,
    getSystemConfig: mocks.getSystemConfig,
    putSystemConfig: mocks.putSystemConfig,
    getV1RemoteChannels: mocks.getV1RemoteChannels,
  };
});

const readyHealth = {
  state: 'ready',
  configured: true,
  ready: true,
  runtime: { version: '1.0.0' },
};

const desktopConfig = {
  listener_mode: 'desktop',
  host_agent_configured: true,
  host_agent_url: 'http://127.0.0.1:8787',
  remote_ai_disabled: false,
};

// Mirrors the honest v1.0 backend contract: long-term channels report
// available: false (probe info stays read-only), Quick Tunnel is the only
// usable v1.0 channel.
const remoteChannels = {
  tailscale_serve: {
    available: false,
    serve_configured: true,
    https_url: 'https://desktop.tailnet.example.ts.net',
    supports_pwa: true,
    supports_ai_plus: true,
    recommended: false,
    note: '长期安全配对与会话吊销规划在 v1.1 的统一 RemoteSession 架构交付。',
  },
  custom_https: {
    available: false,
    supports_pwa: true,
    supports_ai_plus: true,
    recommended: false,
    note: '长期安全配对与会话吊销规划在 v1.1 的统一 RemoteSession 架构交付。',
  },
  cloudflare_quick_tunnel: {
    available: true,
    supports_pwa: true,
    supports_ai_plus: false,
    recommended: true,
    note: 'v1.0 可用的临时通道：右上角「公开链接」即基于 Quick Tunnel。',
  },
};

function renderGuide() {
  return render(
    <MemoryRouter initialEntries={['/maintenance/host-agent']}>
      <HostAgentGuide />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  Object.values(mocks).forEach((mock) => mock.mockReset());
  mocks.getAskHealth.mockResolvedValue(readyHealth);
  mocks.getOrbitCompanionConfig.mockResolvedValue({
    provider: 'openai',
    model: 'deepseek-chat',
    base_url: 'https://api.deepseek.com',
    api_key_set: false,
    provider_configured: false,
  });
  mocks.putOrbitCompanionConfig.mockResolvedValue({
    provider: 'openai',
    model: 'deepseek-chat',
    base_url: 'https://api.deepseek.com',
    api_key_set: true,
    provider_configured: true,
  });
  mocks.getSystemConfig.mockResolvedValue(desktopConfig);
  mocks.putSystemConfig.mockImplementation(async ({ host_agent_url }) => ({
    ...desktopConfig,
    host_agent_configured: Boolean(host_agent_url),
    host_agent_url: host_agent_url || null,
  }));
  mocks.getV1RemoteChannels.mockResolvedValue(remoteChannels);
});

describe('HostAgentGuide', () => {
  it('loads desktop config, health, and channels, then saves the service address and re-probes health', async () => {
    renderGuide();

    const input = await screen.findByLabelText('AI 服务地址');
    expect(input).toHaveValue('http://127.0.0.1:8787');
    expect(await screen.findByTestId('host-agent-health-state')).toHaveTextContent('已连接并就绪');
    expect(await screen.findByText('https://desktop.tailnet.example.ts.net')).toBeInTheDocument();
    expect(mocks.getSystemConfig).toHaveBeenCalledTimes(1);
    expect(mocks.getAskHealth).toHaveBeenCalledTimes(1);
    expect(mocks.getV1RemoteChannels).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: 'http://127.0.0.1:9797' } });
    fireEvent.click(screen.getByRole('button', { name: '保存服务地址' }));

    await waitFor(() => {
      expect(mocks.putSystemConfig).toHaveBeenCalledWith({ host_agent_url: 'http://127.0.0.1:9797' });
    });
    await waitFor(() => {
      expect(mocks.getAskHealth).toHaveBeenCalledTimes(2);
    });
    expect(input).toHaveValue('http://127.0.0.1:9797');
    expect(screen.getByText('宿主地址已保存，健康状态已重新探测。')).toBeInTheDocument();
  });

  it('honestly presents v1.0 temporary access and the v1.1 pairing plan', async () => {
    renderGuide();

    const band = await screen.findByTestId('host-agent-remote-band');
    expect(screen.getByTestId('host-agent-remote-long-term-desc')).toHaveTextContent('v1.0 走临时加密通道');
    expect(screen.getByTestId('host-agent-remote-long-term-desc')).toHaveTextContent('规划在 v1.1');
    expect(screen.getByTestId('host-agent-remote-quick-link-note')).toHaveTextContent('v1.0 唯一开放的手机通道');
    expect(screen.getByTestId('host-agent-remote-quick-link-note')).toHaveTextContent('npm run remote-link:start');
    expect(band).toHaveTextContent('Tailscale');
    // Honest capability cards: Quick Tunnel is the only usable v1.0 channel.
    expect(screen.getByTestId('remote-channel-capabilities')).toHaveTextContent('v1.0 可用');
    expect(screen.getByTestId('remote-channel-capabilities')).toHaveTextContent('规划中 · v1.1');
  });

  it('replaces the dead pairing QR form with the honest planned-state note', async () => {
    renderGuide();

    const planned = await screen.findByTestId('remote-pairing-planned');
    expect(planned).toHaveTextContent('规划中 · v1.1');
    expect(planned).toHaveTextContent('公开链接');
    expect(planned).toHaveTextContent('npm run remote-link:start');
    expect(planned).toHaveTextContent('会话吊销');
    // No dead pairing UI may exist: no QR form, no pairing result, no codes.
    expect(screen.queryByTestId('remote-pair-result')).not.toBeInTheDocument();
    expect(screen.queryByTestId('remote-one-time-code')).not.toBeInTheDocument();
    expect(screen.queryByTestId('remote-codes-revoked')).not.toBeInTheDocument();
  });

  it('shows calm desktop-only notices when remote listeners block configuration and channels', async () => {
    mocks.getSystemConfig.mockRejectedValue(
      new ApiClientError('Remote listener', 403, 'PUBLIC_LINK_AUTH_BLOCKED'),
    );
    mocks.getV1RemoteChannels.mockRejectedValue(
      new ApiClientError('Remote listener', 403, 'PUBLIC_LINK_AUTH_BLOCKED'),
    );

    renderGuide();

    expect(await screen.findByTestId('host-agent-config-blocked')).toHaveTextContent('桌面端专属控制');
    expect(await screen.findByTestId('remote-pairing-blocked')).toHaveTextContent('桌面端专属控制');
    expect(screen.queryByLabelText('AI 服务地址')).not.toBeInTheDocument();
    expect(screen.queryByTestId('remote-pairing-planned')).not.toBeInTheDocument();
  });

  it('distinguishes the disabled-on-channel health state without exposing internal reason codes', async () => {
    mocks.getAskHealth.mockResolvedValue({
      state: 'disabled_on_channel',
      configured: true,
      ready: false,
      reason: 'remote_channel_ai_disabled',
    });

    renderGuide();

    expect(await screen.findByTestId('host-agent-health-state')).toHaveTextContent('当前通道已禁用');
    expect(screen.getByTestId('host-agent-health-description')).toHaveTextContent('当前远程通道已自动禁用 AI+');
    expect(screen.queryByText('remote_channel_ai_disabled')).not.toBeInTheDocument();
  });

  it('hides raw internal reason identifiers such as host_agent_not_configured', async () => {
    mocks.getAskHealth.mockResolvedValue({
      state: 'not_configured',
      configured: false,
      ready: false,
      reason: 'host_agent_not_configured',
    });

    renderGuide();

    expect(await screen.findByTestId('host-agent-health-state')).toHaveTextContent('尚未配置');
    expect(screen.getByTestId('host-agent-health-description')).toHaveTextContent('请先启动并配置内置 Orbit AI 伴侣');
    expect(screen.queryByText('host_agent_not_configured')).not.toBeInTheDocument();
  });

  it('requires a second confirmation before clearing the host connection', async () => {
    renderGuide();

    await screen.findByLabelText('AI 服务地址');
    fireEvent.click(screen.getByRole('button', { name: '清除配置' }));

    expect(screen.getByRole('button', { name: '确认清除连接' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消' })).toBeInTheDocument();
    expect(mocks.putSystemConfig).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('button', { name: '确认清除连接' })).not.toBeInTheDocument();
    expect(mocks.putSystemConfig).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: '清除配置' }));
    fireEvent.click(screen.getByRole('button', { name: '确认清除连接' }));

    await waitFor(() => {
      expect(mocks.putSystemConfig).toHaveBeenCalledTimes(1);
    });
    expect(mocks.putSystemConfig).toHaveBeenCalledWith({ host_agent_url: null });
    await waitFor(() => {
      expect(mocks.getAskHealth).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText('宿主地址已清除，健康状态已重新探测。')).toBeInTheDocument();
  });

  it('fills and saves the built-in Orbit URL in one click and re-probes health', async () => {
    renderGuide();

    await screen.findByLabelText('AI 服务地址');
    fireEvent.click(screen.getByRole('button', { name: '一键重连内建 Orbit' }));

    await waitFor(() => {
      expect(mocks.putSystemConfig).toHaveBeenCalledWith({ host_agent_url: 'http://127.0.0.1:8791' });
    });
    await waitFor(() => {
      expect(mocks.getAskHealth).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByLabelText('AI 服务地址')).toHaveValue('http://127.0.0.1:8791');
    expect(screen.getByText('宿主地址已保存，健康状态已重新探测。')).toBeInTheDocument();
  });

  it('explains how to start the built-in Orbit when one-click reconnect is unreachable and clears notice once ready', async () => {
    mocks.getAskHealth
      .mockResolvedValueOnce(readyHealth)
      .mockResolvedValueOnce({
        state: 'configured_unreachable',
        configured: true,
        ready: false,
        reason: 'host_agent_probe_failed:ConnectError',
      })
      .mockResolvedValueOnce(readyHealth);

    renderGuide();

    await screen.findByLabelText('AI 服务地址');
    fireEvent.click(screen.getByRole('button', { name: '一键重连内建 Orbit' }));

    const notice = await screen.findByTestId('host-agent-config-notice');
    expect(notice).toHaveTextContent('Start-LifeIndex.bat');
    expect(notice).toHaveTextContent('npm run start');
    expect(notice).toHaveTextContent('自定义端口');
    expect(screen.queryByText('host_agent_probe_failed:ConnectError')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '重新检查' }));
    await waitFor(() => {
      expect(screen.queryByTestId('host-agent-config-notice')).not.toBeInTheDocument();
    });
  });

  it('shows a gentle prompt when a Tailscale domain exists but serve forwarding is off', async () => {
    mocks.getV1RemoteChannels.mockResolvedValue({
      ...remoteChannels,
      tailscale_serve: {
        ...remoteChannels.tailscale_serve,
        available: false,
        serve_configured: false,
        https_url: 'https://desktop.tailnet.example.ts.net',
      },
    });

    renderGuide();

    const hint = await screen.findByTestId('host-agent-tailscale-serve-hint');
    expect(hint).toHaveTextContent('尚未开启转发');
    expect(hint).toHaveTextContent('tailscale serve --bg 5173');
    expect(hint).toHaveTextContent('长期配对规划在 v1.1');
  });

  it('saves built-in Orbit model and API key directly in GUI and re-probes health', async () => {
    renderGuide();

    expect(await screen.findByTestId('builtin-orbit-model-form')).toBeInTheDocument();
    expect(screen.getByTestId('orbit-api-key-status')).toHaveTextContent('待填写 API Key');

    fireEvent.click(screen.getByTestId('orbit-preset-deepseek'));
    fireEvent.change(screen.getByLabelText(/API Key/), { target: { value: 'sk-live-test' } });
    fireEvent.click(screen.getByRole('button', { name: '保存模型设置' }));

    await waitFor(() => {
      expect(mocks.putOrbitCompanionConfig).toHaveBeenCalledWith({
        provider: 'openai',
        model: 'deepseek-chat',
        base_url: 'https://api.deepseek.com',
        reasoning_effort: 'default',
        api_key: 'sk-live-test',
      });
    });
    expect(await screen.findByTestId('orbit-config-saved')).toBeInTheDocument();
    expect(screen.getByTestId('orbit-api-key-status')).toHaveTextContent('API Key 已保存');
    expect(mocks.getAskHealth).toHaveBeenCalledTimes(2);
  });
});
