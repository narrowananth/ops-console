import { AGENT_MODELS, FILE_TOKEN, sessionPagePath } from '@ops-console/shared';
import { z } from 'zod';
import { mathSpans } from './composer-markdown';
import { pastedKind } from './pasted-secrets';

/**
 * `$skill` and `@file` mentions and `[📎 name]` attached files: how they read in a message the agent gets, and how the
 * console draws them as chips. The text is the only truth; a chip is how the console shows it.
 */

/** A mention in a message: at the start or after whitespace. `$name`, `@"a path with spaces"` or `@path/to.file`. */
const MENTION = /(^|\s)(\$[a-z][a-z0-9:_-]*|@"[^"\n]+"|@(?!model:)(?=[^\s"]*[/.])[^\s"]+)/g;

/**
 * Context chips the agent reads as links (docs/specs/composer-and-conversation.md): a Session `[@title](session:<id>)`, a pull
 * request `[#12 title](https://…)` and a model `@model:<id>`.
 */
const SESSION_LINK = /\[@([^\]\n]+)\]\(session:([A-Za-z0-9-]+)\)/g;
const PULL_REQUEST_LINK = /\[#(\d+)(?: ([^\]\n]*))?\]\((https?:\/\/[^\s)]+)\)/g;
const MODEL_MENTION = /(^|[\s(["'])(@model:[a-z0-9][a-z0-9._-]*)/g;
/** A Secret placeholder: a pasted secret the daemon keeps, drawn as a masked chip. */
const SECRET_MENTION = /\{\{secret:\d+\}\}/g;

/** A Session as a context chip: its title and id, as the agent reads it with `read_session`. */
export const sessionLink = (title: string, id: string) => `[@${title.replace(/[\]\n]/g, ' ').trim()}](session:${id})`;

/** A pull request as a context chip: its number, title and address. */
export const pullRequestLink = (number: number, title: string, url: string) =>
  `[#${number} ${title.replace(/[\]\n]/g, ' ').trim()}](${url})`;

/** A model as a context chip, for the agent to delegate to without changing the Session's model. */
export const modelMention = (id: string) => `@model:${id}`;

/** A Repo's folder as a context chip: its path with a closing slash, quoted when it holds a space. */
export const folderPath = (path: string) => filePath(path.endsWith('/') ? path : `${path}/`);

/**
 * A Repo's `&name` at the start, after whitespace or after an opening bracket or quote. A dot belongs to the name only
 * when a name character follows it, so a full stop after the name does not.
 */
const TAGGED_MENTION = /(^|[\s(["'])(&[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)/g;

/** The names an `&name` may be drawn as a chip for; any other `&word` stays plain text. */
export type KnownNames = { repos?: ReadonlySet<string> };

/** Whether a Repo's name can be tagged: letters, digits, `_`, `-`, and `.` between them. */
export const taggable = (name: string) => /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(name);

/** What a mention menu is open for: the trigger character and the letters typed after it. */
export type Token = { trigger: '$' | '@' | '/' | '&' | '#'; query: string; text: string; key: string };

/** The `@` text for a path as the agent reads it: quoted when it holds a space. */
export const filePath = (path: string) => (/\s/.test(path) ? `@"${path}"` : `@${path}`);

/** `code-review` as `Code Review`, `caveman:cavecrew` as `Caveman Cavecrew`. */
const skillLabel = (name: string) =>
  name
    .split(/[:_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

/** What a chip shows for a mention's text: the skill's name, or the file's own name with its path in the tip. */
export type MentionKind = 'skill' | 'file' | 'attachment' | 'repo' | 'folder' | 'session' | 'pr' | 'model' | 'secret';

/** How a screen reader names a chip of each kind. */
export const MENTION_NOUN: Record<MentionKind, string> = {
  skill: 'Skill',
  file: 'File',
  attachment: 'Attached file',
  repo: 'Repo',
  folder: 'Folder',
  session: 'Session',
  pr: 'Pull request',
  model: 'Model',
  secret: 'Pasted secret',
};

export function describeMention(raw: string): {
  kind: MentionKind;
  label: string;
  title: string;
  badge: string;
  /** Where clicking the chip goes: a Session's id, or a pull request's address. */
  target?: { session: string } | { url: string };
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
  const session = new RegExp(SESSION_LINK.source).exec(raw);
  if (session?.index === 0)
    return {
      kind: 'session',
      label: session[1] ?? '',
      title: `Session ${session[1] ?? ''}: the agent reads its conversation`,
      badge: '',
      target: { session: session[2] ?? '' },
    };
  const pull = new RegExp(PULL_REQUEST_LINK.source).exec(raw);
  if (pull?.index === 0)
    return {
      kind: 'pr',
      label: `#${pull[1]}`,
      title: `#${pull[1]} ${pull[2] ?? ''}`.trim(),
      badge: '',
      target: { url: pull[3] ?? '' },
    };
  if (new RegExp(`^${SECRET_MENTION.source}$`).test(raw))
    return {
      kind: 'secret',
      label: pastedKind(raw) ?? 'Secret',
      title:
        'A secret you pasted, masked. The agent gets this placeholder, never the value; the console puts the value back only in a call it runs itself.',
      badge: '',
    };
  if (raw.startsWith('@model:')) {
    const id = raw.slice('@model:'.length);
    const model = AGENT_MODELS.find((one) => one.id === id);
    return { kind: 'model', label: model?.name ?? id, title: `Model ${id}, for the agent to delegate to`, badge: '' };
  }
  if (raw.startsWith('&')) return { kind: 'repo', label: raw.slice(1), title: `Repo ${raw.slice(1)}`, badge: '' };
  if (raw.startsWith('$')) return { kind: 'skill', label: skillLabel(raw.slice(1)), title: raw, badge: '' };
  const path = raw.startsWith('@"') ? raw.slice(2, -1) : raw.slice(1);
  const name = path.split('/').filter(Boolean).at(-1) ?? path;
  if (path.endsWith('/')) return { kind: 'folder', label: name, title: path, badge: '' };
  const ext = name.includes('.') ? (name.split('.').at(-1) ?? '') : '';
  return { kind: 'file', label: name, title: path, badge: ext.slice(0, 4).toUpperCase() };
}

const ATTACHED_RAW = /^\[📎 ([^\]\n]+)\]$/;

/** An attached file's name when `raw` is its `[📎 name]` token; null for any other mention. */
export const attachedName = (raw: string): string | null => ATTACHED_RAW.exec(raw)?.[1] ?? null;

/** Every chip in `text`, in order: the `[📎 name]` tokens, and the `$`, `@` and known `&` mentions around them. */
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

/** The mentions in `text`, with where each starts and ends. An `&name` counts only when `names` holds it. */
export function mentionsIn(text: string, names?: KnownNames): { raw: string; start: number; end: number }[] {
  const links = [...text.matchAll(SESSION_LINK), ...text.matchAll(PULL_REQUEST_LINK)].map((match) => {
    const start = match.index ?? 0;
    return { raw: match[0], start, end: start + match[0].length };
  });
  const prefixed = (match: RegExpMatchArray) => {
    const start = (match.index ?? 0) + (match[1]?.length ?? 0);
    const raw = match[2] ?? '';
    return { raw, start, end: start + raw.length };
  };
  const inLink = (one: { start: number; end: number }) =>
    links.some((link) => one.start < link.end && one.end > link.start);
  // `$x^2$` is math, not the skill `$x`.
  const math = mathSpans(text);
  const inMath = (one: { start: number }) => math.some((span) => one.start >= span.start && one.start < span.end);
  const secrets = [...text.matchAll(SECRET_MENTION)].map((match) => {
    const start = match.index ?? 0;
    return { raw: match[0], start, end: start + match[0].length };
  });
  const found = [
    ...links,
    ...secrets,
    ...[...text.matchAll(MENTION), ...text.matchAll(MODEL_MENTION)]
      .map(prefixed)
      .filter((one) => !inLink(one) && !(one.raw.startsWith('$') && inMath(one))),
  ];
  if (names) {
    for (const match of text.matchAll(TAGGED_MENTION)) {
      const raw = match[2] ?? '';
      if (!names.repos?.has(raw.slice(1))) continue;
      const start = (match.index ?? 0) + (match[1]?.length ?? 0);
      if (!inLink({ start, end: start + raw.length })) found.push({ raw, start, end: start + raw.length });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}

/** The folder drawn on a Repo chip, as path data in a 24px box. */
export const FOLDER_PATH =
  'M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2.5h8A1.5 1.5 0 0 1 20.5 10v7.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5v-10Z';

/** The speech bubbles drawn on a Session chip, as path data in a 24px box. */
export const SESSION_PATH =
  'M4 5.5h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5H9l-3.5 3v-3H4A1.5 1.5 0 0 1 2.5 13V7A1.5 1.5 0 0 1 4 5.5Z';

/** The branch drawn on a pull request chip, as path data in a 24px box. */
export const PULL_REQUEST_PATH =
  'M7 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm0 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM5 8v8m16 2a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm-2-2V9a3 3 0 0 0-3-3h-4m2-2-2 2 2 2';

/** The spark drawn on a model chip, as path data in a 24px box. */
export const MODEL_PATH = 'M12 3v4m0 10v4M3 12h4m10 0h4M6 6l2.5 2.5m7 7L18 18M6 18l2.5-2.5m7-7L18 6';

/** The icon path of a chip kind that draws one, or null for a kind with a badge. */
export function mentionIcon(kind: MentionKind): string | null {
  switch (kind) {
    case 'skill':
      return CUBE_PATH;
    case 'repo':
    case 'folder':
      return FOLDER_PATH;
    case 'session':
      return SESSION_PATH;
    case 'pr':
      return PULL_REQUEST_PATH;
    case 'model':
      return MODEL_PATH;
    case 'secret':
      return KEY_PATH;
    default:
      return null;
  }
}

/** The key drawn on a pasted secret's chip, as path data in a 24px box. */
export const KEY_PATH =
  'M14.5 4a5.5 5.5 0 1 1-4.9 8L4 17.5V20h2.5v-2h2v-2h2l1.1-1.1A5.5 5.5 0 0 1 14.5 4Zm1.5 3.5a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z';

/** The cube drawn on a skill chip, as path data in a 24px box. */
export const CUBE_PATH = 'M12 3 4 7.5v9L12 21l8-4.5v-9L12 3Zm-8 4.5 8 4.5m0 0 8-4.5M12 12v9';

const BASE =
  'mx-0.5 inline-flex max-w-72 items-center gap-1 rounded-md border px-1.5 align-baseline text-[0.93em] leading-6';
/** The classes of a chip: the editor builds its chips as DOM, the conversation as React, and both read these. */
export const CHIP_CLASS = {
  skill: `${BASE} border-skill/30 bg-skill/10 text-skill`,
  repo: `${BASE} border-line bg-neutral-200/60 text-text`,
  folder: `${BASE} border-line bg-neutral-200/60 text-text`,
  session: `${BASE} border-accent-200 bg-accent-100 text-accent-900`,
  pr: `${BASE} border-line bg-neutral-200/60 text-text`,
  model: `${BASE} border-skill/30 bg-skill/10 text-skill`,
  secret: `${BASE} cursor-pointer border-accent-200 bg-accent-100 text-accent-900`,
  file: `${BASE} border-line bg-neutral-200/60 text-text`,
  attachment: `${BASE} cursor-pointer border-line bg-neutral-200/60 text-text`,
  badge:
    'flex-none rounded-sm bg-neutral-300/70 px-1 text-[10px] leading-4 font-semibold text-neutral-800 before:content-[attr(data-badge)]',
} as const;

/** What a Session row's drag carries besides its id: what a composer needs to draw it as a chip. */
const SESSION_DRAG = 'application/x-ops-console-session';
const draggedSchema = z.object({ id: z.string().min(1), title: z.string() });

/** Puts a Session on a drag: a composer it is dropped on mentions it, anywhere else gets its address. */
export function setSessionDrag(data: DataTransfer, session: { id: string; title: string }): void {
  data.setData(SESSION_DRAG, JSON.stringify({ id: session.id, title: session.title }));
  data.setData('text/uri-list', `${window.location.origin}${sessionPagePath(session.id)}`);
}

/** Whether a drag carries a Session from the Sessions list. */
export const dragsSession = (data: DataTransfer) => data.types.includes(SESSION_DRAG);

/** The Session a drop carries, or null. */
export function sessionDropped(data: DataTransfer): { id: string; title: string } | null {
  const raw = data.getData(SESSION_DRAG);
  if (raw === '') return null;
  try {
    const parsed = draggedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The Session a copied link names: the console's `/sessions?session=<id>` or `/session-window/<id>` address, from this
 * console or the desktop app. Null for any other text.
 */
export function sessionIdOfLink(text: string): string | null {
  const trimmed = text.trim();
  if (/\s/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.pathname === '/sessions') return url.searchParams.get('session');
  return /^\/session-window\/([^/]+)$/.exec(url.pathname)?.[1] ?? null;
}
