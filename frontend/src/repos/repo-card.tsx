import { RemovedRepoSessions, type Repo } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { BranchIcon, TrashIcon } from '../components/ui/icons';
import { useRemoveRepo } from '../lib/queries';
import { RepoIssueTracker } from './issue-tracker';
import { ProjectFileLine, RepoAvatar } from './project-file-panel';
import { RepoDefaultModel } from './repo-default-model';
import { tidyPath } from './tidy-path';

const sessionsOf = (count: number) => (count === 0 ? 'No Sessions' : count === 1 ? '1 Session' : `${count} Sessions`);

/** One imported Repo as a card: its host, folder and branch, what needs attention, and Remove, which asks first. */
export function RepoCard({ repo }: { repo: Repo }) {
  const remove = useRemoveRepo();
  const [confirming, setConfirming] = useState(false);
  return (
    <li
      aria-label={repo.name}
      className={`group relative flex gap-3.5 rounded-xl border p-4 transition-[border-color,box-shadow] ${
        confirming ? 'border-accent/30 bg-accent-100' : 'border-line bg-card hover:border-divider hover:shadow-sm'
      }`}
    >
      <RepoAvatar repo={repo} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2.5 pr-8">
          <strong className="truncate font-mono text-[13px]">{repo.name}</strong>
          <span className="flex-none rounded-full bg-neutral-200 px-2 py-px text-xs text-neutral-700">{repo.host}</span>
        </div>
        <div className="truncate font-mono text-xs text-neutral-700" title={repo.path}>
          {tidyPath(repo.path)}
        </div>
        {confirming ? (
          <div className="flex flex-col gap-2.5 text-xs">
            <span>
              {repo.session_count > 0
                ? `Remove from the list? It has ${repo.session_count} ${repo.session_count === 1 ? 'Session' : 'Sessions'}. Kept ones come back when you import this folder again.`
                : 'Remove from the list?'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {repo.session_count > 0 ? (
                <>
                  <Button
                    variant="primary"
                    className="px-2.5 py-1 text-xs"
                    title="Hide the Sessions with the Repo. They come back if you import this folder again."
                    disabled={remove.isPending}
                    onClick={() => remove.mutate({ id: repo.id, sessions: RemovedRepoSessions.Keep })}
                  >
                    Keep Sessions
                  </Button>
                  <Button
                    className="px-2.5 py-1 text-xs"
                    title="Delete the Sessions and their conversations for good. The folder on disk stays as it is."
                    disabled={remove.isPending}
                    onClick={() => remove.mutate({ id: repo.id, sessions: RemovedRepoSessions.Delete })}
                  >
                    Delete Sessions
                  </Button>
                </>
              ) : (
                <Button
                  variant="primary"
                  className="px-2.5 py-1 text-xs"
                  disabled={remove.isPending}
                  onClick={() => remove.mutate({ id: repo.id })}
                >
                  Remove
                </Button>
              )}
              <Button variant="plain" className="px-2.5 py-1 text-xs" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 text-xs">
            {repo.missing ? (
              <span className="rounded-full bg-accent-100 px-2 py-px font-semibold text-accent-700">
                folder missing
              </span>
            ) : (
              <span
                className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md bg-neutral-200 px-2 py-px font-mono text-[11px] text-neutral-700"
                title={`branch ${repo.branch ?? '?'}`}
              >
                <BranchIcon />
                <span className="truncate">{repo.branch ?? '?'}</span>
              </span>
            )}
            {repo.dirty && (
              <span className="flex-none rounded-full bg-warn/15 px-2 py-px font-semibold text-warn">
                uncommitted changes
              </span>
            )}
            <span className="ml-auto flex-none text-neutral-700">{sessionsOf(repo.session_count)}</span>
          </div>
        )}
        {!confirming && <RepoIssueTracker repo={repo} />}
        {!confirming && !repo.missing && <RepoDefaultModel repo={repo} />}
        {!repo.missing && !confirming && <ProjectFileLine repo={repo} />}
        {repo.missing && !confirming && (
          <div className="text-xs text-accent-700">This folder is gone from the machine.</div>
        )}
        {repo.origin_slug && !confirming && (
          <div className="text-xs text-neutral-700">
            The Git host now calls this <span className="font-mono">{repo.remote_slug}</span>. The folder's origin still
            says <span className="font-mono">{repo.origin_slug}</span>.
          </div>
        )}
        {remove.error && (
          <div role="alert" className="text-xs text-accent-700">
            {remove.error.message}
          </div>
        )}
      </div>
      {!confirming && (
        <button
          type="button"
          aria-label="Remove"
          title="Take this Repo off the console. The folder on disk and its git history stay as they are. Asks first."
          onClick={() => setConfirming(true)}
          className="absolute top-3 right-3 inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-transparent bg-transparent text-neutral-700 opacity-0 transition-[opacity,background-color,color] hover:bg-neutral-200 hover:text-accent-700 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"
        >
          <TrashIcon />
        </button>
      )}
    </li>
  );
}
