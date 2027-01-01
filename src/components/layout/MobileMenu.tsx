import { useEffect, useRef, useMemo, type CSSProperties, type MouseEvent as ReactMouseEvent, type RefObject } from 'react';
import { Link } from 'react-router';
import { motion, AnimatePresence } from 'motion/react';
import { useUIStore } from '@/stores/ui';
import { useTranslation } from '@/hooks/useTranslation';
import { getOrbitConnectionState, type HostAgentCapability } from '@/lib/health-status';
import { LiquidPill } from '@/components/celestial/LiquidPill';
import { useSlidingIndicator } from '@/components/celestial/SlidingCapsuleTabs';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface NavItem {
  path: string;
  labelKey: string;
  cn: string;
  en: string;
}

export interface NavItemRenderState {
  item: NavItem;
  active: boolean;
  mobileLinkStyle: CSSProperties;
  mobileCnStyle: CSSProperties;
  mobileEnStyle: CSSProperties;
  activeDotStyle: CSSProperties;
}

interface MobileMenuProps {
  navItemRenderStates: NavItemRenderState[];
  isOpen: boolean;
  onClose: () => void;
  onNavClick: (e: ReactMouseEvent<HTMLAnchorElement>) => void;
  capability: HostAgentCapability;
  toggleButtonRef?: RefObject<HTMLButtonElement | null>;
}

// ─── Style Constants ─────────────────────────────────────────────────────────

const MOBILE_BLUR_OVERLAY_STYLE = {
  background: 'var(--color-nav-mobile-overlay)',
  zIndex: 90,
} as const satisfies CSSProperties;

const MOBILE_DROPDOWN_STYLE = {
  top: '4.5rem',
  right: '1.5rem',
  width: '284px',
  background: 'var(--color-nav-mobile-dropdown-bg)',
  backdropFilter: 'blur(9px) saturate(140%)',
  WebkitBackdropFilter: 'blur(9px) saturate(140%)',
  border: '1px solid var(--color-glass-highlight)',
  borderRadius: '20px',
  padding: '0.625rem',
  boxShadow: '0 18px 36px var(--color-black-50)',
  transformOrigin: 'top right',
  fontFamily: 'var(--font-control)',
  willChange: 'opacity, transform',
  zIndex: 100,
} as const satisfies CSSProperties;

const MOBILE_DROPDOWN_HIGHLIGHT_STYLE = {
  height: '1px',
  background: 'linear-gradient(90deg, transparent, var(--color-white-20), transparent)',
  borderTopLeftRadius: '20px',
  borderTopRightRadius: '20px',
} as const satisfies CSSProperties;

const MOBILE_NAV_LINK_ACTIVE_STYLE = {
  padding: '0.75rem 1.125rem',
  borderRadius: '12px',
  background: 'var(--color-gold-15)',
} as const satisfies CSSProperties;

const MOBILE_NAV_LINK_INACTIVE_STYLE = {
  padding: '0.75rem 1.125rem',
  borderRadius: '12px',
  background: 'transparent',
} as const satisfies CSSProperties;

const MOBILE_NAV_CN_ACTIVE_STYLE = {
  fontSize: '0.9375rem',
  fontWeight: 500,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--color-gold)',
} as const satisfies CSSProperties;

const MOBILE_NAV_CN_INACTIVE_STYLE = {
  fontSize: '0.9375rem',
  fontWeight: 500,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--color-primary)',
} as const satisfies CSSProperties;

const MOBILE_NAV_EN_ACTIVE_STYLE = {
  fontSize: '0.6875rem',
  fontWeight: 500,
  color: 'var(--color-gold-60)',
  letterSpacing: '0.08em',
} as const satisfies CSSProperties;

const MOBILE_NAV_EN_INACTIVE_STYLE = {
  fontSize: '0.6875rem',
  fontWeight: 500,
  color: 'var(--color-secondary)',
  letterSpacing: '0.08em',
} as const satisfies CSSProperties;

const MOBILE_ACTIVE_DOT_VISIBLE_STYLE = {
  width: '6px',
  height: '6px',
  background: 'var(--color-gold)',
  boxShadow: '0 0 10px var(--color-gold)',
  opacity: 1,
} as const satisfies CSSProperties;

const MOBILE_ACTIVE_DOT_HIDDEN_STYLE = {
  width: '6px',
  height: '6px',
  background: 'var(--color-gold)',
  boxShadow: '0 0 10px var(--color-gold)',
  opacity: 0,
} as const satisfies CSSProperties;

const MOBILE_NAV_TEXT_GROUP_STYLE = {
  gap: '0.75rem',
} as const satisfies CSSProperties;

const MOBILE_DIVIDER_STYLE = {
  height: '1px',
  background: 'var(--color-glass-border)',
  margin: '0.5rem 0.625rem',
} as const satisfies CSSProperties;

const MOBILE_LANGUAGE_SECTION_STYLE = {
  padding: '0.1875rem',
  gap: '0.125rem',
} as const satisfies CSSProperties;

const MOBILE_LANGUAGE_BUTTON_ACTIVE_STYLE = {
  width: '2.25rem',
  height: '1.75rem',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: '0.75rem',
  fontWeight: 500,
  fontFamily: 'var(--font-control)',
  letterSpacing: '0.06em',
  borderRadius: '9999px',
  background: 'transparent',
  color: 'var(--color-gold)',
} as const satisfies CSSProperties;

const MOBILE_LANGUAGE_BUTTON_INACTIVE_STYLE = {
  width: '2.25rem',
  height: '1.75rem',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  fontSize: '0.75rem',
  fontWeight: 500,
  fontFamily: 'var(--font-control)',
  letterSpacing: '0.06em',
  borderRadius: '9999px',
  background: 'transparent',
  color: 'var(--color-secondary)',
} as const satisfies CSSProperties;

const MOBILE_LANGUAGE_SEPARATOR_STYLE = {
  color: 'var(--color-secondary)',
  fontSize: '0.75rem',
  fontFamily: 'var(--font-control)',
} as const satisfies CSSProperties;

const MOBILE_FOOTER_STYLE = {
  padding: '0.75rem 0.625rem 0.25rem',
  whiteSpace: 'nowrap',
} as const satisfies CSSProperties;

const MOBILE_STATUS_LABEL_STYLE = {
  fontSize: '0.75rem',
  fontWeight: 600,
  fontFamily: 'var(--font-control)',
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: 'var(--color-primary)',
} as const satisfies CSSProperties;

const MOBILE_STATUS_DOT_ONLINE_STYLE = {
  background: 'var(--color-green)',
  boxShadow: '0 0 8px var(--color-green-60)',
} as const satisfies CSSProperties;

const MOBILE_STATUS_DOT_OFFLINE_STYLE = {
  background: 'var(--color-amber)',
  boxShadow: '0 0 8px var(--color-amber)',
} as const satisfies CSSProperties;

const MOBILE_STATUS_DOT_CHECKING_STYLE = {
  background: 'var(--color-muted)',
  boxShadow: '0 0 8px rgba(255,255,255,0.18)',
} as const satisfies CSSProperties;

// ─── Re-export style getters for TopNavBar render states ─────────────────────

export function getMobileLinkStyle(active: boolean): CSSProperties {
  return active ? MOBILE_NAV_LINK_ACTIVE_STYLE : MOBILE_NAV_LINK_INACTIVE_STYLE;
}

export function getMobileCnStyle(active: boolean): CSSProperties {
  return active ? MOBILE_NAV_CN_ACTIVE_STYLE : MOBILE_NAV_CN_INACTIVE_STYLE;
}

export function getMobileEnStyle(active: boolean): CSSProperties {
  return active ? MOBILE_NAV_EN_ACTIVE_STYLE : MOBILE_NAV_EN_INACTIVE_STYLE;
}

export function getActiveDotStyle(active: boolean): CSSProperties {
  return active ? MOBILE_ACTIVE_DOT_VISIBLE_STYLE : MOBILE_ACTIVE_DOT_HIDDEN_STYLE;
}

export function getMobileLanguageButtonStyle(isActive: boolean): CSSProperties {
  return isActive ? MOBILE_LANGUAGE_BUTTON_ACTIVE_STYLE : MOBILE_LANGUAGE_BUTTON_INACTIVE_STYLE;
}

// ─── Component ───────────────────────────────────────────────────────────────

/**
 * MobileMenu - Mobile dropdown menu extracted from TopNavBar
 * Handles lightweight overlay, dropdown rendering, focus trap, and language switching.
 * Toggle button remains in TopNavBar.
 */
export function MobileMenu({ navItemRenderStates, isOpen, onClose, onNavClick, capability, toggleButtonRef }: MobileMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const langTrackRef = useRef<HTMLDivElement>(null);
  const { lang, setLang } = useUIStore();
  const langPillGeom = useSlidingIndicator(langTrackRef, `${lang}-${isOpen ? 'open' : 'closed'}`);
  const { t } = useTranslation();
  const orbitMobileLabel = lang === 'en' ? 'Orbit AI+' : t('orbitMobileLabel');
  const orbitState = getOrbitConnectionState(capability);
  const mobileStatusDotStyle = orbitState === 'online'
    ? MOBILE_STATUS_DOT_ONLINE_STYLE
    : orbitState === 'checking'
      ? MOBILE_STATUS_DOT_CHECKING_STYLE
      : MOBILE_STATUS_DOT_OFFLINE_STYLE;

  const mobileLanguageStyles = useMemo(() => ({
    zh: getMobileLanguageButtonStyle(lang === 'zh'),
    en: getMobileLanguageButtonStyle(lang === 'en'),
  }), [lang]);

  // Close menu when clicking outside (excluding the toggle button itself so clicking
  // the toggle button cleanly closes instead of close-on-mousedown + reopen-on-click)
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (toggleButtonRef?.current?.contains(target)) {
        return;
      }
      if (menuRef.current && !menuRef.current.contains(target)) {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, onClose, toggleButtonRef]);

  // Prevent body scroll when menu is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }

    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  // Focus trap when mobile menu is open
  useEffect(() => {
    if (!isOpen || !menuRef.current) return;

    const menu = menuRef.current;
    const focusableSelector = 'a[href], button, [tabindex]:not([tabindex="-1"])';
    const focusableElements = menu.querySelectorAll<HTMLElement>(focusableSelector);

    if (focusableElements.length === 0) return;

    const firstElement = focusableElements[0];
    const lastElement = focusableElements[focusableElements.length - 1];

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        toggleButtonRef?.current?.focus({ preventScroll: true });
        return;
      }
      if (e.key !== 'Tab') return;

      if (e.shiftKey) {
        if (document.activeElement === firstElement) {
          e.preventDefault();
          lastElement.focus();
        }
      } else {
        if (document.activeElement === lastElement) {
          e.preventDefault();
          firstElement.focus();
        }
      }
    };

    // Defer focus until after first paint so opening the menu stays responsive.
    const focusFrame = window.requestAnimationFrame(() => {
      firstElement.focus({ preventScroll: true });
    });

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose, toggleButtonRef]);

  return (
    <>
      {/* Mobile Blur Overlay */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.55, ease: [0.42, 0, 0.25, 1] }}
            className="fixed inset-0 lg:hidden"
            style={MOBILE_BLUR_OVERLAY_STYLE}
            onClick={onClose}
          />
        )}
      </AnimatePresence>

      {/* Mobile Dropdown Menu */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            ref={menuRef}
            role="dialog"
            aria-label={t('navigationMenu')}
            initial={{ opacity: 0, y: -10, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.985 }}
            transition={{ duration: 0.62, ease: [0.42, 0, 0.25, 1] }}
            className="absolute lg:hidden"
            style={MOBILE_DROPDOWN_STYLE}
          >
            {/* Top highlight line */}
            <div
              className="absolute top-0 left-0 right-0 pointer-events-none"
              style={MOBILE_DROPDOWN_HIGHLIGHT_STYLE}
            />

            {/* Nav Items */}
            {navItemRenderStates.map(({ item, active, mobileLinkStyle, mobileCnStyle, mobileEnStyle, activeDotStyle }) => (
              <Link
                key={item.path}
                to={item.path}
                data-nav-path={item.path}
                onClick={onNavClick}
                className="flex items-center justify-between mb-[0.625rem] last:mb-0 transition-colors duration-200"
                style={mobileLinkStyle}
                onMouseEnter={(e) => {
                  if (!active) {
                    e.currentTarget.style.background = 'var(--color-gold-10)';
                    const primary = e.currentTarget.querySelector('.nav-primary') as HTMLElement;
                    if (primary) primary.style.color = 'var(--color-gold)';
                  }
                }}
                onMouseLeave={(e) => {
                  if (!active) {
                    e.currentTarget.style.background = 'transparent';
                    const primary = e.currentTarget.querySelector('.nav-primary') as HTMLElement;
                    if (primary) primary.style.color = 'var(--color-primary)';
                  }
                }}
              >
                <div className="flex items-center" style={MOBILE_NAV_TEXT_GROUP_STYLE}>
                  <span
                    className="nav-primary font-semibold transition-colors duration-200"
                    style={mobileCnStyle}
                  >
                    {item.cn}
                  </span>
                  <span
                    className="nav-secondary text-xs tracking-wider uppercase transition-colors duration-200"
                    style={mobileEnStyle}
                  >
                    {item.en}
                  </span>
                </div>
                {/* Active dot with glow */}
                <span
                  className="rounded-full transition-opacity duration-200"
                  style={activeDotStyle}
                />
              </Link>
            ))}

            {/* Divider */}
            <div style={MOBILE_DIVIDER_STYLE} />

            {/* M1 Footer */}
            <div
              className="flex flex-nowrap items-center justify-between gap-3"
              style={MOBILE_FOOTER_STYLE}
              data-testid="mobile-orbit-footer"
            >
              <Link
                to="/maintenance/host-agent"
                onClick={onClose}
                className="flex min-w-0 flex-shrink items-center gap-2 rounded-lg px-1.5 py-1 transition-colors duration-200 hover:bg-white/[0.06]"
                data-testid="mobile-orbit-status"
              >
                <span
                  className="h-1.5 w-1.5 flex-shrink-0 rounded-full"
                  style={mobileStatusDotStyle}
                  aria-label={t('orbitMobileStatusDot')}
                />
                <span
                  className="truncate"
                  style={MOBILE_STATUS_LABEL_STYLE}
                  data-testid="mobile-orbit-label"
                >
                  {orbitMobileLabel}
                </span>
              </Link>

              <div
                ref={langTrackRef}
                className="relative flex flex-shrink-0 items-center justify-center rounded-full border border-white/[0.08]"
                style={MOBILE_LANGUAGE_SECTION_STYLE}
                data-testid="mobile-language-segment"
              >
                <LiquidPill geom={langPillGeom} tint="var(--color-gold-15)" />
                <button
                  type="button"
                  aria-label={t('switchToZh')}
                  data-sliding-active={lang === 'zh' ? 'true' : undefined}
                  onClick={() => {
                    if (lang !== 'zh') setLang('zh');
                  }}
                  className="relative z-10 transition-colors duration-200"
                  style={mobileLanguageStyles.zh}
                  onMouseEnter={(e) => {
                    if (lang !== 'zh') {
                      e.currentTarget.style.background = 'var(--color-white-5)';
                      e.currentTarget.style.color = 'var(--color-primary)';
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (lang !== 'zh') {
                      e.currentTarget.style.background = 'transparent';
                      e.currentTarget.style.color = 'var(--color-secondary)';
                    }
                  }}
                >
                  中
                </button>
                <span className="relative z-10" style={MOBILE_LANGUAGE_SEPARATOR_STYLE} aria-hidden="true">/</span>
                <button
                  type="button"
                  aria-label={t('switchToEn')}
                  data-sliding-active={lang === 'en' ? 'true' : undefined}
                  onClick={() => {
                    if (lang !== 'en') setLang('en');
                  }}
                  className="relative z-10 transition-colors duration-200"
                  style={mobileLanguageStyles.en}
                  onMouseEnter={(e) => {
                    if (lang !== 'en') {
                      e.currentTarget.style.background = 'var(--color-white-5)';
                      e.currentTarget.style.color = 'var(--color-primary)';
                    }
                  }}
                  onMouseLeave={(e) => {
                    if (lang !== 'en') {
                      e.currentTarget.style.background = 'transparent';
                      e.currentTarget.style.color = 'var(--color-secondary)';
                    }
                  }}
                >
                  EN
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
