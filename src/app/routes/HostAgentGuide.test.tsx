import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiClientError } from '@/api';
import { hostAgentConfigKeys } from '@/hooks/host-agent/useHostAgentConfig';
import { hostAgentKeys } from '@/hooks/useHostAgent';
import zh from '@/i18n/zh.json';
import HostAgentGuide from './HostAgentGuide';

const mocks = vi.hoisted(() => ({
  getAskHealth: vi.fn(),
  getOrbitCompanionConfig: vi.fn(),
  putOrbitCompanionConfig: vi.fn(),
  getSystemConfig: vi.fn(),
  putSystemConfig: vi.fn(),
  getV1RemoteChannels: vi.fn(),
  postV1RemotePair: vi.fn(),
  postV1RemoteRevoke: vi.fn(),
  resetOrbitConversations: vi.fn(),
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
    postV1RemotePair: mocks.postV1RemotePair,
    postV1RemoteRevoke: mocks.postV1RemoteRevoke,
    resetOrbitConversations: mocks.resetOrbitConversations,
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

const tailnetUrl = 'https://desktop.tailnet.example.ts.net';

// Mirrors GET /api/v1/remote/channels with Tailscale Serve forwarding.
const remoteChannels = {
  tailscale_serve: {
    available: true,
    serve_configured: true,
    https_url: tailnetUrl,
    supports_pwa: true,
    supports_ai_plus: true,
    recommended: true,
    note: 'Tailnet only.',
  },
  custom_https: {
    available: true,
    supports_pwa: true,
    supports_ai_plus: true,
    recommended: false,
    note: 'Bring your own reverse proxy.',
  },
  cloudflare_quick_tunnel: {
    available: true,
    supports_pwa: true,
    supports_ai_plus: false,
    recommended: false,
    note: 'Temporary link.',
  },
  session_summary: { active_codes: 0, active_sessions: 1 },
};

const serveOffChannels = {
  ...remoteChannels,
  tailscale_serve: {
    ...remoteChannels.tailscale_serve,
    available: false,
    serve_configured: false,
    recommended: false,
  },
};

const noTailscaleChannels = {
  ...remoteChannels,
  tailscale_serve: { ...serveOffChannels.tailscale_serve, https_url: null },
};

// Always in the future relative to test start so fresh pairing codes stay active.
const expiresAt = Math.floor(Date.now() / 1000) + 120;

function pairData(channel: 'tailscale_serve' | 'custom_https', origin: string) {
  return {
    channel,
    origin,
    pairing_url: `${origin}/link?code=pair-code-123`,
    one_time_code: 'pair-code-123',
    expires_at: expiresAt,
    code_ttl_seconds: 120,
    qr_data_url: 'data:image/png;base64,QR',
    active_sessions: 1,
  };
}

const blockedError = () => new ApiClientError('Remote listener', 403, 'PUBLIC_LINK_AUTH_BLOCKED');

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function stubClipboard(writeText: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
}

afterEach(() => {
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

const testQueryClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

function renderGuide(queryClient = testQueryClient()) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/maintenance/host-agent']}>
        <HostAgentGuide />
      </MemoryRouter>
    </QueryClientProvider>,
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
  mocks.postV1RemotePair.mockImplementation(async ({ channel, custom_origin }) =>
    pairData(channel, custom_origin ?? tailnetUrl),
  );
  mocks.postV1RemoteRevoke.mockResolvedValue({
    revoked: true,
    revoked_codes: 2,
    revoked_sessions: 3,
  });
});

describe('HostAgentGuide', () => {
  it('loads desktop config, health, and channels, then saves the service address and re-probes health', async () => {
    renderGuide();

    const input = await screen.findByLabelText('AI 服务地址');
    expect(input).toHaveValue('http://127.0.0.1:8787');
    expect(await screen.findByTestId('host-agent-health-state')).toHaveTextContent('已连接并就绪');
    expect(await screen.findByText(tailnetUrl)).toBeInTheDocument();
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

  it('presents the live long-term channels next to the temporary one', async () => {
    renderGuide();

    const cards = await screen.findByTestId('remote-channel-capabilities');
    expect(cards).toHaveTextContent('就绪');
    expect(cards).toHaveTextContent('推荐');
    expect(cards).toHaveTextContent('可用');
    expect(cards).toHaveTextContent('临时通道');
    expect(cards).toHaveTextContent('AI+ 自动禁用');
    expect(screen.getByTestId('host-agent-remote-long-term-desc')).toHaveTextContent('生成一次性配对二维码');
    expect(screen.getByTestId('host-agent-remote-quick-link-note')).toHaveTextContent('npm run remote-link:start');
    expect(screen.getByTestId('host-agent-remote-band')).not.toHaveTextContent(/v1\.1|规划中/);
    expect(screen.getByTestId('remote-pairing-slab')).not.toHaveAttribute('data-module-status');
    expect(screen.queryByTestId('remote-pair-result')).not.toBeInTheDocument();
    expect(screen.queryByTestId('host-agent-tailscale-serve-hint')).not.toBeInTheDocument();
  });

  it('shows calm desktop-only notices when remote listeners block configuration and channels', async () => {
    mocks.getSystemConfig.mockRejectedValue(blockedError());
    mocks.getV1RemoteChannels.mockRejectedValue(blockedError());

    renderGuide();

    expect(await screen.findByTestId('host-agent-config-blocked')).toHaveTextContent('桌面端专属控制');
    expect(await screen.findByTestId('remote-pairing-blocked')).toHaveTextContent('桌面端专属控制');
    expect(screen.queryByLabelText('AI 服务地址')).not.toBeInTheDocument();
    expect(screen.queryByTestId('remote-pairing-workbench')).not.toBeInTheDocument();
    expect(screen.queryByTestId('remote-revoke-all')).not.toBeInTheDocument();
  });

  it('distinguishes the disabled-on-channel health state without exposing internal reason codes', async () => {
    mocks.getAskHealth.mockResolvedValue({
      state: 'disabled_on_channel',
      configured: true,
      ready: false,
      reason: 'remote_channel_ai_disabled',
    });

    renderGuide();

    await waitFor(() => expect(screen.getByTestId('host-agent-health-state')).toHaveTextContent('当前通道已禁用'));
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

    await waitFor(() => expect(screen.getByTestId('host-agent-health-state')).toHaveTextContent('尚未配置'));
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

  it('saves built-in Orbit model and API key directly in GUI and re-probes health', async () => {
    renderGuide();

    expect(await screen.findByTestId('builtin-orbit-model-form')).toBeInTheDocument();
    expect(screen.getByTestId('orbit-api-key-status')).toHaveTextContent('待填写 API Key');

    fireEvent.click(screen.getByTestId('orbit-preset-deepseek'));
    fireEvent.change(screen.getByLabelText(/API Key/), { target: { value: 'sk-live-test' } });
    fireEvent.click(screen.getByRole('button', { name: '保存模型设置' }));

    await waitFor(() => {
      expect(mocks.putOrbitCompanionConfig).toHaveBeenCalledWith(
        {
          provider: 'openai',
          model: 'deepseek-chat',
          base_url: 'https://api.deepseek.com',
          reasoning_effort: 'default',
          api_key: 'sk-live-test',
        },
        'http://127.0.0.1:8787',
      );
    });
    expect(await screen.findByTestId('orbit-config-saved')).toBeInTheDocument();
    expect(screen.getByTestId('orbit-api-key-status')).toHaveTextContent('API Key 已保存');
    expect(mocks.getAskHealth).toHaveBeenCalledTimes(2);
  });
});

const generateButton = () => screen.getByRole('button', { name: '生成配对二维码' });

describe('HostAgentGuide remote pairing', () => {
  it('pairs over a ready Tailscale Serve, copies the link, and refreshes the session counts', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard(writeText);
    mocks.getV1RemoteChannels
      .mockResolvedValueOnce(remoteChannels)
      .mockResolvedValue({
        ...remoteChannels,
        session_summary: { active_codes: 1, active_sessions: 2 },
      });
    renderGuide();

    expect(await screen.findByLabelText('配对通道')).toHaveValue('tailscale_serve');
    expect(screen.getByLabelText('配对码有效期')).toHaveValue('120');
    expect(screen.getByTestId('remote-active-codes')).toHaveTextContent('0');
    expect(screen.getByTestId('remote-active-sessions')).toHaveTextContent('1');
    expect(screen.queryByLabelText('自定义 HTTPS 来源')).not.toBeInTheDocument();

    fireEvent.click(generateButton());

    const result = await screen.findByTestId('remote-pair-result');
    expect(mocks.postV1RemotePair).toHaveBeenCalledWith({
      channel: 'tailscale_serve',
      custom_origin: null,
      code_ttl_seconds: 120,
    });
    expect(screen.getByRole('img', { name: '手机远程配对二维码' })).toHaveAttribute('src', 'data:image/png;base64,QR');
    expect(result).toHaveTextContent(`${tailnetUrl}/link?code=pair-code-123`);
    expect(screen.getByTestId('remote-one-time-code')).toHaveTextContent('pair-code-123');
    expect(result).toHaveTextContent(new Date(expiresAt * 1000).toLocaleTimeString('zh-CN'));
    expect(result).toHaveTextContent('120 秒内有效');
    expect(result).toHaveTextContent('LIFE_INDEX_REMOTE_AUTH_ENABLED=1');
    await waitFor(() => {
      expect(screen.getByTestId('remote-active-sessions')).toHaveTextContent('2');
    });
    expect(screen.getByTestId('remote-active-codes')).toHaveTextContent('1');

    fireEvent.click(screen.getByRole('button', { name: '复制配对链接' }));
    expect(await screen.findByRole('button', { name: '已复制' })).toBeInTheDocument();
    expect(writeText).toHaveBeenCalledWith(`${tailnetUrl}/link?code=pair-code-123`);
  });

  it('says so when the pairing link cannot be copied', async () => {
    stubClipboard(vi.fn().mockRejectedValue(new Error('denied')));
    renderGuide();

    await screen.findByLabelText('配对通道');
    fireEvent.click(generateButton());
    fireEvent.click(await screen.findByRole('button', { name: '复制配对链接' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('复制失败，请手动选择配对链接。');
  });

  it('warns honestly and blocks Tailscale pairing while serve forwarding is off', async () => {
    mocks.getV1RemoteChannels.mockResolvedValue(serveOffChannels);
    renderGuide();

    const hint = await screen.findByTestId('host-agent-tailscale-serve-hint');
    expect(hint).toHaveTextContent('尚未开启转发');
    expect(hint).toHaveTextContent('tailscale serve --bg 5180');
    const select = screen.getByLabelText('配对通道');
    expect(select).toHaveValue('custom_https');
    expect(generateButton()).toBeEnabled();

    fireEvent.change(select, { target: { value: 'tailscale_serve' } });

    expect(screen.getByTestId('remote-tailscale-guard')).toHaveTextContent('tailscale serve --bg 5180');
    expect(generateButton()).toBeDisabled();
    fireEvent.click(generateButton());
    expect(mocks.postV1RemotePair).not.toHaveBeenCalled();
  });

  it('distinguishes an undetected Tailscale from an unconfigured one', async () => {
    mocks.getV1RemoteChannels.mockResolvedValue(noTailscaleChannels);
    renderGuide();

    const select = await screen.findByLabelText('配对通道');
    expect(select).toHaveValue('custom_https');
    expect(screen.queryByTestId('host-agent-tailscale-serve-hint')).not.toBeInTheDocument();
    expect(screen.getByTestId('remote-channel-capabilities')).toHaveTextContent('未检测到');

    fireEvent.change(select, { target: { value: 'tailscale_serve' } });

    const guard = screen.getByTestId('remote-tailscale-guard');
    expect(guard).toHaveTextContent('未检测到 Tailscale');
    expect(guard).not.toHaveTextContent('--bg');
    expect(generateButton()).toBeDisabled();
  });

  it.each([
    '',
    'http://journal.example.com',
    'journal.example.com',
    'https:journal.example.com',
    'https://',
    'https://user:pass@journal.example.com',
    'https://journal.example.com/path',
    'https://journal.example.com/?q=1',
    'https://journal.example.com:0',
    'https://journal.example.com:99999',
  ])('rejects the custom origin %j before calling the API', async (origin) => {
    renderGuide();

    fireEvent.change(await screen.findByLabelText('配对通道'), { target: { value: 'custom_https' } });
    fireEvent.change(screen.getByLabelText('自定义 HTTPS 来源'), { target: { value: origin } });
    fireEvent.click(generateButton());

    expect(screen.getByRole('alert')).toHaveTextContent('请输入 https:// 开头的来源地址');
    expect(mocks.postV1RemotePair).not.toHaveBeenCalled();
  });

  it('pairs a valid custom HTTPS origin with the chosen code lifetime', async () => {
    renderGuide();

    fireEvent.change(await screen.findByLabelText('配对通道'), { target: { value: 'custom_https' } });
    fireEvent.change(screen.getByLabelText('配对码有效期'), { target: { value: '600' } });
    fireEvent.change(screen.getByLabelText('自定义 HTTPS 来源'), {
      target: { value: '  https://journal.example.com  ' },
    });
    fireEvent.click(generateButton());

    const result = await screen.findByTestId('remote-pair-result');
    expect(mocks.postV1RemotePair).toHaveBeenCalledWith({
      channel: 'custom_https',
      custom_origin: 'https://journal.example.com',
      code_ttl_seconds: 600,
    });
    expect(result).toHaveTextContent('https://journal.example.com/link?code=pair-code-123');
    expect(result).not.toHaveTextContent('同一 Tailscale 网络');
  });

  it.each([
    ['TAILSCALE_UNAVAILABLE', '未检测到 Tailscale'],
    ['TAILSCALE_SERVE_NOT_CONFIGURED', 'Tailscale Serve 尚未开启转发'],
    ['INVALID_ORIGIN', '请输入 https:// 开头的来源地址'],
    ['SOMETHING_ELSE', 'Raw backend text.'],
  ])('explains a %s pairing failure', async (code, expected) => {
    mocks.postV1RemotePair.mockRejectedValue(new ApiClientError('Raw backend text.', 400, code));
    renderGuide();

    await screen.findByLabelText('配对通道');
    fireEvent.click(generateButton());

    expect(await screen.findByRole('alert')).toHaveTextContent(expected);
    expect(screen.queryByTestId('remote-pair-result')).not.toBeInTheDocument();
    expect(generateButton()).toBeEnabled();
  });

  it('switches to the desktop-only notice if pairing is blocked', async () => {
    mocks.postV1RemotePair.mockRejectedValue(blockedError());
    renderGuide();

    await screen.findByLabelText('配对通道');
    fireEvent.click(generateButton());

    expect(await screen.findByTestId('remote-pairing-blocked')).toHaveTextContent('桌面端专属控制');
  });

  it('keeps the new code and the last known counts when the refresh fails', async () => {
    mocks.getV1RemoteChannels
      .mockResolvedValueOnce(remoteChannels)
      .mockRejectedValue(new Error('refresh failed'));
    renderGuide();

    await screen.findByLabelText('配对通道');
    fireEvent.click(generateButton());

    expect(await screen.findByText('refresh failed')).toBeInTheDocument();
    expect(screen.getByTestId('remote-pair-result')).toBeInTheDocument();
    expect(screen.getByTestId('remote-active-sessions')).toHaveTextContent('1');
  });

  it('shows unknown, not zero, when the summary is omitted', async () => {
    mocks.getV1RemoteChannels.mockResolvedValue({ ...remoteChannels, session_summary: undefined });
    renderGuide();

    expect(await screen.findByTestId('remote-active-codes')).toHaveTextContent('—');
    expect(screen.getByTestId('remote-active-sessions')).toHaveTextContent('—');
    expect(screen.getByTestId('remote-active-sessions')).not.toHaveTextContent('0');
  });

  it('offers no pairing controls when the channel probe fails', async () => {
    mocks.getV1RemoteChannels.mockRejectedValue(new Error('probe failed'));
    renderGuide();

    expect(await screen.findByText('probe failed')).toBeInTheDocument();
    expect(screen.getByTestId('remote-pairing-slab')).toHaveTextContent('远程通道信息暂不可用');
    expect(screen.queryByTestId('remote-pairing-workbench')).not.toBeInTheDocument();
  });

  it('revokes only after inline confirmation, clearing the QR and reporting the counts', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    mocks.getV1RemoteChannels
      .mockResolvedValueOnce(remoteChannels)
      .mockResolvedValueOnce(remoteChannels)
      .mockResolvedValue({
        ...remoteChannels,
        session_summary: { active_codes: 0, active_sessions: 0 },
      });
    renderGuide();

    await screen.findByLabelText('配对通道');
    fireEvent.click(generateButton());
    await screen.findByTestId('remote-pair-result');
    await waitFor(() => expect(screen.getByTestId('remote-revoke-all')).toBeEnabled());

    fireEvent.click(screen.getByTestId('remote-revoke-all'));
    expect(mocks.postV1RemoteRevoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('cancel-remote-revoke-all'));
    expect(screen.queryByTestId('confirm-remote-revoke-all')).not.toBeInTheDocument();
    expect(mocks.postV1RemoteRevoke).not.toHaveBeenCalled();
    expect(screen.getByTestId('remote-pair-result')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('remote-revoke-all'));
    fireEvent.click(screen.getByTestId('confirm-remote-revoke-all'));

    const banner = await screen.findByTestId('remote-codes-revoked');
    expect(banner).toHaveTextContent('已清除配对码 2 个');
    expect(banner).toHaveTextContent('已结束会话 3 个');
    expect(mocks.postV1RemoteRevoke).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('remote-pair-result')).not.toBeInTheDocument();
    expect(screen.queryByTestId('remote-one-time-code')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('remote-active-sessions')).toHaveTextContent('0');
    });
    expect(mocks.getV1RemoteChannels).toHaveBeenCalledTimes(3);
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  const stateError = (code: string) => new ApiClientError('Raw backend text.', 503, code);

  it.each([
    ['REMOTE_STATE_WRITE_FAILED', zh.hostAgentRemoteStateWriteFailed],
    ['REMOTE_STATE_READ_FAILED', zh.hostAgentRemoteStateReadFailed],
    ['REMOTE_STATE_CORRUPT', zh.hostAgentRemoteStateCorrupt],
    ['REMOTE_STATE_LOCK_TIMEOUT', zh.hostAgentRemoteStateLockTimeout],
  ])('says a %s revocation or pairing was not saved', async (code, message) => {
    mocks.postV1RemoteRevoke.mockRejectedValue(stateError(code));
    renderGuide();

    await screen.findByLabelText('配对通道');
    fireEvent.click(generateButton());
    await screen.findByTestId('remote-pair-result');
    await waitFor(() => expect(screen.getByTestId('remote-revoke-all')).toBeEnabled());
    fireEvent.click(screen.getByTestId('remote-revoke-all'));
    fireEvent.click(screen.getByTestId('confirm-remote-revoke-all'));

    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.getByTestId('remote-pair-result')).toBeInTheDocument();
    expect(screen.queryByTestId('remote-codes-revoked')).not.toBeInTheDocument();

    mocks.postV1RemotePair.mockRejectedValue(stateError(code));
    await waitFor(() => expect(generateButton()).toBeEnabled());
    fireEvent.click(generateButton());

    await waitFor(() => expect(screen.queryByTestId('remote-pair-result')).not.toBeInTheDocument());
    expect(screen.getAllByText(message).length).toBeGreaterThan(0);
    expect(screen.queryByText('Raw backend text.')).not.toBeInTheDocument();
  });

  it.each([
    ['REMOTE_STATE_READ_FAILED', zh.hostAgentRemoteStateUnavailable],
    ['REMOTE_STATE_CORRUPT', zh.hostAgentRemoteStateCorrupt],
    ['REMOTE_STATE_LOCK_TIMEOUT', zh.hostAgentRemoteStateUnavailable],
  ])('localizes a %s channel load', async (code, message) => {
    mocks.getV1RemoteChannels.mockRejectedValue(stateError(code));
    renderGuide();

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(screen.queryByTestId('remote-pairing-workbench')).not.toBeInTheDocument();
  });

  it('does not call a successful pairing unsaved when only the refresh fails', async () => {
    mocks.getV1RemoteChannels
      .mockResolvedValueOnce(remoteChannels)
      .mockRejectedValue(stateError('REMOTE_STATE_LOCK_TIMEOUT'));
    renderGuide();

    await screen.findByLabelText('配对通道');
    fireEvent.click(generateButton());

    expect(await screen.findByText(zh.hostAgentRemoteStateUnavailable)).toBeInTheDocument();
    expect(screen.getByTestId('remote-pair-result')).toBeInTheDocument();
    expect(screen.queryByText(zh.hostAgentRemoteStateLockTimeout)).not.toBeInTheDocument();
  });

  it('keeps the QR and claims nothing when revocation fails', async () => {
    mocks.postV1RemoteRevoke.mockRejectedValue(new Error('revoke failed'));
    renderGuide();

    await screen.findByLabelText('配对通道');
    fireEvent.click(generateButton());
    await screen.findByTestId('remote-pair-result');
    await waitFor(() => expect(screen.getByTestId('remote-revoke-all')).toBeEnabled());
    fireEvent.click(screen.getByTestId('remote-revoke-all'));
    fireEvent.click(screen.getByTestId('confirm-remote-revoke-all'));

    expect(await screen.findByText('revoke failed')).toBeInTheDocument();
    expect(screen.getByTestId('remote-pair-result')).toBeInTheDocument();
    expect(screen.queryByTestId('remote-codes-revoked')).not.toBeInTheDocument();
    expect(screen.getByTestId('remote-revoke-all')).toBeEnabled();
  });

  it('marks an expired pairing QR as expired and refreshes active counts', async () => {
    mocks.postV1RemotePair.mockResolvedValue({
      ...pairData('tailscale_serve', tailnetUrl),
      expires_at: Math.floor(Date.now() / 1000) - 5,
    });
    mocks.getV1RemoteChannels
      .mockResolvedValueOnce(remoteChannels)
      .mockResolvedValue({
        ...remoteChannels,
        session_summary: { active_codes: 0, active_sessions: 1 },
      });
    renderGuide();

    await screen.findByLabelText('配对通道');
    fireEvent.click(generateButton());

    expect(await screen.findByTestId('remote-pair-expired')).toHaveTextContent('配对码已过期，请重新生成。');
    expect(screen.queryByRole('img', { name: '手机远程配对二维码' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '复制配对链接' })).not.toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId('remote-active-codes')).toHaveTextContent('0');
    });
  });
});

const saveAddress = () => fireEvent.click(screen.getByRole('button', { name: '保存服务地址' }));
const clearAddress = () => {
  fireEvent.click(screen.getByRole('button', { name: '清除配置' }));
  fireEvent.click(screen.getByRole('button', { name: '确认清除连接' }));
};
const saveModel = () => fireEvent.click(screen.getByRole('button', { name: '保存模型设置' }));

describe('HostAgentGuide server state', () => {
  const orbitSettings = (model: string) => ({
    provider: 'openai',
    model,
    base_url: 'https://api.deepseek.com',
    api_key_set: false,
    provider_configured: false,
  });
  // Retries by default, so a single call proves the page itself opts out.
  const retryingClient = () =>
    new QueryClient({
      defaultOptions: {
        queries: { retry: 3, retryDelay: 0 },
        mutations: { retry: 3, retryDelay: 0 },
      },
    });

  it('reloads health and the model settings after the address is saved, replacing unsaved edits', async () => {
    mocks.getOrbitCompanionConfig
      .mockResolvedValueOnce(orbitSettings('deepseek-chat'))
      .mockResolvedValue(orbitSettings('qwen2.5:7b'));
    renderGuide();

    const model = await screen.findByLabelText('模型名称 (Model)');
    fireEvent.change(model, { target: { value: 'unsaved-edit' } });
    saveAddress();

    await waitFor(() => expect(model).toHaveValue('qwen2.5:7b'));
    expect(await screen.findByText(zh.hostAgentConfigSaved)).toBeInTheDocument();
    expect(mocks.getOrbitCompanionConfig).toHaveBeenCalledTimes(2);
    expect(mocks.getAskHealth).toHaveBeenCalledTimes(2);
    // The PUT answer is the new config, and the address does not affect the channels.
    expect(mocks.getSystemConfig).toHaveBeenCalledTimes(1);
    expect(mocks.getV1RemoteChannels).toHaveBeenCalledTimes(1);
  });

  it('drops the model settings on clear without asking for them, and reloads them on reconnect', async () => {
    renderGuide();
    await screen.findByTestId('builtin-orbit-model-form');

    clearAddress();

    expect(await screen.findByText(zh.hostAgentConfigCleared)).toBeInTheDocument();
    expect(screen.queryByTestId('builtin-orbit-model-form')).not.toBeInTheDocument();
    expect(screen.getByLabelText('AI 服务地址')).toHaveValue('');
    expect(screen.queryByTestId('clear-host-agent-config')).not.toBeInTheDocument();
    expect(mocks.getOrbitCompanionConfig).toHaveBeenCalledTimes(1);
    expect(mocks.getAskHealth).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('button', { name: '一键重连内建 Orbit' }));

    expect(await screen.findByTestId('builtin-orbit-model-form')).toBeInTheDocument();
    expect(mocks.getOrbitCompanionConfig).toHaveBeenCalledTimes(2);
  });

  it('keeps the saved model answer instead of reading the settings back', async () => {
    renderGuide();
    await screen.findByTestId('builtin-orbit-model-form');

    saveModel();

    expect(await screen.findByTestId('orbit-config-saved')).toBeInTheDocument();
    await waitFor(() => expect(mocks.getAskHealth).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('orbit-api-key-status')).toHaveTextContent('API Key 已保存');
    expect(mocks.getOrbitCompanionConfig).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['saving the address', saveAddress],
    ['clearing the address', clearAddress],
    ['saving the model settings', saveModel],
  ])('marks the shared AI+ health stale after %s', async (_label, trigger) => {
    const queryClient = testQueryClient();
    queryClient.setQueryData(hostAgentKeys.health(), { ready: false });
    renderGuide(queryClient);
    await screen.findByTestId('builtin-orbit-model-form');
    expect(queryClient.getQueryState(hostAgentKeys.health())?.isInvalidated).toBe(false);

    trigger();

    await waitFor(() => {
      expect(queryClient.getQueryState(hostAgentKeys.health())?.isInvalidated).toBe(true);
    });
  });

  it('does not reuse a health probe that was asked before the address was saved', async () => {
    let answerFirstProbe: (value: unknown) => void = () => {};
    mocks.getAskHealth.mockImplementationOnce(
      () => new Promise((resolve) => { answerFirstProbe = resolve; }),
    );
    renderGuide();
    await screen.findByLabelText('AI 服务地址');

    saveAddress();

    expect(await screen.findByText(zh.hostAgentConfigSaved)).toBeInTheDocument();
    expect(mocks.getAskHealth).toHaveBeenCalledTimes(2);
    await act(async () => answerFirstProbe({ state: 'not_configured', configured: false, ready: false }));
    expect(screen.getByTestId('host-agent-health-state')).toHaveTextContent('已连接并就绪');
  });

  it('still explains an unreachable built-in Orbit when the probe after reconnect fails', async () => {
    // The last good answer said ready; the failed probe must not be read as that answer.
    mocks.getAskHealth.mockResolvedValueOnce(readyHealth).mockRejectedValue(new Error('probe failed'));
    renderGuide();
    await screen.findByLabelText('AI 服务地址');

    fireEvent.click(screen.getByRole('button', { name: '一键重连内建 Orbit' }));

    expect(await screen.findByTestId('host-agent-config-notice')).toHaveTextContent('Start-LifeIndex.bat');
    expect(screen.getByRole('alert')).toHaveTextContent('probe failed');
  });

  it('reports model validation and conversation reset results until the settings are touched', async () => {
    mocks.resetOrbitConversations
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new Error('reset failed'));
    renderGuide();
    const model = await screen.findByLabelText('模型名称 (Model)');
    const reset = screen.getByTestId('orbit-reset-conversations-button');

    fireEvent.change(model, { target: { value: '  ' } });
    saveModel();
    expect(screen.getByRole('alert')).toHaveTextContent(zh.hostAgentOrbitModelRequired);
    expect(mocks.putOrbitCompanionConfig).not.toHaveBeenCalled();

    fireEvent.click(reset);
    expect(await screen.findByTestId('orbit-conversations-reset')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(reset).toBeEnabled());

    fireEvent.click(reset);
    expect(await screen.findByRole('alert')).toHaveTextContent('reset failed');
    expect(screen.queryByTestId('orbit-conversations-reset')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('orbit-preset-deepseek'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(model).toHaveValue('deepseek-chat');
  });

  it('settles on the read-only notices after one refused request each', async () => {
    mocks.getSystemConfig.mockRejectedValue(blockedError());
    mocks.getV1RemoteChannels.mockRejectedValue(blockedError());
    renderGuide(retryingClient());

    expect(await screen.findByTestId('host-agent-config-blocked')).toBeInTheDocument();
    expect(await screen.findByTestId('remote-pairing-blocked')).toBeInTheDocument();
    expect(mocks.getSystemConfig).toHaveBeenCalledTimes(1);
    expect(mocks.getV1RemoteChannels).toHaveBeenCalledTimes(1);
    expect(mocks.getOrbitCompanionConfig).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not retry a failing read', async () => {
    mocks.getAskHealth.mockRejectedValue(new Error('health down'));
    mocks.getSystemConfig.mockRejectedValue(new Error('config down'));
    mocks.getV1RemoteChannels.mockRejectedValue(new Error('channels down'));
    renderGuide(retryingClient());

    expect(await screen.findByText('health down')).toBeInTheDocument();
    expect(await screen.findByText('config down')).toBeInTheDocument();
    expect(await screen.findByText('channels down')).toBeInTheDocument();
    expect(mocks.getAskHealth).toHaveBeenCalledTimes(1);
    expect(mocks.getSystemConfig).toHaveBeenCalledTimes(1);
    expect(mocks.getV1RemoteChannels).toHaveBeenCalledTimes(1);
  });

  it('turns read-only when a remote listener refuses the address save', async () => {
    mocks.putSystemConfig.mockRejectedValue(blockedError());
    renderGuide(retryingClient());
    await screen.findByTestId('builtin-orbit-model-form');

    saveAddress();

    expect(await screen.findByTestId('host-agent-config-blocked')).toBeInTheDocument();
    expect(screen.queryByLabelText('AI 服务地址')).not.toBeInTheDocument();
    expect(screen.queryByTestId('builtin-orbit-model-form')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mocks.putSystemConfig).toHaveBeenCalledTimes(1);
    expect(mocks.getSystemConfig).toHaveBeenCalledTimes(1);
    expect(mocks.getAskHealth).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'the revocation',
      () => mocks.postV1RemoteRevoke.mockRejectedValue(blockedError()),
      async () => {
        fireEvent.click(screen.getByTestId('remote-revoke-all'));
        fireEvent.click(screen.getByTestId('confirm-remote-revoke-all'));
      },
      1,
    ],
    [
      'the refresh after pairing',
      () => mocks.getV1RemoteChannels.mockResolvedValueOnce(remoteChannels).mockRejectedValue(blockedError()),
      async () => { fireEvent.click(generateButton()); },
      2,
    ],
  ])('keeps the channel cards when %s is refused', async (_label, refuse, trigger, channelReads) => {
    refuse();
    renderGuide();
    await screen.findByLabelText('配对通道');

    await trigger();

    expect(await screen.findByTestId('remote-pairing-blocked')).toBeInTheDocument();
    expect(screen.getByTestId('remote-channel-capabilities')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(mocks.getV1RemoteChannels).toHaveBeenCalledTimes(channelReads);
  });

  it('clears a pairing error on edit, and keeps the earlier code when a new origin is rejected', async () => {
    mocks.postV1RemotePair.mockRejectedValueOnce(new ApiClientError('Raw backend text.', 400, 'SOMETHING_ELSE'));
    renderGuide();
    const select = await screen.findByLabelText('配对通道');

    fireEvent.click(generateButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Raw backend text.');
    fireEvent.change(select, { target: { value: 'custom_https' } });
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());

    fireEvent.change(select, { target: { value: 'tailscale_serve' } });
    await waitFor(() => expect(generateButton()).toBeEnabled());
    fireEvent.click(generateButton());
    await screen.findByTestId('remote-pair-result');
    await waitFor(() => expect(generateButton()).toBeEnabled());

    fireEvent.change(select, { target: { value: 'custom_https' } });
    fireEvent.click(generateButton());
    expect(screen.getByRole('alert')).toHaveTextContent('请输入 https:// 开头的来源地址');
    expect(screen.getByTestId('remote-pair-result')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('自定义 HTTPS 来源'), { target: { value: 'https://a.example' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByTestId('remote-pair-result')).toBeInTheDocument();
  });

  it('reads live state again on the next visit and retains no answers or secrets', async () => {
    // The app caches for 30 seconds; this page must not.
    const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });
    const firstVisit = renderGuide(queryClient);
    await screen.findByTestId('builtin-orbit-model-form');
    fireEvent.change(screen.getByLabelText(/API Key/), { target: { value: 'sk-live-test' } });
    saveModel();
    await screen.findByTestId('orbit-config-saved');
    fireEvent.click(generateButton());
    await screen.findByTestId('remote-pair-result');

    firstVisit.unmount();

    await waitFor(() => {
      expect(queryClient.getQueryCache().findAll({ queryKey: hostAgentConfigKeys.all })).toHaveLength(0);
      expect(queryClient.getMutationCache().getAll()).toHaveLength(0);
    });
    const healthReads = mocks.getAskHealth.mock.calls.length;
    renderGuide(queryClient);
    await waitFor(() => expect(mocks.getSystemConfig).toHaveBeenCalledTimes(2));
    expect(mocks.getAskHealth).toHaveBeenCalledTimes(healthReads + 1);
    expect(screen.queryByTestId('remote-pair-result')).not.toBeInTheDocument();
  });

  it('drops typed API key and hides the old host form while switching to another host URL', async () => {
    let resolveHostB!: (value: ReturnType<typeof orbitSettings>) => void;
    mocks.getSystemConfig.mockResolvedValueOnce({
      host_agent_url: 'http://127.0.0.1:8791',
      host_agent_configured: true,
      host_agent_source: 'persisted',
      host_agent_default_url: 'http://127.0.0.1:8791',
      listener_mode: 'desktop',
    });
    mocks.getOrbitCompanionConfig
      .mockResolvedValueOnce(orbitSettings('host-a-model'))
      .mockImplementationOnce(
        () => new Promise((resolve) => {
          resolveHostB = resolve;
        }),
      );
    mocks.putSystemConfig.mockResolvedValueOnce({
      host_agent_url: 'http://127.0.0.1:9791',
      host_agent_configured: true,
      host_agent_source: 'persisted',
      host_agent_default_url: 'http://127.0.0.1:8791',
      listener_mode: 'desktop',
    });

    renderGuide();
    const apiKeyInput = await screen.findByLabelText(/API Key/);
    expect(screen.getByLabelText('模型名称 (Model)')).toHaveValue('host-a-model');
    fireEvent.change(apiKeyInput, { target: { value: 'sk-host-a-secret' } });

    const hostInput = screen.getByLabelText('AI 服务地址');
    fireEvent.change(hostInput, { target: { value: 'http://127.0.0.1:9791' } });
    saveAddress();

    // While Host B's model config is still loading, Host A's form must not remain submittable.
    await waitFor(() => {
      expect(screen.queryByTestId('builtin-orbit-model-form')).not.toBeInTheDocument();
    });

    await act(async () => {
      resolveHostB(orbitSettings('host-b-model'));
    });

    expect(await screen.findByLabelText('模型名称 (Model)')).toHaveValue('host-b-model');
    expect(screen.getByLabelText(/API Key/)).toHaveValue('');

    saveModel();
    await waitFor(() => expect(mocks.putOrbitCompanionConfig).toHaveBeenCalledTimes(1));
    expect(mocks.putOrbitCompanionConfig.mock.calls[0][0]).not.toHaveProperty('api_key');
  });

  it.each([
    ['model save', () => saveModel()],
    ['conversation reset', () => fireEvent.click(screen.getByTestId('orbit-reset-conversations-button'))],
  ])('refuses a %s fired before the host switch has re-rendered', async (_label, fire) => {
    mocks.putSystemConfig.mockImplementationOnce(() => new Promise(() => {}));
    mocks.resetOrbitConversations.mockResolvedValue({ cleared: 1 });

    renderGuide();
    await screen.findByTestId('builtin-orbit-model-form');
    fireEvent.change(screen.getByLabelText('AI 服务地址'), { target: { value: 'http://127.0.0.1:9791' } });
    saveAddress();

    // Same tick as the address save: React has not re-rendered, both controls still look enabled.
    expect(screen.getByRole('button', { name: '保存模型设置' })).toBeEnabled();
    expect(screen.getByTestId('orbit-reset-conversations-button')).toBeEnabled();
    fire();

    expect(await screen.findByRole('alert')).toHaveTextContent(zh.hostAgentConfigSaving);
    expect(mocks.putSystemConfig).toHaveBeenCalledTimes(1);
    expect(mocks.putOrbitCompanionConfig).not.toHaveBeenCalled();
    expect(mocks.resetOrbitConversations).not.toHaveBeenCalled();
    expect(screen.queryByTestId('orbit-conversations-reset')).not.toBeInTheDocument();
    expect(screen.queryByTestId('orbit-config-saved')).not.toBeInTheDocument();
  });

  it('locks Orbit save and reset controls immediately while PUT /api/system/config is in flight', async () => {
    let resolveHostSwitch!: (value: {
      host_agent_url: string;
      host_agent_configured: boolean;
      host_agent_source: string;
      host_agent_default_url: string;
      listener_mode: string;
    }) => void;
    mocks.getSystemConfig.mockResolvedValueOnce({
      host_agent_url: 'http://127.0.0.1:8791',
      host_agent_configured: true,
      host_agent_source: 'persisted',
      host_agent_default_url: 'http://127.0.0.1:8791',
      listener_mode: 'desktop',
    });
    mocks.getOrbitCompanionConfig.mockResolvedValueOnce(orbitSettings('host-a-model'));
    mocks.putSystemConfig.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveHostSwitch = resolve;
      }),
    );

    renderGuide();
    await screen.findByTestId('builtin-orbit-model-form');
    fireEvent.change(screen.getByLabelText(/API Key/), { target: { value: 'sk-host-a-inflight' } });
    fireEvent.change(screen.getByLabelText('AI 服务地址'), { target: { value: 'http://127.0.0.1:9791' } });
    saveAddress();

    // Even before PUT /api/system/config resolves, Orbit controls must be locked.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: '保存模型设置' })).toBeDisabled();
      expect(screen.getByTestId('orbit-reset-conversations-button')).toBeDisabled();
    });
    expect(mocks.putOrbitCompanionConfig).not.toHaveBeenCalled();

    await act(async () => {
      resolveHostSwitch({
        host_agent_url: 'http://127.0.0.1:9791',
        host_agent_configured: true,
        host_agent_source: 'persisted',
        host_agent_default_url: 'http://127.0.0.1:8791',
        listener_mode: 'desktop',
      });
    });
  });

  it.each([
    [
      'model save',
      () => {
        mocks.putOrbitCompanionConfig.mockImplementationOnce(() => new Promise(() => {}));
        saveModel();
      },
      () => expect(mocks.putOrbitCompanionConfig).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'deepseek-chat' }),
        'http://127.0.0.1:8787',
      ),
    ],
    [
      'conversation reset',
      () => {
        mocks.resetOrbitConversations.mockImplementationOnce(() => new Promise(() => {}));
        fireEvent.click(screen.getByTestId('orbit-reset-conversations-button'));
      },
      () => expect(mocks.resetOrbitConversations).toHaveBeenCalledWith('http://127.0.0.1:8787'),
    ],
  ])('refuses and locks host address switching while %s is in flight', async (_label, startOrbitOp, assertOrbitCall) => {
    renderGuide();
    await screen.findByTestId('builtin-orbit-model-form');
    fireEvent.change(screen.getByLabelText('AI 服务地址'), { target: { value: 'http://127.0.0.1:9791' } });
    startOrbitOp();

    // Same tick before React re-renders: synchronous guard refuses the host switch.
    saveAddress();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: '保存服务地址' })).toBeDisabled();
      expect(screen.getByTestId('fill-builtin-orbit-url')).toBeDisabled();
      expect(screen.getByTestId('clear-host-agent-config')).toBeDisabled();
    });
    expect(await screen.findByRole('alert')).toHaveTextContent(zh.hostAgentConfigSaving);
    expect(mocks.putSystemConfig).not.toHaveBeenCalled();
    assertOrbitCall();
  });

  it('routes 409 HOST_AGENT_CHANGED through localized error messages instead of raw backend text', async () => {
    mocks.putOrbitCompanionConfig.mockRejectedValueOnce(
      new ApiClientError('raw-backend-conflict-message', 409, 'HOST_AGENT_CHANGED'),
    );

    renderGuide();
    await screen.findByTestId('builtin-orbit-model-form');
    saveModel();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Host Agent 地址已变更，请刷新后重试');
    expect(alert).not.toHaveTextContent('raw-backend-conflict-message');
  });
});
