/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import { resolveAllowedHosts } from '../../config/vite-allowed-hosts';
import viteConfig, { manualChunks } from '../../vite.config';

describe('vite allowed hosts', () => {
  it('does not allow tunnel hosts by default', () => {
    expect(resolveAllowedHosts({})).toEqual([]);
  });

  it('allows trycloudflare hosts only for explicit local mobile tunnel runs', () => {
    expect(resolveAllowedHosts({ LIFE_INDEX_ALLOW_TRYCLOUDFLARE_HOSTS: '1' })).toEqual([
      '.trycloudflare.com',
    ]);
  });
});

describe('vite manual chunks', () => {
  it('splits react and motion into dedicated vendor chunks without legacy chart bundles', () => {
    expect(manualChunks('D:/repo/node_modules/react/index.js')).toBe('react-vendor');
    expect(manualChunks('D:/repo/node_modules/motion/dist/index.js')).toBe('motion-vendor');
  });

  it('keeps chunk warning limit tight after removing legacy chart libraries', () => {
    expect(viteConfig.build?.chunkSizeWarningLimit).toBe(600);
  });
});
