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

/** System, Light or Dark, as Settings › Appearance shows it; System follows the operating system. */
export function useAppearanceMode(): AppearanceMode {
  return useUi((state) => state.themeChoice);
}

/** Sets System, Light or Dark where Settings › Appearance and the sidebar read it; false when it cannot be stored. */
export function setAppearanceMode(mode: AppearanceMode): boolean {
  try {
    useUi.getState().setThemeChoice(mode);
  } catch {
    return false;
  }
  return true;
}
