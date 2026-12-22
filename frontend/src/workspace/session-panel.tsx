import {
  changeRequestNoun,
  ErrorCode,
  GitHost,
  type LocalServer,
  PrChecks,
  type PrState,
  type Session,
  type SessionDiff,
  SessionKind,
  type Subagent,
  SubagentStatus,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import { isRunning, SUBAGENT_WORD, SubagentAvatar, WithSubagentCard } from '../agents/subagent-look';
import { ActionIcon } from '../components/ui/action-icon';
import { AttachmentViewer, outputAddress, size, type Viewed } from '../components/ui/attachment-viewer';
import { Button, Spinner } from '../components/ui/button';
import { Elapsed } from '../components/ui/elapsed';
import { FileKindIcon, kindOf } from '../components/ui/file-kind';
import {
  AgentIcon,
  CheckCircleIcon,
  ChevronIcon,
  CloseIcon,
  CommitIcon,
  CrossCircleIcon,
  DiffIcon,
  DotCircleIcon,
  FolderIcon,
  GlobeIcon,
  PlusIcon,
  PullRequestIcon,
  PushIcon,
  TerminalIcon,
  TrashIcon,
  VsCodeIcon,
} from '../components/ui/icons';
import { ApiError } from '../lib/api';
import { useLinkPullRequest } from '../lib/pr-host-queries';
import { useRunAction, useSessionActions } from '../lib/project-file-queries';
import { useOutputFiles, useRepos, useUpdateSession } from '../lib/queries';
import { sessionPath } from './links';
import { wantsMainView } from './side-chats';

const STATUS_DOT: Record<SubagentStatus, string> = {
  [SubagentStatus.Working]: 'bg-info',
  [SubagentStatus.Done]: 'bg-ok',
  [SubagentStatus.Failed]: 'bg-diff-del-text',
  [SubagentStatus.Stopped]: 'bg-neutral-500',
  [SubagentStatus.Interrupted]: 'bg-warn',
};

/** The subagents a run waits on: the ones still working, newest last. */
export const workingSubagents = (subagents: Subagent[]): Subagent[] =>
  subagents.filter((one) => one.status === SubagentStatus.Working);

/**
 * Above the composer while the main agent waits on its subagents: how many, their names on hover, and a Stop that ends
 * the run and with it every subagent it started.
 */
export function SubagentWait({
  subagents,
  stopping,
  onStop,
}: {
  subagents: Subagent[];
  stopping: boolean;
  onStop: () => void;
}) {
  const working = workingSubagents(subagents);
  if (working.length === 0) return null;
  const label = `Waiting on ${working.length} ${working.length === 1 ? 'subagent' : 'subagents'}`;
  return (
    <div className="group relative flex w-full items-center gap-3 px-6 py-2 text-sm text-neutral-700">
      <Spinner />
      <span className="flex-none text-text">{label}</span>
      <span className="min-w-0 flex-1 truncate text-neutral-600">
        {working.map((one) => one.description).join(', ')}
      </span>
      <span
        aria-hidden
        className="flex size-7 flex-none items-center justify-center rounded-full border border-line text-xs text-neutral-700"
      >
        i
      </span>
      <button
        type="button"
        disabled={stopping}
        onClick={onStop}
        title="Stop the agent and its subagents"
        className="flex-none cursor-pointer border-0 bg-transparent px-1 text-sm font-semibold text-text hover:text-accent-700 disabled:cursor-default disabled:opacity-50"
      >
        Stop
      </button>
      <div
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-6 z-20 mb-1.5 hidden w-[min(40rem,calc(100%-3rem))] rounded-xl border border-divider bg-popover p-3 text-sm shadow-lg group-focus-within:block group-hover:block"
      >
        <b>{label}</b>
        <ul className="m-0 mt-1.5 list-none space-y-1 p-0">
          {working.map((one) => (
            <li key={one.id} className="flex items-center gap-2">
              <span aria-hidden className={`size-2 flex-none rounded-full ${STATUS_DOT[one.status]}`} />
              <span className="min-w-0 flex-1 truncate">{one.description}</span>
              <Elapsed
                from={one.started_at}
                to={null}
                running
                className="flex-none font-mono text-xs text-neutral-600"
              />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export type Surface = 'browser' | 'terminal' | 'diff';

type RowProps = {
  children: ReactNode;
  onClick?: () => void;
  to?: string;
  href?: string;
  title?: string;
  icon?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  /** The accessible name, when the text alone would repeat another control's. */
  label?: string;
  /** Set on a row that opens or folds more rows: whether they are shown now. */
  expanded?: boolean;
};

function Row({
  children,
  onClick,
  to,
  href,
  title,
  icon,
  label,
  expanded,
  danger = false,
  disabled = false,
}: RowProps) {
  const cls = `flex w-full items-center gap-3 rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm no-underline enabled:cursor-pointer enabled:hover:bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-50 ${danger ? 'text-accent-700' : 'text-text'}`;
  const inner = (
    <>
      {icon && <span className="flex w-4 flex-none justify-center text-neutral-700">{icon}</span>}
      {children}
    </>
  );
  if (to)
    return (
      <Link to={to} title={title} aria-label={label} className={cls}>
        {inner}
      </Link>
    );
  if (href)
    return (
      <a href={href} target="_blank" rel="noreferrer" title={title} aria-label={label} className={cls}>
        {inner}
      </a>
    );
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      aria-expanded={expanded}
      onClick={onClick}
      disabled={disabled}
      className={cls}
    >
      {inner}
    </button>
  );
}

const Section = ({ label, children }: { label?: string; children: ReactNode }) => (
  <div className="border-t border-line px-2 py-2 first:border-t-0">
    {label && <div className="px-3 pt-1 pb-1.5 text-xs text-neutral-600">{label}</div>}
    {children}
  </div>
);

/**
 * The Session Repo's Actions, its own and its `ops-console.json`'s, each a row that runs it as a Session process and
 * opens the Terminals. An invalid file shows its error in one line.
 */
function ActionList({ sessionId, onRan }: { sessionId: string; onRan: () => void }) {
  const actions = useSessionActions(sessionId);
  const run = useRunAction(sessionId);
  const list = actions.data?.actions ?? [];
  // A Session the daemon no longer has is gone from the page in a moment; nothing to say here.
  const failed = actions.isError && !(actions.error instanceof ApiError && actions.error.code === ErrorCode.NotFound);
  if (actions.isPending || (list.length === 0 && !actions.data?.error && !failed)) return null;
  return (
    <Section label="Actions">
      {failed && (
        <p role="alert" className="m-0 px-3 pb-1 text-xs text-accent-700">
          Could not read the Actions: {actions.error?.message}
        </p>
      )}
      {actions.data?.error && (
        <p role="alert" className="m-0 px-3 pb-1 text-xs text-warn">
          ops-console.json is invalid: {actions.data.error}
        </p>
      )}
      {list.map((action) => (
        <Row
          key={action.id}
          icon={<ActionIcon icon={action.icon} />}
          disabled={run.isPending}
          label={`Run ${action.name}`}
          title={`${action.command}\nRuns as a Session process · script.${action.id}.run`}
          onClick={() => run.mutate(action.id, { onSuccess: onRan })}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate">{action.name}</span>
            <span className="block truncate text-xs text-neutral-600">
              {action.source === 'repo' ? 'This Repo' : 'ops-console.json'}
              {action.run_on_worktree_create ? ' · setup' : ''}
              {action.run_on_settle ? ' · on settle' : ''}
            </span>
          </span>
        </Row>
      ))}
      {run.isError && (
        <p role="alert" className="m-0 px-3 pb-1 text-xs text-accent-700">
          {run.error.message}
        </p>
      )}
    </Section>
  );
}

/** What the Session's Git host calls a pull request. */
type Noun = ReturnType<typeof changeRequestNoun>;

/** Rows shown before "Show N more". */
const OUTPUT_FILES_SHOWN = 5;

/** The Output files of the Session, newest first, the newest few with the rest behind "Show N more"; each a row that opens the Viewer. */
function OutputFileList({ sessionId }: { sessionId: string }) {
  const files = useOutputFiles(sessionId);
  const [viewed, setViewed] = useState<Viewed | null>(null);
  // The Session whose full list is open, so another Session starts folded.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const newest = [...(files.data ?? [])].sort((a, b) => b.modified_at.localeCompare(a.modified_at));
  if (newest.length === 0) return null;
  const hidden = newest.length - OUTPUT_FILES_SHOWN;
  const all = openFor === sessionId;
  const shown = all || hidden <= 0 ? newest : newest.slice(0, OUTPUT_FILES_SHOWN);
  return (
    <Section label="Output files">
      <ul aria-label="Files the agent wrote" className="m-0 list-none p-0">
        {shown.map((file) => (
          <li key={file.name}>
            <Row
              icon={<FileKindIcon kind={kindOf(file.name)} size={14} />}
              title={`Open ${file.name}`}
              onClick={() => setViewed({ name: file.name, address: outputAddress(sessionId, file.name) })}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{file.name}</span>
              <span className="flex-none font-mono text-xs text-neutral-700">{size(file.size)}</span>
            </Row>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <Row
          icon={<ChevronIcon open={all} />}
          expanded={all}
          label={all ? 'Show less output files' : `Show ${hidden} more output files`}
          onClick={() => setOpenFor(all ? null : sessionId)}
        >
          {all ? 'Show less' : `Show ${hidden} more`}
        </Row>
      )}
      {viewed && <AttachmentViewer viewed={viewed} onClose={() => setViewed(null)} />}
    </Section>
  );
}

const CHECKS: Record<PrChecks, { word: string; tip: string } | null> = {
  [PrChecks.None]: null,
  [PrChecks.Running]: { word: 'running', tip: 'CI checks are still running on the newest commit' },
  [PrChecks.Passed]: { word: 'passed', tip: 'Every CI check passed on the newest commit' },
  [PrChecks.Failed]: { word: 'failed', tip: 'At least one CI check failed on the newest commit' },
};

/** The pull request's CI state as a small ring: green tick, red cross, or an amber dot while it runs. */
function ChecksMark({ checks }: { checks: PrChecks }) {
  const shown = CHECKS[checks];
  if (shown === null) return null;
  return (
    <span title={shown.tip} className="flex items-center gap-1 text-neutral-700">
      {checks === PrChecks.Passed ? (
        <CheckCircleIcon tone="text-ok" />
      ) : checks === PrChecks.Failed ? (
        <CrossCircleIcon tone="text-diff-del-text" />
      ) : (
        <DotCircleIcon tone="text-warn" />
      )}
      checks {shown.word}
    </span>
  );
}

/** A pull request of the Session. `info` is what the Git host's list says of it; null while that list is unread or lacks it. */
export type PullRequestRow = {
  number: number;
  href: string;
  to: string | null;
  info: { title: string; checks: PrChecks; state: PrState } | null;
};

/** Rows shown before "Show N more". */
const PULL_REQUESTS_SHOWN = 3;

function PullRequestItem({ row, noun }: { row: PullRequestRow; noun: Noun }) {
  const { number, to, href, info } = row;
  return (
    <div className="flex flex-col gap-1 px-3 py-2 text-sm">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex w-4 flex-none justify-center text-accent-2-600">
          <PullRequestIcon />
        </span>
        <span className="min-w-0 flex-1 leading-snug break-words">{info?.title ?? `${noun.title} #${number}`}</span>
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-7 text-xs">
        {to && (
          <Link
            to={to}
            title={`Open ${noun.long} #${number} on the Pull requests page`}
            className="text-neutral-700 no-underline hover:underline"
          >
            {noun.short} #{number} →
          </Link>
        )}
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          title={`Open ${noun.long} #${number} on the Git host`}
          className="text-neutral-700 no-underline hover:underline"
        >
          #{number} on host ↗
        </a>
        {info && <span className="text-neutral-700">{info.state}</span>}
        {info && <ChecksMark checks={info.checks} />}
      </div>
    </div>
  );
}

/** The pull requests of the Session, the first few with the rest behind "Show N more". */
function PullRequestList({ rows, noun }: { rows: PullRequestRow[]; noun: Noun }) {
  const [all, setAll] = useState(false);
  if (rows.length === 0) return null;
  const hidden = rows.length - PULL_REQUESTS_SHOWN;
  const shown = all || hidden <= 0 ? rows : rows.slice(0, PULL_REQUESTS_SHOWN);
  return (
    <>
      {shown.map((row) => (
        <PullRequestItem key={row.number} row={row} noun={noun} />
      ))}
      {hidden > 0 && (
        <Row icon={<ChevronIcon open={all} />} expanded={all} onClick={() => setAll((now) => !now)}>
          {all ? 'Show less' : `Show ${hidden} more`}
        </Row>
      )}
    </>
  );
}

/** Link pull request: adds a pull request of the Session's Repo to its list by the address the operator pastes. */
function LinkPullRequest({ sessionId, noun }: { sessionId: string; noun: Noun }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const link = useLinkPullRequest(sessionId);
  const close = () => {
    setOpen(false);
    setUrl('');
    link.reset();
  };
  if (!open) {
    return (
      <Row
        icon={<PullRequestIcon />}
        onClick={() => setOpen(true)}
        title={`Add a ${noun.long} of this Repo to the Session by its address`}
      >
        Link {noun.long}
      </Row>
    );
  }
  return (
    <form
      aria-label={`Link ${noun.long}`}
      className="flex flex-col gap-1.5 px-3 py-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (url.trim() !== '') link.mutate(url.trim(), { onSuccess: close });
      }}
    >
      <input
        aria-label={`${noun.title} address`}
        // biome-ignore lint/a11y/noAutofocus: the field opens because the operator asked to paste here
        autoFocus
        value={url}
        placeholder={
          noun.short === 'MR'
            ? 'https://gitlab.com/owner/name/-/merge_requests/12'
            : 'https://github.com/owner/name/pull/12'
        }
        onChange={(event) => setUrl(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') close();
        }}
        className="w-full rounded-md border border-line bg-card px-2 py-1 font-mono text-xs text-text focus-visible:outline-2 focus-visible:outline-accent"
      />
      {link.error && (
        <span role="alert" className="text-xs text-accent-700">
          {link.error.message}
        </span>
      )}
      <span className="flex justify-end gap-1.5">
        <Button className="px-2.5 py-1 text-xs" onClick={close}>
          Cancel
        </Button>
        <Button
          type="submit"
          variant="primary"
          className="px-2.5 py-1 text-xs"
          disabled={link.isPending || url.trim() === ''}
        >
          {link.isPending && <Spinner />}
          Link
        </Button>
      </span>
    </form>
  );
}

/** What the Commit, push & PR split button does. */
export type Publish = {
  /** Files with changes not committed yet. */
  uncommitted: number;
  /** The branch is the default one, or the Session is running: nothing to commit, push or open from here. */
  blocked: string | null;
  canOpenPullRequest: boolean;
  onCommit: () => void;
  onPush: () => void;
  onOpenPullRequest: () => void;
  pushing: boolean;
  error: string | null;
};

/**
 * T3's split button: the row does the next step (Commit while files are uncommitted, then Create PR when the branch can
 * open one, else Push), and its chevron lists the three.
 */
function PublishRow({ publish, noun }: { publish: Publish; noun: Noun }) {
  const [open, setOpen] = useState(false);
  const { uncommitted, blocked, canOpenPullRequest } = publish;
  const next =
    uncommitted > 0
      ? { label: 'Commit', run: publish.onCommit }
      : canOpenPullRequest
        ? { label: `Create ${noun.short}`, run: publish.onOpenPullRequest }
        : { label: 'Push', run: publish.onPush };
  const act = (run: () => void) => {
    setOpen(false);
    run();
  };
  const item =
    'flex w-full items-center gap-3 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-sm text-text enabled:cursor-pointer enabled:hover:bg-neutral-200 disabled:cursor-not-allowed disabled:opacity-45';
  return (
    <div className="relative">
      {open && (
        <button
          type="button"
          aria-hidden
          tabIndex={-1}
          className="fixed inset-0 z-40 cursor-default"
          onClick={() => setOpen(false)}
        />
      )}
      <div className="flex items-center rounded-lg hover:bg-neutral-200/60">
        <button
          type="button"
          title={blocked ?? `${next.label}: the next step for this branch`}
          disabled={blocked !== null || publish.pushing}
          onClick={next.run}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm text-text disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className="flex w-4 flex-none justify-center text-neutral-700">
            {publish.pushing ? <Spinner /> : <PushIcon />}
          </span>
          <span className="flex-1 truncate">Commit, push &amp; {noun.short}</span>
        </button>
        <button
          type="button"
          aria-label={`Commit, push and ${noun.short} options`}
          aria-expanded={open}
          title={`Commit, Push or Create ${noun.short}`}
          disabled={blocked !== null}
          onClick={() => setOpen((now) => !now)}
          className="mr-1 flex size-7 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-neutral-700 hover:text-text disabled:cursor-not-allowed disabled:opacity-50"
        >
          <ChevronIcon open={open} />
        </button>
      </div>
      {open && (
        <div
          role="menu"
          className="absolute right-1 left-1 z-50 mt-1 rounded-lg border border-line bg-popover p-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            disabled={uncommitted === 0}
            onClick={() => act(publish.onCommit)}
            className={item}
          >
            <CommitIcon />
            <span className="flex-1">Commit</span>
            {uncommitted > 0 && <span className="font-mono text-xs text-neutral-600">{uncommitted}</span>}
          </button>
          <button type="button" role="menuitem" onClick={() => act(publish.onPush)} className={item}>
            <PushIcon />
            Push
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={!canOpenPullRequest}
            onClick={() => act(publish.onOpenPullRequest)}
            className={item}
          >
            <PullRequestIcon />
            Create {noun.short}
          </button>
        </div>
      )}
      {publish.error && (
        <p role="alert" className="m-0 px-3 pb-1 text-xs text-accent-700">
          {publish.error}
        </p>
      )}
    </div>
  );
}

/**
 * The Session's context in one card, as the thread panel of T3 Code: the surfaces to open beside the conversation, the
 * branch and its pull request, the changes, the servers its processes started, the lineage (the Session that started
 * it, the Sessions it started, and the subagents of its latest run), and the actions on the Session itself.
 */
export function SessionPanel({
  session,
  branch,
  pullRequests,
  publish,
  branchControl,
  folder,
  diff,
  servers,
  hasBrowser,
  browserPort,
  terminalsRunning,
  terminalsOpen,
  links,
  remove,
  onOpen,
  onOpenServer,
  sideChats = null,
  onClose,
}: {
  session: Session;
  branch: string | null;
  /** The pull requests to list, newest first. */
  pullRequests: PullRequestRow[];
  /** Commit, Push and Create PR; null when the Session has no branch of its own. */
  publish: Publish | null;
  /** The branch picker, drawn where the branch name goes. */
  branchControl: ReactNode;
  /** Opens the Session's worktree in the editor or the file manager of this machine. */
  folder: { disabled: boolean; onEditor: () => void; onFolder: () => void; error: string | null } | null;
  diff: SessionDiff | undefined;
  servers: LocalServer[];
  hasBrowser: boolean;
  /** A server of this Session is listening on this port and no browser tab shows it. */
  browserPort: number | null;
  /** Processes of this Session that are running. */
  terminalsRunning: number;
  terminalsOpen: boolean;
  /** Rows for the Alert this Session belongs to and the skill its last job followed. */
  links: ReactNode;
  remove: { disabled: boolean; title: string; error: string | null; onDelete: () => void };
  onOpen: (surface: Surface) => void;
  onOpenServer: (port: number) => void;
  /** Side chats: open one beside the Session (in the main view with `main`), or start one; null where none can ask. */
  sideChats?: {
    starting: boolean;
    error: string | null;
    onOpen: (chatId: string, main: boolean) => void;
    onNew: () => void;
  } | null;
  onClose: () => void;
}) {
  const own = servers.filter((server) => server.session_id === session.id);
  const update = useUpdateSession(session.id);
  const allRepos = useRepos().data?.data ?? [];
  const noun = changeRequestNoun(allRepos.find((repo) => repo.id === session.repo_id)?.host ?? GitHost.Github);
  // The other Repos tagged with `&name`, A to Z; a Repo that is gone or removed is not listed.
  const openedRepos = allRepos
    .filter((repo) => session.extra_repo_ids.includes(repo.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  const changed = diff && diff.files.length > 0 ? diff : null;
  const ordered = [...session.subagents].sort(
    (a, b) => Number(b.status === SubagentStatus.Working) - Number(a.status === SubagentStatus.Working),
  );
  const running = ordered.filter(isRunning).length;
  const lineage = session.spawned_by !== null || session.spawned.length > 0 || ordered.length > 0;
  return (
    <aside aria-label="Session" className="flex min-h-0 w-full flex-col overflow-y-auto bg-bg p-3">
      <div className="rounded-2xl border border-line bg-card shadow-md">
        <div className="flex items-center justify-between px-5 pt-3 pb-1">
          <h3 className="m-0 text-sm font-semibold">Session</h3>
          <button
            type="button"
            aria-label="Close the Session panel"
            title="Close this panel"
            onClick={onClose}
            className="flex size-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-neutral-700 hover:bg-neutral-200 hover:text-text"
          >
            <CloseIcon />
          </button>
        </div>
        {folder && (
          <Section>
            <div className="flex items-center">
              <div className="min-w-0 flex-1">
                <Row
                  icon={<VsCodeIcon />}
                  disabled={folder.disabled}
                  onClick={folder.onEditor}
                  title="Open this Session's folder in Visual Studio Code"
                >
                  Open in VS Code
                </Row>
              </div>
              <button
                type="button"
                aria-label="Show the folder"
                title="Show this Session's folder in the file manager"
                disabled={folder.disabled}
                onClick={folder.onFolder}
                className="mr-2 flex size-7 flex-none cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-neutral-700 hover:bg-neutral-200 hover:text-text disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FolderIcon />
              </button>
            </div>
            {folder.error && (
              <p role="alert" className="m-0 px-3 pb-1 text-xs text-accent-700">
                {folder.error}
              </p>
            )}
          </Section>
        )}
        <Section label="Open a surface">
          {hasBrowser && (
            <Row
              icon={<GlobeIcon />}
              onClick={() => onOpen('browser')}
              title={
                browserPort === null
                  ? 'Open the Session’s browser beside the conversation'
                  : `A server of this Session is listening on :${browserPort}. Open the browser to see it.`
              }
            >
              <span className="flex-1">Browser</span>
              {browserPort !== null && (
                <span className="rounded-full bg-ok px-1.5 font-mono text-[10px] leading-4 font-semibold text-on-fill">
                  :{browserPort}
                </span>
              )}
            </Row>
          )}
          {hasBrowser && (
            <Row
              icon={<TerminalIcon />}
              onClick={() => onOpen('terminal')}
              title={
                terminalsOpen
                  ? 'Hide the terminals. Their processes keep running.'
                  : 'Run your dev server, a script or a shell for this Session'
              }
            >
              <span className="flex-1">Terminals</span>
              {terminalsRunning > 0 && (
                <span className="flex items-center gap-1 font-mono text-xs font-semibold">
                  <span aria-hidden className="size-1.5 rounded-full bg-ok" />
                  {terminalsRunning}
                </span>
              )}
            </Row>
          )}
          {hasBrowser && (
            <Row
              icon={<DiffIcon />}
              onClick={() => onOpen('diff')}
              title="The Diff panel: the branch's changes, uncommitted files, each turn and each commit"
            >
              <span className="flex-1">Diff</span>
              {changed && (
                <span className="font-mono text-xs font-semibold">
                  <span className="text-diff-add-text">+{changed.additions}</span>{' '}
                  <span className="text-diff-del-text">−{changed.deletions}</span>
                </span>
              )}
            </Row>
          )}
        </Section>
        {(branch || publish) && (
          <Section>
            {branch && (
              <div className="px-1 py-1" title="The branch this Session works on. Pick another to switch.">
                {branchControl}
              </div>
            )}
            <PullRequestList rows={pullRequests} noun={noun} />
            {session.kind === SessionKind.Repo && <LinkPullRequest sessionId={session.id} noun={noun} />}
            {publish && <PublishRow publish={publish} noun={noun} />}
          </Section>
        )}
        {own.length > 0 && (
          <Section label="Servers">
            {own.map((server) => (
              <Row
                key={server.port}
                icon={<GlobeIcon />}
                onClick={() => onOpenServer(server.port)}
                title="Open this server in the browser"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate">localhost:{server.port}</span>
                  <span className="block text-xs text-neutral-600">Agent · {server.process}</span>
                </span>
              </Row>
            ))}
          </Section>
        )}
        {hasBrowser && session.repo_id !== null && session.pr_number === null && (
          <ActionList
            sessionId={session.id}
            onRan={() => {
              if (!terminalsOpen) onOpen('terminal');
            }}
          />
        )}
        {openedRepos.length > 0 && (
          <Section label="Repos">
            <ul aria-label="Repos open to this Session" className="m-0 flex list-none flex-wrap gap-1.5 p-0 px-3 pb-1">
              {openedRepos.map((repo) => (
                <li
                  key={repo.id}
                  className="flex items-center gap-1.5 rounded-full border border-line bg-card px-2 py-0.5 text-xs"
                >
                  <FolderIcon size={14} />
                  <span className="font-mono">{repo.name}</span>
                  <button
                    type="button"
                    aria-label={`Close ${repo.name} to this Session`}
                    title="Stop opening this Repo to the Session. Applies from its next run."
                    disabled={update.isPending}
                    onClick={() =>
                      update.mutate({ extra_repo_ids: session.extra_repo_ids.filter((id) => id !== repo.id) })
                    }
                    className="flex size-4 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-200 hover:text-text disabled:cursor-default disabled:opacity-50"
                  >
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        )}
        {sideChats && (
          <Section label="Side chats">
            {session.side_chats.map((chat) => (
              <Link
                key={chat.id}
                to={sessionPath(chat.id)}
                title="Open beside this Session. Cmd or Ctrl click opens it in the main view."
                onClick={(event) => {
                  if (wantsMainView(event)) return;
                  event.preventDefault();
                  sideChats.onOpen(chat.id, false);
                }}
                className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-text no-underline hover:bg-neutral-200"
              >
                <span className="flex w-4 flex-none justify-center text-neutral-700">
                  <AgentIcon />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{chat.title}</span>
                  <span className="block text-xs text-neutral-600">
                    {chat.used ? chat.state.replace('_', ' ') : 'not used yet'}
                  </span>
                </span>
              </Link>
            ))}
            <Row
              icon={<PlusIcon />}
              disabled={sideChats.starting}
              onClick={sideChats.onNew}
              title="Ask a side question with this Session's context, folder, model and Access mode while it keeps working"
            >
              New side chat
            </Row>
            {sideChats.error && (
              <p role="alert" className="m-0 px-3 pb-1 text-xs text-accent-700">
                {sideChats.error}
              </p>
            )}
          </Section>
        )}
        <OutputFileList sessionId={session.id} />
        {links && <Section>{links}</Section>}
        {lineage && (
          <Section label={running > 0 ? `Lineage · ${running} running` : 'Lineage'}>
            {session.spawned_by && (
              <Row
                icon={<AgentIcon />}
                to={sessionPath(session.spawned_by.id)}
                title="The Session whose agent started this one with a task for this Repo"
              >
                <span className="min-w-0 flex-1 truncate">Started from {session.spawned_by.title} →</span>
              </Row>
            )}
            {session.spawned.map((child) => (
              <Row key={child.id} icon={<AgentIcon />} to={sessionPath(child.id)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{child.title}</span>
                  <span className="block text-xs text-neutral-600">
                    {child.repo_name ?? 'Session'} · {child.state.replace('_', ' ')}
                  </span>
                </span>
              </Row>
            ))}
            {ordered.map((one) => (
              <WithSubagentCard key={one.id} subagent={one} branch={session.branch}>
                <div className="flex items-center gap-3 px-3 py-1.5 text-sm">
                  <SubagentAvatar running={isRunning(one)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{one.description}</span>
                    <span className="block text-xs text-neutral-600">
                      {one.type ?? 'Subagent'} · {SUBAGENT_WORD[one.status]}
                    </span>
                  </span>
                  <Elapsed
                    from={one.started_at}
                    to={one.finished_at}
                    running={isRunning(one)}
                    className="flex-none font-mono text-xs text-neutral-600"
                  />
                </div>
              </WithSubagentCard>
            ))}
          </Section>
        )}
        <Section>
          <Row icon={<TrashIcon />} danger title={remove.title} disabled={remove.disabled} onClick={remove.onDelete}>
            Delete
          </Row>
          {remove.error && (
            <p role="alert" className="m-0 px-3 pb-1 text-xs text-accent-700">
              {remove.error}
            </p>
          )}
        </Section>
      </div>
    </aside>
  );
}
