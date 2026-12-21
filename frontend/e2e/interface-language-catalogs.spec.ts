import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { EN } from '../src/i18n/en';
import { resolveLocaleSelection, SUPPORTED_LOCALES } from '../src/i18n/locales';
import { formatMessage, formatRich, messageShape, parseMessage } from '../src/i18n/message-format';

const TRANSLATIONS = path.resolve(import.meta.dirname, '../src/i18n/translations');
const OTHERS = SUPPORTED_LOCALES.filter((locale) => locale !== 'en');

type Catalog = { _meta?: { machineTranslated?: boolean; needsReview?: boolean } } & Record<string, unknown>;
const read = (locale: string, area: string): Catalog =>
  JSON.parse(readFileSync(path.join(TRANSLATIONS, locale, `${area}.json`), 'utf8'));

/** The plural option names a message offers, per `{name, plural, …}`, outermost first. */
function pluralOptions(text: string): string[][] {
  const found: string[][] = [];
  const walk = (nodes: ReturnType<typeof parseMessage>) => {
    for (const node of nodes) {
      if (typeof node === 'string' || node.kind === 'pound' || node.kind === 'arg') continue;
      if (node.kind === 'tag') walk(node.children);
      else {
        if (node.kind === 'plural') found.push(Object.keys(node.options));
        for (const option of Object.values(node.options)) walk(option);
      }
    }
  };
  walk(parseMessage(text));
  return found;
}

test('every locale has every English message, with the same values and tags, and nothing English lacks', () => {
  const problems: string[] = [];
  for (const locale of OTHERS) {
    const files = readdirSync(path.join(TRANSLATIONS, locale)).map((file) => file.replace(/\.json$/, ''));
    for (const extra of files.filter((area) => !(area in EN))) problems.push(`${locale}/${extra}: no such area`);
    for (const [area, messages] of Object.entries(EN)) {
      if (!files.includes(area)) {
        problems.push(`${locale}/${area}: missing file`);
        continue;
      }
      const catalog = read(locale, area);
      if (catalog._meta?.machineTranslated !== true || catalog._meta.needsReview !== true)
        problems.push(`${locale}/${area}: _meta must flag a machine translation awaiting review`);
      for (const key of Object.keys(catalog))
        if (key !== '_meta' && !(key in messages)) problems.push(`${locale}/${area}.${key}: not in English`);
      for (const [key, english] of Object.entries(messages)) {
        const text = catalog[key];
        if (typeof text !== 'string') {
          problems.push(`${locale}/${area}.${key}: missing`);
          continue;
        }
        try {
          expect.soft(messageShape(text), `${locale}/${area}.${key}`).toEqual(messageShape(english));
          // A plural picks by the locale's rules: each form it can reach needs an option.
          const categories = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
          for (const options of pluralOptions(text))
            for (const category of categories)
              if (!options.includes(category)) problems.push(`${locale}/${area}.${key}: no \`${category}\` form`);
        } catch (error) {
          problems.push(`${locale}/${area}.${key}: ${(error as Error).message}`);
        }
      }
    }
  }
  expect(problems).toEqual([]);
});

test('every English message parses', () => {
  for (const [area, messages] of Object.entries(EN))
    for (const [key, text] of Object.entries(messages))
      expect(() => parseMessage(text), `${area}.${key}`).not.toThrow();
});

test('messages fill values, pick plural forms by the locale, select, and draw tags', () => {
  const sessions = '{count, plural, =0 {No Sessions} one {# Session} other {# Sessions}}';
  expect(formatMessage(sessions, { count: 0 }, 'en', 'en')).toBe('No Sessions');
  expect(formatMessage(sessions, { count: 1 }, 'en', 'en')).toBe('1 Session');
  expect(formatMessage(sessions, { count: 1200 }, 'en', 'en')).toBe('1,200 Sessions');
  expect(formatMessage(sessions, { count: 1200 }, 'en', 'de')).toBe('1.200 Sessions');

  const polish = '{count, plural, one {# sesja} few {# sesje} many {# sesji} other {# sesji}}';
  expect(formatMessage(polish, { count: 1 }, 'pl', 'pl')).toBe('1 sesja');
  expect(formatMessage(polish, { count: 3 }, 'pl', 'pl')).toBe('3 sesje');
  expect(formatMessage(polish, { count: 5 }, 'pl', 'pl')).toBe('5 sesji');
  const russian = '{count, plural, one {# сессия} few {# сессии} many {# сессий} other {# сессии}}';
  expect(formatMessage(russian, { count: 21 }, 'ru', 'ru')).toBe('21 сессия');
  expect(formatMessage(russian, { count: 22 }, 'ru', 'ru')).toBe('22 сессии');
  expect(formatMessage(russian, { count: 25 }, 'ru', 'ru')).toBe('25 сессий');

  const kind = '{kind, select, file {Open the file} other {Open it}}';
  expect(formatMessage(kind, { kind: 'file' }, 'en', undefined)).toBe('Open the file');
  expect(formatMessage(kind, { kind: 'folder' }, 'en', undefined)).toBe('Open it');

  expect(formatMessage("Can't reach {name}", { name: 'GitHub' }, 'en', undefined)).toBe("Can't reach GitHub");
  expect(
    formatRich('Open <link>Settings</link> now', {}, { link: (children) => ({ children }) }, 'en', undefined),
  ).toEqual(['Open ', { children: ['Settings'] }, ' now']);
  expect(formatMessage('Open <b>it</b>', {}, 'en', undefined)).toBe('Open it');
  expect(() => parseMessage('{count, plural, one {#}}')).toThrow(/other/);
});

test('the Language setting picks a catalog and a formatting locale as t3code does', () => {
  // A named language is used as is.
  expect(resolveLocaleSelection('de', ['en-US'])).toEqual({ catalogLocale: 'de', formattingLocale: 'de' });
  // System default takes the first host language a catalog matches, and formats in the host's own locale.
  expect(resolveLocaleSelection('system', ['zh-TW', 'en-GB'])).toEqual({
    catalogLocale: 'en',
    formattingLocale: undefined,
  });
  expect(resolveLocaleSelection('system', ['fr-CA'])).toEqual({ catalogLocale: 'fr', formattingLocale: undefined });
  expect(resolveLocaleSelection('system', ['pt-BR'])).toEqual({ catalogLocale: 'pt-BR', formattingLocale: undefined });
  expect(resolveLocaleSelection('system', ['zh-CN'])).toEqual({ catalogLocale: 'zh', formattingLocale: undefined });
  // The desktop app's OS languages win over the browser's pinned list.
  expect(resolveLocaleSelection('system', ['en-US', 'fr'], ['sv-SE'])).toEqual({
    catalogLocale: 'sv',
    formattingLocale: undefined,
  });
  // A language a later build dropped follows the host.
  expect(resolveLocaleSelection('xx', ['ja-JP'])).toEqual({ catalogLocale: 'ja', formattingLocale: undefined });
  // English over a regional English browser keeps the region's dates and numbers.
  expect(resolveLocaleSelection('en', ['en-GB'])).toEqual({ catalogLocale: 'en', formattingLocale: undefined });
  expect(resolveLocaleSelection('en', ['de-DE'])).toEqual({ catalogLocale: 'en', formattingLocale: 'en' });
});
