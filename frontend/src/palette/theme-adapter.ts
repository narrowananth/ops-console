import { useSyncExternalStore } from 'react';
import { useUi } from '../app/ui-store';

/**
 * The palette's Change theme and Change appearance read and set the look through this seam. Ops Console has one
 * theme in a light and a dark mode; named themes plug in here (`listThemes`, `applyTheme`).
 */

export type AppearanceMode = 'system' | 'light' | 'dark';

export type PaletteTheme = {
  id: string;
  label: string;
  /** A theme made for one mode only says which. */
  mode: 'light' | 'dark' | null;
};

const THEME_KEY = 'ops-console-theme';

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;

/** The themes the palette offers. */
export function listThemes(): PaletteTheme[] {
  return [{ id: 'standard', label: 'Ops Console', mode: null }];
}

/** The theme in use. */
export function currentThemeId(): string {
  return 'standard';
}

/** Puts a theme on; false when it could not be saved. */
export function applyTheme(id: string): boolean {
  return listThemes().some((theme) => theme.id === id);
}

function readMode(): AppearanceMode {
  const stored = localStorage.getItem(THEME_KEY);
  return stored === 'light' || stored === 'dark' ? stored : 'system';
}

const listeners = new Set<() => void>();

/** System, Light or Dark, as stored; System follows the operating system. */
export function useAppearanceMode(): AppearanceMode {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => void listeners.delete(notify);
    },
    readMode,
  );
}

/** Sets System, Light or Dark; false when the browser would not store it. */
export function setAppearanceMode(mode: AppearanceMode): boolean {
  try {
    if (mode === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, mode);
  } catch {
    return false;
  }
  useUi.setState({ theme: mode === 'system' ? (systemDark() ? 'dark' : 'light') : mode });
  for (const notify of listeners) notify();
  return true;
}
