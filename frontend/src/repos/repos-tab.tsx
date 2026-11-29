import type { Repo } from '@ops-console/shared';
import { useState } from 'react';
import { Empty } from '../components/ui/empty';
import { Segmented } from '../components/ui/segmented';
import { useRepos } from '../lib/queries';
import { ascending } from '../lib/sort';
import { AddRepo } from './add-repo';
import { RepoCard } from './repo-card';

type Show = 'all' | 'attention';

/** A Repo that wants a look: changes not committed, or a folder that is gone. */
const needsAttention = (repo: Repo) => repo.dirty || repo.missing;

/** Every word of `needle` sits in the Repo's name, folder or branch, in any case. */
function matches(repo: Repo, needle: string): boolean {
  const text = `${repo.name}\n${repo.path}\n${repo.branch ?? ''}`.toLowerCase();
  return needle.split(/\s+/).every((word) => text.includes(word));
}

export function ReposTab() {
  const repos = useRepos();
  const [query, setQuery] = useState('');
  const [show, setShow] = useState<Show>('all');
  const all = repos.data?.data ?? [];
  const attention = all.filter(needsAttention).length;
  const needle = query.trim().toLowerCase();
  const listed = ascending(all, (repo) => repo.name).filter(
    (repo) => (show === 'all' || needsAttention(repo)) && (needle === '' || matches(repo, needle)),
  );

  return (
    <div>
      <AddRepo />
      {repos.isPending ? (
        <Empty>Reading repos…</Empty>
      ) : repos.isError ? (
        <Empty>Could not read repos: {repos.error.message}</Empty>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-b border-line px-6 py-4">
            <h2 className="m-0 flex items-center gap-2.5 text-[15px] font-extrabold tracking-tight">
              Imported repos
              <span className="rounded-full bg-neutral-200 px-2 py-px font-mono text-[11px] font-semibold text-neutral-700">
                {all.length}
              </span>
            </h2>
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
          {all.length === 0 ? (
            <Empty>No repos yet. Add one above.</Empty>
          ) : listed.length === 0 ? (
            <Empty>{needle !== '' ? `No repos match “${query.trim()}”.` : 'No repo needs attention.'}</Empty>
          ) : (
            <div className="@container">
              <ul className="m-0 grid list-none grid-cols-1 gap-3 p-6 @2xl:grid-cols-2 @4xl:grid-cols-3">
                {listed.map((repo) => (
                  <RepoCard key={repo.id} repo={repo} />
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
