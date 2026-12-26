// Ported from t3code (packages/contracts/src/server.ts and apps/web/src/themePalette.ts, MIT, Copyright (c) 2026 T3
// Tools Inc.); see NOTICE.
import { z } from 'zod';
import { createVividThemeColors, getDefaultThemeColors, toCanonicalThemeColor } from './theme-colors';
import { THEME_CSS_MAX_LENGTH } from './theme-file';
import {
  RESERVED_THEME_IDS,
  THEME_COLOR_ROLES,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
  type ThemeDefinition,
} from './theme-palettes';

/** The folder in the data folder that holds Published themes, `<id>.json`, and their background images. */
export const THEMES_DIR = 'themes';
/** The file in the data folder that holds the Environment theme and mode. */
export const THEME_DEFAULTS_FILE = 'theme-defaults.json';

/** The daemon reads at most this many theme files, by name, and skips the rest. */
export const MAX_THEME_FILES = 32;
/** Fits the longest CSS in any JSON encoding, at up to 6 bytes a character for a `\uXXXX` escape, plus the colours. */
export const MAX_THEME_FILE_BYTES = 6 * THEME_CSS_MAX_LENGTH + 16 * 1024;
/** Browsers keep every Published theme in their storage, which holds about 5 MB. */
export const MAX_THEME_TOTAL_BYTES = 2 * 1024 * 1024;
/** A theme's background is `<id>.<extension>` beside `<id>.json`; earlier extensions win. */
export const THEME_BACKGROUND_EXTENSIONS = ['webp', 'png', 'jpg', 'jpeg'] as const;
export const MAX_THEME_BACKGROUND_BYTES = 16 * 1024 * 1024;

/** Lowercase letters, digits and dashes, not an appearance keyword. */
export const PUBLISHED_THEME_ID = /^(?!(?:system|light|dark)$)[a-z0-9](?:[a-z0-9-]{0,47})$/;

/** A Published theme's id: free of the reserved ids, so it cannot stand in for a built-in or a stored mode. */
export const isPublishableThemeId = (id: string): boolean => PUBLISHED_THEME_ID.test(id) && !RESERVED_THEME_IDS.has(id);

const seedColor = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
const colorRecord = z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9]{0,63}$/), z.string().trim().min(1).max(64));

/**
 * A Published theme file: a theme exported from Settings › Appearance, or the short form of a name, an appearance, a
 * `canvas` and an `accent` that the rest is derived from. `colors` sets single roles over either.
 */
export const publishedThemeFileSchema = z.object({
  version: z.literal(1).optional(),
  name: z.string().trim().min(1).max(48),
  appearance: z.enum(['light', 'dark']),
  canvas: seedColor.optional(),
  accent: seedColor.optional(),
  colors: colorRecord.optional(),
  variants: z.object({ light: colorRecord.optional(), dark: colorRecord.optional() }).optional(),
  css: z.string().max(THEME_CSS_MAX_LENGTH).optional(),
});
export type PublishedThemeFile = z.infer<typeof publishedThemeFileSchema>;

export const publishedThemeSchema = publishedThemeFileSchema.extend({
  id: z.string().regex(PUBLISHED_THEME_ID),
  /** The revision of the background image beside the theme file; absent without one. */
  background: z.string().min(1).max(64).optional(),
});
export type PublishedTheme = z.infer<typeof publishedThemeSchema>;

export const publishedThemeFileHasColors = (file: PublishedThemeFile): boolean =>
  (file.canvas !== undefined && file.accent !== undefined) ||
  (file.colors !== undefined && Object.keys(file.colors).length > 0);

export const ThemeDefaultAppearance = { Light: 'light', Dark: 'dark', System: 'system' } as const;
export type ThemeDefaultAppearance = (typeof ThemeDefaultAppearance)[keyof typeof ThemeDefaultAppearance];

/**
 * The Environment theme and mode. An empty `theme` with a set time is the standard theme; with none, no theme was set.
 * The set times let a browser apply a set once, then keep the operator's own later choice.
 */
export const themeDefaultsSchema = z.object({
  theme: z.string().max(48).default(''),
  theme_set_at: z.string().default(''),
  appearance: z.union([z.enum(ThemeDefaultAppearance), z.literal('')]).default(''),
  appearance_set_at: z.string().default(''),
  /** The latest set came from an agent: the browser that applies it says so and offers an undo. */
  set_by_agent: z.boolean().default(false),
});
export type ThemeDefaults = z.infer<typeof themeDefaultsSchema>;

export const EMPTY_THEME_DEFAULTS: ThemeDefaults = {
  theme: '',
  theme_set_at: '',
  appearance: '',
  appearance_set_at: '',
  set_by_agent: false,
};

/** `GET /themes`: the Environment theme and mode, the Published themes, and where their files live. */
export const themesStateSchema = z.object({
  defaults: themeDefaultsSchema,
  themes: z.array(publishedThemeSchema),
  themes_dir: z.string(),
});
export type ThemesState = z.infer<typeof themesStateSchema>;

/**
 * `PUT /themes/defaults`: makes `theme_id` the Environment theme, publishing `theme` under it first when given, and
 * `appearance` the Environment mode. Either may come alone.
 */
export const themeDefaultsInputSchema = z
  .object({
    theme_id: z.string().regex(PUBLISHED_THEME_ID).optional(),
    theme: publishedThemeFileSchema.optional(),
    appearance: z.enum(ThemeDefaultAppearance).optional(),
  })
  .refine((input) => input.theme === undefined || input.theme_id !== undefined, {
    message: 'theme needs a theme_id to publish it under',
  })
  .refine((input) => input.theme_id !== undefined || input.appearance !== undefined, {
    message: 'give a theme_id, an appearance, or both',
  });
export type ThemeDefaultsInput = z.infer<typeof themeDefaultsInputSchema>;

const ROLE_SET: ReadonlySet<string> = new Set(THEME_COLOR_ROLES);

function lenientOverrides(value: Readonly<Record<string, unknown>>): Partial<Record<ThemeColorRole, string>> {
  const overrides: Partial<Record<ThemeColorRole, string>> = {};
  for (const [role, color] of Object.entries(value)) {
    const normalized = toCanonicalThemeColor(color);
    if (ROLE_SET.has(role) && normalized) overrides[role as ThemeColorRole] = normalized;
  }
  return overrides;
}

function publishedColors(
  theme: PublishedTheme,
  appearance: ThemeAppearance,
  colors: Readonly<Record<string, string>> | undefined,
): ThemeColors {
  // A variant starts from the standard theme's roles: the generator follows the seed canvas, so a dark seed would give
  // a light variant unreadable colours.
  const base =
    appearance === theme.appearance && theme.canvas !== undefined && theme.accent !== undefined
      ? createVividThemeColors(appearance, theme.canvas, theme.accent)
      : getDefaultThemeColors(appearance);
  return { ...base, ...lenientOverrides(colors ?? {}) };
}

function publishedDefinition(theme: PublishedTheme): ThemeDefinition {
  const variants: Partial<Record<ThemeAppearance, ThemeColors>> = {};
  for (const appearance of ['light', 'dark'] as const) {
    const colors = theme.variants?.[appearance];
    if (appearance !== theme.appearance && colors) variants[appearance] = publishedColors(theme, appearance, colors);
  }
  return {
    id: theme.id,
    label: theme.name,
    appearance: theme.appearance,
    colors: publishedColors(theme, theme.appearance, theme.colors),
    ...(Object.keys(variants).length > 0 ? { variants } : {}),
    // Only the short form is the editor's two-colour output; a full file opens in Advanced so nothing is regenerated.
    ...(theme.canvas !== undefined &&
    theme.accent !== undefined &&
    theme.colors === undefined &&
    theme.variants === undefined
      ? { managed: true }
      : {}),
    ...(theme.css ? { css: theme.css } : {}),
  };
}

/**
 * The Published themes a browser can draw. A reserved id is dropped rather than drawn: a published `grove.json` would
 * show its palette on a card whose Use picks the built-in, and a published `dark.json` would take over everyone whose
 * stored mode is Dark.
 */
export function publishedThemeDefinitions(themes: readonly PublishedTheme[]): ThemeDefinition[] {
  return themes
    .filter((theme) => {
      if (RESERVED_THEME_IDS.has(theme.id)) return false;
      if (theme.canvas !== undefined && theme.accent !== undefined) return true;
      const other = theme.appearance === 'dark' ? 'light' : 'dark';
      return [theme.colors, theme.variants?.[other]].some(
        (colors) => colors !== undefined && Object.keys(lenientOverrides(colors)).length > 0,
      );
    })
    .map(publishedDefinition);
}
