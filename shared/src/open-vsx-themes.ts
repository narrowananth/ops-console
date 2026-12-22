import { z } from 'zod';
import { THEME_FILE_VERSION, type ThemeFile } from './theme-file';
import type { ThemeDefinition } from './theme-palettes';

/** How Open VSX orders a theme search. */
export const OPEN_VSX_SORTS = ['downloadCount', 'rating', 'timestamp', 'relevance'] as const;
export type OpenVsxSort = (typeof OPEN_VSX_SORTS)[number];

/** An Open VSX extension with colour themes under a licence that lets the console convert them. */
export const openVsxThemeExtensionSchema = z.object({
  /** `<namespace>.<name>`. */
  id: z.string(),
  collection_id: z.string(),
  name: z.string(),
  publisher: z.string(),
  description: z.string(),
  download_count: z.number(),
  icon_url: z.string().nullable(),
  source_url: z.string().nullable(),
  version: z.string(),
  license: z.string(),
});
export type OpenVsxThemeExtension = z.infer<typeof openVsxThemeExtensionSchema>;

/** `GET /themes/open-vsx?query=&sort=`: up to 8 extensions. An empty query is the most downloaded themes. */
export const openVsxSearchQuerySchema = z.object({
  query: z.string().max(100).default(''),
  sort: z.enum(OPEN_VSX_SORTS).default('downloadCount'),
});

/** `POST /themes/open-vsx/imports`: the extension to download, check and convert. */
export const openVsxImportInputSchema = z.object({
  id: z
    .string()
    .regex(/^[\w-]+\.[\w-]+$/)
    .max(200),
});

/** A converted theme as the API sends it: a theme file, which the browser parses into a definition. */
export const themeFileSchema = z
  .object({
    version: z.literal(THEME_FILE_VERSION),
    id: z.string(),
    name: z.string(),
    appearance: z.enum(['light', 'dark']),
    colors: z.record(z.string(), z.string()),
  })
  .loose();

/** A definition as a theme file: what Export saves and what the API sends. */
export function themeFileOf(theme: ThemeDefinition): ThemeFile {
  return {
    version: THEME_FILE_VERSION,
    id: theme.id,
    name: theme.label,
    appearance: theme.appearance,
    colors: theme.colors,
    ...(theme.variants ? { variants: theme.variants } : {}),
    ...(theme.collection ? { collection: theme.collection } : {}),
    ...(theme.managed ? { managed: true } : {}),
    ...(theme.css ? { css: theme.css } : {}),
    ...(theme.syntax ? { syntax: theme.syntax } : {}),
  };
}
