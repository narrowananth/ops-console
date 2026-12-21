/** English is the source text: its catalog ships with the page and every other locale falls back to it. */
export const DEFAULT_LOCALE = 'en';

/** The interface languages, as t3code ships them. `zh` is Simplified Chinese. */
export const SUPPORTED_LOCALES = ['en', 'de', 'es', 'fr', 'ja', 'ko', 'pl', 'pt-BR', 'ru', 'sv', 'zh'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

/** The Language setting's value that follows the host's languages instead of naming one. */
export const SYSTEM_LANGUAGE = 'system';

export const isSupportedLocale = (value: string): value is SupportedLocale =>
  (SUPPORTED_LOCALES as readonly string[]).includes(value);

/** Each language in its own words, so an operator finds theirs from any interface language. */
const NATIVE_LANGUAGE_NAMES: Record<SupportedLocale, string> = {
  en: 'English',
  de: 'Deutsch',
  es: 'Español',
  fr: 'Français',
  ja: '日本語',
  ko: '한국어',
  pl: 'Polski',
  'pt-BR': 'Português (Brasil)',
  ru: 'Русский',
  sv: 'Svenska',
  zh: '中文（简体）',
};

export function nativeLanguageName(locale: string): string {
  return isSupportedLocale(locale) ? NATIVE_LANGUAGE_NAMES[locale] : locale;
}

// `zh` is Simplified, so a Traditional tag only matches a locale of its exact name.
const TRADITIONAL_CHINESE = /^zh-(hant|tw|hk|mo)\b/;

function matchSupportedLocale(tag: string): SupportedLocale | undefined {
  const normalized = tag.trim().toLowerCase().replaceAll('_', '-');
  const language = normalized.split('-')[0];
  // BCP 47 extensions (`-u-nu-latn`, `-x-…`) start at a single-character subtag.
  const base = normalized.split(/-[0-9a-z](?=-|$)/)[0];
  const exact = SUPPORTED_LOCALES.find((locale) => {
    const candidate = locale.toLowerCase();
    return candidate === normalized || candidate === base;
  });
  if (exact || TRADITIONAL_CHINESE.test(normalized)) return exact;
  return SUPPORTED_LOCALES.find((locale) => locale.toLowerCase() === language);
}

export type LocaleSelection = {
  /** The catalog the interface reads. */
  catalogLocale: SupportedLocale;
  /** The locale dates and numbers format with; undefined formats with the host's own. */
  formattingLocale: string | undefined;
};

/**
 * The Language setting to the catalog and formatting locales. A named language is used as is. `system`, or a value
 * this build no longer ships, takes the first host language a catalog matches, else English; it formats with the host's
 * locale. English over a regional English browser (`en-GB`) keeps the region's dates and numbers.
 */
export function resolveLocaleSelection(
  language: string,
  browserLocales: readonly string[],
  // The desktop app pins `navigator.languages` to en-US; the OS list is what its menus show.
  systemLocales: readonly string[] = [],
): LocaleSelection {
  const host = systemLocales.length > 0 ? systemLocales : browserLocales;
  let catalogLocale: SupportedLocale = DEFAULT_LOCALE;
  if (isSupportedLocale(language)) catalogLocale = language;
  else {
    for (const tag of host) {
      const match = matchSupportedLocale(tag);
      if (match) {
        catalogLocale = match;
        break;
      }
    }
  }
  const keepEnglishRegion = language === DEFAULT_LOCALE && /^en(?:-|$)/i.test(browserLocales[0] ?? '');
  const formattingLocale = language === catalogLocale && !keepEnglishRegion ? language : undefined;
  return { catalogLocale, formattingLocale };
}
