import { useSyncExternalStore } from 'react';
import { create } from 'zustand';

export type Theme = 'light' | 'dark';

/** The theme the operator picked in Settings › Appearance: System follows the OS as it changes. */
export type ThemeChoice = 'system' | Theme;

/** How large the console draws, as the browser's own zoom would: Small 80%, Medium 90%, Large 100%. */
export type DisplaySize = 'small' | 'medium' | 'large';

export const DISPLAY_ZOOM: Record<DisplaySize, number> = { small: 0.8, medium: 0.9, large: 1 };

const THEME_KEY = 'ops-console-theme';
const COLLAPSED_KEY = 'ops-console-sidebar-collapsed';
const DISPLAY_SIZE_KEY = 'ops-console-ui-scale';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function initialThemeChoice(): ThemeChoice {
  const stored = localStorage.getItem(THEME_KEY);
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

const systemTheme = (): Theme => (window.matchMedia(DARK_QUERY).matches ? 'dark' : 'light');
const resolve = (choice: ThemeChoice): Theme => (choice === 'system' ? systemTheme() : choice);

function initialDisplaySize(): DisplaySize {
  const stored = localStorage.getItem(DISPLAY_SIZE_KEY);
  return stored === 'small' || stored === 'medium' || stored === 'large' ? stored : 'medium';
}

type UiState = {
  /** The theme drawn now: the choice, or the OS's under System. */
  theme: Theme;
  themeChoice: ThemeChoice;
  /** The sidebar shows icons only. */
  collapsed: boolean;
  displaySize: DisplaySize;
  /** The sidebar's light/dark button: the other theme than the one drawn, kept as the choice. */
  toggleTheme: () => void;
  setThemeChoice: (choice: ThemeChoice) => void;
  /** The appearance shortcut: System, then Light, then Dark, then System again. */
  cycleThemeChoice: () => void;
  /** The OS changed its theme: under System, draw it. */
  followSystem: () => void;
  toggleCollapsed: () => void;
  setDisplaySize: (size: DisplaySize) => void;
};

export const useUi = create<UiState>((set, get) => ({
  theme: resolve(initialThemeChoice()),
  themeChoice: initialThemeChoice(),
  collapsed: localStorage.getItem(COLLAPSED_KEY) === 'true',
  displaySize: initialDisplaySize(),
  toggleTheme: () => get().setThemeChoice(get().theme === 'dark' ? 'light' : 'dark'),
  setThemeChoice: (themeChoice) => {
    if (themeChoice === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, themeChoice);
    set({ themeChoice, theme: resolve(themeChoice) });
  },
  cycleThemeChoice: () => {
    const order: ThemeChoice[] = ['system', 'light', 'dark'];
    get().setThemeChoice(order[(order.indexOf(get().themeChoice) + 1) % order.length] ?? 'system');
  },
  followSystem: () => {
    if (get().themeChoice === 'system') set({ theme: systemTheme() });
  },
  toggleCollapsed: () => {
    const collapsed = !get().collapsed;
    localStorage.setItem(COLLAPSED_KEY, String(collapsed));
    set({ collapsed });
  },
  setDisplaySize: (displaySize) => {
    localStorage.setItem(DISPLAY_SIZE_KEY, displaySize);
    set({ displaySize });
  },
}));

/** Under System, redraws in the OS's theme whenever it changes. */
export function watchSystemTheme(): () => void {
  const query = window.matchMedia(DARK_QUERY);
  const change = () => useUi.getState().followSystem();
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
}

/** The window width, in px, under which the sidebar shows icons only and a list page's list folds. */
const NARROW = '(max-width: 899px)';

const onNarrow = (change: () => void) => {
  const query = window.matchMedia(NARROW);
  query.addEventListener('change', change);
  return () => query.removeEventListener('change', change);
};

/** The window is too narrow for the sidebar, a list and a page side by side, as on a phone. */
export function useNarrow(): boolean {
  return useSyncExternalStore(onNarrow, () => window.matchMedia(NARROW).matches);
}

/** Zooms the whole page to the display size. Large leaves no zoom at all. */
export function applyDisplaySize(size: DisplaySize): void {
  const zoom = DISPLAY_ZOOM[size];
  if (zoom === 1) document.documentElement.style.removeProperty('zoom');
  else document.documentElement.style.setProperty('zoom', String(zoom));
}

/*
 * Under the zoom, the browser reads boxes, the pointer and the window (`getBoundingClientRect`, `clientX`,
 * `innerWidth`) in window pixels, while a `left`, `width` or `maxHeight` the console sets is in its own pixels, which
 * the zoom shrinks again. A box placed `fixed` from those reads, or a size the pointer drags, converts them first.
 */

/** A length read from the window, in console pixels. */
export const consolePx = (windowPx: number): number => windowPx / DISPLAY_ZOOM[useUi.getState().displaySize];

type Rect = { left: number; top: number; right: number; bottom: number; width: number; height: number };

/** A `getBoundingClientRect` in console pixels. */
export function consoleRect(rect: Rect): Rect {
  return {
    left: consolePx(rect.left),
    top: consolePx(rect.top),
    right: consolePx(rect.right),
    bottom: consolePx(rect.bottom),
    width: consolePx(rect.width),
    height: consolePx(rect.height),
  };
}

/** The window's inner size in console pixels. */
export const consoleWindow = (): { width: number; height: number } => ({
  width: consolePx(window.innerWidth),
  height: consolePx(window.innerHeight),
});
