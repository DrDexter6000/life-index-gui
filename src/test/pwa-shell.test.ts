import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const repoRoot = path.resolve(__dirname, '../..');
const publicDir = path.join(repoRoot, 'public');
const manifestPath = path.join(publicDir, 'manifest.webmanifest');
const indexHtmlPath = path.join(repoRoot, 'index.html');
const swPath = path.join(publicDir, 'sw.js');
const mainTsxPath = path.join(repoRoot, 'src', 'main.tsx');

const SHELL_ORIGIN = 'https://life-index.test';
const CACHE_NAME = 'life-index-shell-v1';

// ---------------------------------------------------------------------------
// Stubbed ServiceWorker global used to execute public/sw.js verbatim.
// ---------------------------------------------------------------------------

interface StubResponse {
  status: number;
  type: string;
  clone(): StubResponse;
}

interface CacheKeyLike {
  url: string;
}

type CacheKey = CacheKeyLike | string;

interface StubCache {
  match(request: CacheKey): Promise<StubResponse | undefined>;
  put(request: CacheKey, response: StubResponse): Promise<void>;
  add(url: string): Promise<void>;
}

interface LifecycleEventLike {
  waitUntil(promise: Promise<unknown>): void;
  waitUntilPromises: Promise<unknown>[];
}

interface FetchEventLike extends LifecycleEventLike {
  request: { url: string; method: string };
  respondWith: ReturnType<typeof vi.fn>;
}

function keyOf(request: CacheKey): string {
  return typeof request === 'string' ? request : request.url;
}

function makeResponse(status = 200, type = 'basic'): StubResponse {
  return {
    status,
    type,
    clone() {
      return makeResponse(status, type);
    },
  };
}

function createHarness() {
  const swSource = fs.readFileSync(swPath, 'utf8');
  const buckets = new Map<string, Map<string, StubResponse>>();
  const listeners: Record<string, (event: never) => void> = {};
  const skipWaiting = vi.fn(async () => undefined);
  const clientsClaim = vi.fn(async () => []);
  const fetchImpl = vi.fn(async (_input: CacheKey) => makeResponse());

  const cachesStub = {
    async open(name: string): Promise<StubCache> {
      let bucket = buckets.get(name);
      if (!bucket) {
        bucket = new Map();
        buckets.set(name, bucket);
      }
      const cache: StubCache = {
        async match(request) {
          return bucket?.get(keyOf(request));
        },
        async put(request, response) {
          bucket?.set(keyOf(request), response);
        },
        async add(url) {
          const response = await fetchImpl(url);
          if (!response || response.status !== 200) {
            throw new Error(`precache failed for ${url}`);
          }
          await cache.put(url, response);
        },
      };
      return cache;
    },
    async keys() {
      return [...buckets.keys()];
    },
    async delete(name: string) {
      return buckets.delete(name);
    },
  };

  const selfStub = {
    location: { origin: SHELL_ORIGIN },
    skipWaiting,
    clients: { claim: clientsClaim },
    addEventListener(type: string, handler: (event: never) => void) {
      listeners[type] = handler;
    },
  };

  // Execute public/sw.js verbatim against the stubbed worker global.
  vm.runInNewContext(swSource, {
    self: selfStub,
    caches: cachesStub,
    fetch: fetchImpl,
    URL,
    console,
  });

  function dispatchLifecycle(name: 'install' | 'activate'): LifecycleEventLike {
    const event: LifecycleEventLike = {
      waitUntilPromises: [],
      waitUntil(promise) {
        event.waitUntilPromises.push(promise);
      },
    };
    (listeners[name] as (e: LifecycleEventLike) => void)(event);
    return event;
  }

  async function settle(event: LifecycleEventLike) {
    await Promise.all(event.waitUntilPromises);
  }

  function dispatchFetch(url: string, method = 'GET'): FetchEventLike {
    const event: FetchEventLike = {
      request: { url, method },
      waitUntilPromises: [],
      waitUntil(promise) {
        event.waitUntilPromises.push(promise);
      },
      respondWith: vi.fn(),
    };
    (listeners.fetch as (e: FetchEventLike) => void)(event);
    return event;
  }

  function respondPromiseOf(event: FetchEventLike): Promise<StubResponse> {
    expect(event.respondWith).toHaveBeenCalledTimes(1);
    return event.respondWith.mock.calls[0][0] as Promise<StubResponse>;
  }

  return {
    buckets,
    fetchImpl,
    skipWaiting,
    clientsClaim,
    dispatchInstall: () => dispatchLifecycle('install'),
    dispatchActivate: () => dispatchLifecycle('activate'),
    dispatchFetch,
    settle,
    respondPromiseOf,
  };
}

describe('PWA manifest', () => {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;

  it('declares the standalone Life Index shell identity', () => {
    expect(manifest.name).toBe('Life Index | 人生索引');
    expect(manifest.short_name).toBe('Life Index');
    expect(manifest.description).toBe(
      'Personal memory capture, magazine-style journal reading, and grounded recall.',
    );
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.background_color).toBe('#0a0c12');
    expect(manifest.theme_color).toBe('#0a0c12');
  });

  it('references icon files that all exist under public/', () => {
    const icons = manifest.icons as Array<{
      src: string;
      sizes: string;
      type: string;
      purpose: string;
    }>;

    expect(icons).toEqual([
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ]);

    for (const icon of icons) {
      expect(fs.existsSync(path.join(publicDir, icon.src.replace(/^\//, '')))).toBe(true);
    }

    expect(fs.existsSync(path.join(publicDir, 'icons', 'apple-touch-icon.png'))).toBe(true);
  });
});

describe('index.html head', () => {
  const html = fs.readFileSync(indexHtmlPath, 'utf8');

  it('links the manifest, theme color, and iOS standalone meta', () => {
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<meta name="theme-color" content="#0a0c12" />');
    expect(html).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(html).toContain(
      '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
    );
    expect(html).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />');
  });

  it('preloads the starloom backdrop so the preload scanner fetches it immediately', () => {
    expect(html).toContain(
      '<link rel="preload" as="image" type="image/webp" href="/bg/starloom-backdrop.webp" />',
    );
  });
});

describe('src/main.tsx service worker registration', () => {
  const source = fs.readFileSync(mainTsxPath, 'utf8');

  it('registers /sw.js only for production builds inside window load with a swallow guard', () => {
    expect(source).toContain("import.meta.env.PROD && 'serviceWorker' in navigator");
    expect(source).toContain("window.addEventListener('load'");
    expect(source).toContain("navigator.serviceWorker.register('/sw.js').catch(() => {})");
  });
});

describe('sw.js install', () => {
  it('pre-caches the core shell best-effort and calls skipWaiting', async () => {
    const harness = createHarness();
    harness.fetchImpl.mockImplementation(async (input) => {
      const url = keyOf(input as CacheKey);
      if (url.endsWith('/icons/icon-maskable-512.png')) {
        throw new Error('flaky asset');
      }
      return makeResponse();
    });

    const event = harness.dispatchInstall();
    await harness.settle(event);

    expect(harness.skipWaiting).toHaveBeenCalledTimes(1);
    const bucket = harness.buckets.get(CACHE_NAME);
    expect(bucket?.get('/manifest.webmanifest')).toBeDefined();
    expect(bucket?.get('/favicon.svg')).toBeDefined();
    expect(bucket?.get('/icons.svg')).toBeDefined();
    expect(bucket?.get('/icons/icon-192.png')).toBeDefined();
    expect(bucket?.get('/icons/icon-512.png')).toBeDefined();
    expect(bucket?.get('/bg/starloom-backdrop.webp')).toBeDefined();
    // The flaky asset is skipped without blocking installation.
    expect(bucket?.get('/icons/icon-maskable-512.png')).toBeUndefined();
  });
});

describe('sw.js activate', () => {
  it('purges older cache keys and claims clients', async () => {
    const harness = createHarness();
    harness.buckets.set('life-index-shell-v0', new Map());
    harness.buckets.set('stray-cache-v9', new Map());
    harness.buckets.set(CACHE_NAME, new Map());

    const event = harness.dispatchActivate();
    await harness.settle(event);

    expect([...harness.buckets.keys()]).toEqual([CACHE_NAME]);
    expect(harness.clientsClaim).toHaveBeenCalledTimes(1);
  });
});

describe('sw.js fetch privacy invariant', () => {
  const neverIntercepted: Array<{ method: string; url: string; why: string }> = [
    { method: 'GET', url: `${SHELL_ORIGIN}/api/v1/reader/entries`, why: 'API route' },
    { method: 'GET', url: `${SHELL_ORIGIN}/api/v1/fragments`, why: 'API route' },
    { method: 'GET', url: `${SHELL_ORIGIN}/auth/exchange`, why: 'auth route' },
    { method: 'GET', url: `${SHELL_ORIGIN}/attachments/2026/a.png`, why: 'attachment route' },
    { method: 'GET', url: `${SHELL_ORIGIN}/link?code=one-time`, why: 'public-link route' },
    { method: 'GET', url: `${SHELL_ORIGIN}/links/exchange`, why: 'public-link route family' },
    { method: 'POST', url: `${SHELL_ORIGIN}/api/v1/fragments`, why: 'non-GET' },
    { method: 'POST', url: `${SHELL_ORIGIN}/assets/index.js`, why: 'non-GET even for static' },
    { method: 'GET', url: 'https://mirror.example.test/bg/starloom-backdrop.webp', why: 'cross-origin' },
    { method: 'GET', url: `${SHELL_ORIGIN}/journal/2026/05/first-note`, why: 'app route, not shell' },
  ];

  it.each(neverIntercepted)(
    'never intercepts $why ($method $url)',
    async ({ method, url }) => {
      const harness = createHarness();
      const event = harness.dispatchFetch(url, method);

      expect(event.respondWith).not.toHaveBeenCalled();
      expect(harness.fetchImpl).not.toHaveBeenCalled();
      expect([...harness.buckets.values()].every((bucket) => bucket.size === 0)).toBe(true);
    },
  );
});

describe('sw.js static shell caching', () => {
  it('serves /bg/starloom-backdrop.webp through the shell cache and refreshes it in the background', async () => {
    const harness = createHarness();
    const assetUrl = `${SHELL_ORIGIN}/bg/starloom-backdrop.webp`;

    // First request: network fetch, then cached.
    const first = harness.dispatchFetch(assetUrl);
    const firstResponse = await harness.respondPromiseOf(first);
    expect(firstResponse).toMatchObject({ status: 200, type: 'basic' });
    const stored = harness.buckets.get(CACHE_NAME)?.get(assetUrl);
    expect(stored).toBeDefined();

    // Second request: served straight from the cache (same object identity).
    const second = harness.dispatchFetch(assetUrl);
    await expect(harness.respondPromiseOf(second)).resolves.toBe(stored);

    // Background refresh replaces the cached copy with the fresh network copy.
    await harness.settle(second);
    expect(harness.buckets.get(CACHE_NAME)?.get(assetUrl)).not.toBe(stored);
  });

  it('serves /assets/index.js through the shell cache', async () => {
    const harness = createHarness();
    const assetUrl = `${SHELL_ORIGIN}/assets/index.js`;

    const first = harness.dispatchFetch(assetUrl);
    await harness.respondPromiseOf(first);
    expect(harness.buckets.get(CACHE_NAME)?.get(assetUrl)).toBeDefined();

    const second = harness.dispatchFetch(assetUrl);
    await expect(harness.respondPromiseOf(second)).resolves.toBe(
      harness.buckets.get(CACHE_NAME)?.get(assetUrl),
    );
  });

  it('does not cache non-200 responses', async () => {
    const harness = createHarness();
    harness.fetchImpl.mockImplementationOnce(async () => makeResponse(502, 'basic'));

    const event = harness.dispatchFetch(`${SHELL_ORIGIN}/assets/broken.js`);
    await expect(harness.respondPromiseOf(event)).resolves.toMatchObject({ status: 502 });
    await harness.settle(event);

    expect(harness.buckets.get(CACHE_NAME)?.size ?? 0).toBe(0);
  });
});
