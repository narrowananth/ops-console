import {
  PrChecks,
  type PrListFilters,
  PrReviewState,
  PrWhose,
  type PullRequestSummary,
  prListFiltersSchema,
} from '@ops-console/shared';

/** The filters a fresh list starts with: the operator's pull requests, grouped by what to do next. */
export const NO_FILTERS: PrListFilters = prListFiltersSchema.parse({});

/** The repository a row belongs to, as the list's Repo filter names it. */
export const projectKey = (pr: PullRequestSummary) => `${pr.host}:${pr.slug.toLowerCase()}`;

/** The filters past whose, search and repository, which the Filters row holds; each one set counts. */
export const EXTRA_FILTERS = ['author', 'label', 'review', 'checks', 'draft', 'base_branch'] as const;

export const extraCount = (filters: PrListFilters) =>
  EXTRA_FILTERS.filter((key) => filters[key] !== null && filters[key] !== undefined).length;

function reviewOf(pr: PullRequestSummary): NonNullable<PrListFilters['review']> {
  if (pr.review_state === PrReviewState.ChangesRequested) return 'changes_requested';
  if (pr.review_state === PrReviewState.Approved || pr.approved_by.length > 0) return 'approved';
  return 'none';
}

/** The rows the filters keep. Search and Mine are asked of the daemon; the rest are read here. */
export function filterPulls(pulls: PullRequestSummary[], filters: PrListFilters): PullRequestSummary[] {
  return pulls.filter(
    (pr) =>
      (filters.whose !== PrWhose.Others || !pr.is_mine) &&
      (filters.repo === null || projectKey(pr) === filters.repo) &&
      (filters.author === null || pr.author === filters.author) &&
      (filters.label === null || pr.labels.includes(filters.label)) &&
      (filters.review === null || reviewOf(pr) === filters.review) &&
      (filters.checks === null || pr.checks === (filters.checks as PrChecks)) &&
      (filters.draft === null || pr.draft === filters.draft) &&
      (filters.base_branch === null || pr.base_branch === filters.base_branch),
  );
}

/** Whether two sets of filters show the same list. */
export function sameFilters(a: PrListFilters, b: PrListFilters): boolean {
  const keys = Object.keys(NO_FILTERS) as (keyof PrListFilters)[];
  return keys.every((key) => a[key] === b[key]);
}

/** The distinct values of a field across the rows, sorted, for a filter's choices. */
export function valuesOf(pulls: PullRequestSummary[], read: (pr: PullRequestSummary) => string[]): string[] {
  return [...new Set(pulls.flatMap(read))].sort((a, b) => a.localeCompare(b));
}

export const CHECKS_FILTER: { value: NonNullable<PrListFilters['checks']>; label: string }[] = [
  { value: PrChecks.Failed, label: 'Failing' },
  { value: PrChecks.Running, label: 'Running' },
  { value: PrChecks.Passed, label: 'Passed' },
  { value: PrChecks.None, label: 'No checks' },
];

export const REVIEW_FILTER: { value: NonNullable<PrListFilters['review']>; label: string }[] = [
  { value: 'none', label: 'Not reviewed' },
  { value: 'approved', label: 'Approved' },
  { value: 'changes_requested', label: 'Changes requested' },
];
