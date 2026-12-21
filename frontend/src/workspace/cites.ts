import { z } from 'zod';
import { randomId } from '../lib/random-id';
import { setStored, useStored } from '../lib/remember';

/**
 * A passage the operator cited from an agent reply, waiting in the composer as a chip until the message goes, with an
 * optional comment (t3code's Cite, docs/specs/context-chips.md).
 */
export const citeSchema = z.object({
  id: z.string(),
  /** The reply it came from, so the chip can take the operator back to it. */
  message_id: z.string(),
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

export function addCite(sessionId: string, cite: Omit<Cite, 'id' | 'comment'> & { comment?: string }): void {
  setStored(keyOf(sessionId), listSchema, NONE, (now) => [...now, { id: randomId(), comment: '', ...cite }]);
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

export function clearCites(sessionId: string): void {
  setStored(keyOf(sessionId), listSchema, NONE, NONE);
}

/** The cited passages before the operator's words: each quoted with `> `, its comment under it. */
export function withCites(text: string, cites: Cite[]): string {
  if (cites.length === 0) return text;
  const blocks = cites.map((cite) =>
    [
      cite.text
        .trim()
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n'),
      ...(cite.comment.trim() ? [cite.comment.trim()] : []),
    ].join('\n\n'),
  );
  return [...blocks, text.trim()].filter(Boolean).join('\n\n');
}

/** A chip's name for a cite: its first words. */
export const citeLabel = (cite: Cite) => {
  const flat = cite.text.replace(/\s+/g, ' ').trim();
  return flat.length > 40 ? `${flat.slice(0, 40)}…` : flat;
};
