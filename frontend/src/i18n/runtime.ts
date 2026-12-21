import { desktopBridge } from '../lib/desktop';
import { subscribeStored } from '../lib/remember';
import { EN_MESSAGES, type MessageKey } from './en';
import { DEFAULT_LOCALE, type LocaleSelection, resolveLocaleSelection, type SupportedLocale } from './locales';
import { formatMessage, formatRich, type MessageValue, type TagRenderer } from './message-format';
import { LANGUAGE_KEY, readLanguage } from './settings';

/** Each locale's catalog, split by area, loaded the first time the locale is picked. English ships with the page. */
const TRANSLATIONS = import.meta.glob<{ default: Record<string, unknown> }>('./translations/*/*.json');

/** The OS's languages and regional locale in the desktop app; empty in a browser, which says its own. */
export function systemLocales(): { languages: string[]; locale: string | null } {
  const answer = desktopBridge()?.systemLocales?.();
  if (typeof answer !== 'object' || answer === null) return { languages: [], locale: null };
  const { languages, locale } = answer as { languages?: unknown; locale?: unknown };
  return {
    languages: Array.isArray(languages) ? languages.filter((one): one is string => typeof one === 'string') : [],
    locale: typeof locale === 'string' ? locale : null,
  };
}

/** A catalog's messages, without its `_meta`, under `<area>.<key>`. */
async function loadCatalog(locale: SupportedLocale): Promise<Record<string, string>> {
  if (locale === DEFAULT_LOCALE) return {};
  const prefix = `./translations/${locale}/`;
  const files = Object.entries(TRANSLATIONS).filter(([path]) => path.startsWith(prefix));
  const areas = await Promise.all(
    files.map(async ([path, load]) => {
      const area = path.slice(prefix.length, -'.json'.length);
      const { default: messages } = await load();
      return Object.entries(messages)
        .filter((entry): entry is [string, string] => entry[0] !== '_meta' && typeof entry[1] === 'string')
        .map(([key, text]) => [`${area}.${key}`, text] as const);
    }),
  );
  return Object.fromEntries(areas.flat());
}

type State = LocaleSelection & { messages: Record<string, string> };

let state: State = { catalogLocale: DEFAULT_LOCALE, formattingLocale: undefined, messages: {} };
let requested: LocaleSelection | null = null;
let pending: Promise<void> = Promise.resolve();
let started = false;
const listeners = new Set<() => void>();

function publish(next: State) {
  state = next;
  document.documentElement.lang = next.catalogLocale;
  for (const listener of listeners) listener();
}

async function activate(selection: LocaleSelection): Promise<void> {
  let messages: Record<string, string>;
  try {
    messages = await loadCatalog(selection.catalogLocale);
  } catch (error) {
    if (requested !== selection) return;
    console.warn('Could not load language', selection.catalogLocale, error);
    // A failed switch keeps the working catalog; at start the page falls back to English.
    if (started) return;
    publish({ catalogLocale: DEFAULT_LOCALE, formattingLocale: undefined, messages: {} });
    started = true;
    return;
  }
  if (requested !== selection) return;
  started = true;
  publish({ ...selection, messages });
}

function applyLanguageSetting(): void {
  const selection = resolveLocaleSelection(readLanguage(), navigator.languages, systemLocales().languages);
  if (requested?.catalogLocale === selection.catalogLocale && requested.formattingLocale === selection.formattingLocale)
    return;
  requested = selection;
  pending = activate(selection);
}

/** Follows the Language setting, on this page and in other tabs, and the browser's languages; once per page. */
export function startI18n(): void {
  subscribeStored((key) => {
    if (key === LANGUAGE_KEY) applyLanguageSetting();
  });
  window.addEventListener('storage', (event) => {
    if (event.key === null || event.key.endsWith(`:${LANGUAGE_KEY}`)) applyLanguageSetting();
  });
  window.addEventListener('languagechange', applyLanguageSetting);
  applyLanguageSetting();
}

/** Resolves once the picked language's catalog is in, so the first paint is already in it. */
export async function whenLocaleReady(): Promise<void> {
  let current: Promise<void>;
  do {
    current = pending;
    await current;
  } while (current !== pending);
}

export function subscribeI18n(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The state hooks compare: a new object on each switch. */
export const i18nSnapshot = (): Readonly<State> => state;

export const getCatalogLocale = (): SupportedLocale => state.catalogLocale;
export const getFormattingLocale = (): string | undefined => state.formattingLocale;

/** A message's text in the interface language, English where the catalog lacks it. */
function messageText(key: MessageKey): string {
  return state.messages[key] ?? EN_MESSAGES[key] ?? key;
}

/** A message as text, outside React. A component calls `useT()` so it redraws on a switch. */
export function t(key: MessageKey, values: Record<string, MessageValue> = {}): string {
  return formatMessage(messageText(key), values, state.catalogLocale, state.formattingLocale);
}

/** A message as parts: text, and what `tags` and non-text values draw. */
export function tParts<R>(
  key: MessageKey,
  values: Record<string, MessageValue>,
  tags: Record<string, TagRenderer<R>>,
): (string | R)[] {
  return formatRich(messageText(key), values, tags, state.catalogLocale, state.formattingLocale);
}
