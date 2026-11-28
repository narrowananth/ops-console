import { FILE_TOKEN } from '@ops-console/shared';

/**
 * `$skill` and `@file` mentions and `[📎 name]` attached files: how they read in a message the agent gets, and how the
 * console draws them as chips. The text is the only truth; a chip is how the console shows it.
 */

/** A mention in a message: at the start or after whitespace. `$name`, `@"a path with spaces"` or `@path/to.file`. */
export const MENTION = /(^|\s)(\$[a-z][a-z0-9:_-]*|@"[^"\n]+"|@(?=[^\s"]*[/.])[^\s"]+)/g;

/**
 * A Connection's `#name` or a Repo's `&name` at the start, after whitespace or after an opening bracket or quote. A dot
 * belongs to the name only when a name character follows it, so a full stop after the name does not.
 */
const TAGGED_MENTION = /(^|[\s(["'])([#&][A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)/g;

/** The names a `#name` or `&name` may be drawn as a chip for; any other `#word` or `&word` stays plain text. */
export type KnownNames = { connections?: ReadonlySet<string>; repos?: ReadonlySet<string> };

/** Whether a Repo's name can be tagged: letters, digits, `_`, `-`, and `.` between them, as a Connection's can. */
export const taggable = (name: string) => /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(name);

/** What a mention menu is open for: the trigger character and the letters typed after it. */
export type Token = { trigger: '$' | '@' | '/' | '#' | '&'; query: string; text: string; key: string };

/** The `@` text for a path as the agent reads it: quoted when it holds a space. */
export const filePath = (path: string) => (/\s/.test(path) ? `@"${path}"` : `@${path}`);

/** `code-review` as `Code Review`, `caveman:cavecrew` as `Caveman Cavecrew`. */
export const skillLabel = (name: string) =>
  name
    .split(/[:_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

/** What a chip shows for a mention's text: the skill's name, or the file's own name with its path in the tip. */
export function describeMention(raw: string): {
  kind: 'skill' | 'file' | 'attachment' | 'connection' | 'repo';
  label: string;
  title: string;
  badge: string;
} {
  const attached = ATTACHED_RAW.exec(raw)?.[1];
  if (attached !== undefined) {
    const ext = attached.includes('.') ? (attached.split('.').at(-1) ?? '') : '';
    return {
      kind: 'attachment',
      label: attached,
      title: `Attached file ${attached}`,
      badge: ext.slice(0, 4).toUpperCase(),
    };
  }
  if (raw.startsWith('#'))
    return { kind: 'connection', label: raw.slice(1), title: `Connection ${raw.slice(1)}`, badge: '' };
  if (raw.startsWith('&')) return { kind: 'repo', label: raw.slice(1), title: `Repo ${raw.slice(1)}`, badge: '' };
  if (raw.startsWith('$')) return { kind: 'skill', label: skillLabel(raw.slice(1)), title: raw, badge: '' };
  const path = raw.startsWith('@"') ? raw.slice(2, -1) : raw.slice(1);
  const name = path.split('/').filter(Boolean).at(-1) ?? path;
  const ext = name.includes('.') ? (name.split('.').at(-1) ?? '') : '';
  return { kind: 'file', label: name, title: path, badge: ext.slice(0, 4).toUpperCase() };
}

const ATTACHED_RAW = /^\[📎 ([^\]\n]+)\]$/;

/** An attached file's name when `raw` is its `[📎 name]` token; null for any other mention. */
export const attachedName = (raw: string): string | null => ATTACHED_RAW.exec(raw)?.[1] ?? null;

/** Every chip in `text`, in order: the `[📎 name]` tokens, and the `$`, `@` and known `#` mentions around them. */
export function chipsIn(text: string, names?: KnownNames): { raw: string; start: number; end: number }[] {
  const found: { raw: string; start: number; end: number }[] = [];
  let at = 0;
  for (const token of text.matchAll(FILE_TOKEN)) {
    const start = token.index ?? 0;
    for (const one of mentionsIn(text.slice(at, start), names))
      found.push({ raw: one.raw, start: one.start + at, end: one.end + at });
    found.push({ raw: token[0], start, end: start + token[0].length });
    at = start + token[0].length;
  }
  for (const one of mentionsIn(text.slice(at), names))
    found.push({ raw: one.raw, start: one.start + at, end: one.end + at });
  return found;
}

/** The mentions in `text`, with where each starts and ends. A `#name` or `&name` counts only when `names` holds it. */
export function mentionsIn(text: string, names?: KnownNames): { raw: string; start: number; end: number }[] {
  const found = [...text.matchAll(MENTION)].map((match) => {
    const start = (match.index ?? 0) + (match[1]?.length ?? 0);
    const raw = match[2] ?? '';
    return { raw, start, end: start + raw.length };
  });
  if (names) {
    for (const match of text.matchAll(TAGGED_MENTION)) {
      const raw = match[2] ?? '';
      if (!(raw.startsWith('#') ? names.connections : names.repos)?.has(raw.slice(1))) continue;
      const start = (match.index ?? 0) + (match[1]?.length ?? 0);
      found.push({ raw, start, end: start + raw.length });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** The folder drawn on a Repo chip, as path data in a 24px box. */
export const FOLDER_PATH =
  'M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2.5h8A1.5 1.5 0 0 1 20.5 10v7.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-10Z';

/** The cylinder drawn on a Connection chip, as path data in a 24px box. */
export const DATABASE_PATH =
  'M4 6c0-1.66 3.58-3 8-3s8 1.34 8 3-3.58 3-8 3-8-1.34-8-3Zm0 0v12c0 1.66 3.58 3 8 3s8-1.34 8-3V6M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3';

/** The cube drawn on a skill chip, as path data in a 24px box. */
export const CUBE_PATH = 'M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Zm-8 4.5 8 4.5m0 0 8-4.5M12 12v9';

const BASE =
  'mx-0.5 inline-flex max-w-72 items-center gap-1 rounded-md border px-1.5 align-baseline text-[0.93em] leading-6';
/** The classes of a chip: the editor builds its chips as DOM, the conversation as React, and both read these. */
export const CHIP_CLASS = {
  skill: `${BASE} border-skill/30 bg-skill/10 text-skill`,
  connection: `${BASE} border-accent/30 bg-accent/10 text-accent-700`,
  repo: `${BASE} border-line bg-neutral-200/60 text-text`,
  file: `${BASE} border-line bg-neutral-200/60 text-text`,
  attachment: `${BASE} cursor-pointer border-line bg-neutral-200/60 text-text`,
  badge:
    'flex-none rounded-sm bg-neutral-300/70 px-1 text-[10px] leading-4 font-semibold text-neutral-800 before:content-[attr(data-badge)]',
} as const;
