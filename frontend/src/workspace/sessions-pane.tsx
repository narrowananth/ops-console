import {
  ErrorCode,
  PrState,
  type Repo,
  SESSION_JUMP_COMMANDS,
  type Session,
  type SessionGroup,
  SessionKind,
  type SessionRowItem,
  type SessionRowLayout,
  SessionSection,
  SessionState,
  SettledBy,
  SubagentStatus,
  sessionSection,
  sortSection,
  WorkspaceMode,
} from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { modelName } from '../agent-runs/run-look';
import { StopIcon } from '../agents/stop-run';
import { useAppearance } from '../appearance/settings';
import { Button, Spinner } from '../components/ui/button';
import { type ContextMenuEntry, contextMenuHandlers } from '../components/ui/context-menu';
import { Dropdown } from '../components/ui/dropdown';
import { useNow } from '../components/ui/elapsed';
import { Empty } from '../components/ui/empty';
import { BranchIcon, PullRequestIcon } from '../components/ui/icons';
import { item } from '../components/ui/item';
import { useCommand, useShortcutLabel } from '../keybindings/commands';
import { isMacPlatform } from '../keybindings/match';
import { useActiveShortcuts, useModifierHeld } from '../keybindings/modifier-hint';
import { ApiError } from '../lib/api';
import { useDefaultWorkspaceMode } from '../lib/git-queries';
import { useSetSessionModel } from '../lib/palette-queries';
import {
  useAgentRuns,
  useBranches,
  useCreateAnonymousSession,
  useCreateRepoSession,
  useInboxSessions,
  useRepos,
  useStopSession,
} from '../lib/queries';
import { setStored, useStored, useStoredValue } from '../lib/remember';
import { useSessionGroupActions, useSessionGroups } from '../lib/session-groups-queries';
import { type LifecycleCall, useSessionLifecycleSetting } from '../lib/session-lifecycle-queries';
import { ascending } from '../lib/sort';
import { ago } from '../monitor/scan-scope';
import { showPaletteNotice } from '../palette/palette-notice';
import { takePendingPrompt } from '../palette/prompt-links';
import { LayoutApprovalDialog } from '../repos/layout-approval-dialog';
import { RepoBadge } from '../repos/repo-badge';
import { groupHeading, inRepoOrder, shownRepos } from '../repos/repo-order';
import { attachToDraft, filesIn } from './attachments';
import { WORKING_SECTION_KEY } from './inbox-settings';
import { sessionDraftKey } from './links';
import { FilterTabs, ListGroup, SearchField, useFolded } from './list-parts';
import { setSessionDrag } from './mentions';
import { GroupBlock } from './session-group-block';
import {
  HoverCard,
  PULL_COLOUR,
  PullLines,
  SessionCard,
  type SessionPull,
  useSessionPulls,
} from './session-hover-card';
import {
  GroupDialog,
  heldUnread,
  LifecycleNotice,
  ROW_BUTTON,
  readCall,
  SessionMenu,
  settleBlocker,
  showNotice,
  unreadBlocker,
  useLifecycleAct,
  useLifecycleBatch,
  useSessionActions,
} from './session-lifecycle';
import { useSessionNavigation } from './session-navigation';

/** A page of Settled Sessions: Show more adds another. A search, or the open Session, lifts the limit. */
const SETTLED_PAGE = 10;
/** Each Session group's fold, per section, kept in this browser. */
const GROUP_FOLDS_KEY = 'workspace.session-group-folds';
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
function RepoStart({
  repo,
  groupId,
  previous,
  onCreated,
}: {
  repo: Repo;
  groupId: string | null;
  /** The branch of the newest Session in this Repo, for Use previous branch; null when it has none. */
  previous: string | null;
  onCreated: (id: string) => void;
}) {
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
  // The Repo's Defaults, then Settings › Worktrees, then a Session worktree.
  const machineMode = useDefaultWorkspaceMode();
  const [mode, setMode] = useState<WorkspaceMode | null>(null);
  const workspace = mode ?? repo.default_workspace_mode ?? machineMode.data ?? WorkspaceMode.Worktree;
  const choose = (name: string) => {
    create.reset();
    setFresh(null);
    setBranch(name);
  };
  const [note, setNote] = useState<string | null>(null);
  const takePrevious = () => {
    if (previous === null) return setNote(`No earlier Session in ${repo.name} to take a branch from`);
    setNote(null);
    if (known.some((b) => b.name === previous)) choose(previous);
    else setNote(`${previous}, the previous Session's branch, is gone from ${repo.name}`);
  };
  useCommand('composer.previousWorktree', takePrevious);
  const previousKey = useShortcutLabel('composer.previousWorktree');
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
                ...(groupId === null ? {} : { group_id: groupId }),
                workspace_mode: workspace,
              },
              { onSuccess: (s) => onCreated(s.id) },
            )
          }
        >
          Start
        </Button>
      </div>
      <div className="flex items-center gap-1.5 text-xs text-neutral-700">
        <span>Works in</span>
        <Dropdown<WorkspaceMode>
          label={`Workspace for a new Session in ${repo.name}`}
          caption=""
          compact
          value={workspace}
          options={[
            {
              value: WorkspaceMode.Worktree,
              label: 'Worktree',
              description: 'A Session worktree of its own; your folder stays as it is',
            },
            {
              value: WorkspaceMode.Folder,
              label: 'Repo folder',
              description: `${repo.path}, checking the branch out there`,
            },
          ]}
          onChange={(next) => {
            create.reset();
            setMode(next);
          }}
          align="left"
          className="min-w-32"
          listClassName="w-max max-w-md"
        />
      </div>
      <div className="flex items-center gap-2 text-xs text-neutral-700">
        <button
          type="button"
          onClick={takePrevious}
          disabled={previous === null}
          title={
            previous === null
              ? `No earlier Session in ${repo.name}`
              : `Work on ${previous}, the branch of the newest Session in ${repo.name}${previousKey ? ` (${previousKey})` : ''}`
          }
          className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 underline disabled:cursor-default disabled:text-neutral-600 disabled:no-underline"
        >
          Use previous branch
        </button>
        {note && <span role="status">{note}</span>}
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
function AnonymousStart({ groupId, onCreated }: { groupId: string | null; onCreated: (id: string) => void }) {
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
          onClick={() =>
            create.mutate(groupId === null ? {} : { group_id: groupId }, {
              onSuccess: (session) => onCreated(session.id),
            })
          }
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
  sessions,
  requested,
  repoFilter,
  group,
  onPick,
  onCreated,
}: {
  repos: Repo[];
  /** Every Session of the inbox, for the previous branch in a Repo. */
  sessions: Session[];
  /** The Repo a key asked for (`session.newInRepo`, Start in background); null for none. */
  requested: string | null;
  repoFilter: string;
  /** New Session in group: the group it joins when it starts; null for none. */
  group: SessionGroup | null;
  /** The operator picked a Repo: a Repo a key asked for gives way. */
  onPick: () => void;
  onCreated: (id: string) => void;
}) {
  // Hidden Repos stay out; Repo groups head the list, pinned Repos first in each.
  const usable = inRepoOrder(shownRepos(repos.filter((repo) => !repo.missing)));
  const [stored, setStored] = useStored('workspace.new-repo', z.string(), '');
  const known = (id: string) => id === NO_REPO || usable.some((repo) => repo.id === id);
  const choice =
    [requested ?? '', repoFilter, stored].find((id) => id !== '' && id !== ANY && known(id)) ??
    usable[0]?.id ??
    NO_REPO;
  const repo = usable.find((candidate) => candidate.id === choice);
  const previous =
    repo === undefined
      ? null
      : (sessions
          .filter((one) => one.repo_id === repo.id && one.kind === SessionKind.Repo && one.branch !== null)
          .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]?.branch ?? null);
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border border-line bg-card p-2 shadow-sm">
      {group && (
        <div className="text-xs text-neutral-700">
          Joins the group <strong className="text-text">{group.name}</strong> when it starts.
        </div>
      )}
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
            group: groupHeading(candidate, usable),
          })),
        ]}
        onChange={(id) => {
          onPick();
          setStored(id);
        }}
        align="left"
        heading="Start in"
        searchable
        className="font-mono"
        listClassName="w-max min-w-60 max-w-md"
      />
      {repo ? (
        <RepoStart key={repo.id} repo={repo} groupId={group?.id ?? null} previous={previous} onCreated={onCreated} />
      ) : (
        <AnonymousStart groupId={group?.id ?? null} onCreated={onCreated} />
      )}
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

/**
 * Where a dragged row is dropped: onto a row of a section, placed before it, or onto the section's end. `groupId` is the
 * group of the row or heading it fell on: the row joins it, or leaves its own when it falls among ungrouped rows.
 */
type DropTarget = { section: SessionSection; beforeId: string | null; groupId?: string | null };

/** What the hover button of a row does in its section: Reopen a settled row, else Settle. */
type QuickAction = 'settle' | 'unsettle';

const quickActionOf = (section: SessionSection): QuickAction =>
  section === SessionSection.Settled ? 'unsettle' : 'settle';

const QUICK_LABEL: Record<QuickAction, string> = { settle: 'Settle', unsettle: 'Reopen' };

type QuickHandlers = {
  /** A press with the pointer: a click acts on the row, a drag acts on every row it passes over. */
  pointerDown: (event: React.PointerEvent, session: Session, section: SessionSection, action: QuickAction) => void;
  /** Enter or Space on the button: the row alone. */
  keyboard: (session: Session, action: QuickAction) => void;
};

/**
 * Settle or Reopen on hover (t3code's row controls). Press and drag down or up from it to act on a run of rows in
 * the same section; Escape cancels.
 */
function QuickAction({
  session,
  section,
  handlers,
}: {
  session: Session;
  section: SessionSection;
  handlers: QuickHandlers;
}) {
  const action = quickActionOf(section);
  const blocked = action === 'settle' ? settleBlocker(session) : null;
  return (
    <button
      type="button"
      aria-label={`${QUICK_LABEL[action]} ${session.title}`}
      disabled={blocked !== null}
      title={
        blocked ?? `${QUICK_LABEL[action]}. Drag down or up to ${QUICK_LABEL[action].toLowerCase()} the rows it passes.`
      }
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        handlers.pointerDown(event, session, section, action);
      }}
      onClick={(event) => {
        // A pointer press already acted on pointer up; a key press arrives as a click with no pointer.
        if (event.detail === 0) handlers.keyboard(session, action);
      }}
      className={`absolute top-1/2 right-10 -translate-y-1/2 touch-none px-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 disabled:cursor-not-allowed disabled:opacity-0 group-hover:disabled:opacity-50 ${ROW_BUTTON}`}
    >
      {QUICK_LABEL[action]}
    </button>
  );
}

/**
 * A row's lines as the saved Session row layout places its pieces. The default is three lines: the Repo's badge and
 * name, with the state word and time; the title; then the branch, the pull requests and the model.
 */
/** The default row's spacing: the bottom line sits under the title, past the state dot. */
const LINE_LOOK = { top: 'gap-1.5', middle: 'gap-2', bottom: 'gap-2 pl-4' } as const;

function RowLines({
  session,
  repo,
  runStart,
  selected,
  layout,
}: {
  session: Session;
  repo: Repo | null;
  runStart: string | null;
  selected: boolean;
  layout: SessionRowLayout;
}) {
  // On a busy row the Stop button takes the top right corner while the pointer is on the row or Stop has focus.
  const underStop = isBusy(session)
    ? "group-hover:invisible group-has-[[aria-label^='Stop']:focus-visible]:invisible"
    : '';
  const piece = (one: SessionRowItem, key: string): React.ReactNode => {
    switch (one) {
      case 'repoIcon':
        return <RepoBadge key={key} repo={repo} />;
      case 'repoName':
        return (
          <span
            key={key}
            className={`min-w-0 truncate text-xs ${repo ? 'text-neutral-800' : 'text-neutral-600 italic'}`}
          >
            {repo ? repo.name : 'No Repo'}
          </span>
        );
      case 'status':
        return (
          <span key={key} className={`flex flex-none items-center gap-1.5 ${underStop}`}>
            {session.state === SessionState.Working && (
              <RunChip
                since={runStart}
                waiting={session.subagents.some((sub) => sub.status === SubagentStatus.Working)}
              />
            )}
            {!selected && <DraftBadge sessionId={session.id} />}
            {STATE_WORD[session.state] && (
              <span className="flex-none rounded-sm bg-accent-100 px-1.25 text-[11px] leading-4 font-medium text-accent-700">
                {STATE_WORD[session.state]}
              </span>
            )}
          </span>
        );
      case 'time':
        return session.state === SessionState.Working ? null : (
          <span
            key={key}
            className={`flex-none text-[11px] text-neutral-600 tabular-nums ${underStop}`}
            title={`Started ${new Date(session.created_at).toLocaleString()}, last active ${new Date(session.last_active_at).toLocaleString()}`}
          >
            {ago(session.last_active_at).replace(/ ago$/, '')}
          </span>
        );
      case 'stateDot':
        return (
          <span
            key={key}
            aria-hidden
            className={`size-2 flex-none rounded-full ${STATE_DOT[session.state]} ${session.state === SessionState.Working ? 'animate-pulse' : ''}`}
          />
        );
      case 'title':
        return (
          <span key={key} className="flex min-w-0 items-center gap-2">
            {session.unread && (
              <span
                role="img"
                aria-label="Unread"
                title="A turn finished since you last looked"
                className="size-1.5 flex-none rounded-full bg-accent"
              />
            )}
            <span className={`min-w-0 truncate ${session.unread ? 'font-bold' : 'font-medium'}`}>{session.title}</span>
          </span>
        );
      case 'branch':
        return session.branch ? (
          <span key={key} className="flex min-w-0 items-center gap-1 font-mono text-[11px] text-neutral-600">
            <span aria-hidden className="size-3.5 flex-none [&>svg]:size-3.5">
              <BranchIcon />
            </span>
            <span className="min-w-0 truncate">{session.branch}</span>
          </span>
        ) : null;
      case 'pullRequest':
        return (
          <span key={key} className="flex-none font-mono text-[11px] text-neutral-600">
            <PullRequestChip session={session} />
          </span>
        );
      case 'model':
        return (
          <span key={key} className="flex-none font-mono text-[11px] text-neutral-600">
            {modelName(session.model)}
          </span>
        );
      case 'spacer':
        return <span key={key} aria-hidden className="flex-1" />;
    }
  };
  return (['top', 'middle', 'bottom'] as const).map((line) =>
    layout[line].length === 0 ? null : (
      <span key={line} data-row-line={line} className={`flex min-w-0 items-center ${LINE_LOOK[line]}`}>
        {layout[line].map((one, index) => piece(one, `${one}-${index}`))}
      </span>
    ),
  );
}

function SessionRow({
  session,
  section,
  repo,
  runStart,
  selected,
  autoSettleDays,
  onSelect,
  onDragStart,
  onDrop,
  inRange,
  onQuick,
  picked,
  bulk,
  jumpHint,
  onPopOut,
}: {
  session: Session;
  section: SessionSection;
  repo: Repo | null;
  runStart: string | null;
  selected: boolean;
  autoSettleDays: number | null;
  /** A click: plain opens the row; with Mod or Shift it picks rows, which the list decides. */
  onSelect: (event?: React.MouseEvent) => void;
  onDragStart: () => void;
  onDrop: (target: DropTarget) => void;
  /** A drag down or up from a Settle or Reopen button covers this row. */
  inRange: boolean;
  /** Settle or Reopen on this row: a press, or the start of a drag over a range of rows. */
  onQuick: QuickHandlers;
  /** In the Selection. */
  picked: boolean;
  /** The Selection's actions, when this row is one of several picked: its right-click menu acts on them all. */
  bulk: (() => ContextMenuEntry[]) | null;
  /** The `session.jump.N` shortcut shown while the modifier is held; null while it is not. */
  jumpHint: (() => string | null) | null;
  onPopOut: () => void;
}) {
  const pulls = useSessionPulls(session, session.settled_by === SettledBy.PullRequest);
  const actions = useSessionActions(session, onPopOut);
  const menu = contextMenuHandlers(`Actions for ${session.title}`, bulk ?? actions.entries);
  const hint = jumpHint?.() ?? null;
  const tip = settledTip(session, pulls, autoSettleDays);
  // Files dragged from the computer are over the row: dropped, they open the Session in its composer (t3code).
  const [filesOver, setFilesOver] = useState(false);
  const rowLayout = useAppearance((state) => state.rowLayout);
  return (
    <li
      className={`group relative ${inRange || filesOver || picked ? 'rounded-md bg-accent-100 ring-1 ring-accent-300' : ''}`}
      data-row-id={session.id}
      data-section={section}
      data-picked={picked || undefined}
      data-unread={session.unread || undefined}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'copyMove';
        event.dataTransfer.setData('text/plain', session.id);
        // Dropped on a composer, the Session goes into the message as a chip.
        setSessionDrag(event.dataTransfer, session);
        onDragStart();
      }}
      onDragOver={(event) => {
        event.preventDefault();
        if (event.dataTransfer.types.includes('Files')) setFilesOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFilesOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        setFilesOver(false);
        const files = filesIn(event.dataTransfer);
        if (files.length > 0) {
          attachToDraft(session.id, files);
          onSelect();
          return;
        }
        onDrop({ section, beforeId: session.id, groupId: session.group_id });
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
          onClick={(event) => onSelect(event)}
          className={`flex w-full flex-col gap-0.5 px-2.5 py-1.75 text-[13px] ${item(selected)}`}
        >
          <RowLines session={session} repo={repo} runStart={runStart} selected={selected} layout={rowLayout} />
        </button>
      </HoverCard>
      <QuickAction session={session} section={section} handlers={onQuick} />
      <SessionMenu session={session} actions={bulk ?? actions.entries} />
      {isBusy(session) && <RowStop session={session} />}
      {hint && (
        <kbd
          data-jump-hint
          className="pointer-events-none absolute top-1.5 right-2 rounded-sm border border-line bg-card px-1 font-mono text-[11px] text-neutral-800 shadow-sm"
        >
          {hint}
        </kbd>
      )}
      {actions.dialog}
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
 * opens (the row is a button), and Right and Left unfold and fold a section from its header. Shift+F10 or the Context
 * Menu key opens the focused row's menu, which the row handles.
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
  { section: SessionSection.Settled, label: 'Settled', dot: 'bg-neutral-300' },
];

/** The call a drop from one section onto another makes; null when the drop does nothing. */
function crossCall(from: SessionSection, to: SessionSection): LifecycleCall | null {
  if (to === SessionSection.Pinned) return { action: 'pin' };
  if (to === SessionSection.Settled) return { action: 'settle' };
  if (to !== SessionSection.Active && to !== SessionSection.Working) return null;
  if (from === SessionSection.Pinned) return { action: 'unpin' };
  if (from === SessionSection.Settled) return { action: 'unsettle' };
  return null;
}

/** The Selection's bar and right-click menu: what can be done to every picked row at once. */
function bulkEntries(
  picked: Session[],
  run: (call: LifecycleCall) => void,
  groupsOn: boolean,
  group: () => void,
): ContextMenuEntry[] {
  const settleable = picked.filter((one) => one.settled_at === null && settleBlocker(one) === null);
  const markable = picked.filter((one) => unreadBlocker(one) === null);
  return [
    { heading: `${picked.length} Sessions` },
    {
      label: 'Settle',
      disabled: settleable.length === 0,
      title: settleable.length === 0 ? 'None of them can settle now' : undefined,
      onSelect: () => run({ action: 'settle' }),
    },
    { label: 'Pin', onSelect: () => run({ action: 'pin' }) },
    { label: 'Mark read', onSelect: () => run({ action: 'read' }) },
    {
      label: 'Mark unread',
      disabled: markable.length === 0,
      title: markable.length === 0 ? 'No turn has finished in any of them' : undefined,
      onSelect: () => run({ action: 'unread' }),
    },
    ...(groupsOn ? [{ label: 'Add to group…', onSelect: group }] : []),
    { separator: true },
    { label: 'Archive', onSelect: () => run({ action: 'archive' }) },
  ];
}

/** The Mod key of a click: Cmd on macOS, Ctrl elsewhere. */
const modClick = (event: React.MouseEvent) => (isMacPlatform() ? event.metaKey : event.ctrlKey);

export function SessionsPane({
  selected,
  onSelect,
  onPopOut = () => undefined,
}: {
  selected: string | null;
  onSelect: (id: string) => void;
  /** Open in a window, from a row's menu. */
  onPopOut?: (id: string) => void;
}) {
  const repos = useRepos();
  const sessions = useInboxSessions();
  const runs = useAgentRuns();
  const lifecycle = useSessionLifecycleSetting();
  const act = useLifecycleAct();
  const [q, setQ] = useStored('workspace.session-search', z.string(), '');
  const [state, setState] = useStored('workspace.session-state', z.enum(['all', 'needs', 'running']), 'all');
  const [repoFilter, setRepoFilter] = useStored('workspace.session-repo', z.string(), ANY);
  const [byRepo, setByRepo] = useStored('workspace.session-by-repo', z.boolean(), false);
  const [workingOn] = useStored(WORKING_SECTION_KEY, z.boolean(), true);
  const [starting, setStarting] = useState(false);
  const [isFolded, toggleFold] = useFolded('session');
  const setModel = useSetSessionModel();
  const [dragged, setDragged] = useState<
    { kind: 'session'; session: Session; from: SessionSection } | { kind: 'group'; groupId: string } | null
  >(null);
  // A drag down or up from a row's Settle or Reopen button: the rows it covers.
  const [range, setRange] = useState<{ section: SessionSection; ids: Set<string> } | null>(null);
  // Settled pages: how many rows each Settled list shows, by section or section and group.
  const [settledShown, setSettledShown] = useState<Record<string, number>>({});
  // Each group's fold, by section, as this browser left it (t3code: each device remembers).
  const [groupFolds, setGroupFolds] = useStored(GROUP_FOLDS_KEY, z.record(z.string(), z.boolean()), {});
  // New Session in group: the group the form starts the Session in.
  const [newGroup, setNewGroup] = useState<SessionGroup | null>(null);
  // The Selection: rows picked with Mod+click or Shift+click, kept in this window only.
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const [groupingPicked, setGroupingPicked] = useState(false);
  const modifierHeld = useModifierHeld();
  const jumpKeys = useActiveShortcuts(SESSION_JUMP_COMMANDS, modifierHeld);
  // The Repo `session.newInRepo` or Start in background asked the form to open on.
  const [requestedRepo, setRequestedRepo] = useState<string | null>(null);
  const groupsQuery = useSessionGroups();
  const groupActions = useSessionGroupActions();
  const batch = useLifecycleBatch();
  const groupsOn = groupsQuery.data?.enabled ?? false;
  const groupList = groupsQuery.data?.groups ?? [];
  // `session.new` from any page opens the form here.
  const newRequested = useSessionNavigation((nav) => nav.newRequested);
  const takeNewRequest = useSessionNavigation((nav) => nav.takeNewRequest);
  const newRepo = useSessionNavigation((nav) => nav.newRepo);
  useEffect(() => {
    if (!newRequested) return;
    setRequestedRepo(newRepo);
    setNewGroup(null);
    setStarting(true);
    takeNewRequest();
  }, [newRequested, newRepo, takeNewRequest]);
  // Escape clears the Selection before anything else takes it, such as Stop.
  useEffect(() => {
    if (picked.size === 0) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.querySelector('[role="menu"], [role="dialog"], [role="alertdialog"]'))
        return;
      event.preventDefault();
      event.stopPropagation();
      setPicked(new Set());
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [picked.size]);
  // The sidebar's Search lands in the search field.
  const searchRequested = useSessionNavigation((nav) => nav.searchRequested);
  const takeSearchRequest = useSessionNavigation((nav) => nav.takeSearchRequest);
  useEffect(() => {
    if (!searchRequested) return;
    document.querySelector<HTMLInputElement>('input[aria-label="Search Sessions"]')?.focus();
    takeSearchRequest();
  }, [searchRequested, takeSearchRequest]);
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
  // Mark read or unread: the picked rows, else the open Session (t3code thread.toggleRead).
  useCommand('session.toggleRead', () => {
    const all = sessions.data ?? [];
    const targets =
      picked.size > 0 ? all.filter((one) => picked.has(one.id)) : all.filter((one) => one.id === selected);
    if (targets.length === 0) return false;
    const call: LifecycleCall = targets.some((one) => one.unread) ? { action: 'read' } : { action: 'unread' };
    const able = call.action === 'unread' ? targets.filter((one) => unreadBlocker(one) === null) : targets;
    if (able.length === 0)
      return void showNotice('No turn has finished yet, so there is nothing to mark unread', null, true);
    for (const one of able) if (call.action === 'unread' && one.id === selected) heldUnread.add(one.id);
    if (able.length === 1 && able[0]) void act(able[0], readCall(able[0]));
    else void batch(able, call);
  });
  if (repos.isPending || sessions.isPending) return <Empty>Reading Sessions…</Empty>;
  if (repos.isError || sessions.isError) return <Empty>Could not read Sessions.</Empty>;

  const runStartOf = (session: Session) =>
    runs.data?.find((run) => run.session.id === session.id && run.running)?.started_at ?? null;
  const repoOf = (session: Session) => repos.data.data.find((repo) => repo.id === session.repo_id) ?? null;
  const searching = q.trim() !== '';
  const matches = matcher(q);
  const withRepo = new Set(sessions.data.map((session) => session.repo_id).filter((id) => id !== null));
  const hasAnonymous = sessions.data.some(noRepo);
  const filterRepos = inRepoOrder(
    repos.data.data.filter((repo) => withRepo.has(repo.id) && (repo.hidden_at === null || repo.id === repoFilter)),
  );
  const repoRank = new Map(inRepoOrder(repos.data.data).map((repo, index) => [repo.id, index]));
  const repoOptions = [
    { value: ANY, label: 'All Repos', description: `${sessions.data.length} Sessions` },
    ...(hasAnonymous ? [{ value: NO_REPO, label: 'No Repo', description: 'anonymous' }] : []),
    // Hidden Repos stay out of the filter, unless it is the one picked.
    ...filterRepos.map((repo) => ({
      value: repo.id,
      label: repo.name,
      description: `${sessions.data.filter((session) => session.repo_id === repo.id).length} Sessions`,
      group: groupHeading(repo, filterRepos),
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
  // A grouped Session stays with its group while it runs: it does not move to Working (t3code's group order).
  const sectionOf = (session: Session) => {
    const section = sessionSection(session, workingOn);
    return groupsOn && session.group_id !== null && section === SessionSection.Working
      ? SessionSection.Active
      : section;
  };
  const rowsOf = (section: SessionSection) =>
    sortSection(
      section,
      listed.filter((session) => sectionOf(session) === section),
    );
  const groupOf = (id: string | null) => (id === null ? null : (groupList.find((one) => one.id === id) ?? null));
  /** A group's Sessions of a section in the group's order, the first one first. */
  const inGroup = (rows: Session[], groupId: string) =>
    rows.filter((session) => session.group_id === groupId).sort((a, b) => (a.group_order ?? 0) - (b.group_order ?? 0));

  /**
   * Drops a dragged row: the section's action when it comes from another one; then into the group it fell in, out of
   * its own when it fell among ungrouped rows, and its place.
   */
  const drop = async (target: DropTarget) => {
    const moving = dragged;
    setDragged(null);
    if (moving === null || moving.kind !== 'session' || moving.session.id === target.beforeId) return;
    let session: Session | null = moving.session;
    if (moving.from !== target.section) {
      const call = crossCall(moving.from, target.section);
      if (call === null) return;
      session = await act(session, call);
      if (session === null) return;
    }
    if (groupsOn && target.groupId !== undefined) {
      if (target.groupId === null) {
        if (session.group_id !== null) session = await groupActions.leave.mutateAsync(session.id).catch(() => null);
      } else {
        const members = inGroup(rowsOf(target.section), target.groupId).filter((one) => one.id !== moving.session.id);
        const at = target.beforeId === null ? -1 : members.findIndex((one) => one.id === target.beforeId);
        // Before a row of the group: after the one above it. On the heading or the group's end: last.
        const afterId = at === -1 ? (members.at(-1)?.id ?? null) : at === 0 ? null : (members[at - 1]?.id ?? null);
        await groupActions.join
          .mutateAsync({ sessionId: session.id, to: { group_id: target.groupId, after_id: afterId } })
          .catch((error: Error) => showNotice(error.message, null, true));
        return;
      }
      if (session === null) return;
    }
    const placed = sectionOf(session);
    if (placed !== target.section || (placed !== SessionSection.Pinned && placed !== SessionSection.Active)) return;
    const movedId = session.id;
    const others = rowsOf(placed).filter((one) => one.id !== movedId && one.group_id === null);
    const at = target.beforeId === null ? others.length : others.findIndex((one) => one.id === target.beforeId);
    if (at === -1) return;
    await act(session, { action: 'order', after_id: at === 0 ? null : (others[at - 1]?.id ?? null) });
  };

  /** A group's heading dropped on another's: it moves to just after it, or first when that one is first. */
  const dropGroup = (onto: string) => {
    const moving = dragged;
    setDragged(null);
    if (moving === null || moving.kind !== 'group' || moving.groupId === onto) return;
    const others = groupList.filter((one) => one.id !== moving.groupId);
    const at = others.findIndex((one) => one.id === onto);
    groupActions.update.mutate(
      { id: moving.groupId, change: { after_id: at <= 0 ? null : (others[at - 1]?.id ?? null) } },
      { onError: (error) => showNotice(error.message, null, true) },
    );
  };

  // Rows in the order they show, by section, for a drag over a run of Settle buttons.
  const shownIn = new Map<SessionSection, string[]>();
  const sessionById = new Map(listed.map((session) => [session.id, session]));

  const quick: QuickHandlers = {
    keyboard: (session, action) => void act(session, { action }),
    pointerDown: (event, session, section, action) => {
      const anchor = session.id;
      const ids = shownIn.get(section) ?? [];
      let covered = [anchor];
      let cancelled = false;
      const startY = event.clientY;
      const rangeTo = (id: string) => {
        const from = ids.indexOf(anchor);
        const to = ids.indexOf(id);
        if (from === -1 || to === -1) return;
        covered = ids.slice(Math.min(from, to), Math.max(from, to) + 1);
        setRange({ section, ids: new Set(covered) });
      };
      const onMove = (move: PointerEvent) => {
        if (Math.abs(move.clientY - startY) < 4 && covered.length === 1) return;
        const under = document.elementFromPoint(move.clientX, move.clientY)?.closest<HTMLElement>('[data-row-id]');
        if (under?.dataset.section === section && under.dataset.rowId) rangeTo(under.dataset.rowId);
      };
      const onKey = (key: KeyboardEvent) => {
        if (key.key !== 'Escape') return;
        cancelled = true;
        end();
      };
      const end = () => {
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('keydown', onKey, true);
        setRange(null);
      };
      const onUp = () => {
        end();
        if (cancelled) return;
        const targets = covered.flatMap((id) => sessionById.get(id) ?? []);
        if (targets.length === 1 && targets[0]) void act(targets[0], { action });
        else if (targets.length > 1) void batch(targets, { action });
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('keydown', onKey, true);
    },
  };

  /** A plain click opens the row and clears the Selection; Mod+click toggles a row; Shift+click picks a run of rows. */
  const click = (id: string, event?: React.MouseEvent) => {
    const mod = event !== undefined && modClick(event);
    const shift = event?.shiftKey === true;
    if (!mod && !shift) {
      setPicked(new Set());
      anchor.current = id;
      onSelect(id);
      return;
    }
    const next = new Set(picked);
    // The first pick starts from the open Session.
    if (next.size === 0 && selected !== null && selected !== id && sessionById.has(selected)) next.add(selected);
    if (shift) {
      const from = anchor.current !== null && order.includes(anchor.current) ? anchor.current : selected;
      const a = from === null ? -1 : order.indexOf(from);
      const b = order.indexOf(id);
      if (a === -1 || b === -1) next.add(id);
      else for (const one of order.slice(Math.min(a, b), Math.max(a, b) + 1)) next.add(one);
    } else if (next.has(id)) next.delete(id);
    else next.add(id);
    anchor.current = id;
    setPicked(next);
  };
  const pickedSessions = sessions.data.filter((one) => picked.has(one.id));
  /** Runs one call on every picked row; those it refuses stay, and one toast counts the rest. */
  const runOnPicked = (call: LifecycleCall) => {
    const targets =
      call.action === 'settle'
        ? pickedSessions.filter((one) => one.settled_at === null)
        : call.action === 'pin'
          ? pickedSessions.filter((one) => one.pinned_at === null)
          : call.action === 'read'
            ? pickedSessions.filter((one) => one.unread)
            : call.action === 'unread'
              ? pickedSessions.filter((one) => !one.unread)
              : pickedSessions;
    setPicked(new Set());
    if (targets.length === 0) return void showNotice('Nothing to change', null);
    if (call.action === 'unread' && selected !== null && picked.has(selected)) heldUnread.add(selected);
    void batch(targets, call);
  };
  const bulkMenu = () => bulkEntries(pickedSessions, runOnPicked, groupsOn, () => setGroupingPicked(true));

  const row = (session: Session, section: SessionSection) => (
    <SessionRow
      key={session.id}
      session={session}
      section={section}
      repo={repoOf(session)}
      runStart={runStartOf(session)}
      selected={selected === session.id}
      autoSettleDays={lifecycle.data?.auto_settle_after_days ?? null}
      onSelect={(event) => click(session.id, event)}
      picked={picked.has(session.id)}
      bulk={picked.has(session.id) && picked.size > 1 ? () => bulkMenu() : null}
      // Read when the row draws, once the whole order is known.
      jumpHint={modifierHeld ? () => jumpKeys[order.indexOf(session.id)] ?? null : null}
      onPopOut={() => onPopOut(session.id)}
      onDragStart={() => setDragged({ kind: 'session', session, from: section })}
      onDrop={(target) => void drop(target)}
      inRange={range?.section === section && range.ids.has(session.id)}
      onQuick={quick}
    />
  );

  /** How many of a Settled list show; Show more adds a page of 10 (t3code's Settled paging). */
  const limitOf = (key: string) => (searching ? Number.POSITIVE_INFINITY : (settledShown[key] ?? SETTLED_PAGE));
  const showMore = (key: string) =>
    setSettledShown((now) => ({ ...now, [key]: (now[key] ?? SETTLED_PAGE) + SETTLED_PAGE }));
  /** A Settled list cut to its pages; the open Session always shows. */
  const paged = (key: string, settled: boolean, rows: Session[]) => {
    if (!settled) return { shown: rows, hidden: 0 };
    const limit = limitOf(key);
    const shown = rows.filter((session, index) => index < limit || session.id === selected);
    return { shown, hidden: rows.length - shown.length };
  };
  const moreButton = (key: string, hidden: number) =>
    hidden > 0 && (
      <li key={`${key}:more`}>
        <button
          type="button"
          onClick={() => showMore(key)}
          className="cursor-pointer rounded-sm border-0 bg-transparent px-2.5 py-1 text-xs text-neutral-700 hover:text-text hover:underline"
        >
          Show more ({hidden})
        </button>
      </li>
    );

  const group = ({ section, label, dot }: (typeof SECTIONS)[number]) => {
    const rows = rowsOf(section);
    // While a row is dragged, an empty Pinned, Active or Settled shows, to be dropped onto.
    const target = dragged !== null && section !== SessionSection.Working;
    if (rows.length === 0 && !target) return null;
    // Settled starts folded: its stored key records an unfold.
    const settled = section === SessionSection.Settled;
    const folded = settled ? !isFolded('settled:open') : isFolded(section);
    const groupsHere = groupsOn ? groupList.filter((one) => rows.some((session) => session.group_id === one.id)) : [];
    const ungrouped = groupsOn ? rows.filter((session) => groupOf(session.group_id) === null) : rows;
    // Group by Repo: each Repo's Sessions together, in the Repos' order, keeping their order within it.
    const rank = (session: Session) =>
      session.repo_id === null
        ? Number.MAX_SAFE_INTEGER
        : (repoRank.get(session.repo_id) ?? Number.MAX_SAFE_INTEGER - 1);
    const loose = paged(section, settled, byRepo ? [...ungrouped].sort((a, b) => rank(a) - rank(b)) : ungrouped);
    const visible: string[] = [];
    const blocks = groupsHere.map((one) => {
      const members = inGroup(rows, one.id);
      const key = `${section}:${one.id}`;
      // Settled groups start folded; the browser remembers each opened or closed group.
      const closed = groupFolds[key] ?? settled;
      const page = paged(key, settled, members);
      const showing = closed ? page.shown.filter((session) => session.id === selected) : page.shown;
      visible.push(...showing.map((session) => session.id));
      return (
        <GroupBlock
          key={one.id}
          group={one}
          section={section}
          members={members}
          folded={closed}
          countLabel={settled && page.hidden > 0 ? `${page.shown.length}+` : String(members.length)}
          onToggle={() => setGroupFolds((now) => ({ ...now, [key]: !closed }))}
          onNewSession={() => {
            setNewGroup(one);
            setStarting(true);
          }}
          onDragStart={() => setDragged({ kind: 'group', groupId: one.id })}
          onDrop={() => {
            if (dragged?.kind === 'group') dropGroup(one.id);
            else void drop({ section, beforeId: null, groupId: one.id });
          }}
          batch={batch}
          allSessions={sessions.data}
        >
          {showing.map((session) => row(session, section))}
          {!closed && moreButton(key, page.hidden)}
        </GroupBlock>
      );
    });
    visible.push(...loose.shown.map((session) => session.id));
    shownIn.set(section, visible);
    if (!folded) order.push(...visible);
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: a drop target for a row dragged with the pointer; the row menu does the same by keyboard
      <div
        key={section}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void drop({ section, beforeId: null, ...(groupsOn ? { groupId: null } : {}) });
        }}
      >
        <ListGroup
          label={label}
          count={rows.length}
          dot={dot}
          folded={folded}
          onToggle={() => toggleFold(settled ? 'settled:open' : section)}
        >
          {blocks}
          {loose.shown.map((session, index) => {
            const previous = loose.shown[index - 1];
            if (!byRepo || (previous && previous.repo_id === session.repo_id)) return row(session, section);
            const repo = repoOf(session);
            const heading = repo?.group_name ? `${repo.group_name} › ${repo.name}` : (repo?.name ?? 'No Repo');
            return [
              <li
                key={`${section}:repo:${session.repo_id ?? 'none'}`}
                aria-label={`Repo ${heading}`}
                className="flex items-center gap-1.5 px-2.5 pt-2 pb-0.5 text-[11px] font-semibold text-neutral-600"
              >
                <RepoBadge repo={repo} />
                <span className="truncate">{heading}</span>
              </li>,
              row(session, section),
            ];
          })}
          {moreButton(section, loose.hidden)}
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
            onClick={() => {
              setNewGroup(null);
              setRequestedRepo(null);
              setStarting(!starting);
            }}
          >
            + New
          </Button>
        </div>
        {starting && (
          <NewSession
            repos={repos.data.data}
            sessions={sessions.data}
            requested={requestedRepo}
            onPick={() => setRequestedRepo(null)}
            repoFilter={repoPicked}
            group={newGroup}
            onCreated={(id) => {
              setStarting(false);
              // A prompt link that opened the form hands its prompt and model to the Session it made.
              const linked = takePendingPrompt();
              if (linked) {
                setStored(sessionDraftKey(id), z.string(), '', linked.prompt);
                if (linked.model)
                  setModel.mutate(
                    { id, model: linked.model },
                    {
                      onError: () =>
                        showPaletteNotice(`The link's model ${linked.model} is not available. The default model runs.`),
                    },
                  );
              }
              setNewGroup(null);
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
          <button
            type="button"
            aria-pressed={byRepo}
            title="Group by Repo: each Repo's Sessions under its name, Repo groups first"
            onClick={() => setByRepo(!byRepo)}
            className={`flex-none cursor-pointer rounded-md border px-1.5 py-0.5 text-xs ${byRepo ? 'border-accent-400 bg-accent-100 text-accent-700' : 'border-transparent bg-transparent text-neutral-700 hover:text-text'}`}
          >
            By Repo
          </button>
        </div>
        {picked.size > 0 && (
          <SelectionBar count={picked.size} entries={bulkMenu()} onClear={() => setPicked(new Set())} />
        )}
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
      {groupingPicked && (
        <GroupDialog
          sessions={pickedSessions}
          onClose={() => {
            setGroupingPicked(false);
            setPicked(new Set());
          }}
        />
      )}
    </div>
  );
}

/** Over the list while rows are picked: how many, and what can be done to them all. */
function SelectionBar({
  count,
  entries,
  onClear,
}: {
  count: number;
  entries: ContextMenuEntry[];
  onClear: () => void;
}) {
  return (
    <div
      role="toolbar"
      aria-label="Selected Sessions"
      className="flex flex-wrap items-center gap-1 rounded-lg border border-accent-300 bg-accent-100 px-2 py-1.5 text-xs"
    >
      <span className="mr-1 font-semibold">{count} selected</span>
      {entries.flatMap((entry) =>
        'onSelect' in entry
          ? [
              <button
                key={entry.label}
                type="button"
                disabled={entry.disabled}
                title={entry.title}
                onClick={entry.onSelect}
                className="cursor-pointer rounded-md border border-line bg-card px-2 py-0.5 text-xs text-text hover:border-accent-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {entry.label}
              </button>,
            ]
          : [],
      )}
      <button
        type="button"
        onClick={onClear}
        title="Clear the selection (Escape)"
        className="ml-auto cursor-pointer border-0 bg-transparent px-1 text-xs text-neutral-700 hover:text-text hover:underline"
      >
        Clear
      </button>
    </div>
  );
}
