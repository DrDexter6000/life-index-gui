// Life Index static-shell service worker.
//
// HARD PRIVACY & SECURITY INVARIANT: this worker caches ONLY the static app
// shell (built assets, backdrop, icons, cursors, manifests). It never
// intercepts non-GET requests, never intercepts cross-origin requests, and
// never touches journal/user-data routes (`/api/*`, `/auth/*`,
// `/attachments/*`, `/link*`). Those requests fall through untouched so the
// browser talks straight to the network — zero journal or user data ever
// enters CacheStorage.

const CACHE_NAME = 'life-index-shell-v1';
const STATIC_PREFIXES = ['/assets/', '/bg/', '/icons/', '/cursors/'];
const STATIC_EXACT = ['/manifest.webmanifest', '/favicon.svg', '/icons.svg'];
const PRIVACY_PATH_PREFIXES = ['/api/', '/auth/', '/attachments/', '/link'];

// Core shell assets pre-cached on install, best effort: a missing or flaky
// asset must never block installation.
const CORE_SHELL_ASSETS = [
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/bg/starloom-backdrop.webp',
];

function isStaticShellPath(pathname) {
  return (
    STATIC_EXACT.includes(pathname)
    || STATIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))
  );
}

async function precacheCoreShell() {
  const cache = await caches.open(CACHE_NAME);
  await Promise.all(
    CORE_SHELL_ASSETS.map(async (asset) => {
      try {
        await cache.add(asset);
      } catch {
        // Best-effort: skip unreachable assets, keep installing.
      }
    }),
  );
}

async function purgeOldCaches() {
  const cacheKeys = await caches.keys();
  await Promise.all(
    cacheKeys
      .filter((key) => key !== CACHE_NAME)
      .map((key) => caches.delete(key)),
  );
}

async function refreshInBackground(cache, request) {
  try {
    const fresh = await fetch(request);
    if (fresh && fresh.status === 200 && fresh.type === 'basic') {
      await cache.put(request, fresh.clone());
    }
  } catch {
    // Offline: keep serving the cached copy; refresh is opportunistic.
  }
}

async function handleStaticShellFetch(event, request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);

  if (cached) {
    // Cache-first with background refresh: serve instantly, update silently.
    event.waitUntil(refreshInBackground(cache, request));
    return cached;
  }

  const response = await fetch(request);
  if (response && response.status === 200 && response.type === 'basic') {
    await cache.put(request, response.clone());
  }
  return response;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await precacheCoreShell();
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await purgeOldCaches();
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Never intercept non-GET requests.
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never intercept cross-origin requests.
  if (url.origin !== self.location.origin) return;

  // Never intercept journal/user-data routes — zero privacy exceptions.
  if (PRIVACY_PATH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
    return;
  }

  // Only ever handle the static app shell.
  if (!isStaticShellPath(url.pathname)) return;

  event.respondWith(handleStaticShellFetch(event, request));
});
