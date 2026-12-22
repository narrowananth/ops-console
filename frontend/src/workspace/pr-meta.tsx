import { PrAction, PrChecks, PrMergeState, PrReviewState, PrState, type PullRequestDetail } from '@ops-console/shared';
import { Link } from 'react-router-dom';
import { ago } from '../monitor/scan-scope';
import { pullRequestPath } from './links';
import { openThreads, roundWorking } from './pr-jobs';

const STATE_TIP: Record<PrState, string> = {
  [PrState.Open]: 'Open: waiting for review and merge',
  [PrState.Merged]: 'Merged into the target branch',
  [PrState.Closed]: 'Closed without merging',
};

/** Up to two initials of a name as the Git host gives it: `Ananth Samuel` → `AS`, `narrowananth` → `NA`. */
function initials(name: string): string {
  const words = name.split(/[\s._-]+/).filter(Boolean);
  const letters = words.length > 1 ? `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}` : name.slice(0, 2);
  return letters.toUpperCase();
}

export function Avatar({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  return (
    <span
      aria-hidden
      className={`flex flex-none items-center justify-center rounded-full bg-info font-semibold text-on-fill ${size === 'md' ? 'size-9 text-[13px]' : 'size-6 text-[10px]'}`}
    >
      {initials(name)}
    </span>
  );
}

const BRANCH = 'max-w-72 truncate rounded-md bg-neutral-200 px-1.5 py-0.5 font-mono text-xs text-text';

/** One line under the title: branch → base, the state when not open, author, age, size and the host link. */
export function PrMeta({ pr }: { pr: PullRequestDetail }) {
  const at = pr.stack.findIndex((one) => one.number === pr.number);
  const below = at > 0 ? pr.stack[at - 1] : undefined;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-neutral-700">
      <span className="flex min-w-0 items-center gap-1.5">
        <span title={`Merging brings ${pr.branch} into ${pr.base_branch}`} className={BRANCH}>
          {pr.branch}
        </span>
        <span aria-hidden className="text-neutral-600">
          →
        </span>
        <span className={BRANCH}>{pr.base_branch}</span>
      </span>
      {below && (
        <Link
          to={pullRequestPath(pr.repo_id, below.number)}
          title={`Stacked: ${pr.base_branch} is the branch of #${below.number}, which merges first`}
          className="rounded-full border border-line px-2 py-px text-xs font-medium text-text no-underline hover:bg-neutral-100"
        >
          stacked on #{below.number}
        </Link>
      )}
      {pr.state !== PrState.Open && (
        <span
          title={STATE_TIP[pr.state]}
          className="rounded-full border border-line px-2 py-px text-xs font-medium capitalize"
        >
          {pr.state}
        </span>
      )}
      <span title="Author">
        by <strong className="font-semibold text-text">{pr.author}</strong>
      </span>
      <span aria-hidden>·</span>
      <span title={`Opened ${new Date(pr.opened_at).toLocaleString()}`}>opened {ago(pr.opened_at)}</span>
      <span aria-hidden>·</span>
      <span title="Lines added and removed across every file" className="font-mono text-xs">
        <span className="font-semibold text-diff-add-text">+{pr.additions}</span>{' '}
        <span className="font-semibold text-diff-del-text">−{pr.deletions}</span>
      </span>
      <span aria-hidden>·</span>
      <a
        href={pr.url}
        target="_blank"
        rel="noreferrer"
        title={`Open #${pr.number} on ${pr.host} in a new tab`}
        className="font-semibold text-accent-700 no-underline hover:underline"
      >
        Open on the host ↗
      </a>
    </div>
  );
}

export type Tone = 'ok' | 'bad' | 'run' | 'wait';

const TONE: Record<Tone, string> = {
  ok: 'border-ok text-ok',
  bad: 'border-accent-600 text-accent-700',
  run: 'border-warn text-warn',
  wait: 'border-neutral-400 text-neutral-600',
};

const MARK: Record<Tone, string> = { ok: '✓', bad: '✕', run: '…', wait: '–' };

/** A ring with a mark, coloured by how the thing stands. */
export function ToneMark({ tone }: { tone: Tone }) {
  return (
    <span
      aria-hidden
      className={`flex size-4.5 flex-none items-center justify-center rounded-full border-[1.5px] text-[10px] leading-none font-bold ${TONE[tone]}`}
    >
      {MARK[tone]}
    </span>
  );
}

export type Item = { tone: Tone; title: string; detail?: string; tip: string };

export function checksItem(pr: PullRequestDetail): Item {
  const tip: Record<PrChecks, string> = {
    [PrChecks.None]: 'No CI checks reported on the newest commit',
    [PrChecks.Running]: 'CI checks are still running on the newest commit',
    [PrChecks.Passed]: 'Every CI check passed on the newest commit',
    [PrChecks.Failed]: 'At least one CI check failed on the newest commit. Open it on the host to see which.',
  };
  const shown: Record<PrChecks, Omit<Item, 'tip'>> = {
    [PrChecks.None]: { tone: 'wait', title: 'No checks reported' },
    [PrChecks.Running]: { tone: 'run', title: 'Checks running' },
    [PrChecks.Passed]: { tone: 'ok', title: 'Checks passed' },
    [PrChecks.Failed]: { tone: 'bad', title: 'Checks failed', detail: 'Open it on the host to see which' },
  };
  return { ...shown[pr.checks], tip: tip[pr.checks] };
}

function approval(pr: PullRequestDetail): Item {
  if (pr.approved_by.length > 0) {
    return {
      tone: 'ok',
      title: `Approved by ${pr.approved_by.join(', ')}`,
      tip: `Approved by ${pr.approved_by.join(', ')}`,
    };
  }
  if (pr.review_state === PrReviewState.ChangesRequested) {
    return { tone: 'bad', title: 'Changes requested', tip: 'A reviewer asked for changes' };
  }
  return {
    tone: 'wait',
    title: 'No approval yet',
    detail: 'Merge unlocks once a reviewer approves',
    tip: 'Nobody has approved or asked for changes yet',
  };
}

function threads(pr: PullRequestDetail): Item {
  const open = openThreads(pr).length;
  return open > 0
    ? {
        tone: 'bad',
        title: `${open} ${open === 1 ? 'thread' : 'threads'} open`,
        detail: `${pr.resolved_count} resolved`,
        tip: 'Unresolved comment threads on the Git host',
      }
    : {
        tone: 'ok',
        title: 'No open threads',
        detail: `${pr.resolved_count} resolved`,
        tip: 'Every comment thread on the Git host is resolved',
      };
}

function agentReview(pr: PullRequestDetail): Item {
  const review = pr.latest_agent_review;
  const tip = 'The agent review of the newest commit';
  if (roundWorking(pr, PrAction.Review)) return { tone: 'run', title: 'Agent reviewing', tip };
  if (!review) return { tone: 'wait', title: 'Not reviewed by the agent', tip };
  return review.stale
    ? { tone: 'wait', title: 'New commit since the agent review', tip }
    : { tone: 'ok', title: 'Agent reviewed this commit', tip };
}

function conflicts(pr: PullRequestDetail): Item | null {
  const check = pr.conflicts;
  if (!check) return null;
  const tip = `Whether ${pr.branch} merges into ${pr.base_branch} as they stand on origin, checked with git`;
  const shown: Record<PrMergeState, Omit<Item, 'tip'>> = {
    [PrMergeState.Checking]: { tone: 'run', title: 'Checking for conflicts' },
    [PrMergeState.Clean]: {
      tone: 'ok',
      title: 'No conflicts',
      ...(check.behind_by ? { detail: `${check.behind_by} behind ${pr.base_branch}` } : {}),
    },
    [PrMergeState.Conflict]: {
      tone: 'bad',
      title: `${check.files.length} ${check.files.length === 1 ? 'file conflicts' : 'files conflict'}`,
      detail: `with ${pr.base_branch}`,
    },
    [PrMergeState.Unknown]: {
      tone: 'wait',
      title: 'Conflicts not known',
      detail: 'git could not fetch the branch from origin',
    },
  };
  const behind = check.behind_by
    ? ` ${pr.branch} is ${check.behind_by} ${check.behind_by === 1 ? 'commit' : 'commits'} behind ${pr.base_branch}: Update branch in ⋯ brings them in.`
    : '';
  return { ...shown[check.state], tip: `${tip}.${behind}` };
}

/** The five merge checks as Ready to merge? shows them, in the order a change meets them, each with where it is told. */
export function readinessChecks(
  pr: PullRequestDetail,
): { label: string; target: 'checks' | 'conflicts' | 'threads' | 'agent' | 'people'; item: Item }[] {
  return [
    { label: 'CI checks', target: 'checks', item: checksItem(pr) },
    {
      label: 'Conflicts',
      target: 'conflicts',
      item: conflicts(pr) ?? {
        tone: 'wait',
        title: 'Not checked yet',
        tip: 'The console has not tested whether the branch merges into its base',
      },
    },
    { label: 'Threads', target: 'threads', item: threads(pr) },
    { label: 'Agent review', target: 'agent', item: agentReview(pr) },
    { label: 'Approval', target: 'people', item: approval(pr) },
  ];
}
