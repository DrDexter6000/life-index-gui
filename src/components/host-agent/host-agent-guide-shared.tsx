/** Presentational pieces and pure helpers shared by the Host Agent guide sections. */
import { ApiClientError } from '@/api';
import { handleSpotlightPointerMove } from '@/components/surface';
import { useTranslation } from '@/hooks/useTranslation';
import { getUserMessage } from '@/lib/error-messages';

export type CopyState = 'idle' | 'copied' | 'error';

export const PRIMARY_BUTTON =
  'li-action-btn inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full border border-[var(--color-gold)]/30 bg-[var(--color-gold-10)] px-5 py-2.5 text-xs font-medium uppercase tracking-wider text-[var(--color-gold)] hover:border-[var(--color-gold)]/50 hover:text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50';
export const SECONDARY_BUTTON =
  'inline-flex shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full border border-[var(--color-hairline)] bg-[var(--color-ether-surface-ghost)] px-5 py-2.5 text-xs font-medium uppercase tracking-wider text-[var(--color-secondary)] transition-colors duration-300 hover:border-[var(--color-gold)]/30 hover:text-[var(--color-primary)] disabled:cursor-not-allowed disabled:opacity-50';
export const FIELD_CLASS =
  'li-ether-input w-full rounded-xl px-4 py-3 text-sm text-[var(--color-primary)] outline-none placeholder:italic placeholder:text-[var(--color-secondary)]';

export function errorMessage(error: unknown, lang?: 'zh' | 'en'): string {
  if (error instanceof ApiClientError && error.code === 'HOST_AGENT_CHANGED') {
    return getUserMessage(error.code, lang);
  }
  return error instanceof Error ? error.message : String(error);
}

export function isPublicLinkAuthBlocked(error: unknown): boolean {
  return (
    error instanceof ApiClientError &&
    error.status === 403 &&
    error.code === 'PUBLIC_LINK_AUTH_BLOCKED'
  );
}

export function describeApiError(
  error: unknown,
  keys: Record<string, string>,
  t: (key: string) => string,
): string {
  const key = error instanceof ApiClientError ? keys[error.code] : undefined;
  return key ? t(key) : errorMessage(error);
}

/** Same shape the backend accepts: https:// plus host[:port], nothing else. */
export function validCustomOrigin(value: string): boolean {
  if (!/^https:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return (
      Boolean(url.hostname) &&
      url.port !== '0' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function validHostAgentUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.host);
  } catch {
    return false;
  }
}

export function buildExternalHarnessOnboardingPrompt(lang: string): string {
  if (lang === 'en') {
    return [
      'Please connect yourself (as an external Host Agent harness) to my local Life Index GUI (Orbit AI+).',
      '',
      '1. Read `docs/HOST_AGENT_HANDOFF.md` in the Life Index GUI repository and implement a local HTTP daemon on `http://127.0.0.1:8791` (or tell me the loopback port you bind) with exactly 2 endpoints:',
      '   - `GET /health` -> JSON `gui.host_agent.health.v1` (`running: true`, `ready: true`, `degraded: false`, `mode: "READY"`, `runtime: { kind, interface_version: "v1" }`). Never call an LLM inside `/health`.',
      '   - `POST /query/stream` -> `text/event-stream` SSE emitting `status`, `evidence`, `delta`, and `final` (`gui.host_agent.query_response.v1`, where `mode === answer.mode` and `UNGROUNDED` carries empty `evidence`).',
      '2. Data boundary (non-negotiable): NEVER read or write `Journals/`, `attachments/`, `entity_graph.yaml`, or SQLite indexes directly. Retrieve archive evidence strictly through read-only `life-index` CLI (`search --compact`, `journal get`, `brief`) or persistent `life-index` MCP (`python -m tools.mcp_projection`, excluding `fragment_add`).',
      '3. Verify `curl http://127.0.0.1:8791/health` returns `ready: true`, then tell me the URL so I can save it in `/maintenance/host-agent` (or set `LIFE_INDEX_HOST_AGENT_URL`).',
    ].join('\n');
  }
  return [
    '请把你自身（外部宿主 Agent Harness）自动配置并接入到我本机的 Life Index GUI（Orbit AI+）：',
    '',
    '1. 阅读 Life Index GUI 仓库中的 `docs/HOST_AGENT_HANDOFF.md`，在本机回环地址（默认 `http://127.0.0.1:8791`）起一个常驻 HTTP/SSE 伴生接口，严格实现 2 个端点：',
    '   - `GET /health` → 返回 `gui.host_agent.health.v1` JSON（`running: true`, `ready: true`, `degraded: false`, `mode: "READY"`, `runtime: { kind, interface_version: "v1" }`）；`/health` 严禁调用大模型。',
    '   - `POST /query/stream` → 返回 `text/event-stream` SSE，依次输出 `status`、`evidence`、`delta` 与 `final`（`gui.host_agent.query_response.v1`，保证顶层 `mode === answer.mode`，无证据时为 `UNGROUNDED` 且 `evidence` 为空）。',
    '2. 数据安全红线：严禁直接读写 `Journals/`、`attachments/`、`entity_graph.yaml` 或 SQLite 索引；所有检索必须走只读 `life-index` CLI（`search --compact` / `journal get` / `brief`）或持久 MCP（`python -m tools.mcp_projection`，严禁向搜索暴露可写的 `fragment_add`）。',
    '3. 启动后自检 `GET /health` 返回 `ready: true`，并把地址发给我，我会在 GUI 的 `/maintenance/host-agent` 中保存连接（或设置 `LIFE_INDEX_HOST_AGENT_URL`）。',
  ].join('\n');
}

export function HealthMetric({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="li-metric min-w-0" onPointerMove={handleSpotlightPointerMove}>
      <dt className="li-panel-kicker">{label}</dt>
      <dd className="mt-3 break-words text-sm leading-relaxed text-[var(--color-primary)] font-order" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

export function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="mt-4 border-l border-[var(--color-coral)] pl-3 text-sm leading-relaxed text-[var(--color-coral)] font-narrative" role="alert">
      {message}
    </div>
  );
}

export function DesktopOnlyNotice({ testId }: { testId: string }) {
  const { t } = useTranslation();
  return (
    <div data-testid={testId} role="status">
      <div className="flex items-start gap-3">
        <span className="material-symbols-outlined mt-0.5 text-xl text-[var(--color-cyan)]" aria-hidden="true">desktop_windows</span>
        <div>
          <h3 className="text-base text-[var(--color-primary)] font-divine">{t('hostAgentDesktopOnlyTitle')}</h3>
          <p className="mt-2 text-sm leading-relaxed text-[var(--color-secondary)] font-narrative">{t('hostAgentDesktopOnlyDesc')}</p>
        </div>
      </div>
    </div>
  );
}

export function ChannelBadge({ tone, children }: { tone: string; children: string }) {
  return (
    <span className={`text-xs ${tone} font-order`}>
      {children}
    </span>
  );
}

export function GuideStep({ number, title, body }: { number: string; title: string; body: string }) {
  return (
    <article className="li-exhibit" onPointerMove={handleSpotlightPointerMove}>
      <span className="li-exhibit-no" aria-hidden="true">{number}</span>
      <h3 className="li-exhibit-title">{title}</h3>
      <p className="li-exhibit-copy">{body}</p>
    </article>
  );
}
