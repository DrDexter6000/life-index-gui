import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { PublicLinkDialog } from './PublicLinkDialog';

const mocks = vi.hoisted(() => ({
  getStatus: vi.fn(),
  start: vi.fn(),
  events: vi.fn(),
  stop: vi.fn(),
}));

// Keep `t` identity stable across renders (like react-i18next does in the app)
// so the open-dialog status effect does not re-run on every state update.
vi.mock('@/hooks/useTranslation', async () => {
  const zh = (await import('@/i18n/zh.json')).default as Record<string, string>;
  const t = (key: string, opts?: Record<string, unknown>) => {
    const value = zh[key] ?? key;
    if (!opts) return value;
    return Object.entries(opts).reduce(
      (str, [k, v]) => str.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), String(v)),
      value,
    );
  };
  return {
    useTranslation: () => ({ t, lang: 'zh' as const }),
  };
});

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

const idleStatus = {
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

const waitingStatus = {
  ...idleStatus,
  starting: true,
  startJobId: 'job-1',
  phase: 'waiting_for_tunnel',
  message: 'Waiting for Cloudflare to return a tunnel URL.',
  warnings: [
    'This starts a temporary token-gated Cloudflare Quick Tunnel for owner-only mobile access.',
    'Prerequisites: cloudflared must be installed, and the stable mobile server must be able to serve a built dist/ on the configured frontend port.',
  ],
};

function renderDialog(isOpen = true) {
  const onClose = vi.fn();
  render(
    <MemoryRouter>
      <PublicLinkDialog isOpen={isOpen} onClose={onClose} />
    </MemoryRouter>,
  );
  return { onClose };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getStatus.mockResolvedValue(idleStatus);
  mocks.stop.mockResolvedValue(idleStatus);
  mocks.events.mockImplementation(async function* () {});
});

describe('PublicLinkDialog', () => {
  it('points at the long-term pairing page and closes the dialog when clicked', async () => {
    const { onClose } = renderDialog();

    const link = await screen.findByTestId('public-link-long-term-link');
    expect(link).toHaveAttribute('href', '/maintenance/host-agent#host-agent-remote-heading');
    expect(link).toHaveTextContent('长期使用？前往配对与吊销手机设备');

    fireEvent.click(link);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('renders no cross-link when the dialog is closed', () => {
    renderDialog(false);
    expect(screen.queryByTestId('public-link-long-term-link')).not.toBeInTheDocument();
    expect(mocks.getStatus).not.toHaveBeenCalled();
  });

  it('localizes progress by phase and never renders backend English warnings', async () => {
    mocks.getStatus.mockResolvedValue(waitingStatus);
    renderDialog();

    const progress = await screen.findByTestId('public-link-progress-text');
    expect(progress).toHaveTextContent('正在等待 Cloudflare 返回临时隧道地址…');
    expect(screen.queryByText(/Waiting for Cloudflare to return a tunnel URL/)).not.toBeInTheDocument();
    expect(screen.queryByText(/token-gated Cloudflare Quick Tunnel/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Prerequisites: cloudflared/)).not.toBeInTheDocument();
  });

  it.each([
    ['queued', '正在准备启动公开链接…'],
    ['launching', '正在启动移动端服务与 Cloudflare 隧道…'],
    ['waiting_for_tunnel', '正在等待 Cloudflare 返回临时隧道地址…'],
  ])('maps %s to localized Chinese progress copy', async (phase, expected) => {
    mocks.getStatus.mockResolvedValue({ ...waitingStatus, phase });
    renderDialog();

    expect(await screen.findByTestId('public-link-progress-text')).toHaveTextContent(expected);
  });

  it.each([
    [
      'PUBLIC_LINK_START_TIMEOUT',
      '等待 Cloudflare 分配临时隧道超时，可能受当前网络环境限制；请检查网络或稍后重试，长期使用可改用 Tailscale Serve / 自定义 HTTPS 配对。',
    ],
    [
      'PUBLIC_LINK_PORT_IN_USE',
      '公开链接需要的本机端口已被占用（默认 15173）。请停止占用该端口的进程或上一次未退出的隧道后重试。',
    ],
    [
      'PUBLIC_LINK_CLOUDFLARED_MISSING',
      '本机未安装 cloudflared，无法创建 Cloudflare 临时隧道。请先安装 cloudflared 后重试。',
    ],
    ['PUBLIC_LINK_SCRIPT_MISSING', '公开链接启动脚本缺失，无法创建临时隧道。'],
    ['PUBLIC_LINK_POWERSHELL_MISSING', '本机未找到 PowerShell，无法启动公开链接隧道脚本。'],
    ['PUBLIC_LINK_OUTPUT_INVALID', '隧道启动返回的结果格式异常，请稍后重试。'],
    ['PUBLIC_LINK_OPS_DISABLED', '当前后端运行模式下已禁用公开链接开关，请在桌面端操作。'],
    [
      'PUBLIC_LINK_START_FAILED',
      '公开链接启动失败。请检查本机移动服务与 cloudflared 是否正常运行，或稍后重试。',
    ],
  ])('maps backend error code %s to human-readable copy', async (code, expected) => {
    mocks.start.mockResolvedValue({
      ...idleStatus,
      status: 'error',
      phase: 'failed',
      error: { code, message: 'Timed out waiting for Cloudflare tunnel URL.' },
    });
    renderDialog();

    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '生成公开链接' }));

    const banner = await screen.findByTestId('public-link-error');
    expect(banner).toHaveTextContent(expected);
    expect(screen.queryByText(/Timed out waiting for Cloudflare tunnel URL/)).not.toBeInTheDocument();
  });

  it('offers a clickable cancel action while status.starting is true', async () => {
    mocks.getStatus.mockResolvedValueOnce(waitingStatus).mockResolvedValue(idleStatus);
    renderDialog();

    const cancel = await screen.findByTestId('public-link-cancel-generating');
    expect(cancel).toHaveTextContent('取消生成');
    expect(cancel).toBeEnabled();

    fireEvent.click(cancel);

    await waitFor(() => expect(mocks.stop).toHaveBeenCalledTimes(1));
    expect(mocks.stop).toHaveBeenCalledWith({ jobId: 'job-1' });
    expect(await screen.findByRole('button', { name: '生成公开链接' })).toBeInTheDocument();
  });

  it('cancels an in-flight generation started from the dialog', async () => {
    mocks.start.mockResolvedValue(waitingStatus);
    mocks.events.mockImplementation(async function* (options?: { signal?: AbortSignal }) {
      yield { type: 'status', data: waitingStatus };
      await new Promise<void>((resolve) => {
        if (options?.signal?.aborted) resolve();
        else options?.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      throw new DOMException('Aborted', 'AbortError');
    });
    renderDialog();

    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: '生成公开链接' }));

    const cancel = await screen.findByTestId('public-link-cancel-generating');
    expect(cancel).toBeEnabled();
    // The job id is known once start() has answered and the stream is open.
    await waitFor(() => expect(mocks.events).toHaveBeenCalledTimes(1));
    fireEvent.click(cancel);

    await waitFor(() => expect(mocks.stop).toHaveBeenCalledTimes(1));
    expect(mocks.stop).toHaveBeenCalledWith({ jobId: 'job-1' });
    expect(await screen.findByRole('button', { name: '生成公开链接' })).toBeInTheDocument();
  });

  it('resubscribes to SSE when reopened while starting and transitions to ready', async () => {
    mocks.getStatus.mockResolvedValueOnce(waitingStatus);
    mocks.events.mockImplementationOnce(async function* () {
      yield {
        type: 'ready',
        data: {
          ...idleStatus,
          running: true,
          starting: false,
          phase: 'ready',
          tunnelUrl: 'https://reopened.trycloudflare.com',
          oneTimeUrl: 'https://reopened.trycloudflare.com/link?code=reopen1',
        },
      };
    });
    renderDialog();

    expect(await screen.findByText('https://reopened.trycloudflare.com/link?code=reopen1')).toBeInTheDocument();
    expect(mocks.events).toHaveBeenCalledTimes(1);
  });

  it('stops a running link by its job id', async () => {
    mocks.getStatus.mockResolvedValueOnce({
      ...idleStatus,
      running: true,
      startJobId: 'job-7',
      phase: 'ready',
      tunnelUrl: 'https://running.trycloudflare.com',
    });
    renderDialog();

    fireEvent.click(await screen.findByRole('button', { name: '停止公开链接' }));

    await waitFor(() => expect(mocks.stop).toHaveBeenCalledWith({ jobId: 'job-7' }));
    expect(await screen.findByRole('button', { name: '生成公开链接' })).toBeInTheDocument();
  });

  it('closes on Escape while open', async () => {
    const { onClose } = renderDialog();
    await screen.findByRole('dialog');

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('resets risk acknowledgement on reopen and focuses the dialog on open', async () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <PublicLinkDialog isOpen={true} onClose={onClose} />
      </MemoryRouter>,
    );

    const dialog = await screen.findByRole('dialog');
    expect(document.activeElement).toBe(dialog);

    const checkbox = screen.getByRole('checkbox');
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();

    rerender(
      <MemoryRouter>
        <PublicLinkDialog isOpen={false} onClose={onClose} />
      </MemoryRouter>,
    );
    rerender(
      <MemoryRouter>
        <PublicLinkDialog isOpen={true} onClose={onClose} />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('checkbox')).not.toBeChecked();
  });

  it('disables cancel button with stopping label while stop request is in flight', async () => {
    let resolveStop!: (value: typeof idleStatus) => void;
    mocks.getStatus.mockResolvedValueOnce(waitingStatus);
    mocks.stop.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveStop = resolve;
      }),
    );
    renderDialog();

    const cancel = await screen.findByTestId('public-link-cancel-generating');
    fireEvent.click(cancel);

    await waitFor(() => {
      expect(screen.getByTestId('public-link-cancel-generating')).toBeDisabled();
    });
    expect(screen.getByTestId('public-link-cancel-generating')).toHaveTextContent('停止中...');

    resolveStop(idleStatus);
    expect(await screen.findByRole('button', { name: '生成公开链接' })).toBeInTheDocument();
  });
});
