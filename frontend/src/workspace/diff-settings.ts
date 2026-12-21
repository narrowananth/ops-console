import { useEffect, useSyncExternalStore } from 'react';
import { z } from 'zod';
import { readStored, useStored, useStoredValue } from '../lib/remember';

/**
 * Settings › Diffs, kept in this browser as T3 Code keeps its client settings. The Diff panel's toolbar changes the
 * layout too; wrap and hide whitespace there last only while the page is open.
 */
export const DIFF_SETTINGS = {
  layout: { key: 'diffs.layout', schema: z.enum(['unified', 'split']), fallback: 'unified' as const },
  wrap: { key: 'diffs.wrap', schema: z.boolean(), fallback: true },
  ignoreWhitespace: { key: 'diffs.ignore-whitespace', schema: z.boolean(), fallback: true },
  filesCollapsed: { key: 'diffs.files-collapsed', schema: z.boolean(), fallback: true },
  colors: { key: 'diffs.colors', schema: z.enum(['red-green', 'blue-orange']), fallback: 'red-green' as const },
  proactive: { key: 'diffs.open-proactively', schema: z.boolean(), fallback: false },
  fileTree: { key: 'diffs.file-tree-open', schema: z.boolean(), fallback: false },
  hideTests: { key: 'diffs.hide-test-files', schema: z.boolean(), fallback: false },
} as const;

export type DiffLayout = 'unified' | 'split';
export type DiffColors = 'red-green' | 'blue-orange';

type Setting<T> = { key: string; schema: z.ZodType<T>; fallback: T };

export function useDiffSetting<T>(setting: Setting<T>): [T, (next: T) => void] {
  return useStored(setting.key, setting.schema, setting.fallback);
}

/**
 * The toolbar's hide whitespace for this page: the Settings default until the operator flips it, then theirs until the
 * page reloads (T3 Code's session store).
 */
let whitespaceOverride: boolean | null = null;
const whitespaceWatchers = new Set<() => void>();

export function useIgnoreWhitespace(): [boolean, (next: boolean) => void] {
  const fallback = useStoredValue(
    DIFF_SETTINGS.ignoreWhitespace.key,
    DIFF_SETTINGS.ignoreWhitespace.schema,
    DIFF_SETTINGS.ignoreWhitespace.fallback,
  );
  const override = useSyncExternalStore(
    (notify) => {
      whitespaceWatchers.add(notify);
      return () => void whitespaceWatchers.delete(notify);
    },
    () => whitespaceOverride,
  );
  return [
    override ?? fallback,
    (next) => {
      whitespaceOverride = next;
      for (const notify of whitespaceWatchers) notify();
    },
  ];
}

/** Puts the picked diff colors on the page's root, where the stylesheet swaps green and red for blue and orange. */
export function useDiffColors(): void {
  const colors = useStoredValue(DIFF_SETTINGS.colors.key, DIFF_SETTINGS.colors.schema, DIFF_SETTINGS.colors.fallback);
  useEffect(() => {
    document.documentElement.dataset.diffColors = colors;
  }, [colors]);
}

/** Whether a turn that just ended opens the Diff panel on its own (Settings › Diffs). */
export const proactiveDiffs = () =>
  readStored(DIFF_SETTINGS.proactive.key, DIFF_SETTINGS.proactive.schema, DIFF_SETTINGS.proactive.fallback);

/** A turn that changed at least this many files, or lines, opens the panel when Open Changes proactively is on. */
export const PROACTIVE_FILES = 3;
export const PROACTIVE_LINES = 50;
