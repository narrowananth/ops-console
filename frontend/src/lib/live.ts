import { WS_PATH, WS_PROTOCOL, wsEventSchema } from '@ops-console/shared';
import { type Query, type QueryKey, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { agentPageKeys } from './agent-pages-queries';
import { syncDrafts, takeDraft } from './draft-sync';
import { type Listener, listeners } from './live-bus';
import { patchLocalTool, patchTranscript, queryKeys } from './queries';
import { sessionToken, socketUrl } from './session';

/** Runs `listener` for every event the console's one socket brings, for as long as the caller is mounted. */
export function useLiveEvent(listener: Listener): void {
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => {
    const call: Listener = (event) => latest.current(event);
    listeners.add(call);
    return () => void listeners.delete(call);
  }, []);
}

/** Events that land this close together refetch each query once. */
const BATCH_MS = 40;

/**
 * A running agent's output goes into the cached transcript as it arrives. Only a part that cannot be placed reads the
 * whole transcript, and that at most this often. The pull request list, which is heavy for the daemon, also waits.
 */
const STREAM_MS = 800;

/** A run's steps and edits read the run list and the Session's diff (a `git` read) at most this often. */
const RUNS_MS = 5000;
const DIFF_MS = 4000;

/** A Session's state changes many times in a run; its list, run lists and diff (a `git` read) follow this often. */
const SESSION_MS = 1500;

/** Health runs report one event per item; each refetch behind them can probe a server. */
const PROBE_MS = 3000;

/** Wait before the socket reopens after it drops, doubling to the cap. */
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 10_000;

/** Keeps queries fresh from `/ws` events. A burst, such as a Probe reporting ten servers, refetches each query once. */
export function useLiveEvents(): void {
  const client = useQueryClient();
  useEffect(() => {
    if (sessionToken() === null) return;
    const due = new Map<string, QueryKey>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    const ran = new Map<string, number>();
    const waiting = new Map<string, ReturnType<typeof setTimeout>>();
    const reading = new Set<string>();
    const readAgain = new Set<string>();
    /**
     * Reads one query again. A read already on its way finishes first and one more follows it: cancelled for each
     * event, no answer of a busy daemon would reach the page while a run goes on.
     */
    const readOne = (query: Query) => {
      const { queryHash: id, queryKey } = query;
      if (reading.has(id)) {
        readAgain.add(id);
        return;
      }
      reading.add(id);
      // A read the page itself began before this event may not hold what changed.
      if (query.isActive() && query.state.fetchStatus === 'fetching') readAgain.add(id);
      void client.invalidateQueries({ queryKey, exact: true }, { cancelRefetch: false }).finally(() => {
        reading.delete(id);
        if (readAgain.delete(id) && !closed) readOne(query);
      });
    };
    /** Every query under `queryKey`, each on its own, so a slow one holds no other back. */
    const read = (queryKey: QueryKey) => {
      for (const query of client.getQueryCache().findAll({ queryKey })) readOne(query);
    };
    /** Like `refetch`, but a query already refetched within `every` ms waits out the rest; events meanwhile make one. */
    const refetchEvery = (queryKey: QueryKey, every: number) => {
      const id = JSON.stringify(queryKey);
      if (waiting.has(id)) return;
      const wait = Math.max(0, (ran.get(id) ?? 0) + every - Date.now());
      waiting.set(
        id,
        setTimeout(() => {
          waiting.delete(id);
          ran.set(id, Date.now());
          read(queryKey);
        }, wait),
      );
    };
    const refetch = (queryKey: QueryKey) => {
      due.set(JSON.stringify(queryKey), queryKey);
      timer ??= setTimeout(() => {
        timer = null;
        const keys = [...due.values()];
        due.clear();
        for (const key of keys) read(key);
      }, BATCH_MS);
    };
    const url = socketUrl(WS_PATH);
    let socket: WebSocket | null = null;
    let reopen: ReturnType<typeof setTimeout> | null = null;
    let wait = RECONNECT_MIN_MS;
    let dropped = false;
    const onMessage = (message: MessageEvent) => {
      const parsed = wsEventSchema.safeParse(JSON.parse(String(message.data)));
      if (!parsed.success) return;
      const event = parsed.data;
      for (const listener of listeners) listener(event);
      if (event.event === 'draft.changed') takeDraft(event.data);
      if (event.event === 'settings.updated') {
        refetch(queryKeys.settings);
        refetch(queryKeys.cliProxy);
      }
      // A Repo's own value shows in Settings and on its card; `repos` holds each Repo's session defaults too.
      if (event.event === 'repo_settings.updated') {
        refetch(['repo-overrides']);
        refetch(queryKeys.repos);
      }
      if (event.event === 'keybindings.changed') refetch(queryKeys.keybindings);
      if (event.event === 'maintenance.changed') client.setQueryData(queryKeys.maintenance, event.data);
      if (event.event === 'background_activity.changed') {
        client.setQueryData(queryKeys.backgroundActivity, event.data);
      }
      if (event.event === 'desktop_app.changed') client.setQueryData(queryKeys.desktopApp, event.data.app);
      if (event.event === 'keychain.wait_changed') refetch(queryKeys.keychainWait);
      if (event.event === 'keychain.handover_refused') refetch(queryKeys.keychainHandover);
      if (event.event === 'secret.requested' || event.event === 'secret.settled') {
        refetch(queryKeys.secretRequests(event.data.session_id));
      }
      if (event.event === 'question.asked' || event.event === 'question.settled') {
        refetch(queryKeys.questions(event.data.session_id));
      }
      if (event.event === 'update.changed' || event.event === 'settings.updated') refetch(queryKeys.updates);
      if (event.event === 'agent_clis.changed' || event.event === 'settings.updated') refetch(queryKeys.agentClis);
      if (event.event === 'account.removed' && event.data.reason) {
        client.setQueryData(queryKeys.signInFailure(event.data.account_id), event.data.reason);
      }
      if (
        event.event === 'account.updated' ||
        event.event === 'account.switched' ||
        event.event === 'account.removed' ||
        event.event === 'settings.updated'
      ) {
        refetch(queryKeys.accounts);
      }
      if (event.event === 'connection.checked' || event.event === 'health.changed') {
        refetchEvery(queryKeys.healthWatch, PROBE_MS);
      }
      if (event.event === 'connection.checked') {
        refetchEvery(queryKeys.mcpServers, PROBE_MS);
        refetchEvery(queryKeys.connectors, PROBE_MS);
        refetchEvery(queryKeys.connections, PROBE_MS);
      }
      if (event.event === 'connection.removed') refetch(queryKeys.connections);
      if (event.event === 'server.checked' || event.event === 'server.changed') refetch(queryKeys.servers);
      if (event.event === 'server.removed') {
        refetch(queryKeys.servers);
        refetch(queryKeys.healthWatch);
      }
      if (event.event === 'server.terminals_changed') refetch(queryKeys.serverTerminals(event.data.server_id));
      if (event.event === 'approval.requested' || event.event === 'approval.decided') {
        refetch(queryKeys.approvals);
      }
      if (event.event === 'session.updated') {
        refetchEvery(queryKeys.sessions, SESSION_MS);
        refetchEvery(queryKeys.sessionDiff(event.data.session_id), SESSION_MS);
      }
      if (event.event === 'local_tool.changed') patchLocalTool(client, event.data.tool);
      if (event.event === 'repo.branches_changed') refetch(queryKeys.branches(event.data.repo_id));
      // A Git action, a run's end or a background fetch moved the checkout: its counts and changes read again.
      if (event.event === 'session.git_changed') {
        refetch(queryKeys.sessionPullRequest(event.data.session_id));
        refetchEvery(queryKeys.sessionDiff(event.data.session_id), SESSION_MS);
      }
      if (event.event === 'browser.tabs_changed') refetch(queryKeys.browser(event.data.session_id));
      if (event.event === 'browser.servers_changed') refetch(queryKeys.localServers(event.data.session_id));
      if (event.event === 'browser.file_saved') refetch(queryKeys.outputs(event.data.session_id));
      if (event.event === 'process.changed' || event.event === 'process.removed') {
        refetch(queryKeys.processes(event.data.session_id));
      }
      if (event.event === 'session.output') {
        const { session_id, part } = event.data;
        if (!patchTranscript(client, event.data)) refetchEvery(queryKeys.messages(session_id), STREAM_MS);
        // A tool step or an edit is what moves the run list and the Session's diff; neither has an event of its own.
        if (part.kind === 'step' || part.kind === 'diff') {
          refetchEvery(queryKeys.sessionDiff(session_id), DIFF_MS);
          // An open File tab reads its file again, so an edit open over it learns the file changed on disk.
          refetchEvery(['session-file', session_id], DIFF_MS);
          refetchEvery(queryKeys.agentRuns, RUNS_MS);
        }
      }
      if (event.event === 'agent_page.published') {
        const { session_id, call_id, kind } = event.data;
        refetch(
          kind === 'html_render' ? agentPageKeys.htmlRender(session_id, call_id) : agentPageKeys.mcpApps(session_id),
        );
      }
      if (event.event === 'session.finished') refetch(queryKeys.messages(event.data.session_id));
      if (event.event === 'session.finished') {
        refetch(queryKeys.outputs(event.data.session_id));
        refetch(queryKeys.sessionDiff(event.data.session_id));
      }
      if (
        event.event === 'pull_request.refreshed' ||
        event.event === 'pull_request.commented' ||
        event.event === 'pull_request.reviewed'
      ) {
        refetch(queryKeys.pulls);
      }
      if (
        event.event === 'scan.started' ||
        event.event === 'scan.finished' ||
        event.event === 'alert.detected' ||
        event.event === 'alert.updated' ||
        event.event === 'alert.regressed' ||
        event.event === 'verification.stepped' ||
        event.event === 'alert.verified' ||
        event.event === 'alert.reviewed' ||
        event.event === 'fix.advanced' ||
        event.event === 'alert.resolved'
      ) {
        refetch(queryKeys.monitor);
      }
      if (event.event === 'pull_request.action_changed') {
        refetch(queryKeys.pullRequest(event.data.repo_id, event.data.number));
      }
      if (event.event === 'skills.changed') {
        refetch(queryKeys.skills);
        refetch(queryKeys.skillPacks);
      }
    };
    const connect = async () => {
      const current = sessionToken();
      if (closed || current === null) return;
      const next = new WebSocket(url, [WS_PROTOCOL, current]);
      socket = next;
      next.addEventListener('open', () => {
        wait = RECONNECT_MIN_MS;
        void syncDrafts();
        // Events sent while the socket was down are gone: read everything the pages show again.
        if (dropped) void client.invalidateQueries();
        dropped = false;
      });
      next.addEventListener('message', onMessage);
      next.addEventListener('close', () => {
        if (closed || socket !== next) return;
        dropped = true;
        reopen = setTimeout(() => void connect(), wait);
        wait = Math.min(wait * 2, RECONNECT_MAX_MS);
      });
    };
    void connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      if (reopen) clearTimeout(reopen);
      for (const wake of waiting.values()) clearTimeout(wake);
      socket?.close();
    };
  }, [client]);
}
