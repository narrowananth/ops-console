import {
  changeRequestNoun,
  ErrorCode,
  GIT_ACTION_LABELS,
  GitAction,
  type GitActionProgress,
  GitActionProgressKind,
  type GitActionRequest,
  type GitActionResult,
  gitActionSteps,
  plainToApprove,
  quickGitAction,
  type Repo,
  type Session,
  type SessionPullRequest,
  WorkspaceMode,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { dropWhileAsking } from '../appearance/theme-css';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Elapsed } from '../components/ui/elapsed';
import {
  BranchIcon,
  ChevronIcon,
  CloseIcon,
  CommitIcon,
  ExternalIcon,
  PullIcon,
  PullRequestIcon,
  PushIcon,
} from '../components/ui/icons';
import { Segmented } from '../components/ui/segmented';
import { ApiError } from '../lib/api';
import {
  useApprovePushHooks,
  useCheckoutStatus,
  useGitAction,
  useMoveWorkspace,
  usePushHooks,
} from '../lib/git-queries';
import { useLiveEvent } from '../lib/live';
import { randomId } from '../lib/random-id';
import { setStored } from '../lib/remember';
import { type CommitChoice, CommitDialog, commitMessageKey } from './commit-dialog';

/** Lines of hook output the progress card keeps. */
const CARD_LINES = 12;

const ICONS: Record<GitAction, ReactNode> = {
  [GitAction.Commit]: <CommitIcon />,
  [GitAction.CommitPush]: <PushIcon />,
  [GitAction.CommitPushPr]: <PullRequestIcon />,
  [GitAction.Push]: <PushIcon />,
  [GitAction.CreatePr]: <PullRequestIcon />,
  [GitAction.Pull]: <PullIcon />,
};

/** A Git action as its progress card shows it. */
type Running = {
  actionId: string;
  action: GitAction;
  startedAt: string;
  endedAt: string | null;
  label: string | null;
  lines: string[];
  result: GitActionResult | null;
  error: string | null;
};

const fresh = (actionId: string, action: GitAction): Running => ({
  actionId,
  action,
  startedAt: new Date().toISOString(),
  endedAt: null,
  label: null,
  lines: [],
  result: null,
  error: null,
});

/**
 * The progress card's state for one checkout, from `git_action.progressed`. An action this page did not start, such as
 * one from before a reload or from another browser, is taken up when its events arrive.
 */
export function useGitProgress(sessionId: string, repoId: string | null) {
  const [running, setRunning] = useState<Running | null>(null);
  useLiveEvent((event) => {
    if (event.event !== 'git_action.progressed') return;
    const step: GitActionProgress = event.data;
    if (step.session_id !== sessionId || step.repo_id !== repoId) return;
    setRunning((now) => {
      const mine = now?.actionId === step.action_id;
      // Another action's events take the card when it starts, or when the card shows nothing running.
      if (!mine && step.kind !== GitActionProgressKind.Started && now !== null && now.endedAt === null) return now;
      const base = mine && now ? now : fresh(step.action_id, step.action);
      switch (step.kind) {
        case GitActionProgressKind.Phase:
          return { ...base, label: step.label };
        case GitActionProgressKind.Output:
          return step.text === null ? base : { ...base, lines: [...base.lines, step.text].slice(-CARD_LINES) };
        case GitActionProgressKind.Finished:
          return { ...base, result: step.result, endedAt: new Date().toISOString() };
        case GitActionProgressKind.Failed:
          return { ...base, error: step.label ?? 'The Git action failed', endedAt: new Date().toISOString() };
        default:
          return base;
      }
    });
  });
  return {
    running,
    start: (actionId: string, action: GitAction) => setRunning(fresh(actionId, action)),
    close: () => setRunning(null),
  };
}

/** `↑2 ↓1` against the branch on origin, as last fetched, or that origin has no such branch. */
export function GitCounts({ status }: { status: SessionPullRequest }) {
  if (!status.has_upstream) {
    return (
      <span className="flex-none text-xs text-neutral-600" title="origin has no branch of this name, as last fetched">
        not on origin
      </span>
    );
  }
  return (
    <span
      className="flex-none font-mono text-xs text-neutral-700"
      title={`${status.ahead} ahead of and ${status.behind} behind origin/${status.branch ?? ''}, as last fetched`}
    >
      <span aria-hidden>↑</span>
      {status.ahead}
      <span className="sr-only"> ahead,</span> <span aria-hidden>↓</span>
      {status.behind}
      <span className="sr-only"> behind</span>
    </span>
  );
}

/** What the Git host calls a pull request: GitLab's merge request, or a pull request elsewhere. */
type Noun = { long: string; short: string };
const PULL_REQUEST: Noun = { long: 'pull request', short: 'PR' };

/** `text` with "PR" and "pull request" in the host's own words. */
const inNoun = (text: string, noun: Noun) => text.replace(/\bPR\b/g, noun.short).replace(/pull request/g, noun.long);

/** The menu's actions, in order, with why each is off when it is. */
function menuOf(status: SessionPullRequest): { action: GitAction; off: string | null }[] {
  const nothing = status.uncommitted_files === 0 ? 'Nothing to commit' : null;
  const host = status.host_supported ? null : 'origin is not on a Git host the console pushes to';
  const onDefault = status.on_default_branch ? `${status.branch} is the default branch` : null;
  const open = status.pull_request ? 'A pull request is open' : null;
  return [
    { action: GitAction.Commit, off: nothing },
    { action: GitAction.CommitPush, off: nothing ?? host },
    { action: GitAction.CommitPushPr, off: nothing ?? host ?? open },
    { action: GitAction.Push, off: host ?? onDefault },
    { action: GitAction.Pull, off: status.has_upstream ? null : 'origin has no branch of this name' },
    { action: GitAction.CreatePr, off: host ?? onDefault ?? open ?? (status.can_open ? null : 'No commits to open') },
  ];
}

/**
 * The Git actions row (docs/specs/git-and-diffs.md): the one-click action for the checkout's state, a menu of the rest,
 * the commit dialog with file ticks, the default-branch dialog, the push hook approval, and the progress card with the
 * hooks' output. `onCreatePrForm` opens Create PR's form from the menu; without it Create PR writes the text itself.
 */
export function GitActionsRow({
  sessionId,
  repoId,
  repoName,
  status,
  blocked,
  onCreatePrForm,
  noun = PULL_REQUEST,
}: {
  sessionId: string;
  /** An Opened Repo; null for the Session's own checkout. */
  repoId: string | null;
  repoName: string;
  status: SessionPullRequest;
  /** Why nothing can run now, such as the agent working; null when it can. */
  blocked: string | null;
  onCreatePrForm?: () => void;
  /** What the Repo's host calls a pull request. */
  noun?: Noun;
}) {
  const git = useGitAction(sessionId);
  const progress = useGitProgress(sessionId, repoId);
  const [menuOpen, setMenuOpen] = useState(false);
  const [committing, setCommitting] = useState<{ action: GitAction; newBranch: boolean } | null>(null);
  const [onDefault, setOnDefault] = useState<GitAction | null>(null);
  const [hookFor, setHookFor] = useState<Omit<GitActionRequest, 'action_id'> | null>(null);
  const branch = status.branch ?? '';
  const say = (text: string) => inNoun(text, noun);
  const quick = quickGitAction({
    uncommitted: status.uncommitted_files,
    ahead: status.ahead,
    behind: status.behind,
    hasUpstream: status.has_upstream,
    hasOpenPullRequest: status.pull_request !== null,
    canOpenPullRequest: status.can_open,
    onDefaultBranch: status.on_default_branch,
    hostSupported: status.host_supported,
  });

  const run = (request: Omit<GitActionRequest, 'action_id'>) => {
    const action_id = randomId();
    progress.start(action_id, request.action);
    void git
      .mutateAsync({
        ...request,
        action_id,
        ...(repoId === null ? {} : { repo_id: repoId }),
        ...(status.branch ? { expected_branch: status.branch } : {}),
      })
      .then(
        (result) => {
          // Words typed for the next commit while this one ran stay.
          if (result.commit)
            setStored(commitMessageKey(sessionId, repoId), z.string(), '', (now) =>
              now === request.message ? '' : now,
            );
        },
        (error: unknown) => {
          if (error instanceof ApiError && error.code === ErrorCode.PushHooksUnapproved) {
            progress.close();
            setHookFor(request);
          }
        },
      );
  };

  /** Starts `action` the way it starts: a commit chain through the dialogs, the rest at once. */
  const begin = (action: GitAction, fromMenu: boolean) => {
    setMenuOpen(false);
    git.reset();
    const steps = gitActionSteps(action);
    if (steps.commit) {
      if (status.on_default_branch && (steps.push || steps.pullRequest)) setOnDefault(action);
      else setCommitting({ action, newBranch: false });
      return;
    }
    if (action === GitAction.CreatePr && fromMenu && onCreatePrForm) {
      onCreatePrForm();
      return;
    }
    run({ action, new_branch: false });
  };

  const pending = git.isPending;
  const off = blocked ?? (pending ? 'A Git action is running' : null);
  const hookRefused = git.error instanceof ApiError && git.error.code === ErrorCode.PushHooksUnapproved;
  const item =
    'flex w-full items-center gap-3 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-sm text-text enabled:cursor-pointer enabled:hover:bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-45';
  return (
    <div className="relative">
      {menuOpen && (
        <button
          type="button"
          aria-hidden
          tabIndex={-1}
          className="fixed inset-0 z-40 cursor-default"
          onClick={() => setMenuOpen(false)}
        />
      )}
      <div className="flex items-center rounded-lg hover:bg-neutral-200/60">
        <button
          type="button"
          aria-label={say(quick.label)}
          title={off ?? (quick.action === null ? quick.hint : `${say(quick.label)}: the next step for ${branch}`)}
          disabled={off !== null || quick.action === null}
          onClick={() => quick.action !== null && begin(quick.action, false)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm text-text disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className="flex w-4 flex-none justify-center text-neutral-700">
            {pending ? <Spinner /> : quick.action === null ? <CommitIcon /> : ICONS[quick.action]}
          </span>
          <span className="flex-1 truncate">{say(quick.label)}</span>
          {status.uncommitted_files > 0 && (
            <span className="font-mono text-xs text-neutral-600" title="Files with changes not committed yet">
              {status.uncommitted_files}
            </span>
          )}
        </button>
        <button
          type="button"
          aria-label={`Git actions for ${repoName}`}
          aria-expanded={menuOpen}
          title={say('Commit, push, pull or open a pull request')}
          disabled={off !== null}
          onClick={() => setMenuOpen((now) => !now)}
          className="mr-1 flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-neutral-700 hover:text-text disabled:cursor-not-allowed disabled:opacity-50"
        >
          <ChevronIcon open={menuOpen} />
        </button>
      </div>
      {menuOpen && (
        <div
          role="menu"
          aria-label="Git actions"
          className="absolute right-1 left-1 z-50 mt-1 rounded-lg border border-line bg-popover p-1 shadow-lg"
        >
          {menuOf(status).map(({ action, off: why }) => (
            <button
              key={action}
              type="button"
              role="menuitem"
              disabled={why !== null}
              title={why === null ? undefined : say(why)}
              onClick={() => begin(action, true)}
              className={item}
            >
              {ICONS[action]}
              <span className="flex-1">{say(GIT_ACTION_LABELS[action])}</span>
            </button>
          ))}
        </div>
      )}
      {git.isError && !hookRefused && !progress.running && (
        <p role="alert" className="m-0 px-3 pb-1 text-xs text-accent-700">
          {git.error.message}
        </p>
      )}
      {progress.running && (
        <ProgressCard
          running={progress.running}
          canOpenPullRequest={status.can_open && status.pull_request === null}
          onNext={(action) => begin(action, false)}
          onClose={progress.close}
          noun={noun}
        />
      )}
      {committing && (
        <CommitDialog
          sessionId={sessionId}
          repoId={repoId}
          branch={branch}
          action={committing.action}
          newBranch={committing.newBranch}
          onRun={(choice: CommitChoice) => run({ action: committing.action, ...choice })}
          onClose={() => setCommitting(null)}
        />
      )}
      {onDefault && (
        <ConfirmDialog
          title={`${branch} is the default branch`}
          action="Move to a new branch"
          onConfirm={() => {
            setCommitting({ action: onDefault, newBranch: true });
            setOnDefault(null);
          }}
          onCancel={() => setOnDefault(null)}
        >
          The console does not push to {branch}. {say(GIT_ACTION_LABELS[onDefault])} moves the work to a new branch
          first, named under ops/, and runs there.
        </ConfirmDialog>
      )}
      {hookFor && (
        <PushHookDialog
          sessionId={sessionId}
          repoId={repoId}
          repoName={repoName}
          action={say(GIT_ACTION_LABELS[hookFor.action])}
          onApproved={() => {
            const request = hookFor;
            setHookFor(null);
            run(request);
          }}
          onClose={() => setHookFor(null)}
        />
      )}
    </div>
  );
}

/** Under the row while an action runs and after: its step, the hooks' output, the time, the result and a next step. */
function ProgressCard({
  running,
  canOpenPullRequest,
  onNext,
  onClose,
  noun,
}: {
  running: Running;
  canOpenPullRequest: boolean;
  onNext: (action: GitAction) => void;
  onClose: () => void;
  noun: Noun;
}) {
  const done = running.endedAt !== null;
  const output = useRef<HTMLPreElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows each new line
  useEffect(() => {
    output.current?.scrollTo({ top: output.current.scrollHeight });
  }, [running.lines.length]);
  const result = running.result;
  const name = inNoun(GIT_ACTION_LABELS[running.action], noun);
  return (
    <section
      aria-label="Git action progress"
      className={`mx-2 mt-1 mb-2 flex flex-col gap-1.5 rounded-lg border px-3 py-2 text-xs ${running.error ? 'border-accent/30 bg-accent-100' : 'border-line bg-surface/50'}`}
    >
      <div className="flex items-center gap-2">
        {!done && <Spinner />}
        <strong className="min-w-0 flex-1 truncate">
          {running.error ? `${name} failed` : done ? `${name} done` : (running.label ?? `${name}…`)}
        </strong>
        <Elapsed
          from={running.startedAt}
          to={running.endedAt}
          running={!done}
          className="flex-none font-mono text-neutral-600"
        />
        {done && (
          <button
            type="button"
            aria-label="Close the progress card"
            onClick={onClose}
            className="flex size-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-200 hover:text-text"
          >
            <CloseIcon />
          </button>
        )}
      </div>
      {running.lines.length > 0 && (
        <pre
          ref={output}
          title="Hook output"
          className="m-0 max-h-40 overflow-auto rounded-md bg-card px-2 py-1.5 font-mono text-[11px] leading-4 whitespace-pre-wrap text-neutral-800"
        >
          {running.lines.join('\n')}
        </pre>
      )}
      {running.error && (
        <p role="alert" className="m-0 text-accent-700">
          {running.error}
        </p>
      )}
      {result && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {result.commit && (
            <span>
              Committed <span className="font-mono">{result.commit.sha.slice(0, 7)}</span>
            </span>
          )}
          {result.pushed && (
            <span className="inline-flex items-center gap-1">
              Pushed <span className="font-mono">{result.branch}</span>
            </span>
          )}
          {result.pulled && (
            <span>
              Pulled {result.pulled.from?.slice(0, 7) ?? '?'} → {result.pulled.to?.slice(0, 7) ?? '?'}
            </span>
          )}
          <span className="flex-1" />
          {result.pull_request ? (
            <a
              href={result.pull_request.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-accent-700"
            >
              Open {noun.short} #{result.pull_request.number} <ExternalIcon />
            </a>
          ) : result.commit && !result.pushed ? (
            <Button className="px-2 py-0.5 text-xs" onClick={() => onNext(GitAction.Push)}>
              Push
            </Button>
          ) : result.pushed && canOpenPullRequest ? (
            <Button className="px-2 py-0.5 text-xs" onClick={() => onNext(GitAction.CreatePr)}>
              Create {noun.short}
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}

/**
 * Shows the `pre-push` hook a push would run, with its files' text, and approves that exact text for the Repo. A hook
 * that changes after this asks again; a script the hook starts does not.
 */
export function PushHookDialog({
  sessionId,
  repoId,
  repoName,
  action,
  onApproved,
  onClose,
}: {
  sessionId: string;
  repoId: string | null;
  repoName: string;
  /** What runs once approved, such as `Push`. */
  action: string;
  onApproved: () => void;
  onClose: () => void;
}) {
  const hooks = usePushHooks(sessionId, repoId, true);
  const approve = useApprovePushHooks();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    dropWhileAsking();
    box.showModal();
    return () => box.close();
  }, []);
  const found = hooks.data;
  const confirm = () => {
    if (!found) return onApproved();
    approve.mutate({ repoId: found.repo_id, digest: found.digest }, { onSuccess: onApproved });
  };
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      ref={dialog}
      data-asking
      aria-labelledby="push-hook-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!approve.isPending) onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !approve.isPending) onClose();
      }}
      className="m-auto w-[min(720px,calc(100vw-32px))] rounded-2xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <div className="flex flex-col gap-3 px-6 pt-5 pb-4">
        <h2 id="push-hook-title" className="m-0 font-heading text-lg">
          Approve {repoName}'s pre-push hook
        </h2>
        <p className="m-0 text-sm text-neutral-700">
          This push runs the Repo's own pre-push hook on this machine, as you. Read it first. The approval holds for
          this exact text: once the hook changes, the console asks again. Scripts and programs the hook starts are not
          part of the approval: they run as they are at each push, and the console does not ask when they change.
        </p>
        {hooks.isPending && (
          <p className="m-0 flex items-center gap-2 text-xs text-neutral-700">
            <Spinner /> Reading the hook…
          </p>
        )}
        {hooks.isError && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            Could not read the hook: {hooks.error.message}
          </p>
        )}
        {found === null && <p className="m-0 text-xs text-neutral-700">The hook is gone: nothing to approve.</p>}
        {found?.files.map((file) => (
          <div key={file.path} className="flex flex-col gap-1">
            <span className="font-mono text-xs font-semibold">{file.path}</span>
            <pre className="m-0 max-h-60 overflow-auto rounded-lg border border-line bg-surface/50 px-3 py-2 font-mono text-[11px] leading-4 whitespace-pre-wrap">
              {plainToApprove(file.text)}
            </pre>
          </div>
        ))}
        {approve.isError && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {approve.error.message}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-6 py-3">
        <Button className="px-3 py-1.5 text-xs" disabled={approve.isPending} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          className="px-3 py-1.5 text-xs"
          disabled={hooks.isPending || hooks.isError || approve.isPending}
          onClick={confirm}
        >
          {approve.isPending && <Spinner />}
          Approve and {action.toLowerCase()}
        </Button>
      </div>
    </dialog>
  );
}

/** Where the Session works: its Session worktree or the Repo folder. Moving needs an idle Session and clean checkouts. */
export function WorkspaceSwitch({ session, blocked }: { session: Session; blocked: string | null }) {
  const move = useMoveWorkspace(session.id);
  const off = blocked !== null || move.isPending;
  return (
    <div className="flex flex-col gap-1 px-3 py-1">
      <Segmented<WorkspaceMode>
        label="Workspace"
        hint="A Session worktree keeps the agent out of your own folder. The Repo folder works in your checkout, on the branch it has."
        value={session.workspace_mode}
        onChange={(mode) => {
          if (!off) move.mutate(mode);
        }}
        options={[
          {
            value: WorkspaceMode.Worktree,
            label: 'Worktree',
            disabled: off,
            title: blocked ?? 'Move to a Session worktree of its own, on this branch',
          },
          {
            value: WorkspaceMode.Folder,
            label: 'Repo folder',
            disabled: off,
            title: blocked ?? "Move to the Repo's own folder, checking this branch out there",
          },
        ]}
      />
      {move.isError && (
        <p role="alert" className="m-0 text-xs text-accent-700">
          {move.error.message}
        </p>
      )}
    </div>
  );
}

/** An Opened Repo's Git section: its chip, branch, counts and Git actions row, in its own worktree. */
export function OpenedRepoGit({
  sessionId,
  repo,
  blocked,
  children,
}: {
  sessionId: string;
  repo: Repo;
  blocked: string | null;
  /** The Repo's chip, with its Close. */
  children: ReactNode;
}) {
  const status = useCheckoutStatus(sessionId, repo.id);
  return (
    <li aria-label={`Git for ${repo.name}`} className="flex flex-col gap-0.5">
      <div className="flex min-w-0 items-center gap-2 px-3">
        {children}
        {status.data?.branch && (
          <span className="inline-flex min-w-0 items-center gap-1 font-mono text-xs text-neutral-700">
            <BranchIcon />
            <span className="truncate">{status.data.branch}</span>
          </span>
        )}
        <span className="flex-1" />
        {status.data && <GitCounts status={status.data} />}
      </div>
      {status.isError && (
        <p role="alert" className="m-0 px-3 text-xs text-accent-700">
          Could not read {repo.name}'s checkout: {status.error.message}
        </p>
      )}
      {status.data && (
        <GitActionsRow
          sessionId={sessionId}
          repoId={repo.id}
          repoName={repo.name}
          noun={changeRequestNoun(repo.host)}
          status={status.data}
          blocked={blocked}
        />
      )}
    </li>
  );
}
