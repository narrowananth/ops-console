import { z } from 'zod';
import { randomId } from '../lib/random-id';
import { readStored, setStored, useStored, writeStored } from '../lib/remember';

/** The terminal lines a cite came from: the terminal's name and its buffer lines, from 1. */
const terminalSourceSchema = z.object({ name: z.string(), from: z.number().int(), to: z.number().int() });
export type TerminalSource = z.infer<typeof terminalSourceSchema>;

/**
 * A passage the operator cited from an agent reply, or lines added to chat from a terminal, waiting in the composer as
 * a chip until the message goes, with an optional comment (t3code's Cite and terminal context,
 * docs/specs/composer-and-conversation.md, docs/specs/composer-and-conversation.md).
 */
export const citeSchema = z.object({
  id: z.string(),
  /** The reply it came from, so the chip can take the operator back to it; null for terminal lines. */
  message_id: z.string().nullable(),
  /** Set for lines from a terminal. */
  terminal: terminalSourceSchema.nullable().default(null),
  text: z.string(),
  comment: z.string(),
});
export type Cite = z.infer<typeof citeSchema>;

const NONE: Cite[] = [];
const listSchema = z.array(citeSchema);
const keyOf = (sessionId: string) => `workspace.cites.${sessionId}`;

/** The Session's cited passages waiting to go, kept with its draft through page switches and reloads. */
export function useCites(sessionId: string): [Cite[], (next: Cite[]) => void] {
  return useStored(keyOf(sessionId), listSchema, NONE);
}

export function addCite(
  sessionId: string,
  cite: Pick<Cite, 'text'> & Partial<Pick<Cite, 'message_id' | 'terminal' | 'comment'>>,
): void {
  setStored(keyOf(sessionId), listSchema, NONE, (now) => [
    ...now,
    { id: randomId(), comment: '', message_id: null, terminal: null, ...cite },
  ]);
}

export function addCites(sessionId: string, cites: Cite[]): void {
  setStored(keyOf(sessionId), listSchema, NONE, (now) => [
    ...now,
    ...cites.filter((one) => !now.some((other) => other.id === one.id)),
  ]);
}

export function updateCite(sessionId: string, id: string, comment: string): void {
  setStored(keyOf(sessionId), listSchema, NONE, (now) => now.map((one) => (one.id === id ? { ...one, comment } : one)));
}

export function removeCite(sessionId: string, id: string): void {
  setStored(keyOf(sessionId), listSchema, NONE, (now) => now.filter((one) => one.id !== id));
}

const noteSchema = z.object({ id: z.string(), comment: z.string() }).nullable();
type Note = z.infer<typeof noteSchema>;
const noteKey = (sessionId: string) => `workspace.cite-comment.${sessionId}`;

/** The comment being written on a cite, kept with the Draft until it is saved or cancelled. */
export function useCiteNote(sessionId: string) {
  return useStored<Note>(noteKey(sessionId), noteSchema, null, 'typing');
}

/** `cites` as they go with a message: a comment still open is on its cite, and closes. */
export function takeCiteNote(sessionId: string, cites: Cite[]): Cite[] {
  const note = readStored<Note>(noteKey(sessionId), noteSchema, null);
  if (note === null) return cites;
  writeStored<Note>(noteKey(sessionId), null, null);
  return cites.map((one) => (one.id === note.id ? { ...one, comment: note.comment.trim() } : one));
}

export function clearCites(sessionId: string): void {
  setStored(keyOf(sessionId), listSchema, NONE, NONE);
}

const linesOf = (source: TerminalSource) =>
  source.from === source.to ? `line ${source.from}` : `lines ${source.from}–${source.to}`;

/** A cite as the agent reads it: a passage quoted with `> `, terminal lines in a block under where they came from. */
function citeBlock(cite: Cite): string {
  if (cite.terminal) {
    const fence = cite.text.includes('```') ? '````' : '```';
    return `Terminal \`${cite.terminal.name}\`, ${linesOf(cite.terminal)}:\n${fence}text\n${cite.text.trimEnd()}\n${fence}`;
  }
  return cite.text
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/** The cited passages before the operator's words, each with its comment under it. */
export function withCites(text: string, cites: Cite[]): string {
  if (cites.length === 0) return text;
  const blocks = cites.map((cite) =>
    [citeBlock(cite), ...(cite.comment.trim() ? [cite.comment.trim()] : [])].join('\n\n'),
  );
  return [...blocks, text.trim()].filter(Boolean).join('\n\n');
}

/** A chip's name for a cite: the terminal and its lines, or the passage's first words. */
export const citeLabel = (cite: Cite) => {
  if (cite.terminal) return `${cite.terminal.name} ${linesOf(cite.terminal)}`;
  const flat = cite.text.replace(/\s+/g, ' ').trim();
  return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
};
