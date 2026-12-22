import {
  createVividThemeColors,
  getDefaultThemeColors,
  getThemeColorsForMode,
  getThemeModes,
  parseThemeFile,
  STANDARD_THEME_ID,
  type ThemeAppearance,
  type ThemeColors,
  type ThemeDefinition,
  themeFileOf,
  themeIdFromName,
} from '@ops-console/shared';
import { create } from 'zustand';
import { useUi } from '../app/ui-store';
import { drawnTheme, findTheme, freeThemeId, setDraftTheme, themeSource, useThemes } from './themes';

/**
 * The theme editor: a window over the page that edits one theme while the page draws it. Its theme is the draft
 * (`useThemes().draft`), so every change shows at once; Save keeps it, Close drops it.
 */

type EditorState = {
  open: boolean;
  minimized: boolean;
  /** The id the theme had when the editor opened it; null for a new theme. */
  editing: string | null;
  /** The mode the editor's colours are for. */
  mode: ThemeAppearance;
};

export const useThemeEditor = create<EditorState>(() => ({
  open: false,
  minimized: false,
  editing: null,
  mode: 'light',
}));

function begin(theme: ThemeDefinition, editing: string | null): void {
  const ui = useUi.getState();
  const modes = getThemeModes(theme);
  const mode = modes.includes(ui.theme) ? ui.theme : theme.appearance;
  if (mode !== ui.theme) ui.setThemeChoice(mode);
  setDraftTheme(theme);
  useThemeEditor.setState({ open: true, minimized: false, editing, mode });
}

/** A new theme from two colours, starting from the theme drawn now so the page does not jump. */
export function createTheme(): void {
  const mode = useUi.getState().theme;
  const { colors } = drawnTheme(mode);
  const label = 'My theme';
  begin(
    {
      id: freeThemeId(themeIdFromName(label)),
      label,
      appearance: mode,
      colors: createVividThemeColors(mode, colors.canvas, colors.accent),
      managed: true,
    },
    null,
  );
}

/** Opens a Custom or Published theme to edit it in place. */
export function editTheme(id: string): boolean {
  const theme = findTheme(id);
  if (!theme) return false;
  begin(theme, id);
  return true;
}

/** Opens a copy of any theme, the standard and built-ins included, as a new Custom theme. */
export function duplicateTheme(id: string): boolean {
  const theme = findTheme(id);
  if (!theme) return false;
  const label = `${theme.label.slice(0, 40)} copy`;
  const { collection: _collection, ...rest } = theme;
  begin({ ...rest, id: freeThemeId(themeIdFromName(label)), label, managed: false }, null);
  return true;
}

/** The shortcut: opens the editor on the theme drawn now (a copy when it is not the operator's), or closes it. */
export function toggleThemeEditor(): void {
  if (useThemeEditor.getState().open) {
    closeThemeEditor();
    return;
  }
  const { theme } = drawnTheme(useUi.getState().theme);
  const source = themeSource(theme.id);
  if (theme.id === STANDARD_THEME_ID) createTheme();
  else if (source === 'custom' || source === 'published') editTheme(theme.id);
  else duplicateTheme(theme.id);
}

export function closeThemeEditor(): void {
  setDraftTheme(null);
  useThemeEditor.setState({ open: false, minimized: false, editing: null });
}

export function setEditorMinimized(minimized: boolean): void {
  useThemeEditor.setState({ minimized });
}

/** Edits the draft. */
export function updateDraft(change: (theme: ThemeDefinition) => ThemeDefinition): void {
  const { draft } = useThemes.getState();
  if (draft) setDraftTheme(change(draft));
}

/** The draft's colours for a mode, as the editor shows them. */
export function draftColors(theme: ThemeDefinition, mode: ThemeAppearance): ThemeColors | null {
  return getThemeColorsForMode(theme, mode);
}

/** The draft with `colors` as its colours for `mode`. */
export function withModeColors(theme: ThemeDefinition, mode: ThemeAppearance, colors: ThemeColors): ThemeDefinition {
  if (mode === theme.appearance) return { ...theme, colors };
  return { ...theme, variants: { ...theme.variants, [mode]: colors } };
}

/** Adds the other mode, starting from the standard theme's colours for it, and switches the page to it. */
export function addMode(theme: ThemeDefinition, mode: ThemeAppearance, from?: ThemeColors): ThemeDefinition {
  useThemeEditor.setState({ mode });
  useUi.getState().setThemeChoice(mode);
  return withModeColors(theme, mode, from ?? getDefaultThemeColors(mode));
}

/** Drops a mode the theme has besides its base one. */
export function removeMode(theme: ThemeDefinition, mode: ThemeAppearance): ThemeDefinition {
  if (mode === theme.appearance) {
    // Dropping the base mode: the variant becomes the base.
    const other: ThemeAppearance = mode === 'light' ? 'dark' : 'light';
    const colors = theme.variants?.[other];
    if (!colors) return theme;
    useThemeEditor.setState({ mode: other });
    useUi.getState().setThemeChoice(other);
    const { variants: _variants, ...rest } = theme;
    return { ...rest, appearance: other, colors };
  }
  const variants = { ...theme.variants };
  delete variants[mode];
  const { variants: _variants, ...rest } = theme;
  useThemeEditor.setState({ mode: theme.appearance });
  useUi.getState().setThemeChoice(theme.appearance);
  return Object.keys(variants).length > 0 ? { ...rest, variants } : rest;
}

/** Checks the draft as a theme file would be checked; returns the error, or the theme to save. */
export function validDraft(theme: ThemeDefinition): { theme: ThemeDefinition } | { error: string } {
  try {
    return { theme: parseThemeFile(themeFileOf(theme)) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
