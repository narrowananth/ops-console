import { PrFixKind, PrMergeState, type PullRequestDetail } from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button, Spinner } from '../components/ui/button';
import { DiffLines, DiffStat } from '../components/ui/diff';
import { useCommitDiff, useStartPrFix } from '../lib/pr-host-queries';
import { ago } from '../monitor/scan-scope';
import { sessionPath } from './links';
import { Avatar } from './pr-meta';

/** A commit that brought the base into the branch, as Git and the hosts word it. */
const fromBase = (message: string, base: string) =>
  /^merged? (remote-tracking )?(branch )?/i.test(message) && message.includes(base);

/**
 * The branch's commits, newest first, on a timeline: Changes opens what one commit changed under it, a hash copies, its
 * arrow opens it on the host.
 */
export function PrCommits({ pr }: { pr: PullRequestDetail }) {
  const newest = [...pr.commits].reverse();
  const [copied, setCopied] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => {
    if (copied === null) return;
    const timer = setTimeout(() => setCopied(null), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  if (newest.length === 0) return <p className="m-0 text-[13px] text-neutral-700">The Git host lists no commits.</p>;
  const copy = (sha: string) => {
    void navigator.clipboard?.writeText(sha).then(() => setCopied(sha));
  };
  return (
    <section aria-label="Commits" className="flex flex-col gap-2">
      <div className="flex items-baseline gap-2 px-0.5">
        <h3 className="m-0 text-[15px]">Commits</h3>
        <span className="text-xs text-neutral-700">
          {newest.length} on {pr.branch} that {pr.base_branch} lacks
        </span>
      </div>
      <ol className="relative m-0 flex list-none flex-col gap-2 p-0 pl-6.5 before:absolute before:top-2 before:bottom-2 before:left-2.75 before:w-0.5 before:rounded-full before:bg-line">
        {newest.map((commit) => {
          const merge = fromBase(commit.message, pr.base_branch);
          return (
            <li
              key={commit.sha}
              className={`relative flex flex-wrap items-center gap-3 rounded-xl border border-line bg-card px-3.5 py-2.5 shadow-sm before:absolute before:top-1/2 before:-left-5.25 before:size-2.5 before:-translate-y-1/2 before:rounded-full before:border-2 before:bg-card hover:shadow-md motion-safe:transition-[box-shadow,transform] motion-safe:hover:translate-x-0.5 ${
                merge ? 'opacity-70 before:border-dashed before:border-neutral-500' : 'before:border-neutral-600'
              }`}
            >
              <Avatar name={commit.author} size="sm" />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] font-semibold" title={commit.message}>
                  {commit.message}
                </span>
                <span className="text-xs text-neutral-700">
                  {commit.author} ·{' '}
                  <span title={new Date(commit.created_at).toLocaleString()}>{ago(commit.created_at)}</span>
                  {merge && ` · merge from ${pr.base_branch}`}
                </span>
              </span>
              <button
                type="button"
                aria-expanded={opened === commit.sha}
                aria-label={`Changes in ${commit.sha.slice(0, 7)}`}
                title="What this commit alone changed"
                onClick={() => setOpened(opened === commit.sha ? null : commit.sha)}
                className="flex-none cursor-pointer rounded-md border border-divider bg-card px-2 py-0.5 text-xs text-text hover:bg-neutral-200"
              >
                Changes
              </button>
              <button
                type="button"
                title={`Copy ${commit.sha}`}
                onClick={() => copy(commit.sha)}
                className="flex-none cursor-pointer rounded-md border border-divider bg-neutral-100 px-2 py-0.5 font-mono text-xs text-text hover:bg-neutral-200"
              >
                {copied === commit.sha ? 'Copied' : commit.sha.slice(0, 7)}
              </button>
              {commit.url && (
                <a
                  href={commit.url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${commit.sha.slice(0, 7)} on ${pr.host}`}
                  title={`Open ${commit.sha} on ${pr.host}`}
                  className="flex-none rounded-md px-1 text-xs text-neutral-700 no-underline hover:bg-neutral-200 hover:text-text"
                >
                  ↗
                </a>
              )}
              {opened === commit.sha && <CommitChanges pr={pr} sha={commit.sha} />}
            </li>
          );
        })}
      </ol>
      <output aria-live="polite" className="sr-only">
        {copied ? `Copied ${copied.slice(0, 7)}` : ''}
      </output>
    </section>
  );
}

/** One commit's files and their diffs, under its row on the timeline. */
function CommitChanges({ pr, sha }: { pr: PullRequestDetail; sha: string }) {
  const diff = useCommitDiff(pr.repo_id, pr.number, sha, true);
  return (
    <section aria-label={`Changes in ${sha.slice(0, 7)}`} className="flex w-full flex-col gap-2">
      {diff.isPending && <p className="m-0 text-xs text-neutral-700">Reading the commit…</p>}
      {diff.isError && (
        <p role="alert" className="m-0 text-xs text-warn">
          Could not read the commit: {diff.error.message}
        </p>
      )}
      {diff.data?.files.length === 0 && <p className="m-0 text-xs text-neutral-700">This commit changed no files.</p>}
      {diff.data?.files.map((file) => (
        <div key={file.name} className="overflow-hidden rounded-lg border border-line">
          <div className="flex items-center gap-2 border-b border-line bg-neutral-100 px-3 py-1.5 font-mono text-xs">
            <span className="min-w-0 flex-1 truncate">{file.name}</span>
            <DiffStat additions={file.additions} deletions={file.deletions} />
          </div>
          <DiffLines lines={file.lines} path={file.name} />
        </div>
      ))}
    </section>
  );
}

/** Which files conflict with the base and how to resolve them; shown only when some do. */
export function ConflictBanner({ pr, onOpenFile }: { pr: PullRequestDetail; onOpenFile: (name: string) => void }) {
  const check = pr.conflicts;
  const fix = useStartPrFix(pr.repo_id, pr.number);
  const navigate = useNavigate();
  if (check?.state !== PrMergeState.Conflict) return null;
  const inDiff = new Set(pr.files.map((file) => file.name));
  return (
    <section
      aria-label="Merge conflicts"
      id="pr-conflicts"
      className="scroll-mt-3 overflow-hidden rounded-xl border border-accent-200 bg-card shadow-sm"
    >
      <div className="flex items-start gap-2.5 bg-accent-100 px-4 py-3">
        <span aria-hidden className="mt-px text-accent-700">
          ⚠
        </span>
        <div className="flex flex-col gap-0.5">
          <strong className="text-[13px] text-accent-900">This pull request has conflicts</strong>
          <span className="text-xs text-accent-800">
            {pr.branch} and {pr.base_branch} changed the same lines in {check.files.length}{' '}
            {check.files.length === 1 ? 'file' : 'files'}. It cannot merge until they are resolved on {pr.branch}.
          </span>
          {fix.error && (
            <span role="alert" className="text-xs text-warn">
              {fix.error.message}
            </span>
          )}
        </div>
        <Button
          className="ml-auto flex-none px-3 py-1.5 text-xs"
          disabled={fix.isPending}
          title={`Open a Session on ${pr.branch} that merges ${pr.base_branch} and resolves the conflicts. It commits; you push.`}
          onClick={() =>
            fix.mutate({ kind: PrFixKind.Conflicts }, { onSuccess: (session) => navigate(sessionPath(session.id)) })
          }
        >
          {fix.isPending && <Spinner />}
          Resolve in a Session
        </Button>
      </div>
      <ul className="m-0 list-none border-t border-accent-200 p-0">
        {check.files.map((name) => (
          <li key={name} className="border-t border-divider first:border-t-0">
            {inDiff.has(name) ? (
              <button
                type="button"
                title="Show this file in Files changed"
                onClick={() => onOpenFile(name)}
                className="flex w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-4 py-1.5 text-left font-mono text-xs text-text hover:bg-neutral-100"
              >
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="flex-none font-body text-accent-700">conflict</span>
              </button>
            ) : (
              <span className="flex items-center gap-2 px-4 py-1.5 font-mono text-xs">
                <span className="min-w-0 flex-1 truncate">{name}</span>
                <span className="flex-none font-body text-accent-700">conflict</span>
              </span>
            )}
          </li>
        ))}
      </ul>
      <details className="border-t border-divider px-4 py-2 text-xs">
        <summary className="cursor-pointer text-neutral-800">Resolve on your machine</summary>
        <pre className="m-0 mt-2 overflow-x-auto rounded-md bg-surface px-3 py-2 font-mono text-xs leading-relaxed">
          {`git fetch origin\ngit checkout ${pr.branch}\ngit merge origin/${pr.base_branch}\n# fix the conflicted files, then\ngit commit\ngit push`}
        </pre>
      </details>
    </section>
  );
}
