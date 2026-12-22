// The site's languages: the eleven the console ships. The home page and the download page are built in each; the
// docs, release notes and legal pages stay in English. The messages are in `site/i18n/<code>.json`. English is the
// source; the other ten are machine translated.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'i18n');

/**
 * `code` names the messages file and is the page's `lang` and hreflang; `path` is the address's first folder, none for
 * English. `zh` is Simplified Chinese, as in the console.
 */
export const LOCALES = [
  { code: 'en', lang: 'en', path: '', name: 'English' },
  { code: 'de', lang: 'de', path: 'de', name: 'Deutsch' },
  { code: 'es', lang: 'es', path: 'es', name: 'Español' },
  { code: 'fr', lang: 'fr', path: 'fr', name: 'Français' },
  { code: 'ja', lang: 'ja', path: 'ja', name: '日本語' },
  { code: 'ko', lang: 'ko', path: 'ko', name: '한국어' },
  { code: 'pl', lang: 'pl', path: 'pl', name: 'Polski' },
  { code: 'pt-BR', lang: 'pt-BR', path: 'pt-br', name: 'Português (Brasil)' },
  { code: 'ru', lang: 'ru', path: 'ru', name: 'Русский' },
  { code: 'sv', lang: 'sv', path: 'sv', name: 'Svenska' },
  { code: 'zh', lang: 'zh-Hans', path: 'zh', name: '中文（简体）' },
];

/** The pages built in every language, by their English address. */
export const LOCALIZED = ['/', '/download/'];

/** The address of `page` (an English address from LOCALIZED) in `locale`. */
export const localeHref = (locale, page) => {
  const prefix = LOCALES.find((entry) => entry.code === locale)?.path ?? '';
  return prefix ? `/${prefix}${page}` : page;
};

const cache = new Map();

/** A language's messages, as `{ group: { key: text } }`. A message the file lacks is the English one. */
export function messages(code) {
  if (cache.has(code)) return cache.get(code);
  const read = (name) => JSON.parse(readFileSync(path.join(dir, `${name}.json`), 'utf8'));
  const english = read('en');
  const own = code === 'en' ? english : read(code);
  const merged = Object.fromEntries(
    Object.entries(english).map(([group, entries]) => [group, { ...entries, ...(own[group] ?? {}) }]),
  );
  cache.set(code, merged);
  return merged;
}

/** Every language's raw messages file, for the check that each holds exactly English's keys. */
export const rawMessages = (code) => JSON.parse(readFileSync(path.join(dir, `${code}.json`), 'utf8'));

/** `text` with each `{name}` replaced by `values[name]`. */
export const fill = (text, values = {}) => text.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
