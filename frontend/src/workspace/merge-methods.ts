import { PrMergeMethod } from '@ops-console/shared';
import { useAgentSettings } from '../lib/queries';

/** The merge methods as Merge offers them, with what each does on the host. */
export const MERGE_METHOD_OPTIONS = [
  { value: PrMergeMethod.Merge, label: 'Merge commit', title: 'Keep every commit and add a merge commit' },
  { value: PrMergeMethod.Squash, label: 'Squash', title: 'Fold every commit into one' },
  {
    value: PrMergeMethod.Rebase,
    label: 'Rebase',
    title: 'Replay each commit onto the base branch, with no merge commit',
  },
];

/** Settings' Default merge method choices: the repository's own default, then each method. */
export const REPOSITORY_DEFAULT = 'repository';
export const DEFAULT_MERGE_METHOD_OPTIONS = [
  {
    value: REPOSITORY_DEFAULT,
    label: 'Repository default',
    title: "The method the repository's host lists first",
  },
  ...MERGE_METHOD_OPTIONS,
];

/**
 * The method Merge starts with: the Default merge method when the repository allows it, else the repository's own
 * default, the first it allows. Null when the host names none.
 */
export function useStartingMergeMethod(allowed: readonly PrMergeMethod[] = []): PrMergeMethod | null {
  const preferred = useAgentSettings().data?.data.merge_method ?? null;
  if (preferred !== null && (allowed.length === 0 || allowed.includes(preferred))) return preferred;
  return allowed[0] ?? null;
}
