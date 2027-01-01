/**
 * Single-source-of-truth scroll container helpers for the Life Index App Shell.
 *
 * `html`, `body`, and `#root` are locked to the physical viewport (`height: 100%;
 * overflow: hidden;`) so mobile browsers (Android Chrome / Custom Tabs / iOS
 * Safari) never slide their address bar during scroll — keeping `.li-fixed-viewport-stage`
 * (Star-Loom background) and `TopNavBar` physically nailed with 0px vertical jump.
 *
 * All page scrolling runs inside `#main-content.li-main-shell`. When a route
 * renders standalone inside unit tests without `<Layout />`, these helpers fall
 * back transparently to `window` / `document.documentElement`.
 */

export function getAppScrollContainer(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const el = document.getElementById('main-content');
  return el instanceof HTMLElement ? el : null;
}

export function getAppScrollTop(): number {
  const container = getAppScrollContainer();
  if (container) return container.scrollTop;
  return typeof window !== 'undefined' ? window.scrollY : 0;
}

export function getAppScrollMetrics(): {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
} {
  const container = getAppScrollContainer();
  if (container) {
    return {
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
    };
  }
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { scrollTop: 0, scrollHeight: 0, clientHeight: 0 };
  }
  return {
    scrollTop: window.scrollY,
    scrollHeight: document.documentElement.scrollHeight,
    clientHeight: window.innerHeight,
  };
}

export function scrollAppTo(top: number, behavior: ScrollBehavior = 'auto'): void {
  const container = getAppScrollContainer();
  if (container) {
    if (typeof container.scrollTo === 'function') {
      container.scrollTo({ top, behavior });
    } else {
      container.scrollTop = top;
    }
    return;
  }
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo({ top, behavior });
  }
}

export function subscribeAppScroll(listener: () => void): () => void {
  const container = getAppScrollContainer();
  if (container) {
    container.addEventListener('scroll', listener, { passive: true });
    return () => container.removeEventListener('scroll', listener);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('scroll', listener, { passive: true });
    return () => window.removeEventListener('scroll', listener);
  }
  return () => {};
}
