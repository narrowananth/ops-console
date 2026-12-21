/** An account's Accent colour: `#RRGGBB`, as t3code takes it. */
export const ACCENT_COLOR = /^#[0-9a-fA-F]{6}$/;

/** The colours the Account settings panel offers; any other `#RRGGBB` can be typed. */
export const ACCENT_SWATCHES: readonly string[] = [
  '#e5484d',
  '#f76b15',
  '#ffc53d',
  '#30a46c',
  '#12a594',
  '#0090ff',
  '#6e56cf',
  '#d6409f',
  '#8d8d86',
];

/** Black or white, whichever reads better on `accent`, by its relative luminance (WCAG). */
export function accentForeground(accent: string): '#000000' | '#ffffff' {
  const channel = (offset: number) => {
    const value = Number.parseInt(accent.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
  return (luminance + 0.05) / 0.05 >= 1.05 / (luminance + 0.05) ? '#000000' : '#ffffff';
}

const visible = (text: string) => /[^\p{M}\u200d]/u.test(text);

/** Whole characters a person sees: an emoji with its joiners, a letter with its marks. */
function glyphs(text: string): string[] {
  return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)]
    .map((part) => part.segment)
    .filter(visible);
}

/** The words a name's initials come from: punctuation splits words, and one camel-case word splits at its humps. */
function words(name: string): string[] {
  const split = (text: string) =>
    text
      .split(/\s+/u)
      .map((word) => word.replace(/^['’]+|['’]+$/gu, ''))
      .filter(visible);
  let found = split(name.normalize('NFC').replace(/[^\P{P}'’]+/gu, ' '));
  const only = found[0];
  if (found.length === 1 && only !== undefined) found = split(only.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2'));
  return found;
}

/** Two letters for an account's badge: `Work Claude` is WC, `ops@example.com` is OE, one word its first two. */
export function accountInitials(name: string): string {
  const found = words(name);
  const first = found[0];
  if (first === undefined) return '';
  if (found.length === 1) return glyphs(first).slice(0, 2).join('').toUpperCase();
  return found
    .slice(0, 2)
    .map((word) => glyphs(word)[0]?.toUpperCase() ?? '')
    .join('');
}

/**
 * Initials for each of one agent's accounts, by id, no two alike where the names allow: siblings that share initials
 * (`Job Claude · Owen`, `Job Claude · Angel`) drop the words they all start with, as t3code's badges do.
 */
export function siblingInitials(accounts: readonly { id: string; name: string }[]): Map<string, string> {
  const own = accounts.map((account) => accountInitials(account.name));
  const taken = new Set<string>();
  const result = new Map<string, string>();
  accounts.forEach((account, index) => {
    const initials = own[index] ?? '';
    const group = accounts.filter((_, other) => own[other] === initials);
    let picked = initials;
    if (group.length > 1) {
      const lists = group.map((one) => words(one.name).map((word) => word.toLowerCase()));
      const [head = [], ...rest] = lists;
      let shared = 0;
      while (shared < head.length && rest.every((list) => list[shared] === head[shared])) shared++;
      const mine = words(account.name);
      const tail = mine.slice(shared);
      const firstGlyph = (word: string | undefined) =>
        word === undefined ? '' : (glyphs(word)[0]?.toUpperCase() ?? '');
      const candidates =
        shared === 0 || tail.length === 0
          ? []
          : [accountInitials(tail.join(' ')), firstGlyph(mine[0]) + firstGlyph(tail[0])];
      picked = candidates.find((candidate) => candidate && !taken.has(candidate)) ?? initials;
    }
    taken.add(picked);
    result.set(account.id, picked);
  });
  return result;
}
