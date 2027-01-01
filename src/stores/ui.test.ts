import { describe, expect, it, beforeEach, vi } from 'vitest';
import type { useUIStore as UseUIStoreType } from './ui';

type UIStoreModule = { useUIStore: typeof UseUIStoreType };

/**
 * The UI store is a globalThis singleton whose `lang` is resolved once at
 * creation from localStorage, so each scenario needs a fresh module instance:
 * reset modules, drop the singleton, seed localStorage, then re-import.
 */
async function loadFreshStore(): Promise<UIStoreModule> {
  vi.resetModules();
  delete (globalThis as typeof globalThis & { __lifeIndexUIStore?: unknown }).__lifeIndexUIStore;
  return (await import('./ui')) as UIStoreModule;
}

describe('ui store language handling', () => {
  beforeEach(() => {
    localStorage.clear();
    // Mirror what i18next LanguageDetector persists for Chinese browsers.
    localStorage.setItem('life-index-lang', 'zh-CN');
  });

  it('normalizes a persisted BCP-47 "zh-CN" tag and lets the first EN toggle win', async () => {
    // Regression: getInitialLang used to read 'zh-CN' verbatim, so
    // toggleLang evaluated lang !== 'zh' and flipped BACK to zh — the first
    // click on EN silently did nothing.
    const { useUIStore } = await loadFreshStore();

    expect(useUIStore.getState().lang).toBe('zh');

    useUIStore.getState().toggleLang();

    expect(useUIStore.getState().lang).toBe('en');
    expect(localStorage.getItem('life-index-lang')).toBe('en');
  });

  it('normalizes an "en-US" persisted tag to "en" and toggles back to "zh"', async () => {
    localStorage.setItem('life-index-lang', 'en-US');
    const { useUIStore } = await loadFreshStore();

    expect(useUIStore.getState().lang).toBe('en');

    useUIStore.getState().toggleLang();

    expect(useUIStore.getState().lang).toBe('zh');
    expect(localStorage.getItem('life-index-lang')).toBe('zh');
  });

  it('falls back to "zh" when the stored tag is neither zh nor en', async () => {
    localStorage.setItem('life-index-lang', 'fr');
    const { useUIStore } = await loadFreshStore();

    expect(useUIStore.getState().lang).toBe('zh');
  });

  it('reads the legacy "lang" storage key through the same normalization', async () => {
    localStorage.removeItem('life-index-lang');
    localStorage.setItem('lang', 'zh-cn');
    const { useUIStore } = await loadFreshStore();

    expect(useUIStore.getState().lang).toBe('zh');

    useUIStore.getState().toggleLang();
    expect(useUIStore.getState().lang).toBe('en');
  });

  it('setLang normalizes BCP-47 input and persists the normalized value', async () => {
    const { useUIStore } = await loadFreshStore();

    useUIStore.getState().setLang('en-US' as never);

    expect(useUIStore.getState().lang).toBe('en');
    expect(localStorage.getItem('life-index-lang')).toBe('en');

    useUIStore.getState().setLang('zh-TW' as never);
    expect(useUIStore.getState().lang).toBe('zh');
    expect(localStorage.getItem('life-index-lang')).toBe('zh');
  });

  it('explicit setLang("en") followed by toggleLang returns to "zh"', async () => {
    const { useUIStore } = await loadFreshStore();

    useUIStore.getState().setLang('en');
    expect(useUIStore.getState().lang).toBe('en');

    useUIStore.getState().toggleLang();
    expect(useUIStore.getState().lang).toBe('zh');
  });
});
