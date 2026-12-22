import {
  GitHost,
  PrChecks,
  type PrListFilters,
  PrListGroup,
  PrReviewState,
  PrState,
  PrWhose,
  type PullRequestSummary,
  prListFiltersSchema,
} from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { item } from '../components/ui/item';
import { useDeletePullRequestView, usePullRequestViews, useSavePullRequestView } from '../lib/pr-host-queries';
import { usePullRequests, useRefreshPullRequests } from '../lib/queries';
import { useStored } from '../lib/remember';
import { ascending } from '../lib/sort';
import { ago } from '../monitor/scan-scope';
import { FilterTabs, ListGroup, SearchField, useFolded } from './list-parts';
import {
  CHECKS_FILTER,
  extraCount,
  filterPulls,
  NO_FILTERS,
  projectKey,
  REVIEW_FILTER,
  sameFilters,
  valuesOf,
} from './pr-list-filters';

type Pull = { repoId: string; number: number };

/** Hosts whose pull requests open in the console; GitLab's are listed and open on GitLab. */
const OPENS_HERE: GitHost[] = [GitHost.Github, GitHost.Bitbucket];

const ANY = 'any';

const CHECKS: Record<PrChecks, string> = {
  [PrChecks.None]: '',
  [PrChecks.Running]: '◐',
  [PrChecks.Passed]: '✓',
  [PrChecks.Failed]: '✕',
};

const CHECKS_TONE: Record<PrChecks, string> = {
  [PrChecks.None]: '',
  [PrChecks.Running]: 'text-warn',
  [PrChecks.Passed]: 'text-ok',
  [PrChecks.Failed]: 'text-accent-700',
};

const CHECKS_TIP: Record<PrChecks, string> = {
  [PrChecks.None]: '',
  [PrChecks.Running]: 'CI checks are still running on the newest commit',
  [PrChecks.Passed]: 'Every CI check passed on the newest commit',
  [PrChecks.Failed]: 'At least one CI check failed on the newest commit',
};

const REVIEWS: Record<PrReviewState, string> = {
  [PrReviewState.None]: '',
  [PrReviewState.Approved]: 'approved',
  [PrReviewState.ChangesRequested]: 'changes',
};

/** What the operator does next with a pull request, most urgent first. */
type Next = 'changes' | 'failing' | 'review' | 'waiting' | 'ready' | 'done';

const NEXT_ORDER: Next[] = ['changes', 'failing', 'review', 'waiting', 'ready', 'done'];

const NEXT_LABEL: Record<Next, string> = {
  changes: 'Changes requested',
  failing: 'Checks failing',
  review: 'To review',
  waiting: 'Waiting on review',
  ready: 'Ready to merge',
  done: 'Merged or closed',
};

const NEXT_DOT: Record<Next, string> = {
  changes: 'bg-accent',
  failing: 'bg-accent',
  review: 'bg-warn',
  waiting: 'bg-neutral-400',
  ready: 'bg-ok',
  done: 'bg-neutral-300',
};

function nextFor(pr: PullRequestSummary): Next {
  if (pr.state !== PrState.Open) return 'done';
  if (pr.review_state === PrReviewState.ChangesRequested) return 'changes';
  if (pr.checks === PrChecks.Failed) return 'failing';
  if (pr.review_state === PrReviewState.Approved || pr.approved_by.length > 0) return 'ready';
  return pr.is_mine ? 'waiting' : 'review';
}

/** `value`, once it has stood still for `ms`: a number typed in the search asks the Git host, so keystrokes wait. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/** The repository's own name: `name` of `owner/name`. */
const shortName = (slug: string) => slug.slice(slug.lastIndexOf('/') + 1);

function PullRow({
  pr,
  selected,
  onSelect,
}: {
  pr: PullRequestSummary;
  selected: Pull | null;
  onSelect: (pull: Pull) => void;
}) {
  const repoId = pr.repo_id;
  const here = repoId !== null && OPENS_HERE.includes(pr.host);
  const active = here && selected?.repoId === repoId && selected.number === pr.number;
  const approved = pr.approved_by.length > 0;
  const body = (
    <>
      <span className="flex w-full items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{pr.title}</span>
        <span
          className="flex-none text-[11px] font-normal text-neutral-600 tabular-nums"
          title={`Opened ${new Date(pr.opened_at).toLocaleString()}`}
        >
          {ago(pr.opened_at)}
        </span>
        {!here && (
          <span aria-hidden className="-ml-1 flex-none text-[11px] font-normal text-neutral-600">
            ↗
          </span>
        )}
      </span>
      <span className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-neutral-600">
        <span className="min-w-0 flex-1 truncate">
          <span className="font-mono text-neutral-800">#{pr.number}</span>{' '}
          <span title={pr.slug} className="font-mono">
            {shortName(pr.slug)}
          </span>
          {' · '}
          {pr.author}
        </span>
        {pr.state !== PrState.Open && <span className="flex-none rounded-sm bg-neutral-200 px-1">{pr.state}</span>}
        {repoId === null && (
          <span
            className="flex-none"
            title="Not imported as a Repo: its pull requests open on the Git host. Import it in Repos to review them here."
          >
            not imported
          </span>
        )}
        {pr.by_agent && (
          <span
            title="A Session in the console worked on this branch"
            className="flex-none rounded-sm bg-neutral-200 px-1"
          >
            agent
          </span>
        )}
        {CHECKS[pr.checks] && (
          <span title={CHECKS_TIP[pr.checks]} className={`flex-none ${CHECKS_TONE[pr.checks]}`}>
            {CHECKS[pr.checks]}
          </span>
        )}
        {approved ? (
          <span title={`Approved by ${pr.approved_by.join(', ')}`} className="flex-none text-ok">
            approved
          </span>
        ) : (
          REVIEWS[pr.review_state] && (
            <span
              className={`flex-none ${pr.review_state === PrReviewState.ChangesRequested ? 'text-accent-700' : 'text-ok'}`}
            >
              {REVIEWS[pr.review_state]}
            </span>
          )
        )}
        {pr.comment_count > 0 && (
          <span title={`${pr.comment_count} comments`} className="flex flex-none items-center gap-0.5">
            <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden>
              <path
                d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
              />
            </svg>
            {pr.comment_count}
          </span>
        )}
      </span>
    </>
  );
  const look = `flex w-full flex-col gap-0.5 px-2.5 py-1.75 text-[13px] no-underline ${item(active)}`;
  return (
    <li>
      {here ? (
        <button
          type="button"
          aria-current={active}
          onClick={() => onSelect({ repoId, number: pr.number })}
          className={look}
        >
          {body}
        </button>
      ) : (
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          title={`Opens on ${pr.host} in a new tab: only imported GitHub and Bitbucket pull requests open in the console`}
          className={look}
        >
          {body}
        </a>
      )}
    </li>
  );
}

type Group = { key: string; label: string | null; dot: string; rows: PullRequestSummary[] };

/** The list's sections: by what to do next, by repository, or one list newest first. */
function groupsOf(rows: PullRequestSummary[], by: PrListGroup): Group[] {
  if (by === PrListGroup.None) {
    return [
      { key: 'all', label: null, dot: '', rows: [...rows].sort((a, b) => b.opened_at.localeCompare(a.opened_at)) },
    ];
  }
  if (by === PrListGroup.Repo) {
    const keys = ascending([...new Map(rows.map((pr) => [projectKey(pr), pr.slug])).entries()], ([, slug]) => slug);
    return keys.map(([key, slug]) => ({
      key: `repo:${key}`,
      label: slug,
      dot: 'bg-neutral-400',
      rows: rows.filter((pr) => projectKey(pr) === key),
    }));
  }
  return NEXT_ORDER.map((next) => ({
    key: next,
    label: NEXT_LABEL[next],
    dot: NEXT_DOT[next],
    rows: rows.filter((pr) => nextFor(pr) === next),
  })).filter((group) => group.rows.length > 0);
}

/** The filters past whose, search and repository, kept in this browser; a saved view sets them all. */
const extrasSchema = prListFiltersSchema.pick({
  author: true,
  label: true,
  review: true,
  checks: true,
  draft: true,
  base_branch: true,
  group: true,
});

type Extras = z.infer<typeof extrasSchema>;

const GROUP_LABEL: Record<PrListGroup, string> = {
  [PrListGroup.Next]: 'Next step',
  [PrListGroup.Repo]: 'Repository',
  [PrListGroup.None]: 'None',
};

export function PullRequestsPane({ selected, onSelect }: { selected: Pull | null; onSelect: (pull: Pull) => void }) {
  const [whose, setWhose] = useStored('workspace.pr-whose', z.enum(PrWhose), PrWhose.Mine);
  const mine = whose === PrWhose.Mine;
  const [q, setQ] = useStored('workspace.pr-search', z.string(), '');
  const [project, setProject] = useStored('workspace.pr-project', z.string(), ANY);
  const [extras, setExtras] = useStored('workspace.pr-filters', extrasSchema, extrasSchema.parse({}));
  const [showFilters, setShowFilters] = useState(() => extraCount({ ...NO_FILTERS, ...extras }) > 0);
  const settled = useSettled(q.trim(), 400);
  const pulls = usePullRequests({ mine, q: settled });
  const refresh = useRefreshPullRequests();
  const views = usePullRequestViews();
  const saveView = useSavePullRequestView();
  const deleteView = useDeletePullRequestView();
  const [isFolded, toggleFold] = useFolded('pr');

  const everything = pulls.data?.data ?? [];
  const projects = ascending(
    [...new Map(everything.map((pr) => [projectKey(pr), pr.slug])).entries()],
    ([, slug]) => slug,
  );
  const filters: PrListFilters = { whose, q, repo: project === ANY ? null : project, ...extras };
  const listed = filterPulls(everything, filters);
  const setFilters = (next: PrListFilters) => {
    const { whose: w, q: text, repo, ...rest } = next;
    setWhose(w);
    setQ(text);
    setProject(repo ?? ANY);
    setExtras(rest);
  };
  const setExtra = <K extends keyof Extras>(key: K, value: Extras[K]) => setExtras({ ...extras, [key]: value });
  const active = views.data?.find((view) => sameFilters(view.filters, filters)) ?? null;
  const extraOn = extraCount(filters);
  const choice = <K extends 'author' | 'label' | 'base_branch'>(key: K, label: string, values: string[]) =>
    (extras[key] !== null || values.length > 0) && (
      <Dropdown
        label={label}
        caption={label}
        variant="chip"
        opens="down"
        searchable
        value={extras[key] ?? ANY}
        options={[{ value: ANY, label: 'Any' }, ...values.map((value) => ({ value, label: value }))]}
        onChange={(value) => setExtra(key, value === ANY ? null : value)}
        listClassName="w-max min-w-44 max-w-md"
      />
    );

  return (
    <div className="pb-3">
      <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-divider bg-bg px-3 pt-0.5 pb-2">
        <div className="flex items-center gap-1.5">
          <SearchField
            label="Search pull requests"
            value={q}
            placeholder={mine ? '#, title or your email' : '#, title or author'}
            onChange={setQ}
          />
          <Button
            icon
            className="size-7.5 flex-none text-neutral-700 hover:text-text"
            aria-label="Refresh pull requests"
            title="Read the Git hosts again now. Otherwise they are read every 30 minutes."
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              aria-hidden
              className={refresh.isPending || pulls.isFetching ? 'animate-spin' : ''}
            >
              <path
                d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </Button>
        </div>
        {/^#?\d+$/.test(settled) && pulls.isFetching && (
          <div role="status" className="px-0.5 text-xs text-neutral-700">
            Asking the Git hosts for #{settled.replace('#', '')}…
          </div>
        )}
        <div className="flex items-center gap-1">
          <FilterTabs
            label="Whose pull requests"
            value={whose}
            onChange={setWhose}
            filters={[
              {
                value: PrWhose.Mine,
                label: 'Mine',
                title: 'Pull requests you opened, and the ones on a branch a Session worked on',
              },
              { value: PrWhose.Others, label: 'Others', title: 'Open pull requests other people opened, to review' },
              {
                value: PrWhose.All,
                label: 'All',
                title: 'Every open pull request in the repositories you can read on your connected Git hosts',
              },
            ]}
          />
          {(everything.length > 0 || project !== ANY) && (
            <Dropdown
              label="Filter by project"
              caption=""
              variant="chip"
              opens="down"
              align="right"
              searchable
              value={project}
              options={[
                { value: ANY, label: 'All projects', description: `${everything.length} pull requests` },
                ...projects.map(([key, slug]) => ({
                  value: key,
                  label: slug,
                  description: `${everything.filter((pr) => projectKey(pr) === key).length} pull requests`,
                })),
                // A saved view's repository with no pull request open now still reads as itself.
                ...(project !== ANY && !projects.some(([key]) => key === project)
                  ? [
                      {
                        value: project,
                        label: project.slice(project.indexOf(':') + 1),
                        description: 'No pull requests',
                      },
                    ]
                  : []),
              ]}
              onChange={setProject}
              className="ml-auto min-w-0"
              listClassName="w-max min-w-52 max-w-md"
            />
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Dropdown
            label="Saved view"
            caption="View"
            variant="chip"
            opens="down"
            searchable
            value={active?.id ?? ''}
            placeholder="None"
            options={(views.data ?? []).map((view) => ({ value: view.id, label: view.name }))}
            onChange={(id) => {
              const view = views.data?.find((one) => one.id === id);
              if (view) setFilters(view.filters);
            }}
            create={{
              label: (name) => `Save these filters as “${name}”`,
              describe: 'Whose, search, repository, the filters below and the grouping',
              onCreate: (name) => saveView.mutate({ name, filters }),
            }}
            listClassName="w-max min-w-56 max-w-md"
          />
          {active && (
            <Button
              icon
              variant="plain"
              className="size-6 flex-none text-xs text-neutral-700 hover:text-text"
              aria-label={`Delete view ${active.name}`}
              title={`Delete the saved view ${active.name}. The list keeps its filters.`}
              disabled={deleteView.isPending}
              onClick={() => deleteView.mutate(active.id)}
            >
              ✕
            </Button>
          )}
          <Button
            variant="plain"
            className={`ml-auto rounded-full px-2.5 py-1 text-xs ${extraOn > 0 ? 'font-semibold text-accent-700' : 'font-normal'}`}
            aria-expanded={showFilters}
            title="Filter by author, label, review, checks, draft and base branch"
            onClick={() => setShowFilters(!showFilters)}
          >
            Filters{extraOn > 0 && ` · ${extraOn}`}
          </Button>
          <Dropdown
            label="Group by"
            caption="Group"
            variant="chip"
            opens="down"
            align="right"
            value={extras.group}
            options={Object.values(PrListGroup).map((value) => ({ value, label: GROUP_LABEL[value] }))}
            onChange={(group) => setExtra('group', group)}
          />
        </div>
        {showFilters && (
          <fieldset aria-label="Filters" className="m-0 flex flex-wrap items-center gap-1 border-0 p-0">
            {choice(
              'author',
              'Author',
              valuesOf(everything, (pr) => [pr.author]),
            )}
            {choice(
              'label',
              'Label',
              valuesOf(everything, (pr) => pr.labels),
            )}
            <Dropdown
              label="Review"
              caption="Review"
              variant="chip"
              opens="down"
              value={extras.review ?? ANY}
              options={[{ value: ANY, label: 'Any' }, ...REVIEW_FILTER]}
              onChange={(value) => setExtra('review', value === ANY ? null : (value as Extras['review']))}
            />
            <Dropdown
              label="Checks"
              caption="Checks"
              variant="chip"
              opens="down"
              value={extras.checks ?? ANY}
              options={[{ value: ANY, label: 'Any' }, ...CHECKS_FILTER]}
              onChange={(value) => setExtra('checks', value === ANY ? null : (value as Extras['checks']))}
            />
            <Dropdown
              label="Draft"
              caption="Draft"
              variant="chip"
              opens="down"
              value={extras.draft === null ? ANY : extras.draft ? 'draft' : 'ready'}
              options={[
                { value: ANY, label: 'Any' },
                { value: 'ready', label: 'Ready for review' },
                { value: 'draft', label: 'Drafts' },
              ]}
              onChange={(value) => setExtra('draft', value === ANY ? null : value === 'draft')}
            />
            {choice(
              'base_branch',
              'Base',
              valuesOf(everything, (pr) => [pr.base_branch]),
            )}
            {extraOn > 0 && (
              <Button
                variant="plain"
                className="rounded-full px-2.5 py-1 text-xs font-normal text-accent-700"
                onClick={() => setExtras({ ...extrasSchema.parse({}), group: extras.group })}
              >
                Clear filters
              </Button>
            )}
          </fieldset>
        )}
      </div>
      {pulls.isPending ? (
        <Empty>Reading pull requests…</Empty>
      ) : pulls.isError ? (
        <Empty>Could not read pull requests: {pulls.error.message}</Empty>
      ) : (
        <>
          {pulls.data.meta.stale && (
            <div role="status" className="mx-3 mt-2 rounded-md bg-accent-100 px-3 py-2 text-xs text-accent-700">
              The Git host did not answer. Showing what was read at{' '}
              {pulls.data.meta.synced_at && new Date(pulls.data.meta.synced_at).toLocaleTimeString()}.
            </div>
          )}
          {everything.length === 0 ? (
            <Empty>
              {settled !== ''
                ? `No ${mine ? 'pull requests of yours' : 'pull requests'} match “${settled}”.`
                : mine
                  ? 'No open pull requests of yours.'
                  : 'No open pull requests.'}
            </Empty>
          ) : listed.length === 0 ? (
            <Empty>No pull request in this view.</Empty>
          ) : (
            groupsOf(listed, extras.group).map((group) =>
              group.label === null ? (
                <ul key="all" className="m-0 list-none p-0">
                  {group.rows.map((pr) => (
                    <PullRow key={`${projectKey(pr)}#${pr.number}`} pr={pr} selected={selected} onSelect={onSelect} />
                  ))}
                </ul>
              ) : (
                <ListGroup
                  key={group.key}
                  label={group.label}
                  count={group.rows.length}
                  dot={group.dot}
                  folded={isFolded(group.key)}
                  onToggle={() => toggleFold(group.key)}
                >
                  {group.rows.map((pr) => (
                    <PullRow key={`${projectKey(pr)}#${pr.number}`} pr={pr} selected={selected} onSelect={onSelect} />
                  ))}
                </ListGroup>
              ),
            )
          )}
        </>
      )}
    </div>
  );
}
