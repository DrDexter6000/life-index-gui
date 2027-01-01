import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { AnimatePresence, motion } from 'motion/react';
import { useTranslation } from '@/hooks/useTranslation';
import { isRedundantKicker } from '@/components/surface/Surface';
import { getTimeOfDayBucket, type TimeOfDayBucket } from '@/components/celestial/ChronologicalGreetings';
import { LiquidPill } from '@/components/celestial/LiquidPill';
import { useSlidingIndicator } from '@/components/celestial/SlidingCapsuleTabs';
import {
  getOrbitConnectionState,
  type HostAgentCapability,
  type OrbitConnectionState,
} from '@/lib/health-status';

interface OrbitConsoleProps {
  isOpen: boolean;
  onClose: () => void;
  capability: HostAgentCapability;
  lang: 'zh' | 'en';
  /** Explicit target-language setter — a blind toggle mis-detects BCP-47 tags. */
  onSetLang: (lang: 'zh' | 'en') => void;
  onPublicLinkClick: () => void;
}

const CONSOLE_STYLE = {
  background: 'var(--color-nav-mobile-dropdown-bg)',
  backdropFilter: 'blur(9px) saturate(140%)',
  WebkitBackdropFilter: 'blur(9px) saturate(140%)',
  border: '1px solid var(--color-glass-highlight)',
  boxShadow: '0 24px 70px rgba(0,0,0,0.52)',
  fontFamily: 'var(--font-control)',
} as const satisfies CSSProperties;

const ORB_DOT_STYLE = {
  background: 'var(--color-gold)',
  boxShadow: '0 0 18px var(--color-gold-60)',
} as const satisfies CSSProperties;

const ORB_RING_STYLE = {
  borderColor: 'var(--color-gold-25)',
} as const satisfies CSSProperties;

const ONLINE_DOT_STYLE = {
  background: 'var(--color-green)',
  boxShadow: '0 0 8px var(--color-green-60)',
} as const satisfies CSSProperties;

const OFFLINE_DOT_STYLE = {
  background: 'var(--color-amber)',
  boxShadow: '0 0 8px var(--color-amber)',
} as const satisfies CSSProperties;

const CHECKING_DOT_STYLE = {
  background: 'var(--color-muted)',
  boxShadow: '0 0 8px rgba(255,255,255,0.18)',
} as const satisfies CSSProperties;

const FOOTER_STYLE = {
  fontFamily: 'var(--font-narrative)',
} as const satisfies CSSProperties;

const LANGUAGE_BUTTON_STYLE = {
  fontFamily: 'var(--font-control)',
  letterSpacing: '0.08em',
} as const satisfies CSSProperties;

const FOOTER_KEY_BY_BUCKET: Record<TimeOfDayBucket, string> = {
  morning: 'orbitConsoleFooterMorning',
  afternoon: 'orbitConsoleFooterAfternoon',
  night: 'orbitConsoleFooterNight',
  lateNight: 'orbitConsoleFooterLateNight',
};

function getStateDotStyle(state: OrbitConnectionState): CSSProperties {
  if (state === 'online') return ONLINE_DOT_STYLE;
  if (state === 'checking') return CHECKING_DOT_STYLE;
  return OFFLINE_DOT_STYLE;
}

export function OrbitConsole({
  isOpen,
  onClose,
  capability,
  lang,
  onSetLang,
  onPublicLinkClick,
}: OrbitConsoleProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const langTrackRef = useRef<HTMLDivElement>(null);
  const langPillGeom = useSlidingIndicator(langTrackRef, `${lang}-${isOpen ? 'open' : 'closed'}`);
  const { t } = useTranslation();
  const state = getOrbitConnectionState(capability);
  const stateDotStyle = useMemo(() => getStateDotStyle(state), [state]);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if ((event.target as Element | null)?.closest('[data-orbit-trigger="true"]')) return;
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key !== 'Tab' || !panelRef.current) return;

      const focusable = panelRef.current.querySelectorAll<HTMLElement>('a[href], button, [tabindex]:not([tabindex="-1"])');
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    const focusFrame = window.requestAnimationFrame(() => {
      panelRef.current?.querySelector<HTMLElement>('button, a[href]')?.focus({ preventScroll: true });
    });

    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  const stateLabel = state === 'online'
    ? t('orbitStatusOnline')
    : state === 'checking'
      ? t('orbitStatusChecking')
      : t('orbitStatusOffline');

  const subtitle = state === 'online'
    ? t('orbitConnectedSubtitle')
    : state === 'checking'
      ? t('orbitCheckingSubtitle')
      : t('orbitOfflineSubtitle');

  const footerKey = FOOTER_KEY_BY_BUCKET[getTimeOfDayBucket()];

  return (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          ref={panelRef}
          role="dialog"
          aria-label={t('orbitConsoleTitle')}
          initial={{ opacity: 0, y: -6, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.98 }}
          transition={{ duration: 0.48, ease: [0.42, 0, 0.25, 1] }}
          className="absolute right-0 top-[calc(100%+0.75rem)] z-[150] w-[388px] rounded-[20px] p-4"
          style={CONSOLE_STYLE}
          data-testid="orbit-console"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-start gap-3">
              <div className="relative mt-0.5 h-9 w-9 flex-shrink-0">
                <span
                  className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full"
                  style={ORB_DOT_STYLE}
                />
                <span
                  className="absolute left-1/2 top-1/2 h-7 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full border"
                  style={ORB_RING_STYLE}
                />
              </div>
              <div className="min-w-0">
                <div className="flex flex-nowrap items-center gap-2">
                  <h2 className="whitespace-nowrap text-sm font-semibold tracking-[0.08em] text-[var(--color-primary)]">
                    {t('orbitConsoleTitle')}
                  </h2>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-1 text-[0.625rem] font-semibold tracking-[0.08em] ${
                      state === 'online'
                        ? 'border-[var(--color-green)]/30 text-[var(--color-green)]'
                        : state === 'checking'
                          ? 'border-white/15 text-[var(--color-muted)]'
                          : 'border-[var(--color-amber)]/30 text-[var(--color-amber)]'
                    }`}
                  >
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={stateDotStyle} />
                    {stateLabel}
                  </span>
                </div>
                <p className="mt-1 whitespace-nowrap text-xs leading-relaxed text-[var(--color-secondary)]">
                  {subtitle}
                </p>
              </div>
            </div>
            <button
              type="button"
              aria-label={t('orbitConsoleClose')}
              className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-[var(--color-secondary)] transition hover:bg-white/[0.06] hover:text-[var(--color-primary)]"
              onClick={onClose}
            >
              <span className="material-symbols-outlined text-[18px]">close</span>
            </button>
          </div>

          {/* Rows share a two-line height: English hides the redundant kicker line, and the
              panel must not change size when the language switches. */}
          <div className="mt-4 space-y-2">
            <button
              type="button"
              className="flex min-h-16 w-full items-center justify-between rounded-[12px] border border-white/[0.08] bg-white/[0.04] px-3 py-3 text-left transition hover:border-[var(--color-amber)]/30 hover:bg-[var(--color-amber)]/10"
              onClick={onPublicLinkClick}
            >
              <span className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[18px] text-[var(--color-amber)]">public</span>
                <span>
                  <span className="block text-sm font-medium text-[var(--color-primary)]">
                    {t('orbitPublicLinkLabel')}
                  </span>
                  {!isRedundantKicker(t('orbitPublicLinkEn'), t('orbitPublicLinkLabel')) && (
                    <span className="block text-[0.6875rem] uppercase tracking-[0.08em] text-[var(--color-secondary)]">
                      {t('orbitPublicLinkEn')}
                    </span>
                  )}
                </span>
              </span>
              <span className="material-symbols-outlined text-[18px] text-[var(--color-secondary)]">chevron_right</span>
            </button>

            {/* Always-present shortcut to the AI+ settings page. The subtitle swaps in
                place across checking/online/offline with single-line clamping so the menu
                height never jumps and the desktop link survives the online transition. */}
            <Link
              to="/maintenance/host-agent"
              data-testid="orbit-console-ai-settings"
              onClick={onClose}
              className="flex min-h-16 w-full items-center justify-between gap-2 rounded-[12px] border border-white/[0.08] bg-white/[0.04] px-3 py-3 text-left transition hover:border-[var(--color-cyan)]/30 hover:bg-[var(--color-cyan)]/10"
            >
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <span className="material-symbols-outlined shrink-0 text-[18px] text-[var(--color-cyan)]">auto_awesome</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-[var(--color-primary)]">
                    {t('orbitAiSettingsLabel')}
                  </span>
                  <span className="block truncate text-[0.6875rem] tracking-[0.04em] text-[var(--color-secondary)]">
                    {state === 'online'
                      ? t('orbitAiSettingsSubOnline')
                      : state === 'checking'
                        ? t('orbitAiSettingsSubChecking')
                        : t('orbitAiSettingsSubOffline')}
                  </span>
                </span>
              </span>
              <span className="material-symbols-outlined shrink-0 text-[18px] text-[var(--color-secondary)]">chevron_right</span>
            </Link>

            <div className="flex min-h-16 items-center justify-between rounded-[12px] border border-white/[0.08] bg-white/[0.04] px-3 py-3">
              <div>
                <span className="block text-sm font-medium text-[var(--color-primary)]">
                  {t('orbitLanguageLabel')}
                </span>
                {!isRedundantKicker(t('orbitLanguageEn'), t('orbitLanguageLabel')) && (
                  <span className="block text-[0.6875rem] uppercase tracking-[0.08em] text-[var(--color-secondary)]">
                    {t('orbitLanguageEn')}
                  </span>
                )}
              </div>
              <div
                ref={langTrackRef}
                className="relative inline-flex items-center gap-0.5 rounded-full border border-white/[0.08] p-[3px]"
              >
                <LiquidPill geom={langPillGeom} tint="var(--color-gold-15)" />
                <button
                  type="button"
                  aria-label={t('switchToZh')}
                  data-sliding-active={lang === 'zh' ? 'true' : undefined}
                  className={`relative z-10 inline-flex h-7 w-9 items-center justify-center rounded-full text-[0.75rem] font-semibold transition-colors ${
                    lang === 'zh' ? 'text-[var(--color-gold)]' : 'text-[var(--color-secondary)] hover:text-[var(--color-primary)]'
                  }`}
                  style={LANGUAGE_BUTTON_STYLE}
                  onClick={() => {
                    if (lang !== 'zh') onSetLang('zh');
                  }}
                >
                  中
                </button>
                <button
                  type="button"
                  aria-label={t('switchToEn')}
                  data-sliding-active={lang === 'en' ? 'true' : undefined}
                  className={`relative z-10 inline-flex h-7 w-9 items-center justify-center rounded-full text-[0.75rem] font-semibold transition-colors ${
                    lang === 'en' ? 'text-[var(--color-gold)]' : 'text-[var(--color-secondary)] hover:text-[var(--color-primary)]'
                  }`}
                  style={LANGUAGE_BUTTON_STYLE}
                  onClick={() => {
                    if (lang !== 'en') onSetLang('en');
                  }}
                >
                  EN
                </button>
              </div>
            </div>
          </div>

          <p className="mt-4 border-t border-white/[0.08] pt-3 text-xs leading-relaxed text-[var(--color-muted)]" style={FOOTER_STYLE} data-testid="orbit-console-footer">
            {t(footerKey)}
          </p>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
