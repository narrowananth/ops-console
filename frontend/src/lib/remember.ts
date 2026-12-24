import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import type { z } from 'zod';

const PREFIX = 'ops-console:';

/** A typed draft would write to the disk at every key; `typing` writes from `useStored` wait this long for the next one. */
const WRITE_DELAY_MS = 300;
const queued = new Map<string, () => void>();
/** Values set on this page that storage does not hold: a typed draft waiting for its write, or one storage refused. */
const held = new Map<string, unknown>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** Writes every stored value still waiting. Reads call it first, and the page does when it hides or closes. */
function flushStored(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const writes = [...queued.values()];
  queued.clear();
  for (const write of writes) write();
}

window.addEventListener('pagehide', flushStored);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushStored();
});

/** Called with the key of each write. */
const watchers = new Set<(key: string) => void>();

/** Calls `listener` with the key of each write on this page, for a reader outside React; returns the way to stop. */
export function subscribeStored(listener: (key: string) => void): () => void {
  watchers.add(listener);
  return () => void watchers.delete(listener);
}

/** A stored value, or `fallback` when there is none or it no longer parses (an older build, a hand edit). */
export function readStored<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
  flushStored();
  return parseStored(rawStored(key), schema, fallback);
}

/** The JSON stored under `key`, without a typed value still waiting for its write. */
export function rawStored(key: string): string | null {
  try {
    return localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

function parseStored<T>(raw: string | null, schema: z.ZodType<T>, fallback: T): T {
  if (raw === null) return fallback;
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

/** Stores `value`; the fallback itself is not stored, so a cleared draft or a default choice leaves no key behind. */
export function writeStored<T>(key: string, value: T, fallback: T): void {
  queued.delete(key);
  held.delete(key);
  try {
    const json = JSON.stringify(value);
    if (json === JSON.stringify(fallback)) localStorage.removeItem(PREFIX + key);
    else localStorage.setItem(PREFIX + key, json);
  } catch {
    // Storage full or blocked: the choice still holds until the page goes.
    held.set(key, value);
  }
  for (const watcher of watchers) watcher(key);
}

/** Every key stored by the console, without its prefix, with those storage refused. */
export function storedKeys(): string[] {
  flushStored();
  let kept: string[] = [];
  try {
    kept = Object.keys(localStorage)
      .filter((key) => key.startsWith(PREFIX))
      .map((key) => key.slice(PREFIX.length));
  } catch {
    // Storage blocked: only the values held on this page are known.
  }
  return [...new Set([...kept, ...held.keys()])];
}

/** Drops the value under `key`, written or waiting: its readers get their fallback. */
export function dropStored(key: string): void {
  queued.delete(key);
  held.delete(key);
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    // Storage blocked: nothing was written.
  }
  for (const watcher of watchers) watcher(key);
}

/**
 * Takes a value another window wrote, given as its JSON: into storage when `raw` is passed, else read from there. False
 * while the operator types in this one, whose own write comes next.
 */
export function takeStored(key: string, raw?: string | null): boolean {
  if (queued.has(key)) return false;
  try {
    if (raw === null) localStorage.removeItem(PREFIX + key);
    else if (raw !== undefined) localStorage.setItem(PREFIX + key, raw);
  } catch {
    return false;
  }
  held.delete(key);
  for (const watcher of watchers) watcher(key);
  return true;
}

/** Calls `listener` with the key of each value another tab of this browser wrote; returns the way to stop. */
export function subscribeOtherTabs(listener: (key: string) => void): () => void {
  const onStorage = ({ key }: StorageEvent) => {
    if (key?.startsWith(PREFIX)) listener(key.slice(PREFIX.length));
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

/** The value last set under `key` on this page, written or not; else the stored one. */
export function latestStored<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
  // Only `setStored` and `writeStored` hold a value, both under the type its key is read with.
  return held.has(key) ? (held.get(key) as T) : parseStored(rawStored(key), schema, fallback);
}

type Update<T> = T | ((now: T) => T);

/**
 * Sets the value under `key` from the latest one, outside any component, so a change that lands after its page closed
 * (an upload that finishes) is kept. `typing` writes after a pause in changes; the value holds meanwhile.
 */
export function setStored<T>(
  key: string,
  schema: z.ZodType<T>,
  fallback: T,
  next: Update<T>,
  mode: 'now' | 'typing' = 'now',
): T {
  const value = typeof next === 'function' ? (next as (now: T) => T)(latestStored(key, schema, fallback)) : next;
  if (mode === 'now') {
    writeStored(key, value, fallback);
    return value;
  }
  held.set(key, value);
  queued.set(key, () => writeStored(key, value, fallback));
  if (timer) clearTimeout(timer);
  timer = setTimeout(flushStored, WRITE_DELAY_MS);
  for (const watcher of watchers) watcher(key);
  return value;
}

/**
 * A stored value read for display, redrawn when it is written. It does not flush a draft waiting to be typed out, so it
 * is safe in a list of rows; the write that follows the pause redraws it.
 */
export function useStoredValue<T>(key: string, schema: z.ZodType<T>, fallback: T): T {
  const subscribe = useCallback((notify: () => void) => {
    watchers.add(notify);
    return () => void watchers.delete(notify);
  }, []);
  const raw = useSyncExternalStore(subscribe, () => rawStored(key));
  // biome-ignore lint/correctness/useExhaustiveDependencies: the schema and fallback are fixed per key.
  return useMemo(() => parseStored(raw, schema, fallback), [raw]);
}

/**
 * A choice the operator made on a page, kept in the browser until they change it: through page switches, reloads and
 * reopening the console. A key that changes (a draft per thread) reads the value stored under the new key. The setter
 * works from the latest value and writes at once, even after the page closed, and every reader of the key follows a
 * write.
 */
export function useStored<T>(
  key: string,
  schema: z.ZodType<T>,
  fallback: T,
  /** `typing`: written after a pause in changes, for text typed key by key; any other value is written at once. */
  mode: 'now' | 'typing' = 'now',
): [T, (next: Update<T>) => void] {
  const [kept, setKept] = useState(() => ({ key, value: readStored(key, schema, fallback) }));
  const value = kept.key === key ? kept.value : readStored(key, schema, fallback);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the schema and fallback are fixed per key.
  useEffect(() => {
    const follow = (changed: string) => {
      if (changed !== key) return;
      const fresh = latestStored(key, schema, fallback);
      setKept((now) =>
        now.key === key && JSON.stringify(now.value) === JSON.stringify(fresh) ? now : { key, value: fresh },
      );
    };
    watchers.add(follow);
    return () => void watchers.delete(follow);
  }, [key]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the schema and fallback are fixed per key.
  const set = useCallback(
    (next: Update<T>) => {
      const value = setStored(key, schema, fallback, next, mode);
      setKept({ key, value });
    },
    [key, mode],
  );
  return [value, set];
}

/**
 * The item a page shows, in the address so Back, Forward and a copied link open it. Setting several names at once
 * keeps them in one history entry; `null` drops a name. `replace` drops a pick that is gone without a Back step to it.
 */
export function useAddress<K extends string>(
  ...names: K[]
): [Record<K, string | null>, (next: Partial<Record<K, string | null>>, options?: { replace?: boolean }) => void] {
  const [params, setParams] = useSearchParams();
  // Router state, such as the page a link came from, belongs to the page and outlives a change of its item.
  const { state } = useLocation();
  const values = Object.fromEntries(names.map((name) => [name, params.get(name)])) as Record<K, string | null>;
  const set = useCallback(
    (next: Partial<Record<K, string | null>>, options?: { replace?: boolean }) =>
      setParams(
        (now) => {
          const out = new URLSearchParams(now);
          for (const [name, value] of Object.entries(next) as [K, string | null | undefined][]) {
            if (value === null || value === undefined) out.delete(name);
            else out.set(name, value);
          }
          return out;
        },
        { ...options, state },
      ),
    [setParams, state],
  );
  return [values, set];
}
