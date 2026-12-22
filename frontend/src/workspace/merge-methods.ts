import { MERGE_METHOD_DEFAULT, PrMergeMethod } from '@ops-console/shared';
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

/**
 * The method Merge starts with: the Default merge method when the repository allows it, else the first it allows.
 * `allowed` empty means the host does not say, so every method is offered.
 */
export function useStartingMergeMethod(allowed: readonly PrMergeMethod[] = []): PrMergeMethod {
  const preferred = useAgentSettings().data?.data.merge_method ?? MERGE_METHOD_DEFAULT;
  return allowed.length === 0 || allowed.includes(preferred) ? preferred : (allowed[0] as PrMergeMethod);
}
