import { z } from 'zod';
import { FILL_VIEWPORT, viewportSchema } from './browser';

/** The daemon setting Settings › Browser writes. */
export const BROWSER_SETTING = 'browser';

/** Where a web link in a Session's conversation opens. */
export enum LinkTarget {
  /** A page on this machine in the Browser panel, any other in the operator's browser. */
  Loopback = 'loopback',
  /** Every http or https link in the Browser panel. */
  Panel = 'panel',
  /** Every link in the operator's browser. */
  External = 'external',
}

export enum SearchEngine {
  DuckDuckGo = 'duckduckgo',
  Google = 'google',
  Bing = 'bing',
  Kagi = 'kagi',
  Custom = 'custom',
}

export enum PageAppearance {
  System = 'system',
  Light = 'light',
  Dark = 'dark',
}

/** The search address of each engine; `%s` is where the words go. */
export const SEARCH_URLS: Record<Exclude<SearchEngine, SearchEngine.Custom>, string> = {
  [SearchEngine.DuckDuckGo]: 'https://duckduckgo.com/?q=%s',
  [SearchEngine.Google]: 'https://www.google.com/search?q=%s',
  [SearchEngine.Bing]: 'https://www.bing.com/search?q=%s',
  [SearchEngine.Kagi]: 'https://kagi.com/search?q=%s',
};

/** The zoom steps of the Browser panel, as Chrome's own. */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;
export const zoomSchema = z.number().min(MIN_ZOOM).max(MAX_ZOOM);

/** The next zoom step in `direction` from `zoom`, which may sit between steps; the ends stay where they are. */
export function nextZoom(zoom: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((step) => step > zoom + 0.001) ?? MAX_ZOOM;
  return [...ZOOM_STEPS].reverse().find((step) => step < zoom - 0.001) ?? MIN_ZOOM;
}

/** The socket path of the Preview tunnel; the loopback port follows it: `/preview-tunnel/5173`. */
export const PREVIEW_TUNNEL_PATH = '/preview-tunnel';

export const RECORDING_FRAME_RATES = [10, 15, 24, 30, 60] as const;

const customSearchUrl = z
  .string()
  .max(2048)
  .refine((url) => url === '' || (/^https?:\/\//.test(url) && url.includes('%s')), {
    message: 'must be an http or https address with %s where the words go',
  });

/** A cookie jar a Session uses: its own, a named one shared by the Sessions that pick it, or none kept. */
export const SESSION_PROFILE = 'session';
export const INCOGNITO_PROFILE = 'incognito';
export const MAX_BROWSER_PROFILES = 20;
export const profileChoiceSchema = z.string().min(1).max(64);

export const browserSettingSchema = z.object({
  /** The agent's browser tools in a chat run. A Repo may override it. */
  agent_access: z.boolean().default(true),
  open_links_in: z.enum(LinkTarget).default(LinkTarget.Loopback),
  /** Shows the mini player while the agent drives a tab and the Browser panel is closed. */
  auto_mini_player: z.boolean().default(true),
  search_engine: z.enum(SearchEngine).default(SearchEngine.DuckDuckGo),
  custom_search_url: customSearchUrl.default(''),
  default_viewport: viewportSchema.default(FILL_VIEWPORT),
  default_zoom: zoomSchema.default(1),
  default_appearance: z.enum(PageAppearance).default(PageAppearance.System),
  recording_fps: z.number().int().min(5).max(60).default(30),
  recording_show_input: z.boolean().default(true),
  /** What a Session starts with: `session`, `incognito` or a profile's id. */
  default_profile: profileChoiceSchema.default(SESSION_PROFILE),
  /** A Paired device's Desktop app may open this machine's loopback servers through the Preview tunnel. */
  preview_tunnel: z.boolean().default(true),
});
export type BrowserSetting = z.infer<typeof browserSettingSchema>;
export const BROWSER_SETTING_DEFAULT: BrowserSetting = browserSettingSchema.parse({});

/**
 * The address the address field opens for what was typed: an address as it is, else a search with the picked engine.
 * Text with a space, or one word with no dot, colon or slash that is not `localhost`, is a search.
 */
export function addressOrSearch(text: string, setting: Pick<BrowserSetting, 'search_engine' | 'custom_search_url'>) {
  const typed = text.trim();
  const word = /^[^\s./:]+$/.test(typed) && typed.toLowerCase() !== 'localhost' && !/^\d{1,5}$/.test(typed);
  if (!/\s/.test(typed) && !word) return typed;
  const template =
    setting.search_engine === SearchEngine.Custom
      ? setting.custom_search_url || SEARCH_URLS[SearchEngine.DuckDuckGo]
      : SEARCH_URLS[setting.search_engine];
  return template.replace('%s', encodeURIComponent(typed));
}

export const browserProfileSchema = z.object({
  id: z.string(),
  name: z.string(),
  created_at: z.string(),
  /** Cookies its jar holds. */
  cookies: z.number().int(),
  /** Sessions that use it now. */
  sessions: z.number().int(),
});
export type BrowserProfile = z.infer<typeof browserProfileSchema>;

const profileName = z.string().trim().min(1).max(60);
export const createBrowserProfileBodySchema = z.object({ name: profileName });
export const renameBrowserProfileBodySchema = z.object({ name: profileName });
export const sessionProfileBodySchema = z.object({ profile: profileChoiceSchema });

/** A browser on this machine whose cookies can be imported, one entry per profile of it. */
export const cookieSourceSchema = z.object({
  id: z.string(),
  /** `Google Chrome`, `Firefox`… */
  browser: z.string(),
  /** The browser's own profile name. */
  profile: z.string(),
});
export type CookieSource = z.infer<typeof cookieSourceSchema>;

export const importCookiesBodySchema = z.object({
  source: z.string().min(1).max(4096),
  /** Only cookies of these sites (`example.com` takes its subdomains); none means every cookie. */
  domains: z.array(z.string().trim().min(1).max(253)).max(50).default([]),
});
export type ImportCookiesBody = z.infer<typeof importCookiesBodySchema>;

export const findBodySchema = z.object({
  query: z.string().max(500),
  /** `next` and `previous` move from the current match; `first` starts over, as a changed query does. */
  direction: z.enum(['first', 'next', 'previous']).default('first'),
  match_case: z.boolean().default(false),
});
export type FindBody = z.infer<typeof findBodySchema>;
export const findResultSchema = z.object({
  matches: z.number().int(),
  /** 1-based; 0 with no match. */
  active: z.number().int(),
});
export type FindResult = z.infer<typeof findResultSchema>;

export const recordingFileSchema = z.object({ name: z.string(), size: z.number().int() });
export type RecordingFile = z.infer<typeof recordingFileSchema>;
