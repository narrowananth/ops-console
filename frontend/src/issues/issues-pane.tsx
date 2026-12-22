import { ISSUE_TRACKER_LABELS, type Issue, IssueState } from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { item } from '../components/ui/item';
import { type IssueFilters, useIssueLabels, useIssues } from '../lib/issue-queries';
import { useRepos } from '../lib/queries';
import { useStored } from '../lib/remember';
import { ascending } from '../lib/sort';
import { ago } from '../monitor/scan-scope';
import { FilterTabs, SearchField } from '../workspace/list-parts';
import { IssueStateMark, TrackerTrouble } from './issue-parts';

const ANY = '';

/** `value`, once it has stood still for `ms`: each search asks the tracker, so keystrokes wait. */
function useSettled(value: string, ms: number): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

function IssueRow({ issue, active, onSelect }: { issue: Issue; active: boolean; onSelect: () => void }) {
  return (
    <li>
      <button
        type="button"
        aria-current={active}
        onClick={onSelect}
        className={`flex w-full flex-col gap-0.5 px-2.5 py-1.75 text-left text-[13px] ${item(active)}`}
      >
        <span className="flex w-full items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">{issue.title}</span>
          <span
            className="flex-none text-[11px] font-normal text-neutral-600 tabular-nums"
            title={`Updated ${new Date(issue.updated_at).toLocaleString()}`}
          >
            {ago(issue.updated_at)}
          </span>
        </span>
        <span className="flex w-full min-w-0 items-center gap-1.5 text-[11px] text-neutral-600">
          <span className="flex-none font-mono text-neutral-800">{issue.ref}</span>
          <span className="min-w-0 flex-1 truncate">
            {issue.labels.join(', ')}
            {issue.labels.length > 0 && issue.assignees.length > 0 && ' · '}
            {issue.assignees.length > 0 && `→ ${issue.assignees.join(', ')}`}
          </span>
          {issue.state === IssueState.Closed && <IssueStateMark state={issue.state} />}
          {issue.comment_count !== null && issue.comment_count > 0 && (
            <span title={`${issue.comment_count} comments`} className="flex flex-none items-center gap-0.5">
              <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden>
                <path
                  d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
              </svg>
              {issue.comment_count}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

/** The Issues page's list: a Repo's issues on its tracker, with the state, search, label and Mine filters. */
export function IssuesPane({
  repoId,
  selected,
  onRepo,
  onSelect,
  onNew,
}: {
  repoId: string | null;
  selected: string | null;
  onRepo: (repoId: string) => void;
  onSelect: (key: string) => void;
  onNew: () => void;
}) {
  const repos = ascending(useRepos().data?.data ?? [], (repo) => repo.name);
  const [state, setState] = useStored('issues.state', z.enum(['open', 'closed', 'all']), 'open');
  const [mine, setMine] = useStored('issues.mine', z.boolean(), false);
  const [label, setLabel] = useState<string>(ANY);
  const [q, setQ] = useState('');
  const settled = useSettled(q.trim(), 400);
  const filters: IssueFilters = { state, q: settled, label: label === ANY ? null : label, mine };
  const issues = useIssues(repoId, filters);
  const labels = useIssueLabels(repoId);
  // A label of another Repo is not this one's filter.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new Repo clears the label
  useEffect(() => setLabel(ANY), [repoId]);
  const listed = issues.data?.pages.flatMap((page) => page.data) ?? [];
  const tracker = issues.data?.pages[0]?.meta.tracker;

  return (
    <div className="pb-3">
      <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-divider bg-bg px-3 pt-0.5 pb-2">
        <div className="flex items-center gap-1.5">
          <Dropdown
            label="Repo"
            caption=""
            searchable
            compact
            value={repoId ?? ''}
            placeholder="Pick a Repo"
            options={repos.map((repo) => ({ value: repo.id, label: repo.name, description: repo.remote_slug ?? '' }))}
            onChange={onRepo}
            className="min-w-0 flex-1"
          />
          <Button
            variant="primary"
            className="flex-none px-2.5 py-1 text-xs"
            disabled={repoId === null || issues.isError}
            title="File a new issue on the Repo's tracker, from one of its templates or blank"
            onClick={onNew}
          >
            New issue
          </Button>
        </div>
        <SearchField label="Search issues" value={q} placeholder="Words, #12, OPS-7 or sc-3" onChange={setQ} />
        <div className="flex flex-wrap items-center gap-1">
          <FilterTabs
            label="Issue state"
            value={state}
            onChange={setState}
            filters={[
              { value: 'open', label: 'Open', title: 'Issues that still want work' },
              { value: 'closed', label: 'Closed', title: 'Issues done or dropped' },
              { value: 'all', label: 'All', title: 'Open and closed issues' },
            ]}
          />
          <button
            type="button"
            aria-pressed={mine}
            title="Only issues assigned to you on the tracker"
            onClick={() => setMine(!mine)}
            className={`flex flex-none cursor-pointer items-center rounded-md border-0 px-2.5 py-1 text-xs ${mine ? 'bg-card font-semibold text-text shadow-sm' : 'bg-transparent text-neutral-700 hover:bg-neutral-200 hover:text-text'}`}
          >
            Mine
          </button>
          {(labels.data?.length ?? 0) > 0 && (
            <Dropdown
              label="Filter by label"
              caption=""
              variant="chip"
              opens="down"
              align="right"
              searchable
              value={label}
              options={[
                { value: ANY, label: 'Any label' },
                ...(labels.data ?? []).map((name) => ({ value: name, label: name })),
              ]}
              onChange={setLabel}
              className="ml-auto min-w-0"
              listClassName="w-60"
            />
          )}
        </div>
      </div>
      {repoId === null ? (
        <Empty>{repos.length === 0 ? 'Add a Repo in Repos to see its issues.' : 'Pick a Repo.'}</Empty>
      ) : issues.isPending ? (
        <Empty>Reading issues…</Empty>
      ) : issues.isError ? (
        <TrackerTrouble repoId={repoId} error={issues.error} />
      ) : listed.length === 0 ? (
        <Empty>{settled !== '' ? `No issue matches “${settled}”.` : 'No issues in this view.'}</Empty>
      ) : (
        <>
          {tracker && (
            <div className="px-5 pt-2 text-[11px] text-neutral-600">From {ISSUE_TRACKER_LABELS[tracker]}</div>
          )}
          <ul aria-label="Issues" className="m-0 list-none px-2 pt-1">
            {listed.map((issue) => (
              <IssueRow
                key={issue.key}
                issue={issue}
                active={selected === issue.key}
                onSelect={() => onSelect(issue.key)}
              />
            ))}
          </ul>
          {issues.hasNextPage && (
            <div className="flex justify-center pt-2">
              <Button
                className="px-3 py-1 text-xs"
                disabled={issues.isFetchingNextPage}
                onClick={() => void issues.fetchNextPage()}
              >
                {issues.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
