import { GitHost, RemovedRepoSessions, type Repo } from '@ops-console/shared';
import { useRef, useState } from 'react';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { BranchIcon, EyeOffIcon, MoreIcon, PinIcon, TrashIcon } from '../components/ui/icons';
import { usePublishRepo } from '../lib/git-queries';
import { useRemoveRepo } from '../lib/queries';
import { RepoIssueTracker } from './issue-tracker';
import { ProjectFileLine, RepoAvatar } from './project-file-panel';
import { RepoBadge } from './repo-badge';
import { RepoDefaultModel } from './repo-default-model';
import { RepoSettingsDialog } from './repo-settings-dialog';
import { tidyPath } from './tidy-path';

/** A local Repo with no Git host may be published to GitHub; one with an origin elsewhere is refused with why. */
const publishable = (repo: Repo) => repo.host === GitHost.Local && repo.remote_slug === null && !repo.missing;

/** Publish: a private GitHub repository through the operator's CLI, named as typed, set as origin and pushed. */
function PublishDialog({ repo, onClose }: { repo: Repo; onClose: () => void }) {
  const publish = usePublishRepo();
  const [name, setName] = useState(repo.name);
  const field = useRef<HTMLInputElement>(null);
  return (
    <ConfirmDialog
      title={`Publish ${repo.name} to GitHub`}
      action="Publish"
      pending={publish.isPending}
      disabled={!/^[A-Za-z0-9._-]+$/.test(name.trim())}
      error={publish.error?.message ?? null}
      initialFocus={field}
      onConfirm={() => publish.mutate({ id: repo.id, name: name.trim() }, { onSuccess: onClose })}
      onCancel={onClose}
    >
      <p className="m-0 mb-2">
        Makes a private repository on your GitHub account with the GitHub CLI, sets it as origin and pushes the current
        branch.
      </p>
      <label className="flex flex-col gap-1 text-xs">
        Repository name
        <input
          ref={field}
          value={name}
          onChange={(event) => setName(event.target.value)}
          className="rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-[13px] text-text outline-none focus:border-accent-400"
        />
      </label>
    </ConfirmDialog>
  );
}

const sessionsOf = (count: number) => (count === 0 ? 'No Sessions' : count === 1 ? '1 Session' : `${count} Sessions`);

/** One imported Repo as a card: its host, folder and branch, what needs attention, and Remove, which asks first. */
export function RepoCard({ repo }: { repo: Repo }) {
  const remove = useRemoveRepo();
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState(false);
  const [publishing, setPublishing] = useState(false);
  return (
    <li
      aria-label={repo.name}
      className={`group relative flex gap-3.5 rounded-xl border p-4 transition-[border-color,box-shadow] ${
        confirming ? 'border-accent/30 bg-accent-100' : 'border-line bg-card hover:border-divider hover:shadow-sm'
      }`}
    >
      {repo.icon !== null || repo.color !== null ? <RepoBadge repo={repo} size="lg" /> : <RepoAvatar repo={repo} />}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 items-center gap-2.5 pr-16">
          <strong className="truncate font-mono text-[13px]">{repo.name}</strong>
          <span className="flex-none rounded-full bg-neutral-200 px-2 py-px text-xs text-neutral-700">{repo.host}</span>
          {repo.pinned_at !== null && (
            <span className="flex-none text-neutral-700" title="Pinned: listed first">
              <PinIcon filled />
            </span>
          )}
          {repo.hidden_at !== null && (
            <span
              className="flex flex-none items-center gap-1 rounded-full bg-neutral-200 px-2 py-px text-xs text-neutral-700"
              title="Hidden from New Session and the Repo filter"
            >
              <EyeOffIcon /> hidden
            </span>
          )}
          {repo.auto_pull && (
            <span
              className="flex-none rounded-full bg-neutral-200 px-2 py-px text-xs text-neutral-700"
              title="Auto-pull is on"
            >
              auto-pull
            </span>
          )}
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
        {!confirming && publishable(repo) && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-neutral-700">No Git host yet.</span>
            <button
              type="button"
              className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent underline-offset-2 hover:underline"
              onClick={() => setPublishing(true)}
            >
              Publish to GitHub
            </button>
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
      {editing && <RepoSettingsDialog repo={repo} onClose={() => setEditing(false)} />}
      {publishing && <PublishDialog repo={repo} onClose={() => setPublishing(false)} />}
      {!confirming && (
        <button
          type="button"
          aria-label={`${repo.name} settings`}
          title="Name, colour, icon, pin, hide, Repo group, Auto-pull and New Session defaults"
          onClick={() => setEditing(true)}
          className="absolute top-3 right-11 inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-transparent bg-transparent text-neutral-700 hover:bg-neutral-200 hover:text-text"
        >
          <MoreIcon />
        </button>
      )}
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
