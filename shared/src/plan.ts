/** The plan's title: the text of its first Markdown heading, or null when it has none. */
export function planTitle(markdown: string): string | null {
  for (const line of markdown.replace(/^﻿/, '').split(/\r\n?|\n/)) {
    const marks = /^ {0,3}#{1,6}[ \t]/.exec(line);
    if (!marks) continue;
    let heading = line.slice(marks[0].length).trim();
    // Closing marks count only after a space: `# Use C#` keeps its own.
    const bare = heading.replace(/(?<!#)#+$/, '');
    if (/[ \t]$/.test(bare)) heading = bare;
    if (heading) return heading.replace(/[*_`]/g, '').trim() || null;
  }
  return null;
}

/** The plan as its card shows it under the title: a heading on its first line, which the card shows as the title, left out. */
export function planBody(markdown: string): string {
  const lines = markdown.replace(/^﻿/, '').split(/\r\n?|\n/);
  const first = lines.findIndex((line) => line.trim() !== '');
  if (first < 0 || !/^ {0,3}#{1,6}[ \t]+\S/.test(lines[first] ?? '')) return markdown;
  return lines
    .slice(first + 1)
    .join('\n')
    .replace(/^\s*\n/, '');
}

/** Leaves room for ".md" and a " (1)" within a 255-byte file name. */
const MAX_NAME_BYTES = 240;

/** UTF-8 length. */
const bytes = (text: string) =>
  [...text].reduce((sum, char) => {
    const code = char.codePointAt(0) ?? 0;
    return sum + (code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4);
  }, 0);

/**
 * The file a saved plan goes to: its title as a lowercase slug and `.md`, or `plan.md` for a plan with no title.
 * A name Windows keeps for a device gets `-plan` added.
 */
export function planFileName(markdown: string): string {
  const title = planTitle(markdown) ?? 'plan';
  let slug = title
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[`'".,!?()[\]{}]+/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+/, '')
    .slice(0, MAX_NAME_BYTES);
  while (bytes(slug) > MAX_NAME_BYTES) slug = slug.slice(0, -1);
  slug = slug.replace(/-+$/, '');
  if (/^(?:con|prn|aux|nul|(?:com|lpt)[1-9])$/.test(slug)) slug = `${slug}-plan`;
  return `${slug || 'plan'}.md`;
}
