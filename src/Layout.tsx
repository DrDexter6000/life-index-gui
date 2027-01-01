import { Suspense, useEffect } from 'react';
import { useLocation, useOutlet } from 'react-router';
import { AnimatePresence, motion } from 'motion/react';
import { TopNavBar } from '@/components/layout/TopNavBar';

import { StarLoomBackground } from '@/components/layout/StarLoomBackground';
import { GlobalOverlay } from '@/components/layout/GlobalOverlay';
import { StarDustLayer } from '@/components/layout/StarDustLayer';
import { RouteBoundary } from '@/components/layout/RouteBoundary';
import { CliVersionBanner } from '@/components/celestial/CliVersionBanner';
import { useUIStore } from '@/stores/ui';
import { useKeyboardClearance } from '@/hooks/useKeyboardClearance';
import { useQuietLinks } from '@/hooks/useQuietLinks';
import { useTranslation } from '@/hooks/useTranslation';
import { scrollAppTo } from '@/lib/scroll-container';
import { readScrollPosition } from '@/lib/scroll-restoration';

/** Symmetric ceremonial ease-in-out shared by route fade-out (exit) and fade-in (.li-route-enter). */
const ROUTE_EXIT_TRANSITION = {
  duration: 0.62,
  ease: [0.42, 0, 0.25, 1] as const,
};

/**
 * Strictly silent route-chunk slot (DESIGN.md "The Zero-Spinner Route Reveal Rule").
 * Never renders shimmer placeholder bars here: route transitions must not flash
 * a skeleton placeholder immediately before the mounted route's own L2 loader or content.
 */
function SilentRouteFallback() {
  return (
    <div
      data-testid="route-loader"
      aria-busy="true"
      className="min-h-[60vh]"
    />
  );
}

function RouteScrollReset({ routeKey }: { routeKey: string }) {
  useEffect(() => {
    if (import.meta.env.MODE === 'test') return;
    if (routeKey === '/archives' && (readScrollPosition('archives') ?? 0) > 0) {
      return;
    }
    scrollAppTo(0, 'auto');
  }, [routeKey]);

  return null;
}

/**
 * Layout - Global layout shell wrapping all routes
 */
export function Layout() {
  const { isEtherDissolve } = useUIStore();
  const { t } = useTranslation();
  useQuietLinks();
  useKeyboardClearance();
  const outlet = useOutlet();
  const location = useLocation();
  const isReadingCalm = location.pathname.startsWith('/journal/');
  // Keep `/` and `/home` on the same key (Hero -> Write seamless inside TheCore),
  // and normalize `/maintenance` to `/maintenance/health` so its index redirect
  // never triggers a double fade-in flash.
  const routeKey = location.pathname === '/' || location.pathname === '/home'
    ? 'home'
    : location.pathname === '/maintenance' || location.pathname === '/maintenance/'
      ? '/maintenance/health'
      : location.pathname;

  return (
    <>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-[200] focus:px-4 focus:py-2 focus:rounded-xl focus:bg-[var(--color-gold)] focus:text-[var(--color-void)] focus:font-semibold"
      >
        {t('skipToContent')}
      </a>
      <StarLoomBackground dimmed={isEtherDissolve} />
      <GlobalOverlay />
      <StarDustLayer readingCalm={isReadingCalm} />
      <TopNavBar />

      <main id="main-content" className="li-main-shell z-10">
        <CliVersionBanner />
        <div aria-live="polite" aria-atomic="true">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={routeKey}
              className="li-route-fade"
              exit={{ opacity: 0 }}
              transition={ROUTE_EXIT_TRANSITION}
            >
              {/* Keyed by route so navigation always starts from a clean boundary. */}
              <RouteBoundary key={routeKey}>
                <Suspense fallback={<SilentRouteFallback />}>
                  <RouteScrollReset routeKey={routeKey} />
                  <div className="li-route-enter">{outlet}</div>
                </Suspense>
              </RouteBoundary>
            </motion.div>
          </AnimatePresence>
        </div>
      </main>
    </>
  );
}
