import type { Repo } from '@ops-console/shared';
import { ascending } from '../lib/sort';
import { orderRepos, type RepoOrder } from '../settings/general-preferences';

/** The heading Repos with no Repo group list under, beside named groups. */
export const NO_GROUP = 'Other Repos';

/**
 * Repos as the console lists them (docs/specs/git-actions.md 22): Repo groups A to Z with the ungrouped last, and in
 * each, pinned Repos first, then A to Z.
 */
export function inRepoOrder(repos: readonly Repo[], order: RepoOrder = 'name'): Repo[] {
  const named = orderRepos([...repos], order);
  const pinnedFirst = [...named.filter((repo) => repo.pinned_at !== null), ...named.filter((repo) => !repo.pinned_at)];
  const groups = ascending([...new Set(repos.flatMap((repo) => repo.group_name ?? []))], (name) => name);
  return [
    ...groups.flatMap((group) => pinnedFirst.filter((repo) => repo.group_name === group)),
    ...pinnedFirst.filter((repo) => repo.group_name === null),
  ];
}

/** The heading a Repo lists under in a list with groups; undefined when no Repo has a group. */
export function groupHeading(repo: Repo, repos: readonly Repo[]): string | undefined {
  if (!repos.some((one) => one.group_name !== null)) return undefined;
  return repo.group_name ?? NO_GROUP;
}

/** Repos New Session and the Repo filter offer: hidden ones are left out. */
export const shownRepos = (repos: readonly Repo[]): Repo[] => repos.filter((repo) => repo.hidden_at === null);
