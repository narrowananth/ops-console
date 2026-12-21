# Interface languages

**Status:** ready
**Design:** none. Settings › General gains a Language and time section.

## Problem

The console's text was English only. t3code ships its interface in eleven languages, with a Language setting that can
follow the OS, and a Time format setting for the 12- or 24-hour clock (t3code `apps/web/src/i18n`,
`apps/web/src/timestampFormat.ts`, `packages/client-runtime/src/locales.ts`, Settings › General). An operator who reads
German or Japanese more easily than English had no way to get the console in their language, and the console showed
times however each page happened to format them.

## Behavior

1. **Languages.** English, Deutsch, Español, Français, 日本語, 한국어, Polski, Português (Brasil), Русский, Svenska and
   中文（简体）, the eleven t3code ships. The picker names each language in its own words, so an operator finds theirs from
   any interface language.
2. **Language setting.** Settings › General › Language and time › Language offers System default and the eleven
   languages. It starts on English, as t3code does. Each browser keeps its own choice. Picking a language redraws the
   console in it at once, in every open tab of the browser, and the page's `lang` attribute follows.
3. **System default** takes the first of the host's languages a catalog matches: the OS's languages in the Desktop app,
   whose `navigator.languages` is pinned, and the browser's elsewhere. A regional tag matches its language (`fr-CA` is
   French); Traditional Chinese tags (`zh-TW`, `zh-Hant`, `zh-HK`, `zh-MO`) match no catalog, since `zh` is Simplified.
   With no match the console is in English. It follows a change of the browser's languages without a reload.
4. **Formatting locale.** Numbers in messages format in the picked language (`1.200` in German). System default formats
   in the host's own locale, and so does English over a regional English browser (`en-GB`).
5. **Fallback.** A message a catalog lacks shows in English. A language whose catalog fails to load leaves the console in
   the language it was in; at start that is English. A stored language a later build no longer ships reads as System
   default.
6. **First paint.** The picked language's catalog loads before the console first draws, so it never shows English and
   then switches.
7. **Review flag.** The ten catalogs other than English are machine translated, each file marked as needing review. While
   one of them is in use, the Language and time section says the text was machine translated and may read oddly.
8. **Time format.** System default, 12-hour or 24-hour, per browser; Reset brings back System default. The row previews
   the current time on the chosen clock. 12-hour and 24-hour force the clock; System default keeps the host's, even
   when the interface language would use the other one.
9. **Times** read the host's regional locale (the OS's in the Desktop app), not the interface language, as t3code does;
   the words around them are in the interface language:
   - a time today: `2:05 PM`;
   - yesterday: `yesterday at 2:05 PM`; tomorrow: `tomorrow at 2:05 PM`;
   - earlier or later in the year: `12/19 2:05 PM`; another year adds it: `12/19/2025 2:05 PM`;
   - a time with its date, for a tip: `2:05 PM, 21st December 2026` in English, the language's long date elsewhere;
   - elapsed: `just now` under a minute, then `5m ago`, `3h ago`, `2d ago`; a duration `42s`, `5m`, `3h`, `2d`;
   - an expiry: `Expires in 2h 5m`, `Expires in a moment` under 5 seconds, `Expired`.
10. **Messages** fill values (`{name}`), format numbers, pick plural forms by the language's own rules (Polish and Russian
    have four forms), select by a value, and draw tags (`<link>…</link>`) as the page needs.
11. **Catalog check.** A test fails when a language lacks a message English has, has one English lacks, uses other
    values or tags than its English, misses a plural form its language needs, does not parse, or lacks the review flag.

## Settled

- **Own runtime, not `gt-react`.** t3code extracts messages at build time with General Translation and keys them by hash.
  The console names each message `<area>.<key>` in a typed English catalog and loads each other language's JSON files
  on demand; the type check catches a misspelled key.
- **Catalog layout.** The English source is a TypeScript file per area; each other language has a JSON file per area.
  An area is a page or a part of the console, so a change to one page touches its own files.
- **Device settings.** Language and Time format are this browser's, as in t3code, where both are client settings.
- **What stays English**: text the agent writes, names the operator gave (Repos, Connections, Sessions), error text the
  daemon or a CLI returns, log lines, command names and keyboard key names.

## Not required

- **Right-to-left layout**: none of the eleven languages is written right to left.
- **Translated daemon and CLI output**: t3code translates its web and desktop interface only.
- **Reviewed translations**: the operator chose machine translation flagged for review; a speaker's pass comes later.

## Safety

No change.

## UI

Settings › General › Language and time, after Display: Language and Time format, each a select with Reset once it
differs from its default, and the review note while a machine-translated language is in use.

## Tests

- `interface-language-catalogs.spec.ts`: the catalog check, message formatting and plural rules, and the language
  resolution cases t3code tests.
- `interface-languages.spec.ts`: switching and Reset, every language loading, System default from the browser, an
  unmatched browser language falling back to English, a failed catalog leaving English, and the Time format clock.
