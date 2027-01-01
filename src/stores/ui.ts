import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import { i18n } from '@/hooks/useTranslation';

export type ViewMode = 'default' | 'zen' | 'archivist';
export type Lang = 'zh' | 'en';
export type AppPhase = 'hero' | 'entry' | 'content';

const LANGUAGE_STORAGE_KEY = 'life-index-lang';
const LEGACY_LANGUAGE_STORAGE_KEY = 'lang';

/**
 * Normalize any stored language tag ('zh', 'zh-CN', 'en', 'en-US', ...) to the
 * binary Lang union. LanguageDetector may persist BCP-47 tags like 'zh-CN';
 * reading them verbatim broke toggleLang ('zh-CN' !== 'zh' flipped back to zh).
 */
function normalizeLang(raw: string | null | undefined): Lang | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (normalized.startsWith('en')) return 'en';
  if (normalized.startsWith('zh')) return 'zh';
  return null;
}

function getInitialLang(): Lang {
  return (
    normalizeLang(localStorage.getItem(LANGUAGE_STORAGE_KEY))
    ?? normalizeLang(localStorage.getItem(LEGACY_LANGUAGE_STORAGE_KEY))
    ?? 'zh'
  );
}

interface UIState {
  theme: 'dark';
  sidebarOpen: boolean;
  activeView: ViewMode;
  isEtherDissolve: boolean;
  mobileMenuOpen: boolean;
  lang: Lang;
  appPhase: AppPhase;
  homeActivated: boolean;
}

interface UIActions {
  toggleSidebar: () => void;
  setActiveView: (view: ViewMode) => void;
  toggleEtherDissolve: () => void;
  enterEtherDissolve: () => void;
  exitEtherDissolve: () => void;
  toggleMobileMenu: () => void;
  closeMobileMenu: () => void;
  toggleLang: () => void;
  setLang: (lang: Lang) => void;
  setAppPhase: (phase: AppPhase) => void;
  setHomeActivated: (active: boolean) => void;
  resetHome: () => void;
}

const initialState: UIState = {
  theme: 'dark',
  sidebarOpen: false,
  activeView: 'default',
  isEtherDissolve: false,
  mobileMenuOpen: false,
  lang: getInitialLang(),
  appPhase: 'content',
  // Fresh entry / refresh on `/` always presents the full-bright Starweaver cover screen.
  // Clicking anywhere or navigating directly to `/home` enters write mode.
  homeActivated: false,
};

const createUIStore = () => create<UIState & UIActions>()(
  immer((set) => ({
    ...initialState,

    toggleSidebar: () =>
      set((state) => {
        state.sidebarOpen = !state.sidebarOpen;
      }),

    setActiveView: (view) =>
      set((state) => {
        state.activeView = view;
      }),

    toggleEtherDissolve: () =>
      set((state) => {
        state.isEtherDissolve = !state.isEtherDissolve;
      }),

    enterEtherDissolve: () =>
      set((state) => {
        state.isEtherDissolve = true;
      }),

    exitEtherDissolve: () =>
      set((state) => {
        state.isEtherDissolve = false;
      }),

    toggleMobileMenu: () =>
      set((state) => {
        state.mobileMenuOpen = !state.mobileMenuOpen;
      }),

    closeMobileMenu: () =>
      set((state) => {
        state.mobileMenuOpen = false;
      }),

    toggleLang: () =>
      set((state) => {
        const next: Lang = state.lang === 'zh' ? 'en' : 'zh';
        state.lang = next;
        i18n.changeLanguage(next);
        localStorage.setItem(LANGUAGE_STORAGE_KEY, next);
      }),

    setLang: (rawLang) =>
      set((state) => {
        const lang = normalizeLang(rawLang) ?? 'zh';
        state.lang = lang;
        i18n.changeLanguage(lang);
        localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
      }),

    setAppPhase: (phase) =>
      set((state) => {
        state.appPhase = phase;
      }),

    setHomeActivated: (active) =>
      set((state) => {
        state.homeActivated = active;
      }),

    resetHome: () =>
      set((state) => {
        state.homeActivated = false;
        state.isEtherDissolve = false;
      }),
  }))
);

type UIStore = ReturnType<typeof createUIStore>;

const globalUIStore = globalThis as typeof globalThis & {
  __lifeIndexUIStore?: UIStore;
};

export const useUIStore = globalUIStore.__lifeIndexUIStore ?? (
  globalUIStore.__lifeIndexUIStore = createUIStore()
);
