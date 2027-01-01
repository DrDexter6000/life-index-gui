import { lazy, type ComponentType } from 'react';

const CHUNK_RELOAD_STORAGE_KEY = 'li:chunk-reload-at';
const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

const STALE_CHUNK_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /loading chunk [\w-]+ failed/i,
  /chunkloaderror/i,
];

/**
 * Identify Vite / browser dynamic-import failures caused by a stale `index.html`
 * referencing chunk hashes replaced by a newer build.
 */
export function isStaleChunkError(error: unknown): boolean {
  if (!error) return false;
  const text =
    typeof error === 'string'
      ? error
      : error instanceof Error
        ? `${error.name}: ${error.message}`
        : typeof error === 'object' && 'message' in error && typeof (error as { message?: unknown }).message === 'string'
          ? String((error as { message: string }).message)
          : '';
  return STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Trigger at most one automatic page reload per 30s window so stale open tabs
 * transparently pick up the latest build manifest without infinite reload loops.
 */
export function attemptChunkReloadOnce(
  now = Date.now(),
  reload: () => void = () => window.location.reload(),
): boolean {
  if (typeof window === 'undefined' || import.meta.env.MODE === 'test') {
    return false;
  }
  try {
    const previousRaw = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    const previous = previousRaw ? Number(previousRaw) : 0;
    if (Number.isFinite(previous) && previous > 0 && now - previous < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(now));
  } catch {
    // Private browsing or blocked storage: skip auto-reload and let RouteErrorBoundary offer manual reload.
    return false;
  }
  reload();
  return true;
}

/**
 * Wrap React.lazy route imports with single-shot stale-chunk recovery.
 */
export function lazyRoute<T extends ComponentType<Record<string, never>>>(
  importer: () => Promise<{ default: T }>,
) {
  return lazy(async () => {
    try {
      return await importer();
    } catch (error) {
      if (isStaleChunkError(error) && attemptChunkReloadOnce()) {
        // Keep Suspense quiet while the browser reloads the fresh entry HTML.
        return await new Promise<{ default: T }>(() => {});
      }
      throw error;
    }
  });
}

/**
 * Hook Vite's official `vite:preloadError` event for CSS / asset preload misses
 * after a fresh build replaces hashed files on disk.
 */
export function installVitePreloadRecovery(): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('vite:preloadError', (event) => {
    const preloadEvent = event as Event & { payload?: unknown };
    if (attemptChunkReloadOnce()) {
      preloadEvent.preventDefault();
    }
  });
}
