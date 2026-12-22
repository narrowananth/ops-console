import {
  FolderTarget,
  type Message,
  PrState,
  Scope,
  SessionKind,
  SessionState,
  type SkillRef,
} from '@ops-console/shared';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { z } from 'zod';
import { SubagentRow } from '../agents/subagent-row';
import { Timeline, type TimelineHandle } from '../agents/timeline';
import { FindActive, WorkFolder } from '../agents/timeline-context';
import { outputsByMessage } from '../agents/transcript';
import { BROWSE_PARAM, setActiveBrowserPanel } from '../app/web-links';
import { BrowserLinksProvider } from '../browser/browser-links';
import { BROWSER_PANEL, BrowserPanel, type OpenRequest } from '../browser/browser-panel';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { freshServers, serverAddress, sessionPort } from '../browser/servers';
import { Button, buttonClasses } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Empty } from '../components/ui/empty';
import { BellIcon, BookIcon, CopyIcon, DockWindowIcon, PanelIcon } from '../components/ui/icons';
import { type PathwayState, StatusPill } from '../components/ui/pathway';
import { ResizeHandle, usePanelWidth } from '../components/ui/resize-handle';
import { useCommand, useKeybindingContext, useShortcutLabel } from '../keybindings/commands';
import { useShowsRepo } from '../lib/background-lease';
import { copyLabel, useCopy } from '../lib/clipboard';
import {
  useAlert,
  useBrowserTabCount,
  useCheckpoints,
  useDeletePrompt,
  useEditMessage,
  useForkSession,
  useLocalServers,
  useMessages,
  useOpenFolder,
  useOutputFiles,
  useProcesses,
  usePushSession,
  useRepoPullRequests,
  useRepoSessions,
  useRepos,
  useRestartAgent,
  useRewindMessage,
  useRunningProcessCount,
  useSessionDiff,
  useSessionPullRequest,
  useStartProcess,
  useStartSideChat,
  useStopSession,
  warmSession,
} from '../lib/queries';
import { useStored } from '../lib/remember';
import { useScopes } from '../lib/remote-queries';
import { useLifecycle } from '../lib/session-lifecycle-queries';
import { useRegenerateTitle } from '../lib/text-generation-queries';
import { Followed, lastJob } from '../triggers/job-steps';
import { ActionCommands } from './action-commands';
import { BranchSwitcher } from './branch-switcher';
import { addCite } from './cites';
import { CommitDialog } from './commit-dialog';
import type { ComposerCommand } from './composer-menus';
import { ConversationMap, ScrollToEnd, useFollowLatest } from './conversation';
import { DeleteSessionDialog } from './delete-session-dialog';
import { PROACTIVE_FILES, PROACTIVE_LINES, proactiveDiffs } from './diff-settings';
import { closeEdit, EditPrompt, openEdit, useEditOpen } from './edit-prompt';
import { FindBar } from './find-bar';
import { alertPath, pullRequestPath, sessionPath } from './links';
import { OpenPullRequestForm } from './open-pull-request';
import { fileRestore, RewindDialog } from './rewind-dialog';
import { type ReplySelection, type SelectionAction, SelectionActions } from './selection-actions';
import { type Reverted, SessionComposer } from './session-composer';
import { DIFF_PANEL, DiffPanel, showLatestTurn } from './session-diff';
import { heldUnread, SessionMenu, settleBlocker, showNotice, useLifecycleAct } from './session-lifecycle';
import { type PullRequestRow, SessionPanel, SubagentWait, type Surface, workingSubagents } from './session-panel';
import { SESSION_STATE_TIP } from './sessions-pane';
import { SideChatPane } from './side-chat-pane';
import {
  draftSideChat,
  openSideChatKey,
  openSideChatSchema,
  quoted,
  SideChatOpenIn,
  showSideChatInPanel,
  useSideChatOpenIn,
} from './side-chats';
import { SubagentApprovals, SyncingMessages } from './subagent-approval';
import { WorkspaceChoice } from './workspace-choice';

// xterm is a third of the page's code, and only an open dock needs it.
const TerminalsDock = lazy(async () => ({ default: (await import('../browser/terminals-dock')).TerminalsDock }));

/** The Session card's size: narrow, as the thread panel of T3 Code, with the conversation keeping the rest. */
const SESSION_PANEL = { key: 'workspace.session-card-width', initial: 380, narrowest: 300, keep: 480 };

/** A side chat's tab: wide enough for its conversation beside the Session's. */
const SIDE_CHAT_PANEL = { key: 'workspace.side-chat-width', initial: 460, narrowest: 320, keep: 560 };

/** What `view.reopenClosed` brings back, newest last: a right-panel surface, or a browser tab by its address. */
type Closed = { kind: 'surface'; surface: 'browser' | 'diff' | 'session' } | { kind: 'tab'; url: string };
/** The closed surfaces and tabs a Session keeps to reopen, as t3code keeps its closed panel tabs. */
const MAX_CLOSED = 20;
const NO_MESSAGES: Message[] = [];

/** The header's buttons, drawn as its side-panel toggle is. */
const HEADER_BUTTON = 'px-2.5 py-1 text-xs';
const HEADER_MENU_BUTTON = buttonClasses({
  variant: 'plain',
  className: `${HEADER_BUTTON} aria-expanded:bg-neutral-200`,
});

/**
 * One Session: its conversation, composer and panels. `onPopOut`, where given, moves it into a window of its own; a
 * Session's own window passes none.
 */
export function SessionView({ id, onGone, onPopOut }: { id: string; onGone: () => void; onPopOut?: () => void }) {
  const sessions = useRepoSessions();
  const repos = useRepos();
  const messages = useMessages(id);
  const outputFiles = useOutputFiles(id);
  const outputs = useMemo(
    () => outputsByMessage(messages.data ?? [], outputFiles.data ?? []),
    [messages.data, outputFiles.data],
  );
  const { mutateAsync: edit } = useEditMessage(id);
  const { mutateAsync: fork } = useForkSession();
  const navigate = useNavigate();
  const deletePrompt = useDeletePrompt(id);
  // What the last edit or delete did to the files, until the operator closes it or sends again.
  const [reverted, setReverted] = useState<Reverted | null>(null);
  const editLast = useCallback(
    (messageId: string, text: string, skill: SkillRef | undefined) =>
      edit({ messageId, text, skill }).then((result) => setReverted({ result, deleted: false })),
    [edit],
  );
  // One function for every message, so a stream that changes the last one draws only that one.
  const startEdit = useCallback((message: Message) => openEdit(id, message), [id]);
  const deleteFrom = useCallback((messageId: string) => {
    setDeleteFiles(true);
    setDeleting(messageId);
  }, []);
  // The prompt the operator asked to delete, while the question is open, and whether its files go back too.
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteFiles, setDeleteFiles] = useState(true);
  // The prompt Edit from here asked about, while its question is open.
  const [rewinding, setRewinding] = useState<Message | null>(null);
  const rewind = useRewindMessage(id);
  // The prompt an Edit from here put back, for the composer to take into its box.
  const [restored, setRestored] = useState<{ at: number; message: Message } | null>(null);
  const startRewind = useCallback((message: Message) => setRewinding(message), []);
  const latest = useFollowLatest();
  const [timeline, setTimeline] = useState<TimelineHandle | null>(null);
  const lastAsked = messages.data?.findLast((message) => message.role === 'user')?.id;
  const editOpen = useEditOpen(id, lastAsked);
  const session = sessions.data?.find((candidate) => candidate.id === id);
  // Fork from a response opens the new Session; only Sessions that work in a folder can be forked.
  const forkable = session?.kind === SessionKind.Repo || session?.kind === SessionKind.Anonymous;
  const forkFrom = useCallback(
    (messageId: string) => fork({ sessionId: id, messageId }).then((forked) => navigate(sessionPath(forked.id))),
    [fork, id, navigate],
  );
  const [diffOpen, setDiffOpen] = useStored('workspace.session-diff-open', z.boolean(), false);
  // The row beside the header; held in state so the panel measures it once it renders.
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const panel = usePanelWidth(DIFF_PANEL, body);
  const hasDiff = session?.kind === SessionKind.Repo;
  // The Browser panel, the Terminals dock and the Diff panel: for a Session that works in a folder, not a pull request
  // review.
  const hasBrowser = session?.kind === SessionKind.Repo || session?.kind === SessionKind.Anonymous;
  const checkpoints = useCheckpoints(id, hasBrowser);
  const [browserOpen, setBrowserOpen] = useStored('workspace.session-browser-open', z.boolean(), false);
  const [terminalsOpen, setTerminalsOpen] = useStored('workspace.session-terminals-open', z.boolean(), false);
  const startProcess = useStartProcess(id);
  // Run in terminal on a shell block (t3code `runShellCommand`): a new process in the Session's terminals, shown.
  const runShell = useCallback(
    (command: string) =>
      startProcess.mutate({ name: 'Chat code block', command }, { onSuccess: () => setTerminalsOpen(true) }),
    [startProcess.mutate, setTerminalsOpen],
  );
  // A Paired device sees only what its Scopes allow; the daemon refuses the rest anyway.
  const scopes = useScopes();
  const [sessionOpen, setSessionOpen] = useStored('workspace.session-panel-open', z.boolean(), true);
  const browserPanel = usePanelWidth(BROWSER_PANEL, body);
  const sessionPanelWidth = usePanelWidth(SESSION_PANEL, body);
  const sidePanelWidth = usePanelWidth(SIDE_CHAT_PANEL, body);
  // The side chat the right panel shows beside this Session (docs/specs/side-chats.md).
  const [sideChatId, setSideChatId] = useStored(openSideChatKey(id), openSideChatSchema, null);
  const [sideChatOpenIn] = useSideChatOpenIn();
  // The link the operator last clicked in the conversation, for the panel to open.
  const [openRequest, setOpenRequest] = useState<OpenRequest | null>(null);
  const requests = useRef(0);
  const processes = useProcesses(id, hasBrowser);
  // A dot on the Browser button needs the Session's servers, and only while there is no tab to show them in.
  const noTab = useBrowserTabCount(id, hasBrowser) === 0;
  const runningCount = useRunningProcessCount(id, hasBrowser);
  const processRunning = runningCount > 0;
  // While a process runs, the Session's servers are watched so a page opens when one comes up.
  const servers = useLocalServers(
    id,
    hasBrowser && (processRunning || (noTab && !browserOpen) || sessionOpen),
    processRunning,
  );
  // A process started while this view is open gets its page opened when its server listens: the processes there at the
  // start and the ports already opened are skipped.
  const auto = useRef<{ id: string; before: Set<string> | null; opened: Set<number> }>({
    id,
    before: null,
    opened: new Set(),
  });
  if (auto.current.id !== id) auto.current = { id, before: null, opened: new Set() };
  const processList = processes.data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the processes at the first read are the ones that do not open a page
  useEffect(() => {
    if (processList && auto.current.before === null) auto.current.before = new Set(processList.map((one) => one.id));
  }, [processList, id]);
  const serverList = servers.data;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `openInBrowser` only sets state
  useEffect(() => {
    const { before, opened } = auto.current;
    if (!serverList || before === null) return;
    const fresh = freshServers(serverList, before, opened, processList ?? []);
    for (const server of fresh) opened.add(server.port);
    if (fresh[0]) openInBrowser(serverAddress(fresh[0].port));
  }, [serverList]);
  // A Session missing from the list may be newer than the list, as one a desktop link or another window opens: the list
  // is read once more before the Session counts as deleted.
  const missing = sessions.isSuccess && session === undefined;
  const [readAgain, setReadAgain] = useState(false);
  const refetchSessions = sessions.refetch;
  useEffect(() => {
    if (!missing || readAgain) return;
    setReadAgain(true);
    void refetchSessions();
  }, [missing, readAgain, refetchSessions]);
  const gone = missing && readAgain && !sessions.isFetching;
  const stop = useStopSession(id);
  const startSideChat = useStartSideChat(id);
  const restartAgent = useRestartAgent(id);
  const restart = () =>
    restartAgent.mutate(undefined, {
      onSuccess: () => showNotice('The next message starts a new agent session', null),
      onError: (error) => showNotice(`Could not restart the agent session: ${error.message}`, null, true),
    });
  // Side chats ask beside a Session that works in a folder of its own; a side chat may have its own.
  const sideChatsAllowed =
    (session?.kind === SessionKind.Repo || session?.kind === SessionKind.Anonymous) && session.pr_action === null;
  const pullsRepoId = session?.kind === SessionKind.Repo ? session.repo_id : null;
  const pulls = useRepoPullRequests(pullsRepoId);
  useShowsRepo(pullsRepoId);
  // The merged and closed lists are read only once the open one answered and left a pull request of the Session out.
  const missingFromOpen =
    pulls.isSuccess &&
    session?.kind === SessionKind.Repo &&
    session.pull_requests.some((one) => !pulls.data.data.some((candidate) => candidate.number === one.number));
  const merged = useRepoPullRequests(pullsRepoId, PrState.Merged, missingFromOpen);
  const closed = useRepoPullRequests(pullsRepoId, PrState.Closed, missingFromOpen);
  const sessionState = session?.state;
  const working = sessionState === SessionState.Working || sessionState === SessionState.WaitingApproval;
  // Read again as the agent works, so the Diff button shows once it has edited a file.
  const diff = useSessionDiff(id, hasDiff);
  const openable = useSessionPullRequest(id, hasDiff);
  // The form that opens the pull request, while the operator has it open.
  const [formOpen, setFormOpen] = useState(false);
  // The commit dialog, while the operator has it open.
  const [commitOpen, setCommitOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const push = usePushSession(id);
  const openFolder = useOpenFolder(id);
  // The branch in the Session's own worktree. While the agent works it may make one for its fix; after the run the
  // Session follows it.
  const branch = (working ? diff.data?.branch : null) ?? session?.branch ?? null;
  // The pull request the Session opened for the branch it is on wins; otherwise the open one on the Git host for this
  // branch. Never one that only appears in the conversation, which may be another Session's.
  const listed = pulls.data?.data.find((candidate) => candidate.branch === branch);
  const pull =
    (branch === session?.branch ? session?.pull_request : null) ??
    (listed ? { number: listed.number, url: listed.url } : null);
  // Both ways in: the console's Pull requests tab for the Session's Repo, and the Git host's page.
  const internalPull =
    session?.kind === SessionKind.Repo && session.repo_id !== null && pull !== null
      ? { repo_id: session.repo_id, number: pull.number }
      : null;
  const externalPull = pull;
  // The pull requests the console opened for the Session, newest first. An open one the Git host lists for the
  // Session's own branch is added as the top row, as the single row always showed it. Only a Repo's Sessions list any.
  const opened = session?.kind === SessionKind.Repo ? session.pull_requests : [];
  const pullRows: PullRequestRow[] = (
    pull && !opened.some((one) => one.number === pull.number)
      ? [{ number: pull.number, url: pull.url }, ...opened]
      : opened
  ).map((one) => {
    const known = [pulls, merged, closed]
      .flatMap((list) => list.data?.data ?? [])
      .find((candidate) => candidate.number === one.number);
    return {
      number: one.number,
      href: one.url,
      to: internalPull ? pullRequestPath(internalPull.repo_id, one.number) : null,
      info: known ? { title: known.title, checks: known.checks, state: known.state } : null,
    };
  });
  // The Diff panel opens for any Session with a folder: its turns, its branch, its uncommitted files (T3 Code's panel).
  const showDiff = hasBrowser;
  // The Diff and the Browser share the right column: opening one folds the other, and the Browser wins if both were left open.
  const sideChat =
    sideChatId === null
      ? undefined
      : sessions.data?.find((candidate) => candidate.id === sideChatId && candidate.side_chat_of?.id === id);
  const rightPanel =
    hasBrowser && browserOpen
      ? 'browser'
      : showDiff && diffOpen
        ? 'diff'
        : sideChat
          ? 'side'
          : sessionOpen
            ? 'session'
            : null;
  // The right panel over the conversation's width, kept per browser (t3code rightPanel.toggleMaximized).
  const [maximized, setMaximized] = useStored('workspace.right-panel-maximized', z.boolean(), false);
  const wide = maximized && rightPanel !== null;
  const reopenable = useRef<Closed[]>([]);
  const remember = (entry: Closed) => {
    reopenable.current = [...reopenable.current, entry].slice(-MAX_CLOSED);
  };
  /** Closes the right panel, keeping what it showed for `view.reopenClosed`. */
  const closePanel = () => {
    if (rightPanel !== null && rightPanel !== 'side') remember({ kind: 'surface', surface: rightPanel });
    setBrowserOpen(false);
    setDiffOpen(false);
    setSessionOpen(false);
    setSideChatId(null);
  };
  /**
   * Shows a side chat: as the right panel's tab, or in the main view when the operator asked for it (Cmd or Ctrl held,
   * the middle button) or set side chats to open there.
   */
  const openSideChat = (chatId: string, main = false) => {
    if (main || sideChatOpenIn === SideChatOpenIn.Main) {
      navigate(sessionPath(chatId));
      return;
    }
    showSideChatInPanel(id, chatId);
  };
  const toggleDiff = () => {
    if (rightPanel === 'diff') return closePanel();
    setDiffOpen(true);
    setBrowserOpen(false);
    setSessionOpen(false);
  };
  // Open Changes proactively (Settings › Diffs): a turn that ends having changed at least 3 files or 50 lines opens the
  // panel on it, unless the operator moved the right panel while the turn ran (T3 Code's proactive panels).
  const proactive = useRef<{ running: boolean; touched: boolean; seen: number | null }>({
    running: false,
    touched: false,
    seen: null,
  });
  const newestTurn = checkpoints.data?.data.at(-1);
  // Any move of the right panel while the turn runs, to whichever panel, is the operator's choice to keep.
  const panelAtStart = useRef(rightPanel);
  useEffect(() => {
    if (!working) panelAtStart.current = rightPanel;
    else if (rightPanel !== panelAtStart.current) proactive.current.touched = true;
  }, [rightPanel, working]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows the run and the newest checkpoint only
  useEffect(() => {
    const now = proactive.current;
    if (working) {
      if (!now.running) proactive.current = { running: true, touched: false, seen: newestTurn?.ordinal ?? null };
      return;
    }
    if (!now.running || newestTurn === undefined || newestTurn.ordinal === now.seen) return;
    proactive.current = { running: false, touched: false, seen: newestTurn.ordinal };
    if (now.touched || !proactiveDiffs() || newestTurn.status !== 'ready' || newestTurn.ordinal === 0) return;
    const lines = newestTurn.additions + newestTurn.deletions;
    if (newestTurn.files.length < PROACTIVE_FILES && lines < PROACTIVE_LINES) return;
    showLatestTurn(id);
    setDiffOpen(true);
    setBrowserOpen(false);
    setSessionOpen(false);
  }, [working, newestTurn?.ordinal]);
  const toggleSession = () => {
    if (rightPanel === 'session') return closePanel();
    setSideChatId(null);
    setSessionOpen(true);
    setBrowserOpen(false);
    setDiffOpen(false);
  };
  const openBrowserPanel = () => {
    setBrowserOpen(true);
    setDiffOpen(false);
    setSessionOpen(false);
  };
  const toggleBrowser = () => {
    if (rightPanel === 'browser') closePanel();
    else openBrowserPanel();
  };
  // A blank tab asked for while the Browser panel was closed: the panel makes it once it opens.
  const [newTab, setNewTab] = useState<number | null>(null);
  // The branch list of the Session panel, opened by `composer.branch`.
  const [branchRequest, setBranchRequest] = useState<number | null>(null);
  const clearBranchRequest = useCallback(() => setBranchRequest(null), []);
  // Find in the Session, and a count that moves the focus back to its field on each `mod+f`.
  const [finding, setFinding] = useState(false);
  const [findRequest, setFindRequest] = useState(0);
  const [copied, copy] = useCopy();
  const act = useLifecycleAct();
  useMarkRead(id, session?.unread === true);
  const regenerate = useRegenerateTitle();
  // Regenerate title on the open Session: unbound by default, as t3code's thread.regenerateTitle.
  useCommand(
    'session.regenerateTitle',
    session && !regenerate.isPending
      ? () =>
          regenerate.mutate(session.id, {
            onSuccess: (done) =>
              showNotice(done.outcome === 'renamed' ? `Renamed “${done.title}”` : `Kept “${done.title}”`, null),
            onError: (error) => showNotice(error.message, null, true),
          })
      : null,
  );
  const openInBrowser = (url: string, fresh = false) => {
    requests.current += 1;
    setOpenRequest({ id: requests.current, url, fresh });
    setBrowserOpen(true);
    setDiffOpen(false);
    setSessionOpen(false);
  };
  // A row of the Session panel: its surface takes the right column; the terminals open in the dock under it.
  const openSurface = (surface: Surface) => {
    if (surface === 'terminal') {
      setTerminalsOpen((now) => !now);
      return;
    }
    setBrowserOpen(surface === 'browser');
    setDiffOpen(surface === 'diff');
    setSessionOpen(false);
    setSideChatId(null);
  };
  const widths =
    rightPanel === 'browser'
      ? browserPanel
      : rightPanel === 'session'
        ? sessionPanelWidth
        : rightPanel === 'side'
          ? sidePanelWidth
          : panel;
  const size =
    rightPanel === 'browser'
      ? BROWSER_PANEL
      : rightPanel === 'session'
        ? SESSION_PANEL
        : rightPanel === 'side'
          ? SIDE_CHAT_PANEL
          : DIFF_PANEL;
  // The Desktop app as the default browser opens a web page in this Session's Browser panel while it is open.
  const browsing = hasBrowser && rightPanel === 'browser';
  const openLink = useRef(openInBrowser);
  openLink.current = openInBrowser;
  useEffect(() => {
    if (!browsing) return;
    const open = (url: string) => openLink.current(url);
    setActiveBrowserPanel(open);
    return () => setActiveBrowserPanel(null);
  }, [browsing]);
  // A Session started for a web page (`?browse=`) opens it in the Browser panel once, then drops it from the address.
  const [params, setParams] = useSearchParams();
  const browse = params.get(BROWSE_PARAM);
  useEffect(() => {
    if (!browse || !hasBrowser) return;
    openLink.current(browse);
    setParams(
      (now) => {
        const next = new URLSearchParams(now);
        next.delete(BROWSE_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [browse, hasBrowser, setParams]);
  // The `/` menu's actions for this view; the composer adds `skills` and `files`.
  const commands: ComposerCommand[] = [
    ...(working ? [{ name: 'stop', description: 'Stop the agent where it is', run: () => stop.mutate() }] : []),
    ...(hasBrowser && !working
      ? [
          {
            name: 'restart',
            description: 'Restart agent session: the next message picks up changed skills, plugins and MCP servers',
            run: restart,
          },
        ]
      : []),
    ...(showDiff ? [{ name: 'diff', description: 'Show or hide the changed files', run: toggleDiff }] : []),
    ...(openable.data?.can_open && !externalPull && !working
      ? [{ name: 'pr', description: 'Open a pull request for this branch', run: () => setFormOpen(true) }]
      : []),
  ];
  useKeybindingContext({
    // A question waiting holds the run too: mod+Enter sends the other way then, as the composer does.
    turnRunning: working || sessionState === SessionState.WaitingInput,
    rightPanelOpen: rightPanel !== null,
    terminalOpen: hasBrowser && terminalsOpen,
    previewOpen: rightPanel === 'browser',
    // No turn yet: mod+Enter starts it in the background (`composer.sendBackground`).
    sessionUnstarted: messages.data !== undefined && messages.data.length === 0 && !working,
  });
  useCommand('rightPanel.toggle', () => {
    if (rightPanel === null) setSessionOpen(true);
    else closePanel();
  });
  useCommand('rightPanel.toggleMaximized', rightPanel !== null ? () => setMaximized(!maximized) : null);
  // The Browser panel makes the tab itself while it is open; from any other surface it opens with a blank tab.
  useCommand(
    'rightPanel.new',
    hasBrowser
      ? () => {
          openBrowserPanel();
          setNewTab((now) => (now ?? 0) + 1);
        }
      : null,
  );
  // The Browser panel closes its active tab first; with no tab, or another surface, the panel closes.
  // A Browser panel with a tab closes the tab itself, whichever handler runs first; with none, the panel closes.
  useCommand('rightPanel.close', () => {
    if (rightPanel === null || (rightPanel === 'browser' && !noTab)) return false;
    closePanel();
  });
  useCommand('sessionPanel.toggle', toggleSession);
  useCommand('browser.toggle', hasBrowser ? toggleBrowser : null);
  useCommand('view.reopenClosed', () => {
    const last = reopenable.current.at(-1);
    if (!last) return false;
    reopenable.current = reopenable.current.slice(0, -1);
    if (last.kind === 'tab') return void (hasBrowser && openInBrowser(last.url, true));
    if (last.surface === 'browser' && hasBrowser) openBrowserPanel();
    else if (last.surface === 'diff' && showDiff) toggleDiff();
    else if (last.surface === 'session') toggleSession();
  });
  useCommand('terminal.toggle', hasBrowser ? () => setTerminalsOpen((now) => !now) : null);
  useCommand('diff.toggle', showDiff ? toggleDiff : null);
  useCommand('session.find', () => {
    setFinding(true);
    setFindRequest((now) => now + 1);
  });
  // The pull request's address when the Session has one open, else the Session's own link (t3code thread.copyReference).
  const sessionLink = `${window.location.origin}${sessionPath(id)}`;
  useCommand('session.copyReference', () => copy(externalPull?.url ?? sessionLink));
  useCommand('pullRequest.copyNumber', externalPull ? () => copy(`#${externalPull.number}`) : null);
  useCommand('session.popOut', onPopOut ?? null);
  useCommand('editor.openFavorite', hasDiff ? () => openFolder.mutate(FolderTarget.Editor) : null);
  useCommand(
    'composer.branch',
    session?.kind === SessionKind.Repo
      ? () => {
          setSessionOpen(true);
          setBrowserOpen(false);
          setDiffOpen(false);
          setBranchRequest((now) => (now ?? 0) + 1);
        }
      : null,
  );
  // Settle and Pin turn back on a second press, as the row menu's Settle and Reopen, Pin and Unpin do.
  useCommand(
    'session.settle',
    session
      ? () => {
          if (session.settled_at) void act(session, { action: 'unsettle' });
          else if (settleBlocker(session) === null) void act(session, { action: 'settle' });
        }
      : null,
  );
  useCommand('session.pin', session ? () => void act(session, { action: session.pinned_at ? 'unpin' : 'pin' }) : null);
  useCommand('session.restartAgent', hasBrowser && !working ? restart : null);
  const restartKey = useShortcutLabel('session.restartAgent');
  const panelKey = useShortcutLabel('sessionPanel.toggle');
  const popOutKey = useShortcutLabel('session.popOut');
  const copyKey = useShortcutLabel('session.copyReference');
  const numberKey = useShortcutLabel('pullRequest.copyNumber');
  // Escape stops the run unless a dialog or menu is open to take it.
  useCommand(
    'session.stop',
    working
      ? () => {
          if (!document.querySelector(OPEN_OVERLAY)) stop.mutate();
        }
      : null,
  );
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);
  // Opening a Session that takes messages is a hint one comes soon: an agent with a warm start can start up meanwhile.
  const takesMessages = hasBrowser && (session?.supports.warm ?? false);
  useEffect(() => {
    if (takesMessages) warmSession(id);
  }, [id, takesMessages]);

  // Text selected in an agent reply: ask about it in a side chat, with the passage quoted and nothing sent yet.
  const selectionActions: SelectionAction[] = [
    ...(scopes.holds(Scope.Sessions)
      ? [
          {
            label: 'Cite',
            title: 'Cite this passage in the message: it goes before your words, with a comment if you add one.',
            command: 'chat.citeSelection' as const,
            run: ({ text, messageId }: ReplySelection) => addCite(id, { message_id: messageId, text }),
          },
        ]
      : []),
    ...(sideChatsAllowed
      ? [
          {
            label: 'Ask in side chat',
            title: 'Open a side chat with this passage quoted in its composer. Nothing is sent until you send it.',
            run: ({ text }: ReplySelection) =>
              startSideChat.mutate(undefined, {
                onSuccess: (chat) => {
                  draftSideChat(chat.id, `${quoted(text)}\n\n`);
                  openSideChat(chat.id);
                },
              }),
          },
        ]
      : []),
  ];
  if (sessions.isPending) return <Empty>Reading the Session…</Empty>;
  if (session === undefined) return null;
  const repo = repos.data?.data.find((candidate) => candidate.id === session.repo_id);
  // The other Repos the operator opened to this Session: folders a process may run in besides its own worktree.
  const runFolders = (repos.data?.data ?? [])
    .filter((one) => session.extra_repo_ids.includes(one.id))
    .map((one) => ({ name: one.name, path: one.path }));
  const busy = working || session.state === SessionState.WaitingInput;
  // Only the last thing the operator asked can be edited and run again, or deleted.
  return (
    <BrowserLinksProvider value={hasBrowser ? openInBrowser : null}>
      {hasBrowser && session.repo_id !== null && session.pr_number === null && (
        <ActionCommands sessionId={session.id} onRan={() => setTerminalsOpen(true)} />
      )}
      <div className="flex h-full min-h-0 flex-col">
        <header className="flex items-center gap-2.5 border-b border-line px-6 py-2.5">
          <span className="flex-none text-sm text-neutral-700">{repo ? `${repo.name} /` : 'No Repo /'}</span>
          <h2 className="m-0 min-w-0 truncate text-sm font-semibold" title={session.title}>
            {session.title}
          </h2>
          {session.side_chat_of && (
            <Link
              to={sessionPath(session.side_chat_of.id)}
              title="This side chat took its context from this Session"
              className="min-w-0 flex-none truncate text-xs text-neutral-700 no-underline hover:text-text"
            >
              Context from {session.side_chat_of.title}
            </Link>
          )}
          <span title={SESSION_STATE_TIP[session.state]} className="flex-none">
            <StatusPill state={SESSION_STATE[session.state]}>{session.state.replace('_', ' ')}</StatusPill>
          </span>
          <span className="ml-auto flex flex-none items-center gap-1">
            <SessionMenu
              session={session}
              onPopOut={onPopOut}
              placement="header"
              face={HEADER_MENU_BUTTON}
              first={
                hasBrowser
                  ? (close) => (
                      <MenuItem
                        hint={restartKey ?? undefined}
                        disabled={working}
                        title="The next message starts a new agent process, which reads skills, plugins and MCP servers again"
                        onClick={() => {
                          close();
                          restart();
                        }}
                      >
                        Restart agent session
                      </MenuItem>
                    )
                  : undefined
              }
            />
            <MenuButton
              label={copyLabel(copied, 'Copy')}
              title={
                copied === 'idle' ? 'Copy the Session link, its ID, or its pull request' : copyLabel(copied, 'Copy')
              }
              face={HEADER_MENU_BUTTON}
              width="w-64"
              menuChildren={(close) => (
                <>
                  <MenuItem
                    hint={copyKey && !externalPull ? copyKey : undefined}
                    onClick={() => {
                      close();
                      copy(sessionLink);
                    }}
                  >
                    Copy link
                  </MenuItem>
                  <MenuItem
                    onClick={() => {
                      close();
                      copy(id);
                    }}
                  >
                    Copy ID
                  </MenuItem>
                  {externalPull && (
                    <>
                      <MenuItem
                        hint={copyKey ?? undefined}
                        onClick={() => {
                          close();
                          copy(externalPull.url);
                        }}
                      >
                        Copy pull request link
                      </MenuItem>
                      <MenuItem
                        hint={numberKey ?? undefined}
                        onClick={() => {
                          close();
                          copy(`#${externalPull.number}`);
                        }}
                      >
                        Copy #{externalPull.number}
                      </MenuItem>
                    </>
                  )}
                </>
              )}
            >
              {copied === 'copied' ? (
                <span aria-hidden className="text-ok">
                  ✓
                </span>
              ) : (
                <CopyIcon />
              )}
            </MenuButton>
            {onPopOut && (
              <Button
                variant="plain"
                aria-label="Open in a window"
                title={`Open this Session in a window of its own${popOutKey ? ` (${popOutKey})` : ''}. Closing the window brings it back here.`}
                className={HEADER_BUTTON}
                onClick={onPopOut}
              >
                <DockWindowIcon />
              </Button>
            )}
            <Button
              variant="plain"
              aria-pressed={rightPanel === 'session'}
              aria-label="Session"
              title={`Session: surfaces, branch, servers and lineage${panelKey ? ` (${panelKey})` : ''}`}
              className={`px-2.5 py-1 text-xs ${rightPanel === 'session' ? 'bg-neutral-200' : ''}`}
              onClick={toggleSession}
            >
              <PanelIcon />
              {working && workingSubagents(session.subagents).length > 0 && (
                <span aria-hidden className="size-1.5 rounded-full bg-accent" />
              )}
            </Button>
          </span>
        </header>
        <WorkspaceChoice session={session} working={working} />
        {confirmDelete && (
          <DeleteSessionDialog
            session={session}
            title="Delete this Session?"
            onDone={() => setConfirmDelete(false)}
            onCancel={() => setConfirmDelete(false)}
          >
            “{session.title}” and its conversation are deleted. The files in the Repo stay as they are.
          </DeleteSessionDialog>
        )}
        {deleting !== null && (
          <ConfirmDialog
            title="Delete this prompt?"
            action="Delete"
            pending={deletePrompt.isPending}
            error={deletePrompt.isError ? deletePrompt.error.message : null}
            onConfirm={() =>
              deletePrompt.mutate(
                {
                  messageId: deleting,
                  // With no checkpoint list read, the daemon decides as it did before Turn checkpoints.
                  restoreFiles:
                    checkpoints.data === undefined
                      ? undefined
                      : fileRestore(checkpoints.data, deleting).ok && deleteFiles,
                },
                {
                  onSuccess: (result) => {
                    closeEdit(id, deleting);
                    setReverted({ result, deleted: true });
                    setDeleting(null);
                  },
                },
              )
            }
            onCancel={() => {
              deletePrompt.reset();
              setDeleting(null);
            }}
          >
            <p className="m-0">Deletes this prompt and the agent's reply after it.</p>
            <DeleteFiles
              restore={fileRestore(checkpoints.data, deleting)}
              checked={deleteFiles}
              onChange={setDeleteFiles}
            />
          </ConfirmDialog>
        )}
        {rewinding !== null && (
          <RewindDialog
            restore={fileRestore(checkpoints.data, rewinding.id)}
            pending={rewind.isPending}
            error={rewind.isError ? rewind.error.message : null}
            onRewind={(restoreFiles) =>
              rewind.mutate(
                { messageId: rewinding.id, restoreFiles },
                {
                  onSuccess: (result) => {
                    closeEdit(id, rewinding.id);
                    setReverted({ result, deleted: false, rewound: true });
                    setRestored({ at: Date.now(), message: rewinding });
                    setRewinding(null);
                  },
                },
              )
            }
            onCancel={() => {
              rewind.reset();
              setRewinding(null);
            }}
          />
        )}
        {commitOpen && (
          <CommitDialog
            sessionId={id}
            branch={branch ?? ''}
            files={openable.data?.uncommitted_files ?? 0}
            additions={diff.data?.additions ?? null}
            deletions={diff.data?.deletions ?? null}
            onClose={() => setCommitOpen(false)}
          />
        )}
        {formOpen && openable.data?.can_open && openable.data.base_branch !== null && (
          <OpenPullRequestForm
            sessionId={id}
            baseBranch={openable.data.base_branch}
            uncommittedFiles={openable.data.uncommitted_files}
            onClose={() => setFormOpen(false)}
          />
        )}
        <div className="flex min-h-0 flex-1 flex-col">
          <div ref={setBody} className="flex min-h-0 flex-1 overflow-hidden">
            <div className={`min-w-0 flex-1 flex-col ${wide ? 'hidden' : 'flex'}`}>
              <div className="relative flex min-h-0 flex-1 flex-col">
                {finding && (
                  <FindBar
                    messages={messages.data ?? NO_MESSAGES}
                    scroller={latest.scroller}
                    content={latest.content}
                    timeline={timeline}
                    focusRequest={findRequest}
                    onJump={latest.release}
                    onClose={() => setFinding(false)}
                  />
                )}
                <section
                  data-focus-area="conversation"
                  ref={latest.setScroller}
                  onScroll={latest.onScroll}
                  aria-label="Conversation"
                  className="relative min-h-0 flex-1 overflow-y-auto"
                >
                  <div ref={latest.setContent}>
                    {messages.isPending ? (
                      <Empty>Reading the conversation…</Empty>
                    ) : messages.isError ? (
                      <Empty>Could not read the conversation: {messages.error.message}</Empty>
                    ) : messages.data.length === 0 ? (
                      <Empty>
                        {repo
                          ? `Nothing said yet. Tell the agent what to do on ${session.branch}.`
                          : 'Nothing said yet. This Session has no Repo: it works in a folder of its own. Ask it to clone a repo, or to do anything else.'}
                      </Empty>
                    ) : (
                      <FindActive.Provider value={finding}>
                        <WorkFolder.Provider value={session.folder}>
                          <Timeline
                            messages={messages.data}
                            scroller={latest.scroller}
                            sessionId={id}
                            files={outputs}
                            readOnly={!scopes.holds(Scope.Sessions)}
                            awaitingUser={
                              session.state === SessionState.WaitingInput ||
                              session.state === SessionState.WaitingApproval
                            }
                            editableId={session.supports.edit && !busy ? (lastAsked ?? null) : null}
                            onEdit={startEdit}
                            onDelete={deleteFrom}
                            onFork={forkable ? forkFrom : undefined}
                            onRewind={session.supports.edit && !busy ? startRewind : undefined}
                            runShell={runShell}
                            onHandle={setTimeline}
                            renderMessage={(message, placement) =>
                              message.id === lastAsked && editOpen && session.supports.edit ? (
                                <EditPrompt
                                  key={message.id}
                                  placement={placement}
                                  session={session}
                                  repos={repos.data?.data ?? []}
                                  commands={commands}
                                  message={message}
                                  busy={busy}
                                  onRerun={editLast}
                                />
                              ) : null
                            }
                            footer={
                              // The Session keeps the latest run's subagents, so the row ends the last agent turn.
                              messages.data.at(-1)?.role === 'agent' && (
                                <SubagentRow subagents={session.subagents} branch={session.branch} />
                              )
                            }
                          />
                        </WorkFolder.Provider>
                      </FindActive.Provider>
                    )}
                  </div>
                </section>
                <ConversationMap messages={messages.data ?? []} timeline={timeline} onJump={latest.release} />
                <ScrollToEnd show={!latest.atEnd} onClick={latest.scrollToEnd} />
                <SelectionActions container={latest.scroller} actions={selectionActions} />
              </div>
              <SubagentApprovals session={session} />
              <SubagentWait subagents={session.subagents} stopping={stop.isPending} onStop={() => stop.mutate()} />
              {messages.isPending && <SyncingMessages />}
              {scopes.holds(Scope.Sessions) && (
                <SessionComposer
                  session={session}
                  repos={repos.data?.data ?? []}
                  messages={messages.data ?? NO_MESSAGES}
                  commands={commands}
                  reverted={reverted}
                  restored={restored}
                  takesPicks={!editOpen}
                  onSent={() => setReverted(null)}
                  onRevertedClose={() => setReverted(null)}
                  onSideChat={(chat) => openSideChat(chat.id)}
                />
              )}
            </div>
            {rightPanel !== null && (
              <>
                {!wide && (
                  <ResizeHandle
                    label={
                      rightPanel === 'browser'
                        ? 'Resize the browser'
                        : rightPanel === 'diff'
                          ? 'Resize the diff panel'
                          : rightPanel === 'side'
                            ? 'Resize the side chat'
                            : 'Resize the Session panel'
                    }
                    width={widths.width}
                    initial={size.initial}
                    narrowest={size.narrowest}
                    widest={widths.widest}
                    onWidth={widths.setWidth}
                  />
                )}
                <div
                  data-focus-area="panel"
                  style={wide ? undefined : { width: widths.width }}
                  className={`flex min-h-0 ${wide ? 'min-w-0 flex-1' : 'flex-none'}`}
                >
                  {rightPanel === 'browser' ? (
                    <BrowserPanel
                      key={id}
                      sessionId={id}
                      request={openRequest}
                      newTab={newTab}
                      onHandled={(what) => (what === 'request' ? setOpenRequest(null) : setNewTab(null))}
                      onClose={closePanel}
                      onTabClosed={(url) => remember({ kind: 'tab', url })}
                    />
                  ) : rightPanel === 'side' && sideChat ? (
                    <SideChatPane
                      key={sideChat.id}
                      parent={session}
                      chat={sideChat}
                      repos={repos.data?.data ?? []}
                      onClose={closePanel}
                    />
                  ) : rightPanel === 'session' ? (
                    <SessionPanel
                      session={session}
                      branch={branch}
                      pullRequests={pullRows}
                      publish={
                        hasDiff && branch
                          ? {
                              uncommitted: openable.data?.uncommitted_files ?? 0,
                              blocked: busy
                                ? 'Wait for the agent to finish'
                                : branch === repo?.default_branch
                                  ? `${branch} is the default branch: change it from your own folder`
                                  : null,
                              canOpenPullRequest: Boolean(openable.data?.can_open && !externalPull) && !busy,
                              onCommit: () => setCommitOpen(true),
                              onPush: () => push.mutate(),
                              onOpenPullRequest: () => setFormOpen(true),
                              pushing: push.isPending,
                              error: push.isError ? push.error.message : null,
                            }
                          : null
                      }
                      branchControl={
                        repo ? (
                          <BranchSwitcher
                            session={session}
                            all={sessions.data ?? []}
                            repo={repo}
                            opens="down"
                            openRequest={branchRequest}
                            onOpened={clearBranchRequest}
                          />
                        ) : (
                          <span className="px-2 font-mono text-sm">{branch}</span>
                        )
                      }
                      folder={
                        hasDiff
                          ? {
                              disabled: openFolder.isPending,
                              onEditor: () => openFolder.mutate(FolderTarget.Editor),
                              onFolder: () => openFolder.mutate(FolderTarget.Folder),
                              error: openFolder.isError ? openFolder.error.message : null,
                            }
                          : null
                      }
                      links={
                        session.alert_id ? (
                          <>
                            <Link
                              to={alertPath(session.alert_id)}
                              title="Open the Monitor Alert this Session verifies and fixes"
                              className="flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-text no-underline hover:bg-neutral-200"
                            >
                              <span className="flex w-4 flex-none justify-center text-neutral-700">
                                <BellIcon />
                              </span>
                              Alert →
                            </Link>
                            <AlertSkill alertId={session.alert_id} />
                          </>
                        ) : null
                      }
                      remove={{
                        disabled: busy,
                        title: busy
                          ? 'Stop the agent first'
                          : 'Delete this Session and its conversation. The files in the Repo stay as they are.',
                        error: null,
                        onDelete: () => setConfirmDelete(true),
                      }}
                      diff={diff.data}
                      servers={servers.data ?? []}
                      hasBrowser={hasBrowser}
                      browserPort={noTab ? sessionPort(servers.data ?? []) : null}
                      terminalsRunning={runningCount}
                      terminalsOpen={terminalsOpen}
                      onOpen={openSurface}
                      onOpenServer={(port) => openInBrowser(serverAddress(port))}
                      sideChats={
                        sideChatsAllowed
                          ? {
                              starting: startSideChat.isPending,
                              error: startSideChat.isError ? startSideChat.error.message : null,
                              onOpen: openSideChat,
                              onNew: () =>
                                startSideChat.mutate(undefined, { onSuccess: (chat) => openSideChat(chat.id) }),
                            }
                          : null
                      }
                      onClose={closePanel}
                    />
                  ) : (
                    <DiffPanel key={id} session={session} repos={repos.data?.data ?? []} onClose={closePanel} />
                  )}
                </div>
              </>
            )}
          </div>
          {hasBrowser && terminalsOpen && scopes.holds(Scope.Terminal) && (
            <Suspense fallback={<Empty>Loading the terminals…</Empty>}>
              <TerminalsDock key={id} sessionId={id} folders={runFolders} onClose={() => setTerminalsOpen(false)} />
            </Suspense>
          )}
        </div>
      </div>
    </BrowserLinksProvider>
  );
}

/** A dialog, menu or picker that is open and takes Escape for itself. */
const OPEN_OVERLAY = 'dialog[open], [role="dialog"], [role="menu"], [role="listbox"], [aria-expanded="true"]';

const SESSION_STATE: Record<SessionState, PathwayState> = {
  [SessionState.Idle]: 'pending',
  [SessionState.Working]: 'running',
  [SessionState.WaitingInput]: 'running',
  [SessionState.WaitingApproval]: 'running',
  [SessionState.Failed]: 'failed',
};

/** The skill the Alert's last Verification or Fix followed, under the Alert link; nothing before its first job. */
function AlertSkill({ alertId }: { alertId: string }) {
  const alert = useAlert(alertId);
  const job = alert.data ? lastJob(alert.data) : null;
  if (!job?.skill) return null;
  return (
    <div className="flex items-center gap-3 px-3 py-2 text-sm">
      <span className="flex w-4 flex-none justify-center text-neutral-700">
        <BookIcon />
      </span>
      <Followed job={job} />
    </div>
  );
}

/** The delete question's Revert files too: ticked when a checkpoint before the prompt can put the files back. */
function DeleteFiles({
  restore,
  checked,
  onChange,
}: {
  restore: { ok: boolean; why: string | null };
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      className={`mt-2 flex items-start gap-2 ${restore.ok ? 'cursor-pointer' : 'cursor-not-allowed opacity-70'}`}
      title={restore.ok ? undefined : (restore.why ?? undefined)}
    >
      <Checkbox checked={restore.ok && checked} disabled={!restore.ok} onChange={onChange} className="mt-0.5" />
      <span>
        Revert files too: put back the files the agent edited since, as they were before this prompt.
        {!restore.ok && restore.why && <span className="block text-xs">{restore.why}</span>}
      </span>
    </label>
  );
}

/**
 * Opening a Session reads it, and a turn that finishes while it is open reads too, once the window has focus. One the
 * operator marked unread here stays unread until it is opened again (docs/specs/cli-and-keys.md 16, 17).
 */
function useMarkRead(id: string, unread: boolean): void {
  const { mutate } = useLifecycle();
  useEffect(() => {
    if (!unread) return;
    const read = () => {
      if (heldUnread.has(id) || document.visibilityState !== 'visible' || !document.hasFocus()) return;
      mutate({ id, call: { action: 'read' } });
    };
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [id, unread, mutate]);
  useEffect(
    () => () => {
      heldUnread.delete(id);
    },
    [id],
  );
}
