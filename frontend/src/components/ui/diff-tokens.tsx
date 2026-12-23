import { type CSSProperties, useMemo } from 'react';
import { type DualToken, languageOfPath, useDualHighlighted } from './highlight';

type Line = { sign: '+' | '-' | ' '; text: string; hunk?: boolean };

/**
 * The highlighted tokens of a diff's lines, by position: each side is read as one piece of code (old: unchanged and
 * removed lines, new: unchanged and added ones), so a string or comment that runs over lines keeps its colour. Hunk
 * headers stay plain, as does a file whose name gives no language.
 */
export function useDiffTokens(
  lines: Line[],
  path: string,
  isHunk: (line: Line) => boolean,
): (position: number) => DualToken[] | undefined {
  const sides = useMemo(() => {
    const old: string[] = [];
    const next: string[] = [];
    const at = new Map<number, { side: 'old' | 'new'; line: number }>();
    lines.forEach((line, position) => {
      if (isHunk(line)) return;
      if (line.sign !== '+') {
        if (line.sign === '-') at.set(position, { side: 'old', line: old.length });
        old.push(line.text);
      }
      if (line.sign !== '-') {
        at.set(position, { side: 'new', line: next.length });
        next.push(line.text);
      }
    });
    return { old: old.join('\n'), next: next.join('\n'), at };
  }, [lines, isHunk]);
  const lang = languageOfPath(path);
  const old = useDualHighlighted(sides.old, lang);
  const next = useDualHighlighted(sides.next, lang);
  return (position) => {
    const where = sides.at.get(position);
    if (!where) return undefined;
    return (where.side === 'old' ? old : next)?.[where.line];
  };
}

/** A line's tokens, each in its colour for the page's theme. */
export function TokenText({ tokens }: { tokens: DualToken[] }) {
  return (
    <>
      {tokens.map((token, at) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: tokens sit by position
          key={at}
          className={`syntax-token ${token.italic ? 'italic' : ''}`}
          style={{ '--token-light': token.light, '--token-dark': token.dark } as CSSProperties}
        >
          {token.content}
        </span>
      ))}
    </>
  );
}
