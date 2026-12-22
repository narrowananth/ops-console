import {
  type AgentRun,
  ISSUE_TRACKER_LABELS,
  KEYBINDING_COMMAND_LABELS,
  KEYBINDING_COMMANDS,
  type KeybindingCommand,
  MODEL_PICKER_JUMP_COMMANDS,
  parseIssueRef,
  RELEASE_REPO,
  type Repo,
  SESSION_JUMP_COMMANDS,
  type Session,
  SessionKind,
  TRIAGE_PROMPT,
  TRIAGE_TITLE,
} from '@ops-console/shared';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { serverAddress } from '../browser/servers';
import {
  BranchIcon,
  CopyIcon,
  ExternalIcon,
  FolderIcon,
  GlobeIcon,
  LinkIcon,
  PlusIcon,
  PullRequestIcon,
  SparkleIcon,
} from '../components/ui/icons';
import { hasHandler, runCommand } from '../keybindings/commands';
import { copyText } from '../lib/clipboard';
import { desktopBridge } from '../lib/desktop';
import { useStartTriage } from '../lib/feedback-queries';
import { lookupIssue } from '../lib/issue-queries';
import { useIssueTracker } from '../lib/palette-queries';
import {
  useAgentRuns,
  useCloneFolder,
  useCreateAnonymousSession,
  useImportRepo,
  useLocalServers,
  usePickFolder,
  useRepoSessions,
  useRepos,
  useRunControls,
} from '../lib/queries';
import { readStored, setStored } from '../lib/remember';
import { useSessionGroupActions, useSessionGroups } from '../lib/session-groups-queries';
import { useRegenerateTitle } from '../lib/text-generation-queries';
import { GENERAL_SECTION_LABELS } from '../settings/general-pane';
import { orderRepos, useRepoOrder } from '../settings/general-preferences';
import { TABS } from '../settings/tabs';
import { pullRequestPath, sessionDraftKey, sessionPath } from '../workspace/links';
import {
  heldUnread,
  limitResetOf,
  settleBlocker,
  unreadBlocker,
  useLifecycleAct,
} from '../workspace/session-lifecycle';
import { useSessionNavigation } from '../workspace/session-navigation';
import {
  numberItems,
  type PaletteAction,
  type PaletteEntry,
  type PaletteSubmenu,
  RECENT_SESSION_LIMIT,
  relativeTime,
} from './palette-logic';
import { showPaletteNotice } from './palette-notice';
import { repoSearchPathTerm } from './palette-search';
import { openPaletteDialog, toggleSearch } from './palette-store';
import { newSessionPromptLink, sessionPromptLink } from './prompt-links';
import {
  type AppearanceMode,
  applyTheme,
  currentThemeId,
  listThemes,
  setAppearanceMode,
  useAppearanceMode,
} from './theme-adapter';

/** What the New Session form starts in, as it stores the choice. */
const NEW_REPO_KEY = 'workspace.new-repo';
const NO_REPO = 'none';
/** The group a submenu of Repos for a New Session has: the jump keys number its rows. */
export const NEW_SESSION_IN = 'new-session-in';
export const CHANGE_THEME = 'change-theme';
export const FORWARDED_PORTS = 'forwarded-ports';
export const ADD_REPO = 'add-repo';

/**
 * Commands the palette lists by their own rows, or that only make sense as a key: jumps, the palette's own, and those
 * that need a held modifier.
 */
const OWN_ROWS = new Set<KeybindingCommand>([
  ...SESSION_JUMP_COMMANDS,
  ...MODEL_PICKER_JUMP_COMMANDS,
  'commandPalette.toggle',
  'filePicker.toggle',
  'projectSearch.toggle',
  'session.new',
  'session.newWithoutRepo',
  'session.find',
  'browser.find',
  'usage.open',
  'issues.open',
  'appearance.cycle',
  'theme.select',
  'workspace.focusNext',
  'workspace.focusPrevious',
  'session.pin',
  'session.settle',
  'session.toggleRead',
  'session.recent.next',
  'session.recent.previous',
  'session.regenerateTitle',
]);

/** Pages of Ops Console the palette opens, with words people search them by. */
const PAGES: { path: string; title: string; terms: string[] }[] = [
  { path: '/sessions', title: 'Open Sessions', terms: ['sessions', 'inbox', 'conversations', 'chats'] },
  { path: '/monitor', title: 'Open Monitor', terms: ['monitor', 'alerts', 'health', 'logs', 'services'] },
  { path: '/integrations', title: 'Open Integrations', terms: ['integrations', 'connectors', 'mcp', 'servers'] },
  { path: '/connections', title: 'Open Connections', terms: ['connections', 'databases', 'db', 'sql'] },
  { path: '/repos', title: 'Open Repos', terms: ['repos', 'repositories', 'folders', 'projects'] },
  { path: '/skills', title: 'Open Skills', terms: ['skills', 'playbooks', 'methods'] },
  {
    path: '/import-history',
    title: 'Import Claude Code and Codex history',
    terms: ['import', 'history', 'past conversations', 'claude code', 'codex', 'transcripts', 'resume'],
  },
];

const APPEARANCE: { mode: AppearanceMode; label: string }[] = [
  { mode: 'system', label: 'System' },
  { mode: 'light', label: 'Light' },
  { mode: 'dark', label: 'Dark' },
];

const describeSession = (session: Session, repo: Repo | undefined, current: boolean) =>
  [repo?.name ?? 'No Repo', session.branch ? `#${session.branch}` : null, current ? 'Current Session' : null]
    .filter(Boolean)
    .join(' · ');

/** The Session the page shows, if any: the Sessions page names it in its address. */
export function useActiveSessionId(): string | null {
  const { pathname, search } = useLocation();
  if (pathname !== '/sessions') return null;
  return new URLSearchParams(search).get('session');
}

export type PaletteSources = {
  actions: PaletteEntry[];
  recent: PaletteAction[];
  sessions: PaletteAction[];
  repos: PaletteAction[];
  settings: PaletteAction[];
  activeSession: Session | null;
  /** The Session's Repo, else the last Repo picked for a New Session, else the first. */
  repo: Repo | null;
};

/** Everything the command palette lists, built from what the console knows now. */
export function usePaletteSources(query: string, open: boolean): PaletteSources {
  const navigate = useNavigate();
  const repos = useRepos();
  const sessions = useRepoSessions();
  const activeId = useActiveSessionId();
  const requestNew = useSessionNavigation((state) => state.requestNew);
  const visited = useSessionNavigation((state) => state.recent);
  const anonymous = useCreateAnonymousSession();
  const triage = useStartTriage();
  const act = useLifecycleAct();
  const appearance = useAppearanceMode();
  const runs = useAgentRuns();
  const regenerate = useRegenerateTitle();
  const groups = useSessionGroups();
  const groupActions = useSessionGroupActions();
  const cloneFolder = useCloneFolder();
  const pickFolder = usePickFolder();
  const importRepo = useImportRepo();
  const [repoOrder] = useRepoOrder();
  const usable = orderRepos(
    (repos.data?.data ?? []).filter((repo) => !repo.missing),
    repoOrder,
  );
  const allSessions = sessions.data ?? [];
  const activeSession = allSessions.find((session) => session.id === activeId) ?? null;
  const repoById = new Map(usable.map((repo) => [repo.id, repo]));
  const stored = readStored(NEW_REPO_KEY, z.string(), '');
  const repo =
    (activeSession?.repo_id ? repoById.get(activeSession.repo_id) : undefined) ??
    repoById.get(stored) ??
    usable[0] ??
    null;
  const tracker = useIssueTracker(open ? (repo?.id ?? null) : null);
  const repoSession = activeSession?.kind === SessionKind.Repo ? activeSession : null;
  const servers = useLocalServers(activeSession?.id ?? '', open && activeSession !== null, false);
  const controls = useRunControls(activeSession?.id ?? '');
  const bridge = desktopBridge();
  const frontendState = useQuery({
    queryKey: ['desktop-frontend'],
    enabled: open && bridge?.frontend !== undefined,
    queryFn: () => bridge?.frontend?.state() ?? null,
  });

  const go = (path: string) => () => navigate(path);
  const newSessionIn = (repoId: string) => {
    setStored(NEW_REPO_KEY, z.string(), '', repoId);
    if (window.location.pathname !== '/sessions') navigate('/sessions');
    requestNew();
  };
  const newWithoutRepo = () => {
    if (runCommand('session.newWithoutRepo')) return;
    anonymous.mutate({}, { onSuccess: (session) => navigate(sessionPath(session.id)) });
  };
  const copy = (text: string, what: string) => async () => {
    await copyText(text);
    showPaletteNotice(`Copied ${what}`);
  };

  // New Session in…: the Repos, with No Repo after the first, as t3code places No project.
  const repoRows: PaletteAction[] = usable.map((one) => ({
    kind: 'action',
    value: `new-session-in:${one.id}`,
    title: one.name,
    description: one.path,
    descriptionBelow: true,
    searchTerms: [one.name, repoSearchPathTerm(one.path), ...(one.remote_slug ? [one.remote_slug] : [])],
    icon: <FolderIcon />,
    run: () => newSessionIn(one.id),
  }));
  const noRepoRow: PaletteAction = {
    kind: 'action',
    value: `new-session-in:${NO_REPO}`,
    title: 'No Repo',
    description: 'A folder of its own',
    searchTerms: ['No Repo', 'anonymous', 'none'],
    shortcutCommand: 'session.newWithoutRepo',
    run: newWithoutRepo,
  };
  const numberedRepos = numberItems(repoRows);
  const newSessionRows: PaletteEntry[] = [...numberedRepos.slice(0, 1), noRepoRow, ...numberedRepos.slice(1)];

  const actions: PaletteEntry[] = [];
  if (repo) {
    actions.push({
      kind: 'action',
      value: 'action:new-session',
      title: `New Session in ${repo.name}`,
      searchTerms: ['new session', 'chat', 'create', 'start', 'draft'],
      icon: <PlusIcon />,
      shortcutCommand: 'session.new',
      run: () => newSessionIn(repo.id),
    });
  }
  if (usable.length > 0) {
    actions.push({
      kind: 'submenu',
      value: NEW_SESSION_IN,
      title: 'New Session in…',
      searchTerms: ['new session', 'repo', 'pick', 'choose', 'select'],
      icon: <PlusIcon />,
      groups: [{ value: NEW_SESSION_IN, label: 'Repos', items: newSessionRows }],
    });
  }
  actions.push({
    kind: 'action',
    value: 'action:new-session-without-repo',
    title: 'New Session with no Repo',
    searchTerms: ['new session', 'no repo', 'without repo', 'anonymous', 'none', 'chat'],
    shortcutCommand: 'session.newWithoutRepo',
    run: newWithoutRepo,
  });
  actions.push({
    kind: 'action',
    value: 'action:triage',
    title: 'Triage an issue',
    description: 'An agent looks into an Ops Console problem and helps file an issue',
    searchTerms: ['triage', 'bug', 'issue', 'report', 'broken', 'debug', 'help', 'support'],
    // The palette closes as the row runs, so the answer is awaited outside it.
    run: () =>
      void triage.mutateAsync({}).then(
        (started) => navigate(sessionPath(started.session_id)),
        (error: Error) => showPaletteNotice(error.message, true),
      ),
  });
  const frontend = bridge?.frontend;
  if (frontend) {
    actions.push({
      kind: 'submenu',
      value: 'action:custom-frontend',
      title: 'Custom frontend',
      searchTerms: ['custom frontend', 'development server', 'build folder', 'fork', 'bundled'],
      groups: [
        {
          value: 'custom-frontend',
          label: 'Custom frontend',
          items: [
            {
              kind: 'action',
              value: 'action:use-custom-frontend',
              title: 'Configure…',
              searchTerms: ['configure', 'use', 'choose', 'development server', 'build folder'],
              run: () => frontend.choose(),
            },
            {
              kind: 'action',
              value: 'action:restore-bundled-frontend',
              title: 'Restore bundled frontend',
              disabled: (frontendState.data?.active.kind ?? 'bundled') === 'bundled',
              searchTerms: ['restore', 'bundled', 'default', 'reset'],
              run: () => frontend.restoreBundled(),
            },
          ],
        },
      ],
    });
  }
  if (activeSession && hasHandler('session.find')) {
    actions.push({
      kind: 'action',
      value: 'action:find-in-session',
      title: 'Find in the Session',
      searchTerms: ['find', 'search', 'messages', 'plans'],
      shortcutCommand: 'session.find',
      run: () => void runCommand('session.find'),
    });
  }
  // The Browser panel's page, while the panel or a tab's window shows one.
  if (hasHandler('browser.find')) {
    actions.push({
      kind: 'action',
      value: 'action:find-in-page',
      title: 'Find in the browser page',
      searchTerms: ['find', 'search', 'page', 'browser', 'preview', 'text'],
      shortcutCommand: 'browser.find',
      run: () => void runCommand('browser.find'),
    });
  }
  if (activeSession) {
    actions.push(forwardedPortsItem(activeSession, servers.data ?? [], query, navigate));
    const draft = readStored(sessionDraftKey(activeSession.id), z.string(), '');
    const sessionRepo = activeSession.repo_id ? repoById.get(activeSession.repo_id) : undefined;
    actions.push({
      kind: 'action',
      value: 'action:copy-prompt-link',
      title: 'Copy prompt link',
      description: draft.trim() === '' ? 'Type a prompt in the message box first' : undefined,
      disabled: draft.trim() === '',
      searchTerms: ['copy', 'share', 'prompt', 'link'],
      icon: <LinkIcon />,
      run: copy(sessionPromptLink(activeSession.id, draft), 'a prompt link'),
    });
    if (sessionRepo?.remote_slug && draft.trim() !== '') {
      actions.push({
        kind: 'action',
        value: 'action:copy-prompt-link-with-context',
        title: 'Copy prompt link with repo and model',
        searchTerms: ['copy', 'share', 'prompt', 'link', 'repository', 'model'],
        icon: <LinkIcon />,
        run: copy(newSessionPromptLink(draft, sessionRepo.remote_slug, activeSession.model), 'a prompt link'),
      });
    }
    actions.push(
      {
        kind: 'action',
        value: 'action:copy-session-link',
        title: 'Copy link',
        description: 'The Session',
        searchTerms: ['copy', 'link', 'session', 'share', 'url'],
        icon: <CopyIcon />,
        run: copy(`${window.location.origin}${sessionPath(activeSession.id)}`, 'the Session link'),
      },
      {
        kind: 'action',
        value: 'action:copy-session-id',
        title: 'Copy Session ID',
        searchTerms: ['copy', 'id', 'session', 'cli'],
        icon: <CopyIcon />,
        run: copy(activeSession.id, 'the Session ID'),
      },
      ...sessionActions(activeSession, {
        act,
        run: runs.data?.find((one) => one.session.id === activeSession.id),
        controls,
        regenerate,
        groupsOn: groups.data?.enabled ?? false,
        leaveGroup: (id) =>
          groupActions.leave.mutate(id, { onError: (error) => showPaletteNotice(error.message, true) }),
        navigate,
      }),
    );
  }
  const filesWhy = repoSession === null ? 'Open a Session in a Repo first' : undefined;
  actions.push(
    {
      kind: 'action',
      value: 'action:go-to-file',
      title: 'Go to file',
      description: filesWhy,
      disabled: repoSession === null,
      searchTerms: ['go to file', 'open file', 'file picker', 'find file', 'quick open'],
      keepOpen: true,
      shortcutCommand: 'filePicker.toggle',
      run: () => toggleSearch('files', query),
    },
    {
      kind: 'action',
      value: 'action:search-repo-files',
      title: "Search the Repo's files",
      description: filesWhy,
      disabled: repoSession === null,
      searchTerms: ['search repo', 'search project', 'find in files', 'grep', 'content search', 'text search'],
      keepOpen: true,
      shortcutCommand: 'projectSearch.toggle',
      run: () => toggleSearch('content', query),
    },
    ...(cloneFolder === null ? [] : [newRepoItem('action:new-repo')]),
    {
      kind: 'submenu',
      value: ADD_REPO,
      title: 'Add Repo',
      searchTerms: [
        'add repo',
        'import',
        'folder',
        'directory',
        'browse',
        'clone',
        'git',
        'url',
        'repository',
        'project',
      ],
      icon: <FolderIcon />,
      groups: [
        {
          value: 'add-repo-sources',
          label: 'Sources',
          items: [
            newRepoItem('add-repo:new'),
            {
              kind: 'submenu',
              value: 'add-repo:local',
              flow: 'browse',
              title: 'Local folder',
              description: 'Browse a folder on this machine',
              searchTerms: ['local', 'folder', 'directory', 'browse'],
              icon: <FolderIcon />,
              initialQuery: cloneFolder === null ? '~/' : `${cloneFolder.replace(/[/\\]+$/, '')}/`,
              groups: [],
            },
            {
              kind: 'action',
              value: 'add-repo:dialog',
              title: 'Choose with the folder dialog…',
              description: "This machine's own folder picker",
              searchTerms: ['dialog', 'finder', 'picker', 'choose', 'folder'],
              icon: <FolderIcon />,
              run: () =>
                pickFolder.mutate(undefined, {
                  onSuccess: (paths) => {
                    if (paths.length === 0) return;
                    importRepo.mutate(paths, {
                      onSuccess: (done) => {
                        const failed = done.failed[0];
                        if (failed) showPaletteNotice(`${failed.path}: ${failed.message}`, true);
                        else if (done.imported.length > 0)
                          showPaletteNotice(`Added ${done.imported.map((one) => one.name).join(', ')}`);
                      },
                    });
                  },
                  onError: (error) => showPaletteNotice(error.message, true),
                }),
            },
            {
              kind: 'submenu',
              value: 'add-repo:clone',
              flow: 'clone',
              title: 'Git URL',
              description:
                cloneFolder === null ? 'Choose a clone folder on the Repos page first' : 'Clone from a remote address',
              disabled: cloneFolder === null,
              searchTerms: ['clone', 'remote', 'repository', 'repo', 'git', 'url', 'github', 'gitlab', 'bitbucket'],
              icon: <LinkIcon />,
              groups: [],
            },
          ],
        },
      ],
    },
    changeThemeItem(),
    {
      kind: 'submenu',
      value: 'change-appearance',
      title: 'Change appearance',
      searchTerms: ['change appearance', 'light', 'dark', 'system', 'mode', 'toggle'],
      shortcutCommand: 'appearance.cycle',
      groups: [
        {
          value: 'appearance',
          label: 'Change appearance',
          items: APPEARANCE.map(({ mode, label }) => ({
            kind: 'action',
            value: `appearance:${mode}`,
            title: label,
            searchTerms: [label, 'appearance', 'mode'],
            trailing: appearance === mode ? 'Current' : undefined,
            checked: appearance === mode,
            run: () => {
              if (!setAppearanceMode(mode)) showPaletteNotice("Couldn't save the appearance. Try again.", true);
            },
          })),
        },
      ],
    },
    {
      kind: 'action',
      value: 'action:pull-requests',
      title: 'Open pull requests',
      searchTerms: ['pull requests', 'prs', 'pr', 'merge requests', 'mr', 'review', 'merge', 'branch'],
      icon: <PullRequestIcon />,
      run: go('/pull-requests'),
    },
  );
  actions.push({
    kind: 'action',
    value: 'action:issues',
    title: 'Open issues',
    description: tracker.data
      ? repo
        ? `${repo.name} · ${ISSUE_TRACKER_LABELS[tracker.data.kind]}`
        : ISSUE_TRACKER_LABELS[tracker.data.kind]
      : undefined,
    searchTerms: [
      'issues',
      'issue',
      'bugs',
      'tracker',
      'tickets',
      'triage',
      ...(tracker.data ? [tracker.data.kind] : []),
    ],
    shortcutCommand: 'issues.open',
    run: go(repo ? `/issues?${new URLSearchParams({ repo: repo.id })}` : '/issues'),
  });
  if (tracker.data) {
    const found = tracker.data;
    actions.push({
      kind: 'action',
      value: 'action:issues-web',
      title: 'Open issues on the tracker',
      description: repo ? `${repo.name} · ${ISSUE_TRACKER_LABELS[found.kind]}` : ISSUE_TRACKER_LABELS[found.kind],
      searchTerms: ['issues', 'issue', 'tracker', 'web', found.kind],
      icon: <ExternalIcon />,
      run: () => void window.open(found.url, '_blank', 'noopener'),
    });
  }
  const typedRef = parseIssueRef(query);
  if (typedRef !== null && (typedRef.prefix !== null || typedRef.shortcut)) {
    const ref = typedRef.shortcut ? `sc-${typedRef.key}` : typedRef.key;
    actions.push({
      kind: 'action',
      value: `action:issue-ref:${ref}`,
      title: `Open issue ${ref}`,
      description: 'Finds the Repo whose Jira, Linear or Shortcut tracker has it',
      searchTerms: [query.trim(), ref, 'issue'],
      run: async () => {
        try {
          const found = await lookupIssue(ref);
          navigate(`/issues?${new URLSearchParams({ repo: found.repo_id, issue: found.issue.key })}`);
        } catch (error) {
          showPaletteNotice(error instanceof Error ? error.message : `Couldn't find ${ref}`, true);
        }
      },
    });
  }
  actions.push(
    {
      kind: 'action',
      value: 'action:usage',
      title: 'Open usage',
      searchTerms: ['usage', 'tokens', 'cost', 'spend', 'limits', 'stats', 'analytics'],
      shortcutCommand: 'usage.open',
      run: go('/settings?tab=usage'),
    },
    ...([1, -1] as const).map(
      (direction): PaletteAction => ({
        kind: 'action',
        value: `action:workspace-focus:${direction}`,
        title: direction === 1 ? 'Focus next area' : 'Focus previous area',
        searchTerms: ['accessibility', 'navigation', 'focus', 'F6'],
        shortcutCommand: direction === 1 ? 'workspace.focusNext' : 'workspace.focusPrevious',
        // Once the palette has closed and given focus back, so the move starts where the operator was.
        run: () =>
          void setTimeout(() => runCommand(direction === 1 ? 'workspace.focusNext' : 'workspace.focusPrevious'), 0),
      }),
    ),
    {
      kind: 'action',
      value: 'action:settings',
      title: 'Open settings',
      searchTerms: ['settings', 'preferences', 'configuration', 'keybindings'],
      run: go('/settings'),
    },
  );
  if (repo) {
    actions.push({
      kind: 'action',
      value: 'action:repo-settings',
      title: 'Repo settings',
      description: repo.name,
      searchTerms: ['repo', 'settings', 'issue tracker', 'worktree', 'cleanup', 'remove'],
      icon: <FolderIcon />,
      run: go('/repos'),
    });
  }
  for (const page of PAGES) {
    actions.push({
      kind: 'action',
      value: `page:${page.path}`,
      title: page.title,
      searchTerms: page.terms,
      run: go(page.path),
    });
  }
  // Every other command something on the page runs now, by its Settings › Keybindings name.
  if (open) {
    for (const command of KEYBINDING_COMMANDS) {
      if (OWN_ROWS.has(command) || !hasHandler(command)) continue;
      actions.push({
        kind: 'action',
        value: `command:${command}`,
        title: KEYBINDING_COMMAND_LABELS[command],
        searchTerms: [command.replace(/[.]/g, ' ')],
        shortcutCommand: command,
        run: () => void runCommand(command),
      });
    }
  }

  // Sessions: recent ones lead with no query; a search ranks them all.
  const now = Date.now();
  const visitRank = new Map(visited.map((id, index) => [id, index]));
  const sessionRows: PaletteAction[] = allSessions.map((session) => {
    const sessionRepo = session.repo_id ? repoById.get(session.repo_id) : undefined;
    const current = session.id === activeId;
    return {
      kind: 'action',
      value: `session:${session.id}`,
      title: session.title,
      description: describeSession(session, sessionRepo, current),
      descriptionBelow: true,
      searchTerms: [session.title],
      sessionSearch: {
        title: session.title,
        branch: session.branch,
        repoName: sessionRepo?.name ?? null,
        pullRequests: session.pull_requests.map((pull) => pull.number),
        activityAt: Date.parse(session.last_active_at),
        pinned: session.pinned_at !== null,
        settled: session.settled_at !== null,
      },
      timestamp: relativeTime(session.last_active_at, now),
      icon: session.kind === SessionKind.Repo ? <BranchIcon /> : <SparkleIcon />,
      ...(current ? { secondary: true } : {}),
      run: () => navigate(sessionPath(session.id)),
    };
  });
  // Recent means used recently: opened here (newest first) or active, whichever is later. The open one is left out.
  const recentRows = sessionRows
    .filter((row) => row.value !== `session:${activeId}`)
    .toSorted((left, right) => {
      const leftVisit = visitRank.get(left.value.slice(8));
      const rightVisit = visitRank.get(right.value.slice(8));
      if (leftVisit !== undefined || rightVisit !== undefined)
        return (leftVisit ?? Number.POSITIVE_INFINITY) - (rightVisit ?? Number.POSITIVE_INFINITY);
      return (right.sessionSearch?.activityAt ?? 0) - (left.sessionSearch?.activityAt ?? 0);
    })
    .slice(0, RECENT_SESSION_LIMIT);

  const repoSearch: PaletteAction[] = usable.map((one) => ({
    kind: 'action',
    value: `repo:${one.id}`,
    title: one.name,
    description: one.path,
    descriptionBelow: true,
    searchTerms: [one.name, repoSearchPathTerm(one.path), ...(one.remote_slug ? [one.remote_slug] : [])],
    icon: <FolderIcon />,
    run: () => newSessionIn(one.id),
  }));

  const settings: PaletteAction[] = query.trim() === '' ? [] : settingsItems(navigate);

  return {
    actions,
    recent: numberItems(recentRows),
    sessions: sessionRows,
    repos: repoSearch,
    settings,
    activeSession,
    repo,
  };

  function newRepoItem(value: string): PaletteSubmenu {
    return {
      kind: 'submenu',
      value,
      flow: 'new-repo',
      title: 'New Repo',
      description:
        cloneFolder === null
          ? 'Choose a clone folder on the Repos page first'
          : 'Start a new git repository from a name',
      disabled: cloneFolder === null,
      searchTerms: ['new repo', 'new project', 'create', 'empty', 'repository', 'git init'],
      icon: <PlusIcon />,
      groups: [],
    };
  }

  function changeThemeItem(): PaletteSubmenu {
    const themes = listThemes();
    const current = currentThemeId();
    return {
      kind: 'submenu',
      value: CHANGE_THEME,
      title: 'Change theme',
      searchTerms: ['change theme', 'appearance', 'colors', 'palette'],
      shortcutCommand: 'theme.select',
      groups: [
        {
          value: 'themes',
          label: 'Change theme',
          items: themes.map((theme) => ({
            kind: 'action',
            value: `theme:${theme.id}`,
            title: theme.label,
            description:
              theme.mode === 'light' ? 'For light mode' : theme.mode === 'dark' ? 'For dark mode' : undefined,
            searchTerms: [theme.label, 'theme', 'appearance'],
            trailing: theme.id === current ? 'Current' : undefined,
            run: () => {
              if (!applyTheme(theme.id)) showPaletteNotice("Couldn't save the theme. Try again.", true);
            },
          })),
        },
      ],
    };
  }
}

/** What the open Session's menu rows need, gathered by `usePaletteSources`. */
type SessionMenuContext = {
  act: ReturnType<typeof useLifecycleAct>;
  run: AgentRun | undefined;
  controls: ReturnType<typeof useRunControls>;
  regenerate: ReturnType<typeof useRegenerateTitle>;
  groupsOn: boolean;
  leaveGroup: (sessionId: string) => void;
  navigate: ReturnType<typeof useNavigate>;
};

/**
 * The open Session's menu (t3code lists the thread's menu): pin, settle or reopen, mark read or unread, the usage limit's Resume and Cancel
 * auto-resume, groups, Regenerate title, Copy branch, linked pull requests, auto-settle and archive. Rename has no row, as in t3code; Copy link and Copy Session ID are rows of their own.
 */
function sessionActions(session: Session, ctx: SessionMenuContext): PaletteEntry[] {
  const { act } = ctx;
  const settleWhy = settleBlocker(session);
  const reset = limitResetOf(ctx.run);
  const failed = (error: Error) => showPaletteNotice(error.message, true);
  const rows: PaletteEntry[] = [
    {
      kind: 'action',
      value: 'session-action:pin',
      title: session.pinned_at ? 'Unpin Session' : 'Pin Session',
      searchTerms: ['pin', 'unpin', 'favorite', 'top'],
      shortcutCommand: 'session.pin',
      run: () => void act(session, { action: session.pinned_at ? 'unpin' : 'pin' }),
    },
    session.settled_at
      ? {
          kind: 'action',
          value: 'session-action:reopen',
          title: 'Reopen Session',
          searchTerms: ['reopen', 'unsettle', 'settled'],
          shortcutCommand: 'session.settle',
          run: () => void act(session, { action: 'unsettle' }),
        }
      : {
          kind: 'action',
          value: 'session-action:settle',
          title: 'Settle Session',
          description: settleWhy ?? undefined,
          disabled: settleWhy !== null,
          searchTerms: ['settle', 'done', 'finish', 'close'],
          shortcutCommand: 'session.settle',
          run: () => void act(session, { action: 'settle' }),
        },
    session.unread
      ? {
          kind: 'action',
          value: 'session-action:read',
          title: 'Mark read',
          searchTerms: ['read', 'seen', 'unread', 'bold'],
          shortcutCommand: 'session.toggleRead',
          run: () => void act(session, { action: 'read' }),
        }
      : {
          kind: 'action',
          value: 'session-action:unread',
          title: 'Mark unread',
          description: unreadBlocker(session) ?? 'Bold in the list again until you next open it',
          disabled: unreadBlocker(session) !== null,
          searchTerms: ['unread', 'read', 'new', 'bold', 'later'],
          shortcutCommand: 'session.toggleRead',
          run: () => {
            // The palette acts on the open Session: it stays unread until it is opened again.
            heldUnread.add(session.id);
            void act(session, { action: 'unread' });
          },
        },
  ];
  if (reset !== null) {
    rows.push({
      kind: 'action',
      value: 'session-action:resume',
      title: 'Resume now',
      description: 'Start the run again on an account with room',
      searchTerms: ['resume', 'usage limit', 'limit', 'account'],
      run: () => ctx.controls.resume.mutate(undefined, { onError: failed }),
    });
    if (ctx.run?.resume?.at) {
      rows.push({
        kind: 'action',
        value: 'session-action:cancel-resume',
        title: 'Cancel auto-resume',
        searchTerms: ['cancel', 'auto-resume', 'resume', 'usage limit'],
        run: () => ctx.controls.cancelResume.mutate(undefined, { onError: failed }),
      });
    }
  }
  if (ctx.groupsOn) {
    rows.push({
      kind: 'action',
      value: 'session-action:group',
      title: session.group_id ? 'Move to group…' : 'Add to group…',
      searchTerms: ['group', 'organize', 'folder', 'move'],
      run: () => openPaletteDialog({ kind: 'group', session }),
    });
    if (session.group_id) {
      rows.push({
        kind: 'action',
        value: 'session-action:ungroup',
        title: 'Remove from group',
        searchTerms: ['ungroup', 'group', 'remove'],
        run: () => ctx.leaveGroup(session.id),
      });
    }
  }
  rows.push({
    kind: 'action',
    value: 'session-action:regenerate-title',
    title: 'Regenerate title',
    description: 'Write the title again from the whole conversation',
    searchTerms: ['regenerate', 'title', 'rename', 'name'],
    shortcutCommand: 'session.regenerateTitle',
    run: () =>
      ctx.regenerate.mutate(session.id, {
        onSuccess: (done) =>
          showPaletteNotice(done.outcome === 'renamed' ? `Renamed “${done.title}”` : `Kept “${done.title}”`),
        onError: failed,
      }),
  });
  if (session.branch) {
    const branch = session.branch;
    rows.push({
      kind: 'action',
      value: 'session-action:copy-branch',
      title: 'Copy branch',
      description: branch,
      searchTerms: ['copy', 'branch', 'git'],
      icon: <BranchIcon />,
      run: async () => {
        await copyText(branch);
        showPaletteNotice('Copied the branch');
      },
    });
  }
  // Show linked items: the pull requests of the Session's branch, each opening on the Pull requests page.
  const repoId = session.repo_id;
  rows.push({
    kind: 'submenu',
    value: 'session-action:linked',
    title: 'Show linked pull requests',
    description: session.pull_requests.length === 0 ? 'The Session has no pull request yet' : undefined,
    disabled: session.pull_requests.length === 0,
    searchTerms: ['pull requests', 'linked', 'prs', 'stack', 'issues'],
    icon: <PullRequestIcon />,
    groups: [
      {
        value: 'linked-pull-requests',
        label: 'Pull requests',
        items: session.pull_requests.map(
          (pull): PaletteAction => ({
            kind: 'action',
            value: `linked-pr:${pull.number}`,
            title: `#${pull.number}`,
            description: pull.branch,
            searchTerms: [String(pull.number), pull.branch],
            icon: <PullRequestIcon />,
            run: () =>
              repoId ? ctx.navigate(pullRequestPath(repoId, pull.number)) : void window.open(pull.url, '_blank'),
          }),
        ),
      },
    ],
  });
  rows.push(
    {
      kind: 'submenu',
      value: 'session-action:auto-settle',
      title: 'Auto-settle',
      searchTerms: ['auto-settle', 'auto settle', 'never'],
      groups: [
        {
          value: 'auto-settle',
          label: 'Auto-settle',
          items: [
            {
              kind: 'action',
              value: 'auto-settle:on',
              title: 'On',
              searchTerms: ['on'],
              checked: session.auto_settle,
              trailing: session.auto_settle ? 'Current' : undefined,
              run: () => void act(session, { action: 'auto_settle', on: true }),
            },
            {
              kind: 'action',
              value: 'auto-settle:never',
              title: 'Never',
              searchTerms: ['never', 'off'],
              checked: !session.auto_settle,
              trailing: session.auto_settle ? undefined : 'Current',
              run: () => void act(session, { action: 'auto_settle', on: false }),
            },
          ],
        },
      ],
    },
    {
      kind: 'action',
      value: 'session-action:archive',
      title: 'Archive Session',
      searchTerms: ['archive', 'hide', 'remove'],
      run: () => void act(session, { action: 'archive' }),
    },
  );
  return rows;
}

/** Forwarded ports: the local servers of the open Session, and a port typed in the query. */
function forwardedPortsItem(
  session: Session,
  servers: readonly { port: number; process: string; folder: string }[],
  query: string,
  navigate: ReturnType<typeof useNavigate>,
): PaletteSubmenu {
  const typed = /^\s*:?(\d{1,5})\s*$/.exec(query)?.[1];
  const typedPort = typed !== undefined && Number(typed) >= 1 && Number(typed) <= 65_535 ? Number(typed) : null;
  const openInPanel = (port: number) => () =>
    navigate(`${sessionPath(session.id)}&${new URLSearchParams({ browse: serverAddress(port) })}`);
  const portRow = (port: number, label: string, detail?: string): PaletteSubmenu => {
    const address = `localhost:${port}`;
    return {
      kind: 'submenu',
      value: `port:${port}`,
      title: address,
      description: detail ?? label,
      searchTerms: [address, String(port), label, 'port', 'server'],
      icon: <GlobeIcon />,
      groups: [
        {
          value: 'port-actions',
          label: address,
          items: [
            {
              kind: 'action',
              value: `port:${port}:panel`,
              title: 'Open in the Browser panel',
              searchTerms: ['open', 'browser', 'panel'],
              run: openInPanel(port),
            },
            {
              kind: 'action',
              value: `port:${port}:tab`,
              title: 'Open in a new browser tab',
              searchTerms: ['open', 'tab', 'external'],
              run: () => void window.open(serverAddress(port), '_blank', 'noopener'),
            },
            {
              kind: 'action',
              value: `port:${port}:copy`,
              title: 'Copy address',
              searchTerms: ['copy', 'address', 'url'],
              run: async () => {
                await copyText(serverAddress(port));
                showPaletteNotice(`Copied ${serverAddress(port)}`);
              },
            },
          ],
        },
      ],
    };
  };
  const listed = servers.map((server) => portRow(server.port, server.process, `${server.process} · ${server.folder}`));
  const items: PaletteEntry[] =
    typedPort !== null && !servers.some((server) => server.port === typedPort)
      ? [...listed, portRow(typedPort, 'Typed port')]
      : listed;
  return {
    kind: 'submenu',
    value: FORWARDED_PORTS,
    title: 'Forwarded ports',
    description: servers.length > 0 ? `${servers.length} running` : undefined,
    searchTerms: ['forwarded ports', 'ports', 'local servers', 'localhost', 'preview'],
    icon: <GlobeIcon />,
    groups: [
      {
        value: FORWARDED_PORTS,
        label: 'Local servers',
        items:
          items.length > 0
            ? items
            : [
                {
                  kind: 'action',
                  value: 'port:none',
                  title: 'No server is running. Type a port to open it.',
                  searchTerms: [],
                  disabled: true,
                  run: () => {},
                },
              ],
      },
    ],
  };
}

/** Every Settings tab and General section as a palette row; only a search lists them. */
function settingsItems(navigate: ReturnType<typeof useNavigate>): PaletteAction[] {
  const tabs: PaletteAction[] = TABS.map((tab) => ({
    kind: 'action',
    value: `setting:${tab.id}`,
    title: tab.label,
    description: `Settings › ${tab.group.name}`,
    searchTerms: [tab.label, ...tab.sub.split(/,\s*/), tab.group.name],
    run: () => navigate(`/settings?${new URLSearchParams({ tab: tab.id })}`),
  }));
  const sections: PaletteAction[] = Object.entries(GENERAL_SECTION_LABELS).map(([hash, label]) => ({
    kind: 'action',
    value: `setting:general${hash}`,
    title: label,
    description: 'Settings › General',
    searchTerms: [label, 'general'],
    run: () => navigate(`/settings?tab=general${hash}`),
  }));
  return [...tabs, ...sections];
}
