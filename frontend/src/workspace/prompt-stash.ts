import { skillRefSchema } from '@ops-console/shared';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { randomId } from '../lib/random-id';
import { citeSchema } from './cites';
import { pickedSchema } from './picked-elements';

/** Where this browser keeps the stash, beside the console's other stored values. */
export const PROMPT_STASH_KEY = 'ops-console:prompt-stash';
/** t3code's bound. Nothing is dropped to make room: the operator restores or deletes one. */
export const MAX_STASH_ENTRIES = 100;

const savedFileSchema = z.object({ name: z.string(), path: z.string(), type: z.string(), size: z.number() });

export const stashEntrySchema = z.object({
  id: z.string(),
  created_at: z.string(),
  /** The Session whose folder holds the entry's files and picked elements; it restores only there. Null when it has none. */
  session_id: z.string().nullable(),
  text: z.string(),
  skills: z.array(skillRefSchema),
  carried: z.array(z.object({ page: z.string(), selector: z.string(), block: z.string() })),
  files: z.array(savedFileSchema),
  picks: z.array(pickedSchema),
  /** Passages cited from replies, with their comments. */
  cites: z.array(citeSchema).default([]),
});
export type StashEntry = z.infer<typeof stashEntrySchema>;

const storedSchema = z.object({ entries: z.array(stashEntrySchema) });

// Reading localStorage can itself throw (blocked storage); the stash then lives in memory for this page.
const storage: Storage | null = (() => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
})();
let memory: StashEntry[] = [];
let entries: StashEntry[] = readStoredEntries() ?? [];
const listeners = new Set<() => void>();

function readStoredEntries(): StashEntry[] | null {
  if (!storage) return memory;
  try {
    const raw = storage.getItem(PROMPT_STASH_KEY);
    if (raw === null) return [];
    const parsed = storedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data.entries : null;
  } catch {
    return null;
  }
}

/** Writes the list; `written` false when storage refused it, `durable` false when it lives in memory only. */
function persist(next: StashEntry[]): { written: boolean; durable: boolean } {
  if (!storage) {
    memory = next;
    return { written: true, durable: false };
  }
  try {
    storage.setItem(PROMPT_STASH_KEY, JSON.stringify({ entries: next }));
    return { written: true, durable: true };
  } catch {
    return { written: false, durable: false };
  }
}

function publish(next: StashEntry[]) {
  entries = next;
  for (const listener of listeners) listener();
}

/** Each change starts from storage, so another tab's stashes and restores are kept. */
const latest = () => readStoredEntries() ?? entries;

if (typeof window !== 'undefined') {
  // Storage events come only from other tabs; a null key means storage was cleared.
  window.addEventListener('storage', (event) => {
    if (event.key === PROMPT_STASH_KEY || event.key === null) publish(latest());
  });
}

export type StashResult = { full: boolean; written: boolean; durable: boolean };

/** Puts the entry first. A full stash, or storage that refused, keeps nothing and the composer stays as it was. */
export function stashEntry(entry: StashEntry): StashResult {
  const now = latest();
  if (now.length >= MAX_STASH_ENTRIES) return { full: true, written: false, durable: false };
  const next = [entry, ...now];
  const { written, durable } = persist(next);
  if (!written) return { full: false, written: false, durable: false };
  publish(next);
  return { full: false, written: true, durable };
}

/**
 * Puts aside words the page is about to replace, so they are not lost; false when the stash took none. An `id` of its
 * own keeps two windows that see the same change from stashing it twice; other words under it are an entry of their own.
 */
export function stashAside(
  sessionId: string,
  {
    id: wanted = randomId(),
    ...words
  }: Pick<StashEntry, 'text' | 'skills' | 'carried'> & Partial<Pick<StashEntry, 'id' | 'files' | 'picks'>>,
): boolean {
  const now = latest();
  let id = wanted;
  for (let n = 2; ; n++) {
    const kept = now.find((entry) => entry.id === id);
    if (kept?.text === words.text) return true;
    if (!kept) break;
    id = `${wanted}-${n}`;
  }
  const { files = [], picks = [] } = words;
  const session_id = files.length > 0 || picks.length > 0 ? sessionId : null;
  return stashEntry({ id, created_at: new Date().toISOString(), session_id, cites: [], ...words, files, picks })
    .written;
}

/** Takes the entry out of the stash; `durable` false when storage refused, so a reload could bring it back. */
export function takeEntry(id: string): { entry: StashEntry | null; durable: boolean } {
  const now = latest();
  const entry = now.find((one) => one.id === id) ?? null;
  if (!entry) return { entry: null, durable: true };
  const next = now.filter((one) => one.id !== id);
  const { written, durable } = persist(next);
  publish(next);
  return { entry, durable: written && durable };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The stash, newest first, shared by every Session of this browser. */
export function usePromptStash(): StashEntry[] {
  return useSyncExternalStore(subscribe, () => entries);
}

const SNIPPET_MAX_CHARS = 90;

/** What a menu row shows: the first line of the words, or what the entry carries when it has none. */
export function stashSnippet(entry: StashEntry): string {
  const line = entry.text.trim().split('\n', 1)[0] ?? '';
  if (line !== '') return line.length > SNIPPET_MAX_CHARS ? `${line.slice(0, SNIPPET_MAX_CHARS).trimEnd()}…` : line;
  const count = entry.files.length;
  if (count > 0) return `(${count} ${count === 1 ? 'file' : 'files'})`;
  if (entry.cites.length > 0)
    return `(${entry.cites.length} ${entry.cites.length === 1 ? 'cited passage' : 'cited passages'})`;
  return entry.picks.length > 0 || entry.carried.length > 0 ? '(elements)' : '(empty)';
}
