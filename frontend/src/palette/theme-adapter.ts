import { getThemeModes } from '@ops-console/shared';
import { useUi } from '../app/ui-store';
import { allThemes, putThemeOn, useThemes } from '../appearance/themes';

/**
 * The palette's Change theme and Change appearance read and set the look through this seam: the standard theme, the
 * built-ins, the machine's Published themes and this browser's Custom themes.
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
  return allThemes().map((theme) => {
    const modes = getThemeModes(theme);
    return { id: theme.id, label: theme.label, mode: modes.length === 1 ? (modes[0] ?? null) : null };
  });
}

/** The theme drawn now. */
export function currentThemeId(): string {
  return useThemes.getState().picks[useUi.getState().theme];
}

/** Puts a theme on; false when it could not be saved. */
export function applyTheme(id: string): boolean {
  return putThemeOn(id);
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
