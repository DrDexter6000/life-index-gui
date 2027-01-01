import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isStaleChunkError } from './lazy-route';

describe('lazy-route stale chunk detection', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('recognizes Vite and browser dynamic import chunk errors', () => {
    expect(
      isStaleChunkError(
        new TypeError(
          'Failed to fetch dynamically imported module: http://127.0.0.1:4173/assets/OrbitStudio-zyP29-1K.js',
        ),
      ),
    ).toBe(true);
    expect(isStaleChunkError(new Error('Importing a module script failed.'))).toBe(true);
    expect(isStaleChunkError(new Error('ChunkLoadError: Loading chunk 12 failed'))).toBe(true);
  });

  it('does not misclassify ordinary runtime errors as stale chunk errors', () => {
    expect(isStaleChunkError(new Error('Cannot read properties of undefined'))).toBe(false);
    expect(isStaleChunkError(null)).toBe(false);
    expect(isStaleChunkError(undefined)).toBe(false);
  });
});
