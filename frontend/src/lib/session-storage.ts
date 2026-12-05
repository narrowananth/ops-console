import { dropStored, storedKeys } from './remember';

/**
 * What this browser keeps for a Session, under keys that hold its id: the Draft with its files and picked elements, the
 * picks waiting for its box, and edits of its last prompt with theirs.
 */
const SESSION_KEY =
  /^(?:workspace\.draft\.session|workspace\.attachments|workspace\.element-picks|browser\.element-picks|workspace\.edit|workspace\.edit-attachments|workspace\.edit-picks)\.([^.]+)/;

/** The Session a stored key belongs to, or null for a key of no Session. */
export const sessionOfKey = (key: string): string | null => SESSION_KEY.exec(key)?.[1] ?? null;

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
