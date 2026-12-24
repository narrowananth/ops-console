import { sessionOfDraft } from '@ops-console/shared';
import { dropStored, storedKeys } from './remember';

/** Kept in this browser alone: elements picked in the Browser panel, the text of files open to edit, and a prompt on its way back to the box. */
const LOCAL = /^(?:browser\.element-picks|workspace\.(?:file-edit|pasted-edit|restored))\.([^.]+)/;

/** The Session a stored key belongs to, or null for a key of no Session. */
export const sessionOfKey = (key: string): string | null => sessionOfDraft(key) ?? LOCAL.exec(key)?.[1] ?? null;

const forgetters = new Set<(gone: (id: string) => boolean) => void>();

/** Calls `forget` whenever Sessions are forgotten, for what a module keeps in memory beside the stored keys. */
export function onSessionsForgotten(forget: (gone: (id: string) => boolean) => void): void {
  forgetters.add(forget);
}

/** Drops everything this browser keeps for the deleted Sessions `gone` picks. */
export function forgetSessions(gone: (id: string) => boolean): void {
  for (const key of storedKeys()) {
    const id = sessionOfKey(key);
    if (id !== null && gone(id)) dropStored(key);
  }
  for (const forget of forgetters) forget(gone);
}
