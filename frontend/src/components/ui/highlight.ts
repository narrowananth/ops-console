import { useEffect, useState } from 'react';
import type { BundledLanguage, Highlighter, ThemedToken } from 'shiki';

/** One line of highlighted code: its tokens, each with its colour. */
export type TokenLine = Pick<ThemedToken, 'content' | 'color' | 'fontStyle'>[];

/** Code blocks sit on the dark code fill in both themes, so one dark theme colours them. */
const THEME = 'github-dark-default';
/** Diffs sit on the page's own fill, so they take the light theme's colours too and swap with the page. */
const LIGHT_THEME = 'github-light-default';
/** Longer code shows plain: tokenizing it would hold the page's one thread. */
const MAX_CHARS = 200_000;
const CACHE_ENTRIES = 300;

let loading: Promise<{ highlighter: Highlighter; known: (lang: string) => BundledLanguage | null }> | null = null;

/** Shiki, with no grammar yet; each language loads the first time a block asks for it. Loaded with the first block. */
function load() {
  loading ??= (async () => {
    const shiki = await import('shiki');
    const highlighter = await shiki.createHighlighter({
      themes: [THEME, LIGHT_THEME],
      langs: [],
      // Plain JavaScript regexes: no WebAssembly to fetch.
      engine: shiki.createJavaScriptRegexEngine({ forgiving: true }),
    });
    const aliases = new Map(
      shiki.bundledLanguagesInfo.flatMap((info) => (info.aliases ?? []).map((alias) => [alias, info.id])),
    );
    const known = (lang: string): BundledLanguage | null => {
      const id = lang.toLowerCase();
      if (id in shiki.bundledLanguages) return id as BundledLanguage;
      return (aliases.get(id) as BundledLanguage | undefined) ?? null;
    };
    return { highlighter, known };
  })();
  return loading;
}

const cache = new Map<string, TokenLine[] | null>();

/** The code's lines as tokens in `lang`; null when Shiki has no grammar for it or the code is too long. */
export async function tokenize(code: string, lang: string): Promise<TokenLine[] | null> {
  if (lang === '' || code.length > MAX_CHARS) return null;
  const key = `${lang}\0${code}`;
  const kept = cache.get(key);
  if (kept !== undefined) return kept;
  const { highlighter, known } = await load();
  const id = known(lang);
  let lines: TokenLine[] | null = null;
  if (id !== null) {
    await highlighter.loadLanguage(id);
    lines = highlighter
      .codeToTokensBase(code, { lang: id, theme: THEME })
      .map((line) => line.map(({ content, color, fontStyle }) => ({ content, color, fontStyle })));
  }
  cache.set(key, lines);
  if (cache.size > CACHE_ENTRIES) cache.delete(cache.keys().next().value ?? '');
  return lines;
}

/** One token of code drawn on the page's fill: its colour in the light theme and in the dark one. */
export type DualToken = { content: string; light: string | undefined; dark: string | undefined; italic: boolean };

const dualCache = new Map<string, DualToken[][] | null>();

/** The code's lines as tokens coloured for both page themes; null when Shiki has no grammar or the code is too long. */
export async function tokenizeDual(code: string, lang: string): Promise<DualToken[][] | null> {
  if (lang === '' || code.length > MAX_CHARS) return null;
  const key = `${lang}\0${code}`;
  const kept = dualCache.get(key);
  if (kept !== undefined) return kept;
  const { highlighter, known } = await load();
  const id = known(lang);
  let lines: DualToken[][] | null = null;
  if (id !== null) {
    await highlighter.loadLanguage(id);
    lines = highlighter
      .codeToTokensWithThemes(code, { lang: id, themes: { light: LIGHT_THEME, dark: THEME } })
      .map((line) =>
        line.map((token) => ({
          content: token.content,
          light: token.variants.light?.color,
          dark: token.variants.dark?.color,
          // Shiki's FontStyle: 1 is italic.
          italic: ((token.variants.light?.fontStyle ?? 0) & 1) === 1,
        })),
      );
  }
  dualCache.set(key, lines);
  if (dualCache.size > CACHE_ENTRIES) dualCache.delete(dualCache.keys().next().value ?? '');
  return lines;
}

/** `tokenizeDual` once ready; null until then, and for code that stays plain. */
export function useDualHighlighted(code: string, lang: string | null): DualToken[][] | null {
  const [lines, setLines] = useState<DualToken[][] | null>(() =>
    lang === null ? null : (dualCache.get(`${lang}\0${code}`) ?? null),
  );
  useEffect(() => {
    if (lang === null) {
      setLines(null);
      return;
    }
    let live = true;
    tokenizeDual(code, lang).then(
      (found) => {
        if (live) setLines(found);
      },
      () => {
        if (live) setLines(null);
      },
    );
    return () => {
      live = false;
    };
  }, [code, lang]);
  return lines;
}

/** The highlighted lines once ready; null until then, and for code that stays plain. */
export function useHighlighted(code: string, lang: string | null): TokenLine[] | null {
  const [lines, setLines] = useState<TokenLine[] | null>(() =>
    lang === null ? null : (cache.get(`${lang}\0${code}`) ?? null),
  );
  useEffect(() => {
    if (lang === null) {
      setLines(null);
      return;
    }
    let live = true;
    tokenize(code, lang).then(
      (found) => {
        if (live) setLines(found);
      },
      // A grammar that fails to load leaves the code plain.
      () => {
        if (live) setLines(null);
      },
    );
    return () => {
      live = false;
    };
  }, [code, lang]);
  return lines;
}

const EXTENSIONS: Record<string, string> = {
  cjs: 'javascript',
  mjs: 'javascript',
  cts: 'typescript',
  mts: 'typescript',
  h: 'c',
  hpp: 'cpp',
  cc: 'cpp',
  yml: 'yaml',
  tf: 'hcl',
  zsh: 'shellscript',
  bash: 'shellscript',
  sh: 'shellscript',
  ex: 'elixir',
  exs: 'elixir',
  kt: 'kotlin',
  rs: 'rust',
  py: 'python',
  rb: 'ruby',
  md: 'markdown',
  htm: 'html',
};

/** The language a file is written in, by its name, for Shiki; null when its name says nothing. */
export function languageOfPath(path: string): string | null {
  const name = path.split('/').at(-1) ?? '';
  if (/^dockerfile$/i.test(name)) return 'docker';
  if (/^makefile$/i.test(name)) return 'make';
  const extension = /\.([A-Za-z0-9]+)$/.exec(name)?.[1]?.toLowerCase();
  if (!extension) return null;
  return EXTENSIONS[extension] ?? extension;
}
