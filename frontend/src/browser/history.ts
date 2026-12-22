import { INCOGNITO_PROFILE, type Tab } from '@ops-console/shared';
import { useEffect } from 'react';
import { z } from 'zod';
import { readStored, useStoredValue, writeStored } from '../lib/remember';
import { isBlank } from './tabs';

/**
 * The pages this browser's Browser panels showed, newest first, for the address field's suggestions and a blank tab's
 * Recent list (t3code's browserHistoryStore), and each site's last favicon (its browserFaviconStore). Kept in this
 * browser, as Chrome keeps its own history per device; an Incognito Session adds nothing.
 */
export const HISTORY_KEY = 'browser.history';
const FAVICONS_KEY = 'browser.favicons';
const MAX_ENTRIES = 500;
const MAX_FAVICONS = 200;
/** A favicon given inline larger than this is not kept. */
const MAX_FAVICON_CHARS = 16_384;

const entrySchema = z.object({
  url: z.string(),
  title: z.string(),
  visits: z.number().int(),
  /** Milliseconds since the epoch. */
  last: z.number(),
});
export type HistoryEntry = z.infer<typeof entrySchema>;
const historySchema = z.array(entrySchema);
const faviconsSchema = z.record(z.string(), z.string());

const readHistory = () => readStored(HISTORY_KEY, historySchema, []);

/** Notes a visit to `url`: a new page goes first; one seen before moves first, with its newest title. */
export function recordVisit(url: string, title: string, now = Date.now()): void {
  const list = readHistory();
  const seen = list.find((entry) => entry.url === url);
  const rest = list.filter((entry) => entry.url !== url);
  const entry = { url, title: title || seen?.title || '', visits: (seen?.visits ?? 0) + 1, last: now };
  writeStored(HISTORY_KEY, [entry, ...rest].slice(0, MAX_ENTRIES), []);
}

/** Keeps a page's newest title without counting another visit. */
function retitle(url: string, title: string): void {
  const list = readHistory();
  const at = list.findIndex((entry) => entry.url === url);
  const entry = list[at];
  if (!entry || entry.title === title || title === '') return;
  writeStored(
    HISTORY_KEY,
    list.map((one, index) => (index === at ? { ...entry, title } : one)),
    [],
  );
}

export function forgetVisit(url: string): void {
  writeStored(
    HISTORY_KEY,
    readHistory().filter((entry) => entry.url !== url),
    [],
  );
}

export function clearHistory(): void {
  writeStored(HISTORY_KEY, [], []);
  writeStored(FAVICONS_KEY, {}, {});
}

export const useHistory = (): HistoryEntry[] => useStoredValue(HISTORY_KEY, historySchema, []);

const originOf = (url: string): string | null => {
  try {
    const { origin } = new URL(url);
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
};

function rememberFavicon(url: string, favicon: string): void {
  const origin = originOf(url);
  if (origin === null || favicon.length > MAX_FAVICON_CHARS) return;
  const all = readStored(FAVICONS_KEY, faviconsSchema, {});
  if (all[origin] === favicon) return;
  // Newest last: the oldest go first once the store is full.
  const { [origin]: _, ...others } = all;
  const kept = Object.entries(others).slice(-(MAX_FAVICONS - 1));
  writeStored(FAVICONS_KEY, { ...Object.fromEntries(kept), [origin]: favicon }, {});
}

/** The favicon a site showed last, for a page of it that has none yet: a tab still loading, a history row. */
export function useFavicons(): (url: string) => string | null {
  const all = useStoredValue(FAVICONS_KEY, faviconsSchema, {});
  return (url) => {
    const origin = originOf(url);
    return origin === null ? null : (all[origin] ?? null);
  };
}

/** The pages showing now, with the title recorded: one still showing is not a new visit. */
const visited = new Map<string, string>();

/**
 * Records the pages the Session's tabs show as each finishes loading, and their favicons; nothing for an Incognito
 * Session.
 */
export function useRecordVisits(tabs: Tab[], profile: string | undefined): void {
  const shown = tabs
    .filter((tab) => !isBlank(tab) && !tab.loading && tab.error === null && /^https?:/.test(tab.url))
    .map((tab) => ({ url: tab.url, title: tab.title, favicon: tab.favicon ?? '' }));
  // A string, so the effect runs only when a page changes, not on every new tabs array.
  const shownKey = shown.length === 0 ? '' : JSON.stringify(shown);
  useEffect(() => {
    if (profile === undefined || profile === INCOGNITO_PROFILE || shownKey === '') return;
    const pages = JSON.parse(shownKey) as { url: string; title: string; favicon: string }[];
    for (const { url, title, favicon } of pages) {
      const last = visited.get(url);
      if (last === undefined) recordVisit(url, title);
      else if (last !== title) retitle(url, title);
      visited.set(url, title);
      if (favicon !== '') rememberFavicon(url, favicon);
    }
    // A page left and come back to later counts again.
    const now = new Set(pages.map((page) => page.url));
    for (const url of [...visited.keys()]) if (!now.has(url)) visited.delete(url);
  }, [shownKey, profile]);
}

/**
 * Up to `limit` pages for what was typed, best first: an address that starts with it (after its scheme and `www.`), then
 * a title or address that holds it; among those, more visits and newer ones first.
 */
export function suggest(history: HistoryEntry[], typed: string, limit = 8): HistoryEntry[] {
  const needle = typed.trim().toLowerCase();
  if (needle === '') return history.slice(0, limit);
  const bare = (url: string) => url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '');
  const scored = history.flatMap((entry) => {
    const address = bare(entry.url);
    const rank = address.startsWith(needle)
      ? 0
      : entry.url.toLowerCase().includes(needle) || entry.title.toLowerCase().includes(needle)
        ? 1
        : null;
    return rank === null ? [] : [{ entry, rank }];
  });
  const weight = (entry: HistoryEntry) => Math.log2(entry.visits + 1) * 86_400_000 + entry.last;
  scored.sort((a, b) => a.rank - b.rank || weight(b.entry) - weight(a.entry));
  return scored.slice(0, limit).map((one) => one.entry);
}
