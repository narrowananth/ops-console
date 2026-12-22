import type { Repo } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { useUi } from '../app/ui-store';
import { groupRuns } from '../components/ui/dropdown';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { cardColumns } from '../lib/card-columns';
import { useRepos } from '../lib/queries';
import { useRepoOrder } from '../settings/general-preferences';
import { AddRepo } from './add-repo';
import { RepoCard } from './repo-card';
import { groupHeading, inRepoOrder } from './repo-order';
import { RepoSettingsDialog } from './repo-settings-dialog';

type Show = 'all' | 'attention';

/** A Repo that wants a look: changes not committed, or a folder that is gone. */
const needsAttention = (repo: Repo) => repo.dirty || repo.missing;

/** Every word of `needle` sits in the Repo's name, folder or branch, in any case. */
function matches(repo: Repo, needle: string): boolean {
  const text = `${repo.name}\n${repo.path}\n${repo.branch ?? ''}`.toLowerCase();
  return needle.split(/\s+/).every((word) => text.includes(word));
}

export function ReposTab() {
  const { collapsed } = useUi();
  const repos = useRepos();
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  // Held here, not in the card: a new Repo group remounts the card under another heading.
  const [settingsOf, setSettingsOf] = useState<string | null>(null);
  const all = repos.data?.data ?? [];
  const [order] = useRepoOrder();
  const settingsRepo = all.find((repo) => repo.id === settingsOf) ?? null;
  const attention = all.filter(needsAttention).length;
  const needle = query.trim().toLowerCase();
  // Repo groups as headings, pinned Repos first in each.
  const listed = inRepoOrder(all, order).filter(
    (repo) => (show === 'all' || needsAttention(repo)) && (needle === '' || matches(repo, needle)),
  );

  return (
    // No card around the page: each section sits on the page as Integrations and Connections do, and only the items are cards.
    <div className="flex w-full flex-col gap-8 self-start px-8 py-6">
      <AddRepo />
      <section aria-label="Imported repos" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="m-0 flex items-center gap-2.5 text-[15px] font-extrabold tracking-tight">
              Imported repos
              <span className="rounded-full bg-neutral-200 px-2 py-px font-mono text-[11px] font-semibold text-neutral-700">
                {all.length}
              </span>
            </h2>
            <p className="m-0 text-xs text-neutral-700">Sessions run in these folders, on their branches</p>
          </div>
          <span className="flex-1" />
          {all.length > 0 && (
            <>
              <input
                type="search"
                aria-label="Filter repos"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Filter by name, path or branch"
                className="w-64 rounded-lg border border-line bg-card px-3 py-1.5 text-xs text-text outline-none focus:border-accent-400"
              />
              <Segmented<Show>
                label="Show"
                hideLabel
                value={show}
                onChange={setShow}
                options={[
                  { value: 'all', label: `All ${all.length}` },
                  {
                    value: 'attention',
                    label: `Needs attention ${attention}`,
                    title: 'Changes not committed, or a folder that is gone',
                  },
                ]}
              />
            </>
          )}
        </div>
        {repos.isPending ? (
          <Note>Reading repos…</Note>
        ) : repos.isError ? (
          <Note>Could not read repos: {repos.error.message}</Note>
        ) : all.length === 0 ? (
          <Note>No repos yet. Add one above.</Note>
        ) : listed.length === 0 ? (
          <Note>{needle !== '' ? `No repos match “${query.trim()}”.` : 'No repo needs attention.'}</Note>
        ) : (
          <div className="@container flex flex-col gap-5">
            {groupRuns(listed.map((repo) => ({ repo, group: groupHeading(repo, all) }))).map((run) => (
              <section
                key={run.group ?? 'all'}
                aria-label={run.group ? `Repo group ${run.group}` : undefined}
                className="flex flex-col gap-2"
              >
                {run.group && (
                  <h3 className="m-0 text-xs font-semibold tracking-wide text-neutral-700 uppercase">{run.group}</h3>
                )}
                <ul className={`m-0 grid list-none grid-cols-1 gap-3 p-0 ${cardColumns(collapsed)}`}>
                  {run.options.map(({ repo }) => (
                    <RepoCard key={repo.id} repo={repo} onSettings={() => setSettingsOf(repo.id)} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </section>
      {settingsRepo && <RepoSettingsDialog repo={settingsRepo} onClose={() => setSettingsOf(null)} />}
    </div>
  );
}

/** A line of status where the list would be, in a card so it does not float on the page. */
function Note({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-card">
      <Empty>{children}</Empty>
    </div>
  );
}
