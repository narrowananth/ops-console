import type { Session } from '@ops-console/shared';
import { useQueryClient } from '@tanstack/react-query';
import { type ComponentType, lazy, type ReactNode, Suspense } from 'react';
import { Navigate, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom';
import { useHealthAlerts } from '../agent-runs/alerts';
import { ThemeEditorHost } from '../appearance/theme-editor-panel';
import { useThemeSync } from '../appearance/theme-sync';
import { Empty } from '../components/ui/empty';
import { useCommand, useKeybindingDispatch } from '../keybindings/commands';
import { cycleFocusArea, useRememberAreaFocus } from '../keybindings/focus-areas';
import { useBackgroundLease } from '../lib/background-lease';
import { useLiveEvents } from '../lib/live';
import { queryKeys, useCreateAnonymousSession, usePrefetchPullRequests } from '../lib/queries';
import { BackgroundSessionAnnouncer } from '../notifications/background-announcer';
import { openSessionId, useSessionNotifications } from '../notifications/coordinator';
import { NotificationToasts } from '../notifications/toasts';
import { useWindowTitle } from '../notifications/window-title';
import { CommandPalette } from '../palette/command-palette';
import { openPalette } from '../palette/palette-store';
import { OldAccountsAddress, OldAgentRunsAddress } from '../settings/old-addresses';
import { sessionPath } from '../workspace/links';
import { RecentSessionSwitcher } from '../workspace/recent-sessions';
import { useSessionNavigation } from '../workspace/session-navigation';
import { AdminAccessBanner } from './admin-access';
import { useFirstRun } from './first-run';
import { KeychainWaitBanner } from './keychain-wait';
import { lastPage, useKeepAddress } from './last-address';
import { useOpenRequests } from './open-requests';
import { Page } from './page';
import { Sidebar } from './sidebar';
import { useUi } from './ui-store';
import { UpdateNotice } from './updates';
import { VersionSkewNotice } from './version-skew';
import { useWebLinks } from './web-links';

/**
 * A page's code loads when the page opens, so the first screen carries only the shell and the page the operator
 * lands on. `named` picks the component a module exports by name.
 */
function load<M, K extends keyof M>(importer: () => Promise<M>, named: K) {
  return lazy(async () => ({ default: (await importer())[named] as ComponentType }));
}

const ActivityPage = load(() => import('../activity/activity-page'), 'ActivityPage');
const UsagePage = load(() => import('../usage/usage-page'), 'UsagePage');
const IntegrationsTab = load(() => import('../integrations/integrations-tab'), 'IntegrationsTab');
const MonitorView = load(() => import('../monitor/monitor-view'), 'MonitorView');
const ReposTab = load(() => import('../repos/repos-tab'), 'ReposTab');
const NewSkillButton = load(() => import('../skills/skills-view'), 'NewSkillButton');
const AddServer = load(() => import('../servers/add-server'), 'AddServer');
const ServersPage = load(() => import('../servers/servers-page'), 'ServersPage');
const ServerView = load(() => import('../servers/server-view'), 'ServerView');
const SkillsView = load(() => import('../skills/skills-view'), 'SkillsView');
const PullRequestsPage = load(() => import('../workspace/pull-requests-page'), 'PullRequestsPage');
const SessionsPage = load(() => import('../workspace/sessions-page'), 'SessionsPage');
const SettingsPage = load(() => import('../settings/settings-page'), 'SettingsPage');
const WelcomePage = load(() => import('../welcome/welcome-page'), 'WelcomePage');
const HistoryImportPage = load(() => import('../welcome/history-import-page'), 'HistoryImportPage');

/** A page's body while its code loads; the header's own buttons simply appear when theirs does. */
function Loading({ children }: { children: ReactNode }) {
  return <Suspense fallback={<Empty>Loading the page…</Empty>}>{children}</Suspense>;
}

/** An old `/workspace` link opens the page its `tab` named, with the Session or pull request it carried. */
function OldWorkspaceAddress() {
  const [params] = useSearchParams();
  const pulls = params.get('tab') === 'pulls';
  const item = params.get(pulls ? 'pr' : 'session');
  const query = item === null ? '' : `?${new URLSearchParams({ [pulls ? 'pr' : 'session']: item })}`;
  return <Navigate to={`${pulls ? '/pull-requests' : '/sessions'}${query}`} replace />;
}

export function Shell() {
  useLiveEvents();
  useBackgroundLease();
  usePrefetchPullRequests();
  useKeepAddress();
  useSessionNotifications();
  useWindowTitle();
  useHealthAlerts();
  useKeybindingDispatch();
  useRememberAreaFocus();
  useOpenRequests();
  useWebLinks();
  useThemeSync();
  useFirstRun();
  const navigate = useNavigate();
  const cycleThemeChoice = useUi((state) => state.cycleThemeChoice);
  useCommand('workspace.focusNext', () => cycleFocusArea(1));
  useCommand('workspace.focusPrevious', () => cycleFocusArea(-1));
  useCommand('navigation.back', () => navigate(-1));
  useCommand('navigation.forward', () => navigate(1));
  useCommand('appearance.cycle', cycleThemeChoice);
  useCommand('theme.select', () => openPalette({ kind: 'change-theme' }));
  useCommand('usage.open', () => navigate('/usage'));
  // A new Session from any page: the Sessions inbox opens its New Session form.
  const requestNew = useSessionNavigation((state) => state.requestNew);
  useCommand('session.new', () => {
    if (window.location.pathname !== '/sessions') navigate('/sessions');
    requestNew();
  });
  // New Session in the open Session's Repo; with none open, or one in no Repo, the form as `session.new` opens it.
  const client = useQueryClient();
  useCommand('session.newInRepo', () => {
    const open = openSessionId();
    const repoId = client.getQueryData<Session[]>(queryKeys.sessions)?.find((one) => one.id === open)?.repo_id ?? null;
    if (window.location.pathname !== '/sessions') navigate('/sessions');
    requestNew(repoId);
  });
  const anonymous = useCreateAnonymousSession();
  useCommand('session.newWithoutRepo', () => {
    if (!anonymous.isPending) anonymous.mutate({}, { onSuccess: (session) => navigate(sessionPath(session.id)) });
  });
  return (
    <div className="flex min-h-0 flex-1">
      <Sidebar />
      <CommandPalette />
      <UpdateNotice />
      <RecentSessionSwitcher />
      <NotificationToasts />
      <ThemeEditorHost />
      <BackgroundSessionAnnouncer />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="window-end flex-none">
          <VersionSkewNotice />
          <KeychainWaitBanner />
          <AdminAccessBanner />
        </div>
        <main className="flex min-h-0 min-w-0 flex-1">
          <Routes>
            <Route
              path="/monitor"
              element={
                <Page title="Monitor" sub="Log health of your services, their Alerts and fixes">
                  <Loading>
                    <MonitorView />
                  </Loading>
                </Page>
              }
            />
            <Route
              path="/sessions"
              element={
                <Page title="Sessions" sub="Your conversations with the agent in your Repos" ownTop>
                  <Loading>
                    <SessionsPage />
                  </Loading>
                </Page>
              }
            />
            <Route
              path="/pull-requests"
              element={
                <Page title="Pull requests" sub="Open pull requests on your Git hosts">
                  <Loading>
                    <PullRequestsPage />
                  </Loading>
                </Page>
              }
            />
            <Route path="/workspace" element={<OldWorkspaceAddress />} />
            <Route path="/agent-runs" element={<OldAgentRunsAddress />} />
            <Route
              path="/activity"
              element={
                <Page title="Activity" sub="Every agent run: going now, failed, and what the agents did">
                  <Loading>
                    <ActivityPage />
                  </Loading>
                </Page>
              }
            />
            <Route
              path="/usage"
              element={
                <Page title="Usage" sub="What each agent account spent">
                  <Loading>
                    <UsagePage />
                  </Loading>
                </Page>
              }
            />
            <Route
              path="/settings"
              element={
                <Page
                  title="Settings"
                  sub="How the console looks and behaves, the agents' accounts and defaults, worktrees and storage"
                >
                  <Loading>
                    <SettingsPage />
                  </Loading>
                </Page>
              }
            />
            <Route path="/settings/archived" element={<Navigate to="/settings?tab=archive" replace />} />
            <Route path="/devtools" element={<Navigate to="/sessions" replace />} />
            <Route
              path="/integrations"
              element={
                <Page title="Integrations" sub="Connectors sign in to a service. MCP servers give the agent tools.">
                  <Loading>
                    <IntegrationsTab />
                  </Loading>
                </Page>
              }
            />
            <Route
              path="/servers"
              element={
                <Page
                  title="Servers"
                  sub="Machines the console reaches over SSH"
                  actions={
                    <Suspense fallback={null}>
                      <AddServer />
                    </Suspense>
                  }
                >
                  <Loading>
                    <ServersPage />
                  </Loading>
                </Page>
              }
            />
            <Route
              path="/servers/:id"
              element={
                <Page title="Server" sub="One machine the console reaches over SSH">
                  <Loading>
                    <ServerView />
                  </Loading>
                </Page>
              }
            />
            <Route path="/connections" element={<Navigate to="/sessions" replace />} />
            <Route
              path="/repos"
              element={
                <Page title="Repos" sub="Local git folders Sessions work in">
                  <Loading>
                    <ReposTab />
                  </Loading>
                </Page>
              }
            />
            <Route
              path="/welcome"
              element={
                <Page title="Welcome" sub="Sign in to an agent and bring in your projects and past work">
                  <Loading>
                    <WelcomePage />
                  </Loading>
                </Page>
              }
            />
            <Route
              path="/import-history"
              element={
                <Page
                  title="Import history"
                  sub="Past Claude Code and Codex conversations on this machine, as Sessions"
                >
                  <Loading>
                    <HistoryImportPage />
                  </Loading>
                </Page>
              }
            />
            <Route path="/setup" element={<Navigate to="/welcome" replace />} />
            <Route path="/permissions" element={<Navigate to="/sessions" replace />} />
            <Route path="/agents" element={<OldAccountsAddress />} />
            <Route
              path="/skills"
              element={
                <Page
                  title="Skills"
                  sub="Methods the agent follows or loads. Type $name in a Session to run one."
                  actions={
                    <Suspense fallback={null}>
                      <NewSkillButton />
                    </Suspense>
                  }
                >
                  <Loading>
                    <SkillsView />
                  </Loading>
                </Page>
              }
            />
            <Route path="*" element={<Navigate to={lastPage()} replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}
