import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { TopNavBar } from './TopNavBar';
import { useUIStore } from '@/stores/ui';
import enTranslations from '@/i18n/en.json';
import zhTranslations from '@/i18n/zh.json';
import { AI_PLUS_FEATURE_ENABLES } from '@/lib/health-status';

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="current-path">{location.pathname}</div>;
}

const mocks = vi.hoisted(() => ({
  hostAgentHealth: {
    data: {
      schema_version: 'gui.host_agent.health.v1',
      running: true,
      ready: true,
      degraded: false,
      reason: 'ready',
      runtime: { kind: 'external-host-agent', interface_version: 'v1' },
      checks: [],
    } as Record<string, unknown> | null,
    isLoading: false,
    isError: false,
    error: null as Error | null,
  },
  publicLinkAPI: {
    getStatus: vi.fn(),
    start: vi.fn(),
    events: vi.fn(),
    stop: vi.fn(),
    exchange: vi.fn(),
  },
}));

vi.mock('@/hooks/useHostAgent', async () => {
  const { getHostAgentCapability } = await vi.importActual<typeof import('@/lib/health-status')>('@/lib/health-status');
  return {
    useHostAgentHealth: () => mocks.hostAgentHealth,
    useHostAgentCapability: () => getHostAgentCapability(
      mocks.hostAgentHealth.data as Parameters<typeof getHostAgentCapability>[0],
      {
        isLoading: mocks.hostAgentHealth.isLoading,
        isError: mocks.hostAgentHealth.isError,
      },
    ),
  };
});

vi.mock('@/lib/api-client', () => ({
  publicLinkAPI: mocks.publicLinkAPI,
}));

const readyHostAgentHealth = {
  schema_version: 'gui.host_agent.health.v1',
  running: true,
  ready: true,
  degraded: false,
  reason: 'ready',
  runtime: { kind: 'external-host-agent', interface_version: 'v1' },
  checks: [],
};

describe('TopNavBar', () => {
  const cssSource = fs.readFileSync(path.resolve(__dirname, '../../styles/tailwind.css'), 'utf8');

  beforeEach(() => {
    useUIStore.getState().setAppPhase('content');
    useUIStore.getState().setLang('zh');
    mocks.hostAgentHealth.data = readyHostAgentHealth;
    mocks.hostAgentHealth.isLoading = false;
    mocks.hostAgentHealth.isError = false;
    mocks.hostAgentHealth.error = null;
    AI_PLUS_FEATURE_ENABLES.groundedQuery = false;
    AI_PLUS_FEATURE_ENABLES.smartMetadata = false;
  });

  afterEach(() => {
    AI_PLUS_FEATURE_ENABLES.groundedQuery = false;
    AI_PLUS_FEATURE_ENABLES.smartMetadata = false;
  });

  it('uses the compact navigation logo token instead of the display logo token', () => {
    render(
      <MemoryRouter initialEntries={['/home']}>
        <TopNavBar />
      </MemoryRouter>,
    );

    const brandLink = screen.getByRole('link', { name: /Life Index/i });
    const brandText = brandLink.querySelector('span');

    expect(brandText?.className).toContain('text-[var(--text-nav-logo)]');
    expect(brandText?.className).not.toContain('text-[var(--text-logo)]');
  });

  it('uses mobile brand hooks so the nav mark can be scaled and centered against the menu button', () => {
    render(
      <MemoryRouter initialEntries={['/home']}>
        <TopNavBar />
      </MemoryRouter>,
    );

    const brandLink = screen.getByRole('link', { name: /Life Index/i });
    const menuButton = screen.getByRole('button', { name: /切换菜单|toggle menu/i });

    expect(brandLink).toHaveClass('top-nav-brand');
    expect(brandLink.querySelector('.top-nav-brand-orb')).toBeInTheDocument();
    expect(brandLink.querySelector('.top-nav-brand-text')).toBeInTheDocument();
    expect(menuButton).toHaveClass('top-nav-mobile-toggle');
  });

  it('defines compact mobile nav and page-title rhythm tokens', () => {
    expect(cssSource).toContain('--text-nav-logo-mobile: 0.72rem');
    expect(cssSource).toContain('--layout-nav-clearance-mobile: 4rem');
    expect(cssSource).toContain('--layout-page-top-mobile: clamp(0.75rem, 2dvh, 1.25rem)');
    expect(cssSource).toContain('@media (max-width: 640px)');
    expect(cssSource).toContain('.top-nav-brand-orb');
    expect(cssSource).toContain('transform: translateY(2px)');
    expect(cssSource).toContain('--li-page-top: var(--layout-page-top-mobile)');
  });

  it('activates the write surface when clicking Write from the hero route', async () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <TopNavBar />
        <LocationProbe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('link', { name: /写入/i }));

    await waitFor(() => {
      expect(screen.getByTestId('current-path')).toHaveTextContent('/home');
    });
    expect(useUIStore.getState().homeActivated).toBe(true);
  });

  it('marks Write active on the hero route', () => {
    render(
      <MemoryRouter initialEntries={['/']}>
        <TopNavBar />
      </MemoryRouter>,
    );

    expect(screen.getByRole('link', { name: /写入/i }).className).toContain('text-[var(--color-gold)]');
  });

  it('returns to the full-bright cover screen when clicking the brand from another route', async () => {
    useUIStore.getState().setHomeActivated(true);
    useUIStore.getState().setAppPhase('hero');

    render(
      <MemoryRouter initialEntries={['/recall']}>
        <TopNavBar />
        <LocationProbe />
      </MemoryRouter>,
    );

    fireEvent.click(screen.getByRole('link', { name: /Life Index/i }));

    await waitFor(() => {
      expect(screen.getByTestId('current-path')).toHaveTextContent('/');
    });
    expect(useUIStore.getState().homeActivated).toBe(false);
    expect(useUIStore.getState().appPhase).toBe('content');
  });

  it('keeps the desktop center capsule limited to the three primary destinations', () => {
    render(
      <MemoryRouter initialEntries={['/home']}>
        <TopNavBar />
      </MemoryRouter>,
    );

    const capsule = screen.getByTestId('desktop-nav-capsule');
    expect(within(capsule).getByRole('link', { name: /写入/i })).toBeInTheDocument();
    expect(within(capsule).getByRole('link', { name: /搜索/i })).toBeInTheDocument();
    expect(within(capsule).getByRole('link', { name: /面板/i })).toBeInTheDocument();
    expect(within(capsule).queryByText('AI+')).not.toBeInTheDocument();
    expect(within(capsule).queryByText(/ENG|EN/)).not.toBeInTheDocument();
    expect(within(capsule).queryByText(/公开链接|Public/i)).not.toBeInTheDocument();
  });

  it('keeps the three main nav labels Chinese-first in English mode', () => {
    useUIStore.getState().setLang('en');

    render(
      <MemoryRouter initialEntries={['/home']}>
        <TopNavBar />
      </MemoryRouter>,
    );

    const capsule = screen.getByTestId('desktop-nav-capsule');
    // Owner decision (2026-12-24): these three read Chinese first in every language.
    const labels = within(capsule).getAllByRole('link').map((link) => link.textContent);
    expect(labels).toEqual(['写入WRITE', '搜索SEARCH', '面板PANEL']);
    const primarySpan = within(capsule).getByRole('link', { name: /WRITE/i }).querySelector('span.font-medium');
    expect(primarySpan?.textContent).toBe('写入');
  });

  it('shows the Orbit AI+ capsule as a desktop status and console trigger', () => {
    render(
      <MemoryRouter initialEntries={['/home']}>
        <TopNavBar />
      </MemoryRouter>,
    );

    const indicator = screen.getByTestId('smart-capability-status');
    expect(indicator).toBeInTheDocument();
    expect(indicator.tagName).toBe('BUTTON');
    expect(indicator).toHaveAttribute('aria-haspopup', 'dialog');
    expect(indicator.textContent).toContain('AI+');
    expect(indicator.textContent).toMatch(/星轨|Orbit/);
  });

  it('always shows cyan capsule style regardless of connection state', () => {
    mocks.hostAgentHealth.data = {
      ...readyHostAgentHealth,
      ready: false,
      reason: 'host-agent-not-ready',
    };

    render(
      <MemoryRouter initialEntries={['/home']}>
        <TopNavBar />
      </MemoryRouter>,
    );

    const indicator = screen.getByTestId('smart-capability-status');
    expect(indicator.className).toContain('text-[var(--color-cyan)]');
    expect(indicator.className).toContain('border-[var(--color-cyan)]/20');
  });

  describe('Orbit AI+ connection dot', () => {
    it('shows the green dot when online', () => {
      AI_PLUS_FEATURE_ENABLES.groundedQuery = true;
      mocks.hostAgentHealth.data = readyHostAgentHealth;
      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      const dot = screen.getByTestId('smart-capability-dot');
      expect(dot).toBeInTheDocument();
      expect(dot.getAttribute('style')).toContain('var(--color-green)');
      expect(screen.getByTestId('smart-capability-status')).toHaveAttribute(
        'data-connection-state',
        'online',
      );
    });

    it('shows the neutral dot only while checking', () => {
      mocks.hostAgentHealth.isLoading = true;
      mocks.hostAgentHealth.data = null;
      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      const dot = screen.getByTestId('smart-capability-dot');
      expect(dot).toBeInTheDocument();
      expect(dot.getAttribute('style')).toContain('var(--color-muted)');
      expect(screen.getByTestId('smart-capability-status')).toHaveAttribute(
        'data-connection-state',
        'checking',
      );
    });

    it.each<[string, () => void]>([
      [
        'host-agent health is ready but all AI+ features are frozen',
        () => {
          mocks.hostAgentHealth.data = readyHostAgentHealth;
        },
      ],
      [
        'host-agent health errors',
        () => {
          mocks.hostAgentHealth.isError = true;
          mocks.hostAgentHealth.error = new Error('health failed');
        },
      ],
      [
        'no host-agent health data exists',
        () => {
          mocks.hostAgentHealth.data = null;
        },
      ],
      [
        'host-agent health is not ready (unconfigured)',
        () => {
          mocks.hostAgentHealth.data = {
            ...readyHostAgentHealth,
            ready: false,
            reason: 'host-agent-unconfigured',
          };
        },
      ],
      [
        'host-agent health is down',
        () => {
          AI_PLUS_FEATURE_ENABLES.groundedQuery = true;
          mocks.hostAgentHealth.data = {
            ...readyHostAgentHealth,
            running: false,
            ready: false,
            reason: 'host-agent-unconfigured',
          };
        },
      ],
      [
        'host-agent health is degraded',
        () => {
          AI_PLUS_FEATURE_ENABLES.groundedQuery = true;
          mocks.hostAgentHealth.data = {
            ...readyHostAgentHealth,
            ready: true,
            degraded: true,
            reason: 'host-agent-degraded',
          };
        },
      ],
    ])('renders NO amber/orange warning dot when %s', (_label, setup) => {
      setup();
      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      // The global top bar stays 100% calm offline: no visible indicator dot,
      // while keeping a zero-shift reserved slot so the desktop nav never jumps.
      expect(screen.queryByTestId('smart-capability-dot')).not.toBeInTheDocument();
      const reservedSlot = screen.getByTestId('smart-capability-dot-slot');
      expect(reservedSlot).toBeInTheDocument();
      expect(reservedSlot.className).toContain('h-1.5');
      expect(reservedSlot.className).toContain('w-1.5');
      expect(reservedSlot.className).toContain('opacity-0');
      expect(screen.getByTestId('smart-capability-status')).toHaveAttribute(
        'data-connection-state',
        'offline',
      );
    });

    it('ignores non-gating host-agent health details when health is ready', () => {
      AI_PLUS_FEATURE_ENABLES.groundedQuery = true;
      mocks.hostAgentHealth.data = {
        ...readyHostAgentHealth,
        checks: [{ name: 'runtime-note', status: 'warn', detail: 'diagnostic only' }],
      };
      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      const dot = screen.getByTestId('smart-capability-dot');
      expect(dot).toBeInTheDocument();
      expect(dot.getAttribute('style')).toContain('var(--color-green)');
    });
  });

  describe('no endpoint / model / token leak', () => {
    it('never renders host-agent runtime URLs, model names, or token sources', () => {
      mocks.hostAgentHealth.data = {
        ...readyHostAgentHealth,
        runtime: {
          kind: 'external-host-agent',
          endpoint: 'http://127.0.0.1:8642/v1',
          model: 'hermes-agent',
          token_source: 'env:LIFE_INDEX_LLM_API_KEY',
        },
      };
      const { container } = render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      expect(container.textContent).not.toContain('http://127.0.0.1:8642');
      expect(container.textContent).not.toContain('hermes-agent');
      expect(container.textContent).not.toContain('env:LIFE_INDEX_LLM_API_KEY');
    });

    it('never renders raw host-agent health diagnostic text', () => {
      mocks.hostAgentHealth.data = {
        ...readyHostAgentHealth,
        ready: false,
        reason: 'host-agent-runtime-failed',
        checks: [{ name: 'runtime', status: 'fail', error: 'Connection refused to http://127.0.0.1:8642/v1' }],
      };
      const { container } = render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      expect(container.textContent).not.toContain('Connection refused');
      expect(container.textContent).not.toContain('http://127.0.0.1:8642');
    });
  });

  describe('Orbit AI+ console structure', () => {
    it('opens an online console with public link and language rows without hard-boundary content', async () => {
      AI_PLUS_FEATURE_ENABLES.groundedQuery = true;
      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByTestId('smart-capability-status'));

      const console = await screen.findByTestId('orbit-console');
      expect(within(console).getByText(/在线 ONLINE|ONLINE/i)).toBeInTheDocument();
      expect(within(console).getByText(/AI 伴侣已就绪|AI companion is ready/i)).toBeInTheDocument();
      expect(within(console).getByRole('button', { name: /公开链接|public link/i })).toBeInTheDocument();
      expect(within(console).getAllByText(/语言|Language/i).length).toBeGreaterThan(0);
      expect(console.textContent).not.toMatch(/Life Index Mind|model selector|模型选择|LLM 设置|telemetry|遥测|思维共振/i);
    });

    it('opens an offline console with the permanent AI settings shortcut and public-link trigger', async () => {
      mocks.hostAgentHealth.data = {
        ...readyHostAgentHealth,
        running: false,
        ready: false,
        reason: 'host-agent-unconfigured',
      };
      mocks.publicLinkAPI.getStatus.mockResolvedValue({
        running: false,
        tunnelUrl: null,
        oneTimeUrl: null,
        qrDataUrl: null,
        frontendUrl: 'http://127.0.0.1:5173',
        logDir: null,
        processes: [],
        warnings: [],
      });
      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByTestId('smart-capability-status'));

      const console = await screen.findByTestId('orbit-console');
      expect(within(console).getByText(/离线 OFFLINE|OFFLINE/i)).toBeInTheDocument();
      expect(within(console).getByText(/未连接 AI 伴侣|No AI companion connected/i)).toBeInTheDocument();
      // The settings shortcut is permanent: it keeps its target and the
      // plain-language offline subtitle instead of the retired guidance block.
      const aiSettingsLink = within(console).getByTestId('orbit-console-ai-settings');
      expect(aiSettingsLink).toHaveAttribute('href', '/maintenance/host-agent');
      expect(aiSettingsLink).toHaveTextContent(/星轨 AI\+ 设置|Orbit AI\+ Settings/i);
      expect(aiSettingsLink).toHaveTextContent(/尚未连接 · 点此设置你的 AI|Not connected · set up your AI/i);
      fireEvent.click(within(console).getByRole('button', { name: /公开链接|public link/i }));

      expect(await screen.findByRole('dialog', { name: /公开链接|public link/i })).toBeInTheDocument();
    });

    it('uses frosted neutral-dark surface, locale-invariant widths, Orbit AI+ SSOT copy, and time-aware footer', () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-12-22T09:30:00'));
      try {
        mocks.hostAgentHealth.data = {
          ...readyHostAgentHealth,
          running: false,
          ready: false,
          reason: 'host-agent-unconfigured',
        };
        render(
          <MemoryRouter initialEntries={['/home']}>
            <TopNavBar />
          </MemoryRouter>,
        );

        const trigger = screen.getByTestId('smart-capability-status');
        expect(trigger.className).toContain('w-[144px]');
        expect(trigger.className).toContain('whitespace-nowrap');

        fireEvent.click(trigger);

        const consoleSource = fs.readFileSync(path.resolve(__dirname, './OrbitConsole.tsx'), 'utf8');
        const consoleEl = screen.getByTestId('orbit-console');
        expect(consoleEl.className).toContain('w-[388px]');
        expect(consoleSource).toContain("backdropFilter: 'blur(9px) saturate(140%)'");
        expect(within(consoleEl).getByTestId('orbit-console-footer')).toHaveTextContent(/晨星已升起/);
        expect(enTranslations.orbitTrigger).toBe('Orbit AI+');
        expect(enTranslations.orbitConsoleTitle).toBe('Orbit AI+');
        expect(enTranslations.aiPlusConnectionTitle).toBe('Orbit AI+ Connection');
        expect(enTranslations.orbitStatusOffline).toBe('OFFLINE');
        expect(enTranslations.orbitStatusOnline).toBe('ONLINE');
        expect(enTranslations.orbitConsoleFooterMorning).toMatch(/Morning light, Starweaver/i);
        expect(cssSource).toContain('rgba(14, 14, 15, 0.84)');

        // Brand Terminology SSOT guard: Orbit AI+ replaces Starweave AI+ everywhere in i18n
        // while preserving the user persona "Starweaver".
        const allI18nValues = [...Object.values(enTranslations), ...Object.values(zhTranslations)];
        expect(allI18nValues.some((value) => /\bStarweave\b/.test(value))).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('mobile M1 menu footer', () => {
    it('renders an EN single-line Orbit AI+ footer with no public-link entry', async () => {
      AI_PLUS_FEATURE_ENABLES.groundedQuery = true;
      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByRole('button', { name: /toggle menu|切换菜单/i }));

      const menu = await screen.findByRole('dialog', { name: /navigation menu|导航菜单/i });
      expect(within(menu).queryByRole('button', { name: /public link/i })).not.toBeInTheDocument();
      const footer = within(menu).getByTestId('mobile-orbit-footer');
      const label = within(footer).getByTestId('mobile-orbit-label');
      const zhButton = within(footer).getByRole('button', { name: /Switch to Chinese|切换到中文/i });
      const enButton = within(footer).getByRole('button', { name: /Switch to English|切换到英文/i });

      fireEvent.click(enButton);

      expect(footer.className).toContain('flex-nowrap');
      expect(footer.getAttribute('style')).toContain('white-space: nowrap');
      await waitFor(() => expect(label).toHaveTextContent('Orbit AI+'));
      expect(footer.textContent).not.toMatch(/online|offline|connected|disconnected|已连|未连/i);
      expect(zhButton.getAttribute('style')).toContain('font-size: 0.75rem');
      expect(enButton.getAttribute('style')).toContain('font-size: 0.75rem');
    });
  });

  describe('Orbit AI+ console and public link control', () => {
    beforeEach(() => {
      AI_PLUS_FEATURE_ENABLES.groundedQuery = true;
      mocks.publicLinkAPI.getStatus.mockReset();
      mocks.publicLinkAPI.start.mockReset();
      mocks.publicLinkAPI.events.mockReset();
      mocks.publicLinkAPI.stop.mockReset();
      mocks.publicLinkAPI.getStatus.mockResolvedValue({
        running: false,
        tunnelUrl: null,
        oneTimeUrl: null,
        qrDataUrl: null,
        frontendUrl: 'http://127.0.0.1:5173',
        logDir: null,
        processes: [],
        warnings: [],
      });
    });

    it('opens a public-link panel and requires risk acknowledgement before start', async () => {
      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByTestId('smart-capability-status'));
      const console = await screen.findByTestId('orbit-console');
      fireEvent.click(within(console).getByRole('button', { name: /公开链接|public link/i }));

      expect(await screen.findByRole('dialog', { name: /公开链接|public link/i })).toBeInTheDocument();
      expect(screen.getByText(/真实日记数据|real journal data/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /生成公开链接|generate public link/i })).toBeDisabled();
      expect(mocks.publicLinkAPI.start).not.toHaveBeenCalled();
    });

    it('starts the tunnel after acknowledgement and displays the phone URL', async () => {
      mocks.publicLinkAPI.start.mockResolvedValue({
        schema_version: 'gui.remote_link.v1',
        status: 'online',
        running: true,
        tunnelUrl: 'https://phone-test.trycloudflare.com',
        oneTimeUrl: 'https://phone-test.trycloudflare.com/link?code=abc123',
        oneTimeCode: 'abc123',
        url: 'https://phone-test.trycloudflare.com',
        one_time_code: 'abc123',
        expiresAt: '2026-07-03T12:00:00.000Z',
        codeExpiresAt: '2026-07-03T00:02:00.000Z',
        expires_at: '2026-07-03T12:00:00.000Z',
        code_expires_at: '2026-07-03T00:02:00.000Z',
        qrDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
        qr: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
        frontendUrl: 'http://127.0.0.1:5173',
        logDir: '.tmp/mobile-tunnel-logs/test',
        processes: [{ name: 'cloudflared', pid: 4321 }],
        warnings: ['Start Vite with LIFE_INDEX_ALLOW_TRYCLOUDFLARE_HOSTS=1.'],
      });

      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByTestId('smart-capability-status'));
      const console = await screen.findByTestId('orbit-console');
      fireEvent.click(within(console).getByRole('button', { name: /公开链接|public link/i }));
      fireEvent.click(await screen.findByRole('checkbox', { name: /我确认|I understand/i }));
      fireEvent.click(screen.getByRole('button', { name: /生成公开链接|generate public link/i }));

      expect(mocks.publicLinkAPI.start).toHaveBeenCalledWith({ acceptRisk: true });
      expect(await screen.findByText('https://phone-test.trycloudflare.com/link?code=abc123')).toBeInTheDocument();
      expect(screen.getAllByText('abc123').length).toBeGreaterThan(0);
      expect(screen.getByText(/2026-07-03T12:00:00.000Z/)).toBeInTheDocument();
      expect(screen.getByAltText(/QR code|二维码/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /停止公开链接|stop public link/i })).toBeInTheDocument();
    });

    it('streams public-link progress from the Orbit AI+ console entry', async () => {
      mocks.publicLinkAPI.getStatus.mockImplementation(() => new Promise(() => {}));
      mocks.publicLinkAPI.start.mockResolvedValue({
        running: false,
        starting: true,
        startJobId: 'job-1',
        phase: 'waiting_for_tunnel',
        message: 'Public link start requested.',
        error: null,
        tunnelUrl: null,
        oneTimeUrl: null,
        qrDataUrl: null,
        frontendUrl: null,
        logDir: null,
        processes: [],
        warnings: ['Requires cloudflared.'],
      });
      let releaseReady: (() => void) | undefined;
      const readyReleased = new Promise<void>((resolve) => {
        releaseReady = resolve;
      });
      mocks.publicLinkAPI.events.mockImplementation(async function* () {
        yield {
          type: 'status',
          data: {
            running: false,
            starting: true,
            startJobId: 'job-1',
            phase: 'waiting_for_tunnel',
            message: 'Waiting for Cloudflare to return a tunnel URL.',
            error: null,
            tunnelUrl: null,
            oneTimeUrl: null,
            qrDataUrl: null,
            frontendUrl: null,
            logDir: null,
            processes: [],
            warnings: ['Requires cloudflared.'],
          },
        };
        await readyReleased;
        yield {
          type: 'ready',
          data: {
            running: true,
            starting: false,
            startJobId: 'job-1',
            phase: 'ready',
            message: 'Public link ready.',
            error: null,
            tunnelUrl: 'https://phone-ready.trycloudflare.com',
            oneTimeUrl: 'https://phone-ready.trycloudflare.com/link?code=ready',
            qrDataUrl: null,
            frontendUrl: 'http://127.0.0.1:5173',
            logDir: null,
            processes: [{ name: 'cloudflared', pid: 4321 }],
            warnings: [],
          },
        };
      });

      render(
        <MemoryRouter initialEntries={['/home']}>
          <TopNavBar />
        </MemoryRouter>,
      );

      fireEvent.click(screen.getByTestId('smart-capability-status'));
      const console = await screen.findByTestId('orbit-console');
      fireEvent.click(within(console).getByRole('button', { name: /公开链接|public link/i }));
      fireEvent.click(await screen.findByRole('checkbox', { name: /我确认|I understand/i }));
      fireEvent.click(screen.getByRole('button', { name: /生成公开链接|generate public link/i }));

      expect(await screen.findByText('正在等待 Cloudflare 返回临时隧道地址…')).toBeInTheDocument();
      expect(mocks.publicLinkAPI.events).toHaveBeenCalledTimes(1);
      releaseReady?.();
      expect(await screen.findByText('https://phone-ready.trycloudflare.com/link?code=ready')).toBeInTheDocument();
    });

  });
});
