import { useMemo } from 'react';
import { z } from 'zod';
import { readStored, useStored, useStoredValue } from '../lib/remember';

/** What this browser asks before it acts. Unpin and archive offer Undo, so they go at once unless asked to ask. */
export const confirmationsSchema = z.object({
  unpin: z.boolean(),
  archive: z.boolean(),
  delete: z.boolean(),
  terminal_close: z.boolean(),
});
export type Confirmations = z.infer<typeof confirmationsSchema>;
export const CONFIRMATIONS_KEY = 'settings.confirmations';
export const CONFIRMATIONS_DEFAULT: Confirmations = {
  unpin: false,
  archive: false,
  delete: true,
  terminal_close: true,
};

/** Read when an action runs, outside a component. */
export const readConfirmations = (): Confirmations =>
  readStored(CONFIRMATIONS_KEY, confirmationsSchema, CONFIRMATIONS_DEFAULT);

export const useConfirmations = () => useStored(CONFIRMATIONS_KEY, confirmationsSchema, CONFIRMATIONS_DEFAULT);

/** The sidebar pages this browser can hide. Sessions and Settings always show. */
export const HIDEABLE_PAGES = ['/pull-requests', '/monitor', '/repos', '/integrations', '/servers', '/skills'] as const;
const hiddenPagesSchema = z.array(z.enum(HIDEABLE_PAGES));
export const HIDDEN_PAGES_KEY = 'settings.sidebar-hidden';

export const useHiddenPages = () => useStored(HIDDEN_PAGES_KEY, hiddenPagesSchema, []);
export const useHiddenPagesValue = () => useStoredValue(HIDDEN_PAGES_KEY, hiddenPagesSchema, []);

/** Whether usage bars fill with what is used, or with what is left. */
export const usageBarSchema = z.enum(['used', 'remaining']);
export type UsageBarMode = z.infer<typeof usageBarSchema>;
export const USAGE_BAR_KEY = 'settings.usage-bar';
export const useUsageBarMode = () => useStored(USAGE_BAR_KEY, usageBarSchema, 'used');
export const useUsageBarModeValue = () => useStoredValue(USAGE_BAR_KEY, usageBarSchema, 'used');

/** The order Repos list in: by name, newest imported first, or most Sessions first. */
export const repoOrderSchema = z.enum(['name', 'added', 'sessions']);
export type RepoOrder = z.infer<typeof repoOrderSchema>;
export const REPO_ORDER_KEY = 'settings.repo-order';
export const useRepoOrder = () => useStored(REPO_ORDER_KEY, repoOrderSchema, 'name');

type Orderable = { name: string; created_at: string; session_count: number };

/** Repos in this browser's order; ties go by name. */
export function orderRepos<R extends Orderable>(repos: R[], order: RepoOrder): R[] {
  const byName = (a: R, b: R) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  return [...repos].sort((a, b) => {
    if (order === 'added') return b.created_at.localeCompare(a.created_at) || byName(a, b);
    if (order === 'sessions') return b.session_count - a.session_count || byName(a, b);
    return byName(a, b);
  });
}

/** `orderRepos` with this browser's choice, redrawn when it changes. */
export function useOrderedRepos<R extends Orderable>(repos: R[]): R[] {
  const order = useStoredValue(REPO_ORDER_KEY, repoOrderSchema, 'name');
  return useMemo(() => orderRepos(repos, order), [repos, order]);
}
