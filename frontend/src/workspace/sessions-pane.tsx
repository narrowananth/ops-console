import {
  ErrorCode,
  isIndefiniteSnooze,
  PrState,
  type Repo,
  SESSION_JUMP_COMMANDS,
  type Session,
  SessionKind,
  SessionSection,
  SessionState,
  SettledBy,
  SubagentStatus,
  sessionSection,
  snoozeWakeLabel,
  sortSection,
} from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { modelName } from '../agent-runs/run-look';
import { StopIcon } from '../agents/stop-run';
import { Button, Spinner } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { useNow } from '../components/ui/elapsed';
import { Empty } from '../components/ui/empty';
import { BranchIcon, PullRequestIcon } from '../components/ui/icons';
import { item } from '../components/ui/item';
import { useCommand } from '../keybindings/commands';
import { ApiError } from '../lib/api';
import {
  useAgentRuns,
  useBranches,
  useCreateAnonymousSession,
  useCreateRepoSession,
  useRepoSessions,
  useRepos,
  useStopSession,
} from '../lib/queries';
import { useStored, useStoredValue } from '../lib/remember';
import { type LifecycleCall, useSessionLifecycleSetting } from '../lib/session-lifecycle-queries';
import { ascending } from '../lib/sort';
import { ago } from '../monitor/scan-scope';
import { LayoutApprovalDialog } from '../repos/layout-approval-dialog';
import { sessionDraftKey } from './links';
import { FilterTabs, ListGroup, SearchField, useFolded } from './list-parts';
import {
  HoverCard,
  PULL_COLOUR,
  PullLines,
  SessionCard,
  type SessionPull,
  useSessionPulls,
} from './session-hover-card';
import { LifecycleNotice, SessionMenu, useLifecycleAct } from './session-lifecycle';
import { useSessionNavigation } from './session-navigation';

/** Settled Sessions listed before "Show N more". A search, or the open Session, lifts the limit. */
const SETTLED_SHOWN = 10;
/** The Working section switch, kept in this browser; Settings › Sessions sets it. */
export const WORKING_SECTION_KEY = 'workspace.working-section';
const ANY = 'any';
const NO_REPO = 'none';

/** What each Session state means, on its badge. */
export const SESSION_STATE_TIP: Record<SessionState, string> = {
  [SessionState.Idle]: 'Idle: waiting for your next message',
  [SessionState.Working]: 'Working: the agent is running',
  [SessionState.WaitingInput]:
    'Waiting on you: the agent asked a question. Answer it in the panel above the message box.',
  [SessionState.WaitingApproval]: 'Waiting on you: the agent needs your Approval to go on',
  [SessionState.Failed]: 'Failed: the last run stopped with an error. Send a message to go on.',
};

/** A question waiting on the operator still holds the run, so it can be stopped too. */
const isBusy = (session: Session) =>
  session.state === SessionState.Working ||
  session.state === SessionState.WaitingApproval ||
  session.state === SessionState.WaitingInput;

const NEEDS_YOU: SessionState[] = [SessionState.WaitingInput, SessionState.WaitingApproval, SessionState.Failed];
const needsYou = (session: Session) => NEEDS_YOU.includes(session.state);
/** Anonymous Sessions and the earlier Dev tools ones work in no Repo. */
const noRepo = (session: Session) => session.kind === SessionKind.Anonymous || session.kind === SessionKind.Devtools;
const working = (session: Session) => session.state === SessionState.Working;

/** Stop on a busy row, in the corner of its state and time on hover or focus (they hide); a button may not sit inside the row's button. */
function RowStop({ session }: { session: Session }) {
  const stop = useStopSession(session.id);
  return (
    <button
      type="button"
      aria-label={`Stop ${session.title}`}
      title={stop.isError ? stop.error.message : 'Stop the agent where it is. The conversation stays.'}
      disabled={stop.isPending}
      onClick={() => stop.mutate()}
      className="absolute top-1.5 right-2 flex cursor-pointer items-center gap-1 rounded-full border border-line bg-card px-2 py-0.5 font-mono text-xs text-accent-700 opacity-0 shadow-sm group-hover:opacity-100 focus-visible:opacity-100 hover:border-accent-400 disabled:cursor-wait"
    >
      <StopIcon />
      stop
    </button>
  );
}

/** Branch and Start for a new Session in one Repo: a local branch, one only origin has, or a new one typed in. */
function RepoStart({ repo, onCreated }: { repo: Repo; onCreated: (id: string) => void }) {
  const branches = useBranches(repo.id);
  const create = useCreateRepoSession();
  const [branch, setBranch] = useStored(`workspace.new-branch.${repo.id}`, z.string().nullable(), null);
  // A name typed into the list that no branch has: made at the newest default branch when the Session starts.
  const [fresh, setFresh] = useState<string | null>(null);
  // The Repo's file lays out worktrees with commands the operator has not approved yet.
  const [approving, setApproving] = useState(false);
  const known = branches.data ?? [];
  const chosen = fresh ?? branch ?? known.find((b) => b.current)?.name ?? known[0]?.name ?? '';
  const picked = known.find((b) => b.name === chosen);
  const isNew = fresh !== null && picked === undefined;
  const label = isNew ? `new branch from ${repo.default_branch}` : picked?.remote ? 'on origin' : '';
  const choose = (name: string) => {
    create.reset();
    setFresh(null);
    setBranch(name);
  };
  return (
    <>
      <div className="flex gap-1.5">
        <Dropdown
          label={`Branch for a new Session in ${repo.name}`}
          title={`The new Session works on ${chosen || 'this branch'} in ${repo.name}${label ? ` (${label})` : ''}`}
          value={chosen}
          options={[
            ...(fresh !== null && picked === undefined
              ? [{ value: fresh, label: fresh, description: 'new branch' }]
              : []),
            ...ascending(known, (b) => b.name).map((b) => ({
              value: b.name,
              label: b.name,
              description: [b.current && 'checked out', b.remote && 'on origin', b.has_open_pr && 'open PR']
                .filter(Boolean)
                .join(' · '),
            })),
          ]}
          onChange={choose}
          create={{
            label: (name) => `Create ${name}`,
            describe: `A new branch from ${repo.default_branch}`,
            onCreate: (name) => {
              create.reset();
              setFresh(name);
            },
          }}
          align="left"
          heading="Start on branch"
          searchable
          className="min-w-0 flex-1 font-mono"
          listClassName="w-max max-w-md"
        />
        <Button
          variant="primary"
          className="px-3.5 py-1.5 text-xs"
          disabled={chosen === '' || create.isPending}
          title={chosen === '' ? 'Pick a branch first' : `Start a Session on ${chosen}`}
          onClick={() =>
            create.mutate(
              {
                repo_id: repo.id,
                branch: chosen,
                ...(isNew ? { new_branch: true } : picked?.remote ? { from_origin: true } : {}),
              },
              { onSuccess: (s) => onCreated(s.id) },
            )
          }
        >
          Start
        </Button>
      </div>
      {create.isError && (
        <div role="alert" className="text-xs text-accent-700">
          {create.error.message}
          {create.error instanceof ApiError && create.error.code === ErrorCode.LayoutApprovalRequired && (
            <>
              {' '}
              <button
                type="button"
                className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent underline"
                onClick={() => setApproving(true)}
              >
                Review the commands
              </button>
            </>
          )}
        </div>
      )}
      {approving && (
        <LayoutApprovalDialog
          repo={repo}
          onClose={() => {
            setApproving(false);
            create.reset();
          }}
        />
      )}
    </>
  );
}

/** Start with no Repo: the Session works in a folder of its own and the agent may clone a repository there. */
function AnonymousStart({ onCreated }: { onCreated: (id: string) => void }) {
  const create = useCreateAnonymousSession();
  return (
    <>
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 text-xs text-neutral-700">
          A folder of its own. Ask the agent to clone a repository or anything else.
        </span>
        <Button
          variant="primary"
          className="px-3.5 py-1.5 text-xs"
          disabled={create.isPending}
          title="New anonymous Session: no Repo, a folder of its own"
          onClick={() => create.mutate({}, { onSuccess: (session) => onCreated(session.id) })}
        >
          Start
        </Button>
      </div>
      {create.isError && (
        <div role="alert" className="text-xs text-accent-700">
          {create.error.message}
        </div>
      )}
    </>
  );
}

/** The one place a Session starts: pick a Repo (or none), then a branch. */
function NewSession({
  repos,
  repoFilter,
  onCreated,
}: {
  repos: Repo[];
  repoFilter: string;
  onCreated: (id: string) => void;
}) {
  const usable = ascending(
    repos.filter((repo) => !repo.missing),
    (repo) => repo.name,
  );
  const [stored, setStored] = useStored('workspace.new-repo', z.string(), '');
  const known = (id: string) => id === NO_REPO || usable.some((repo) => repo.id === id);
  const choice = [repoFilter, stored].find((id) => id !== '' && id !== ANY && known(id)) ?? usable[0]?.id ?? NO_REPO;
  const repo = usable.find((candidate) => candidate.id === choice);
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-card p-2 shadow-sm">
      <Dropdown
        label="Repo for a new Session"
        title="Where the new Session works"
        value={choice}
        options={[
          { value: NO_REPO, label: 'No Repo', description: 'anonymous: a folder of its own' },
          ...usable.map((candidate) => ({
            value: candidate.id,
            label: candidate.name,
            description: candidate.branch ?? undefined,
          })),
        ]}
        onChange={setStored}
        align="left"
        heading="Start in"
        searchable
        className="font-mono"
        listClassName="w-max min-w-60 max-w-md"
      />
      {repo ? <RepoStart key={repo.id} repo={repo} onCreated={onCreated} /> : <AnonymousStart onCreated={onCreated} />}
    </div>
  );
}

/** The one word a row says for a Session waiting on the operator; Working and Idle say nothing, their group does. */
const STATE_WORD: Partial<Record<SessionState, string>> = {
  [SessionState.WaitingApproval]: 'approval',
  [SessionState.WaitingInput]: 'question',
  [SessionState.Failed]: 'failed',
};

const STATE_DOT: Record<SessionState, string> = {
  [SessionState.Idle]: 'bg-neutral-400',
  [SessionState.Working]: 'bg-ok',
  [SessionState.WaitingInput]: 'bg-accent',
  [SessionState.WaitingApproval]: 'bg-accent',
  [SessionState.Failed]: 'bg-accent-700',
};

/** `RepoName` as two capitals for the badge: `ops-console` is OC, `apis` is AP. */
const initials = (name: string) => {
  const words = name.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const letters = words.length > 1 ? words.map((word) => word[0]).join('') : (words[0] ?? '').slice(0, 2);
  return letters.slice(0, 2).toUpperCase();
};

/** The Repo's two capitals, or `··` for a Session with no Repo. */
function RepoBadge({ repo }: { repo: Repo | null }) {
  return (
    <span
      aria-hidden
      className={`flex size-4.5 flex-none items-center justify-center rounded-sm font-mono text-[9px] font-semibold ${repo ? 'bg-accent-100 text-accent-700' : 'bg-neutral-200 text-neutral-700'}`}
    >
      {repo ? initials(repo.name) : '··'}
    </span>
  );
}

/** Seconds under a minute, then whole minutes, then hours and minutes: `42s`, `36m`, `1h 05m`. */
const elapsed = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const total = Math.floor(seconds / 60);
  return total < 60 ? `${total}m` : `${Math.floor(total / 60)}h ${String(total % 60).padStart(2, '0')}m`;
};

/** A run in progress on a row: a spinner, the word and the time since it started. Without a start it is the word alone. */
function RunChip({ since, waiting }: { since: string | null; waiting: boolean }) {
  const now = useNow(since !== null);
  return (
    <span
      className={`flex flex-none items-center gap-1 rounded-sm px-1.25 text-[11px] leading-4 font-medium ${waiting ? 'bg-neutral-200 text-neutral-700' : 'bg-info/14 text-info'}`}
    >
      <Spinner />
      {waiting ? 'Waiting' : 'Working'}
      {since ? ` ${elapsed(now - Date.parse(since))}` : ''}
    </span>
  );
}

/** The pull request mark: its number when the console opened one, `+N` for several. Its colour is the newest one's state. */
function PullRequestChip({ session }: { session: Session }) {
  const pulls = useSessionPulls(session);
  const newest = pulls[0];
  if (!newest) return null;
  return (
    <HoverCard card={() => <PullLines pulls={pulls} />}>
      <span className="flex flex-none items-center gap-0.5">
        <span aria-hidden className={`size-3.5 [&>svg]:size-3.5 ${PULL_COLOUR[newest.state ?? 'unknown']}`}>
          <PullRequestIcon />
        </span>
        {pulls.length === 1 ? newest.number : `+${pulls.length}`}
      </span>
    </HoverCard>
  );
}

/** A Draft pill on a Session that is not open and whose composer holds text that was not sent. */
function DraftBadge({ sessionId }: { sessionId: string }) {
  const draft = useStoredValue(sessionDraftKey(sessionId), z.string(), '');
  if (draft.trim() === '') return null;
  return (
    <span
      title="Text in this Session's message box was not sent"
      className="flex-none rounded-full bg-accent-100 px-2 text-[11px] leading-4 font-semibold text-accent-700"
    >
      Draft
    </span>
  );
}

/** A Settled row's tip: who settled it and why. */
function settledTip(session: Session, pulls: SessionPull[], days: number | null): string | null {
  if (session.settled_at === null) return null;
  if (session.settled_by === SettledBy.Inactive) return `Settled automatically: inactive for ${days ?? 'several'} days`;
  if (session.settled_by === SettledBy.PullRequest)
    return `Settled automatically: its pull request ${pulls.some((pull) => pull.state === PrState.Merged) ? 'merged' : 'closed'}`;
  return `Settled ${new Date(session.settled_at).toLocaleString()}`;
}

/** Where a dragged row is dropped: onto a row of a section, placed before it, or onto the section's end. */
type DropTarget = { section: SessionSection; beforeId: string | null };

/**
 * Three lines: the Repo's badge and name, with the state word and time; the title; then the branch, the pull requests
 * and the model. A snoozed row shows its wake time where the time since active was.
 */
function SessionRow({
  session,
  section,
  repo,
  runStart,
  selected,
  now,
  autoSettleDays,
  onSelect,
  onDragStart,
  onDrop,
}: {
  session: Session;
  section: SessionSection;
  repo: Repo | null;
  runStart: string | null;
  selected: boolean;
  now: number;
  autoSettleDays: number | null;
  onSelect: () => void;
  onDragStart: () => void;
  onDrop: (target: DropTarget) => void;
}) {
  const pulls = useSessionPulls(session, session.settled_by === SettledBy.PullRequest);
  const tip = settledTip(session, pulls, autoSettleDays);
  const wake = section === SessionSection.Snoozed ? session.snoozed_until : null;
  return (
    <li
      className="group relative"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', session.id);
        onDragStart();
      }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDrop({ section, beforeId: session.id });
      }}
    >
      <HoverCard
        card={() => (
          <SessionCard
            session={session}
            repo={repo}
            stateTip={SESSION_STATE_TIP[session.state]}
            badge={<RepoBadge repo={repo} />}
          />
        )}
      >
        <button
          type="button"
          data-session-row
          aria-current={selected}
          title={tip ?? undefined}
          onClick={onSelect}
          className={`flex w-full flex-col gap-0.5 px-2.5 py-1.75 text-[13px] ${item(selected)}`}
        >
          <span className="flex items-center gap-1.5">
            <RepoBadge repo={repo} />
            <span
              className={`min-w-0 flex-1 truncate text-xs ${repo ? 'text-neutral-800' : 'text-neutral-600 italic'}`}
            >
              {repo ? repo.name : 'No Repo'}
            </span>
            {/* On a busy row the Stop button takes this corner while the pointer is on the row or Stop has focus. */}
            <span
              className={`flex flex-none items-center gap-1.5 ${
                isBusy(session) ? "group-hover:invisible group-has-[[aria-label^='Stop']:focus-visible]:invisible" : ''
              }`}
            >
              {session.state === SessionState.Working && (
                <RunChip
                  since={runStart}
                  waiting={session.subagents.some((one) => one.status === SubagentStatus.Working)}
                />
              )}
              {!selected && <DraftBadge sessionId={session.id} />}
              {STATE_WORD[session.state] && (
                <span className="flex-none rounded-sm bg-accent-100 px-1.25 text-[11px] leading-4 font-medium text-accent-700">
                  {STATE_WORD[session.state]}
                </span>
              )}
              {wake !== null ? (
                <span
                  className="flex-none text-[11px] text-neutral-600 tabular-nums"
                  title={
                    isIndefiniteSnooze(wake) ? 'Snoozed until you wake it' : `Wakes ${new Date(wake).toLocaleString()}`
                  }
                >
                  {snoozeWakeLabel(wake, now)}
                </span>
              ) : (
                session.state !== SessionState.Working && (
                  <span
                    className="flex-none text-[11px] text-neutral-600 tabular-nums"
                    title={`Started ${new Date(session.created_at).toLocaleString()}, last active ${new Date(session.last_active_at).toLocaleString()}`}
                  >
                    {ago(session.last_active_at).replace(/ ago$/, '')}
                  </span>
                )
              )}
            </span>
          </span>
          <span className="flex items-center gap-2">
            <span
              aria-hidden
              className={`size-2 flex-none rounded-full ${STATE_DOT[session.state]} ${session.state === SessionState.Working ? 'animate-pulse' : ''}`}
            />
            <span className="min-w-0 flex-1 truncate font-medium">{session.title}</span>
          </span>
          <span className="flex min-w-0 items-center gap-2 pl-4 font-mono text-[11px] text-neutral-600">
            {session.branch ? (
              <span className="flex min-w-0 flex-1 items-center gap-1">
                <span aria-hidden className="size-3.5 flex-none [&>svg]:size-3.5">
                  <BranchIcon />
                </span>
                <span className="min-w-0 truncate">{session.branch}</span>
              </span>
            ) : (
              <span className="flex-1" />
            )}
            <PullRequestChip session={session} />
            <span className="flex-none">{modelName(session.model)}</span>
          </span>
        </button>
      </HoverCard>
      <SessionMenu session={session} snoozed={wake !== null} />
      {isBusy(session) && <RowStop session={session} />}
    </li>
  );
}

/** Whether a search matches: case-insensitive, anywhere in the text. An empty search matches everything. */
const matcher =
  (q: string) =>
  (...texts: (string | null)[]) => {
    const needle = q.trim().toLowerCase();
    return needle === '' || texts.some((text) => text?.toLowerCase().includes(needle));
  };

/**
 * Keyboard browsing of the inbox, as t3code's thread list: Up and Down move between rows without opening them, Enter
 * opens (the row is a button), Right and Left unfold and fold a section from its header, and Shift+F10 or the Context
 * Menu key opens the focused row's menu.
 */
function browseByKeyboard(event: React.KeyboardEvent<HTMLElement>) {
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (!target || event.altKey || event.metaKey || event.ctrlKey) return;
  const row = target.closest<HTMLElement>('[data-session-row]');
  if (row && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.shiftKey) {
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-session-row]')];
    const next = rows[rows.indexOf(row) + (event.key === 'ArrowDown' ? 1 : -1)];
    event.preventDefault();
    next?.focus();
    return;
  }
  if (row && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) {
    event.preventDefault();
    row.closest('li')?.querySelector<HTMLElement>('button[aria-label^="Actions for"]')?.click();
    return;
  }
  const fold = target.closest<HTMLElement>('button[aria-label^="Fold "]');
  if (fold && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
    const open = fold.getAttribute('aria-expanded') === 'true';
    if (open !== (event.key === 'ArrowRight')) fold.click();
    event.preventDefault();
  }
}

/** The inbox's sections, top to bottom, with each header's dot. */
const SECTIONS: { section: SessionSection; label: string; dot: string }[] = [
  { section: SessionSection.Pinned, label: 'Pinned', dot: 'bg-accent' },
  { section: SessionSection.Active, label: 'Active', dot: 'bg-neutral-400' },
  { section: SessionSection.Working, label: 'Working', dot: 'bg-ok' },
  { section: SessionSection.Snoozed, label: 'Snoozed', dot: 'bg-info' },
  { section: SessionSection.Settled, label: 'Settled', dot: 'bg-neutral-300' },
];

/** The call a drop from one section onto another makes; null when the drop does nothing. */
function crossCall(from: SessionSection, to: SessionSection): LifecycleCall | null {
  if (to === SessionSection.Pinned) return { action: 'pin' };
  if (to === SessionSection.Settled) return { action: 'settle' };
  if (to !== SessionSection.Active && to !== SessionSection.Working) return null;
  if (from === SessionSection.Pinned) return { action: 'unpin' };
  if (from === SessionSection.Settled) return { action: 'unsettle' };
  if (from === SessionSection.Snoozed) return { action: 'wake' };
  return null;
}

export function SessionsPane({ selected, onSelect }: { selected: string | null; onSelect: (id: string) => void }) {
  const repos = useRepos();
  const sessions = useRepoSessions();
  const runs = useAgentRuns();
  const lifecycle = useSessionLifecycleSetting();
  const act = useLifecycleAct();
  const [q, setQ] = useStored('workspace.session-search', z.string(), '');
  const [state, setState] = useStored('workspace.session-state', z.enum(['all', 'needs', 'running']), 'all');
  const [repoFilter, setRepoFilter] = useStored('workspace.session-repo', z.string(), ANY);
  const [workingOn] = useStored(WORKING_SECTION_KEY, z.boolean(), true);
  const [starting, setStarting] = useState(false);
  const [all, setAll] = useStored('workspace.sessions-all-settled', z.boolean(), false);
  const [isFolded, toggleFold] = useFolded('session');
  const [dragged, setDragged] = useState<{ session: Session; from: SessionSection } | null>(null);
  // `session.new` from any page opens the form here.
  const newRequested = useSessionNavigation((nav) => nav.newRequested);
  const takeNewRequest = useSessionNavigation((nav) => nav.takeNewRequest);
  useEffect(() => {
    if (!newRequested) return;
    setStarting(true);
    takeNewRequest();
  }, [newRequested, takeNewRequest]);
  const anySnoozed = (sessions.data ?? []).some((session) => session.snoozed_until !== null);
  // A wake time that passes moves its row back without a reload.
  const now = useNow(anySnoozed, 30_000);
  // The inbox in its order, as it shows: the sections top to bottom, a folded one left out (t3code thread order).
  const order: string[] = [];
  const step = (by: 1 | -1) => {
    if (order.length === 0) return false;
    const at = selected === null ? -1 : order.indexOf(selected);
    const next = at < 0 ? (by === 1 ? order[0] : order.at(-1)) : order[(at + by + order.length) % order.length];
    if (next) onSelect(next);
  };
  useCommand('session.next', () => step(1));
  useCommand('session.previous', () => step(-1));
  for (const [index, command] of SESSION_JUMP_COMMANDS.entries()) {
    // biome-ignore lint/correctness/useHookAtTopLevel: a fixed list of nine, called in the same order every render
    useCommand(command, () => {
      const target = order[index];
      if (!target) return false;
      onSelect(target);
    });
  }
  if (repos.isPending || sessions.isPending) return <Empty>Reading Sessions…</Empty>;
  if (repos.isError || sessions.isError) return <Empty>Could not read Sessions.</Empty>;

  const runStartOf = (session: Session) =>
    runs.data?.find((run) => run.session.id === session.id && run.running)?.started_at ?? null;
  const repoOf = (session: Session) => repos.data.data.find((repo) => repo.id === session.repo_id) ?? null;
  const searching = q.trim() !== '';
  const matches = matcher(q);
  const withRepo = new Set(sessions.data.map((session) => session.repo_id).filter((id) => id !== null));
  const hasAnonymous = sessions.data.some(noRepo);
  const repoOptions = [
    { value: ANY, label: 'All Repos', description: `${sessions.data.length} Sessions` },
    ...(hasAnonymous ? [{ value: NO_REPO, label: 'No Repo', description: 'anonymous' }] : []),
    ...ascending(
      repos.data.data.filter((repo) => withRepo.has(repo.id)),
      (repo) => repo.name,
    ).map((repo) => ({
      value: repo.id,
      label: repo.name,
      description: `${sessions.data.filter((session) => session.repo_id === repo.id).length} Sessions`,
    })),
  ];
  const repoPicked = repoOptions.some((option) => option.value === repoFilter) ? repoFilter : ANY;

  const inRepo = sessions.data.filter((session) => {
    if (repoPicked === NO_REPO) return noRepo(session);
    return repoPicked === ANY || session.repo_id === repoPicked;
  });
  const found = inRepo.filter((session) => {
    const repo = repoOf(session);
    return matches(
      session.title,
      session.branch,
      repo?.name ?? 'No Repo',
      repo?.branch ?? null,
      ...session.pull_requests.map((pr) => `#${pr.number}`),
    );
  });
  const counts = { needs: found.filter(needsYou).length, running: found.filter(working).length };
  const listed = found.filter(
    (session) => state === 'all' || (state === 'needs' ? needsYou(session) : working(session)),
  );
  const sectionOf = (session: Session) => sessionSection(session, now, workingOn);
  const rowsOf = (section: SessionSection) =>
    sortSection(
      section,
      listed.filter((session) => sectionOf(session) === section),
    );

  /** Drops a dragged row: the section's action when it comes from another one, then its place. */
  const drop = async (target: DropTarget) => {
    const moving = dragged;
    setDragged(null);
    if (moving === null || moving.session.id === target.beforeId) return;
    let session: Session | null = moving.session;
    if (moving.from !== target.section) {
      const call = crossCall(moving.from, target.section);
      if (call === null) return;
      session = await act(session, call);
      if (session === null) return;
    }
    const placed = sectionOf(session);
    if (placed !== target.section || (placed !== SessionSection.Pinned && placed !== SessionSection.Active)) return;
    const movedId = session.id;
    const others = rowsOf(placed).filter((one) => one.id !== movedId);
    const at = target.beforeId === null ? others.length : others.findIndex((one) => one.id === target.beforeId);
    if (at === -1) return;
    await act(session, { action: 'order', after_id: at === 0 ? null : (others[at - 1]?.id ?? null) });
  };

  const row = (session: Session, section: SessionSection) => (
    <SessionRow
      key={session.id}
      session={session}
      section={section}
      repo={repoOf(session)}
      runStart={runStartOf(session)}
      selected={selected === session.id}
      now={now}
      autoSettleDays={lifecycle.data?.auto_settle_after_days ?? null}
      onSelect={() => onSelect(session.id)}
      onDragStart={() => setDragged({ session, from: section })}
      onDrop={(target) => void drop(target)}
    />
  );

  const group = ({ section, label, dot }: (typeof SECTIONS)[number]) => {
    const rows = rowsOf(section);
    // While a row is dragged, an empty Pinned, Active or Settled shows, to be dropped onto.
    const target = dragged !== null && section !== SessionSection.Working && section !== SessionSection.Snoozed;
    if (rows.length === 0 && !target) return null;
    // Settled starts folded: its stored key records an unfold.
    const settled = section === SessionSection.Settled;
    const folded = settled ? !isFolded('settled:open') : isFolded(section);
    const shown =
      settled && !all && !searching
        ? rows.filter((session, index) => index < SETTLED_SHOWN || session.id === selected)
        : rows;
    const hidden = rows.length - shown.length;
    if (!folded) order.push(...shown.map((session) => session.id));
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: a drop target for a row dragged with the pointer; the row menu does the same by keyboard
      <div
        key={section}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void drop({ section, beforeId: null });
        }}
      >
        <ListGroup
          label={label}
          count={rows.length}
          dot={dot}
          folded={folded}
          onToggle={() => toggleFold(settled ? 'settled:open' : section)}
        >
          {shown.map((session) => row(session, section))}
          {settled && !searching && rows.length > SETTLED_SHOWN && (
            <li>
              <button
                type="button"
                onClick={() => setAll(!all)}
                className="cursor-pointer rounded-sm border-0 bg-transparent px-2.5 py-1 text-xs text-neutral-700 hover:text-text hover:underline"
              >
                {all ? 'Show fewer' : `Show ${hidden} more`}
              </button>
            </li>
          )}
        </ListGroup>
      </div>
    );
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the rows' own buttons (t3code keyboard focus)
    <div className="pb-3" onKeyDown={browseByKeyboard}>
      <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-divider bg-bg px-3 pt-0.5 pb-2">
        <div className="flex items-center gap-1.5">
          <SearchField
            label="Search Sessions"
            title="Matches a Session's title, branch or pull request number, or its Repo's name or checked-out branch"
            value={q}
            placeholder="Search Sessions"
            onChange={setQ}
          />
          <Button
            variant="primary"
            className="h-7.5 flex-none px-3 text-xs"
            aria-expanded={starting}
            title="New Session: pick a Repo and a branch, or none, and talk to the agent"
            onClick={() => setStarting(!starting)}
          >
            + New
          </Button>
        </div>
        {starting && (
          <NewSession
            repos={repos.data.data}
            repoFilter={repoPicked}
            onCreated={(id) => {
              setStarting(false);
              onSelect(id);
            }}
          />
        )}
        <div className="flex items-center gap-1">
          <FilterTabs
            label="Session state"
            value={state}
            onChange={setState}
            filters={[
              { value: 'all', label: 'All' },
              { value: 'needs', label: 'Needs you', count: counts.needs, urgent: true },
              { value: 'running', label: 'Running', count: counts.running },
            ]}
          />
          <Dropdown
            label="Filter by Repo"
            caption=""
            variant="chip"
            opens="down"
            align="right"
            searchable
            value={repoPicked}
            options={repoOptions}
            onChange={setRepoFilter}
            className="ml-auto min-w-0"
            listClassName="w-max min-w-52 max-w-sm"
          />
        </div>
      </div>
      {SECTIONS.filter((one) => workingOn || one.section !== SessionSection.Working).map(group)}
      {listed.length === 0 && (
        <Empty>
          {searching
            ? `No Session matches “${q.trim()}”.`
            : sessions.data.length === 0
              ? 'No Sessions yet. Start one with + New.'
              : 'No Session in this view.'}
        </Empty>
      )}
      {repos.data.data.length === 0 && (
        <p className="m-0 px-4 pt-2 pb-3 text-xs text-neutral-700">Import a Repo in Repos to work on its branches.</p>
      )}
      <LifecycleNotice />
    </div>
  );
}
