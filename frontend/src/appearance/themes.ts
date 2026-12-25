import {
  BUILT_IN_THEMES,
  getThemeColorsForMode,
  getThemeModes,
  type PublishedTheme,
  type PublishedThemeFile,
  parseThemeFile,
  publishedThemeDefinitions,
  STANDARD_THEME,
  STANDARD_THEME_ID,
  type ThemeAppearance,
  type ThemeDefinition,
  themeFileOf,
} from '@ops-console/shared';
import { create } from 'zustand';
import { useUi } from '../app/ui-store';

/**
 * The themes this browser draws from: the standard theme, the built-ins, the Published themes of this machine and the
 * browser's own Custom themes, with the theme picked for light mode and the one for dark mode. Everything here is kept
 * per browser, like the light or dark choice; Published themes come from the daemon.
 */

const CUSTOM_KEY = 'ops-console-custom-themes';
const PICKS_KEY = 'ops-console-theme-picks';

export type ThemePicks = Readonly<Record<ThemeAppearance, string>>;

const DEFAULT_PICKS: ThemePicks = { light: STANDARD_THEME_ID, dark: STANDARD_THEME_ID };

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

/** Stored Custom themes, read leniently: one a later build cannot read drops out instead of stopping the page. */
function readCustom(): ThemeDefinition[] {
  const stored = readJson(CUSTOM_KEY);
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((value) => {
    try {
      return [parseThemeFile(value)];
    } catch {
      return [];
    }
  });
}

function readPicks(): ThemePicks {
  const stored = readJson(PICKS_KEY);
  if (typeof stored !== 'object' || stored === null) return DEFAULT_PICKS;
  const record = stored as Record<string, unknown>;
  const id = (mode: ThemeAppearance) =>
    typeof record[mode] === 'string' ? (record[mode] as string) : STANDARD_THEME_ID;
  return { light: id('light'), dark: id('dark') };
}

type ThemesState = {
  custom: ThemeDefinition[];
  /** The machine's Published themes as definitions, and each one's background revision. */
  published: ThemeDefinition[];
  backgrounds: Readonly<Record<string, string>>;
  picks: ThemePicks;
  /** The theme editor's unsaved theme, drawn in place of the pick while the editor is open. */
  draft: ThemeDefinition | null;
};

export const useThemes = create<ThemesState>(() => ({
  custom: readCustom(),
  published: [],
  backgrounds: {},
  picks: readPicks(),
  draft: null,
}));

/** Every theme the browser can draw, in card order. A Custom theme wins its id over a Published one. */
export function allThemes(state: ThemesState = useThemes.getState()): ThemeDefinition[] {
  const custom = new Set(state.custom.map((theme) => theme.id));
  return [
    STANDARD_THEME,
    ...BUILT_IN_THEMES,
    ...state.published.filter((theme) => !custom.has(theme.id)),
    ...state.custom,
  ];
}

export function findTheme(id: string, state: ThemesState = useThemes.getState()): ThemeDefinition | undefined {
  return allThemes(state).find((theme) => theme.id === id);
}

export type ThemeSource = 'standard' | 'built-in' | 'published' | 'custom';

export function themeSource(id: string, state: ThemesState = useThemes.getState()): ThemeSource {
  if (id === STANDARD_THEME_ID) return 'standard';
  if (state.custom.some((theme) => theme.id === id)) return 'custom';
  if (state.published.some((theme) => theme.id === id)) return 'published';
  return 'built-in';
}

/** The theme drawn in `mode`, and its colours: the editor's draft, the pick, or the standard theme. */
export function drawnTheme(
  mode: ThemeAppearance,
  state: ThemesState = useThemes.getState(),
): { theme: ThemeDefinition; colors: NonNullable<ReturnType<typeof getThemeColorsForMode>> } {
  for (const theme of [state.draft, findTheme(state.picks[mode], state)]) {
    const colors = theme ? getThemeColorsForMode(theme, mode) : null;
    if (theme && colors) return { theme, colors };
  }
  return { theme: STANDARD_THEME, colors: getThemeColorsForMode(STANDARD_THEME, mode) ?? STANDARD_THEME.colors };
}

function saveCustom(custom: ThemeDefinition[]): boolean {
  try {
    localStorage.setItem(CUSTOM_KEY, JSON.stringify(custom.map(themeFileOf)));
  } catch {
    return false;
  }
  useThemes.setState({ custom });
  return true;
}

export function savePicks(picks: ThemePicks): boolean {
  try {
    localStorage.setItem(PICKS_KEY, JSON.stringify(picks));
  } catch {
    return false;
  }
  useThemes.setState({ picks });
  return true;
}

/** Picks a theme for one mode. */
export function pickTheme(mode: ThemeAppearance, id: string): boolean {
  return savePicks({ ...useThemes.getState().picks, [mode]: id });
}

/**
 * Puts a theme on, as the palette's Change theme does: it becomes the pick of every mode it has, and a theme made for
 * one mode only switches the console to that mode.
 */
export function putThemeOn(id: string): boolean {
  const theme = findTheme(id);
  if (!theme) return false;
  const modes = getThemeModes(theme);
  const picks = { ...useThemes.getState().picks };
  for (const mode of modes) picks[mode] = id;
  if (!savePicks(picks)) return false;
  const ui = useUi.getState();
  if (!modes.includes(ui.theme)) ui.setThemeChoice(theme.appearance);
  return true;
}

/** Saves a Custom theme, replacing one with the same id. */
export function saveCustomTheme(theme: ThemeDefinition): boolean {
  const custom = useThemes.getState().custom;
  const at = custom.findIndex((one) => one.id === theme.id);
  return saveCustom(at < 0 ? [...custom, theme] : custom.map((one, index) => (index === at ? theme : one)));
}

/** Removes Custom themes; a mode that drew one goes back to the standard theme. */
export function removeCustomThemes(ids: readonly string[]): boolean {
  const gone = new Set(ids);
  if (!saveCustom(useThemes.getState().custom.filter((theme) => !gone.has(theme.id)))) return false;
  const picks = useThemes.getState().picks;
  const next = {
    light: gone.has(picks.light) ? STANDARD_THEME_ID : picks.light,
    dark: gone.has(picks.dark) ? STANDARD_THEME_ID : picks.dark,
  };
  return next.light === picks.light && next.dark === picks.dark ? true : savePicks(next);
}

/** The id `theme` would take free of every theme the browser has: the name's id, then `-2`, `-3` and on. */
export function freeThemeId(id: string): string {
  const taken = new Set(allThemes().map((theme) => theme.id));
  if (!taken.has(id)) return id;
  for (let n = 2; ; n++) {
    const candidate = `${id.slice(0, 44)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** The machine's Published themes, as `GET /themes` sends them. */
export function setPublishedThemes(themes: readonly PublishedTheme[]): void {
  useThemes.setState({
    published: publishedThemeDefinitions(themes),
    backgrounds: Object.fromEntries(
      themes.flatMap((theme) => (theme.background ? [[theme.id, theme.background]] : [])),
    ),
  });
}

export function setDraftTheme(draft: ThemeDefinition | null): void {
  useThemes.setState({ draft });
}

/** A theme as the file `PUT /themes/:id` publishes for the whole machine. */
export function publishedFileOf(theme: ThemeDefinition): PublishedThemeFile {
  return {
    version: 1,
    name: theme.label,
    appearance: theme.appearance,
    colors: { ...theme.colors },
    ...(theme.variants ? { variants: { ...theme.variants } } : {}),
    ...(theme.css ? { css: theme.css } : {}),
  };
}
