import {
  GitHost,
  INDEFINITE_SNOOZE_UNTIL,
  PrState,
  planUndo,
  resolveCustomSnooze,
  resolveSnoozeChoices,
  SessionKind,
  SessionSection,
  sessionSection,
  snoozeWakeLabel,
  sortSection,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionsService } from '../src/agent/sessions.service';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { repos, sessionPullRequests, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { SessionAutoSettle } from '../src/workspace/session-auto-settle';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost, hostPr } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return daemon;
}

const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const read = async (daemon: AgentDaemon, id: string) => (await api(daemon).get(`/sessions/${id}`)).body.data;
const listed = async (daemon: AgentDaemon, query = '') =>
  ((await api(daemon).get(`/sessions?kind=repo${query}`)).body.data as { id: string }[]).map((one) => one.id);
const sectionOf = (session: Parameters<typeof sessionSection>[0]) => sessionSection(session, Date.now(), true);

describe('pin and order', () => {
  it('pins to the top of Pinned, reorders within it, and unpins back to Active (6, 7, 8)', async () => {
    const daemon = await start();
    const [a, b, c] = [daemon.createSession(), daemon.createSession(), daemon.createSession()];
    await api(daemon).post(`/sessions/${a}/pin`);
    const pinned = await api(daemon).post(`/sessions/${b}/pin`);
    expect(pinned.status).toBe(200);
    expect(sectionOf(pinned.body.data)).toBe(SessionSection.Pinned);
    const order = async () =>
      sortSection(SessionSection.Pinned, await Promise.all([a, b].map((id) => read(daemon, id)))).map((one) => one.id);
    expect(await order()).toEqual([b, a]);

    expect((await api(daemon).post(`/sessions/${b}/order`, { after_id: a })).status).toBe(200);
    expect(await order()).toEqual([a, b]);
    expect((await api(daemon).post(`/sessions/${b}/order`, { after_id: c })).status).toBe(404);

    const unpinned = await api(daemon).post(`/sessions/${b}/unpin`);
    expect(sectionOf(unpinned.body.data)).toBe(SessionSection.Active);
  });

  it('places an Active Session where it was dropped and refuses reorder outside Pinned and Active (8)', async () => {
    const daemon = await start();
    const [a, b, c] = [daemon.createSession(), daemon.createSession(), daemon.createSession()];
    const store = daemon.app.get<Store>(STORE);
    store.write((tx) => {
      for (const [id, days] of [
        [a, 3],
        [b, 2],
        [c, 1],
      ] as const) {
        tx.update(sessions)
          .set({ lastActiveAt: ago(days) })
          .where(eq(sessions.id, id))
          .run();
      }
    });
    const active = async () =>
      sortSection(SessionSection.Active, await Promise.all([a, b, c].map((id) => read(daemon, id)))).map(
        (one) => one.id,
      );
    expect(await active()).toEqual([c, b, a]);
    await api(daemon).post(`/sessions/${a}/order`, { after_id: null });
    expect(await active()).toEqual([a, c, b]);
    await api(daemon).post(`/sessions/${a}/order`, { after_id: c });
    expect(await active()).toEqual([c, a, b]);

    await api(daemon).post(`/sessions/${b}/settle`);
    const refused = await api(daemon).post(`/sessions/${b}/order`, { after_id: null });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('invalid_state');
  });
});

describe('settle', () => {
  it('moves an idle Session to Settled, clearing its pin and snooze; reopen and a message bring it back (9, 11)', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await api(daemon).post(`/sessions/${id}/pin`);
    const settled = (await api(daemon).post(`/sessions/${id}/settle`)).body.data;
    expect(sectionOf(settled)).toBe(SessionSection.Settled);
    expect(settled).toMatchObject({ pinned_at: null, settled_by: 'operator', snoozed_until: null });
    // Settling again changes nothing.
    expect((await api(daemon).post(`/sessions/${id}/settle`)).body.data.settled_at).toBe(settled.settled_at);

    const reopened = (await api(daemon).post(`/sessions/${id}/unsettle`)).body.data;
    expect(sectionOf(reopened)).toBe(SessionSection.Active);
    expect(reopened.reopened_at).not.toBeNull();

    await api(daemon).post(`/sessions/${id}/settle`);
    const after = await converse(daemon, id, 'one more thing');
    expect(after).toMatchObject({ settled_at: null, reopened_at: null });
    expect(sectionOf(after)).toBe(SessionSection.Active);
  });

  it('is refused while the run goes, waits on the operator, or a message is queued (10)', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    // The Session reads working before its turn checkpoint is saved and Claude Code is called.
    await until(
      () => daemon.sdk.calls.length,
      (calls) => calls === 1,
      'the run to reach Claude Code',
    );
    const busy = await api(daemon).post(`/sessions/${id}/settle`);
    expect(busy.status).toBe(409);
    expect(busy.body.error.message).toMatch(/still running\. Stop it before settling/);
    expect((await api(daemon).post(`/sessions/${id}/queue`, { text: 'next' })).body.data.queued).toBe(true);
    await api(daemon).post(`/sessions/${id}/stop`);
    held.open();
    await until(
      () => read(daemon, id),
      (session) => session.state === 'idle',
      'the run to stop',
    );
    const queued = await api(daemon).post(`/sessions/${id}/settle`);
    expect(queued.status).toBe(409);
    expect(queued.body.error.message).toMatch(/queued message/);

    const asking = daemon.createSession();
    daemon.sdk.script(
      {
        tool: 'AskUserQuestion',
        input: {
          questions: [
            { question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'a', description: 'a' }] },
          ],
        },
      },
      { text: 'On it.' },
    );
    await api(daemon).post(`/sessions/${asking}/messages`, { text: 'Fix it' });
    await until(
      () => read(daemon, asking),
      (session) => session.state === 'waiting_input',
      'the question',
    );
    const waiting = await api(daemon).post(`/sessions/${asking}/settle`);
    expect(waiting.status).toBe(409);
    expect(waiting.body.error.message).toMatch(/waiting on an Approval or a question/);
    const [open] = (await api(daemon).get(`/sessions/${asking}/questions`)).body.data;
    await api(daemon).delete(`/sessions/${asking}/questions/${open.request_id}`);
    await until(
      () => read(daemon, asking),
      (session) => session.state === 'idle',
      'the run to end',
    );
  });
});

describe('snooze', () => {
  it('refuses a past wake time, hides until the wake, and wakes by hand (12, 13, 15)', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const past = await api(daemon).post(`/sessions/${id}/snooze`, { until: ago(1) });
    expect(past.status).toBe(400);
    expect(past.body.error.message).toMatch(/is not in the future/);

    const snoozed = (await api(daemon).post(`/sessions/${id}/snooze`, { until: inHours(3) })).body.data;
    expect(sectionOf(snoozed)).toBe(SessionSection.Snoozed);
    // Once the wake time passes it is back in its section, with nothing written.
    expect(sessionSection(snoozed, Date.now() + 4 * 3_600_000, true)).toBe(SessionSection.Active);

    const woke = (await api(daemon).post(`/sessions/${id}/wake`)).body.data;
    expect(woke.snoozed_until).toBeNull();

    const forever = (await api(daemon).post(`/sessions/${id}/snooze`, { until: INDEFINITE_SNOOZE_UNTIL })).body.data;
    expect(sectionOf(forever)).toBe(SessionSection.Snoozed);
  });

  it('reopens a settled Session, keeps a pin, and a pin clears it (16)', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await api(daemon).post(`/sessions/${id}/settle`);
    const snoozed = (await api(daemon).post(`/sessions/${id}/snooze`, { until: inHours(1) })).body.data;
    expect(snoozed.settled_at).toBeNull();
    await api(daemon).post(`/sessions/${id}/wake`);
    await api(daemon).post(`/sessions/${id}/pin`);
    const pinnedSnoozed = (await api(daemon).post(`/sessions/${id}/snooze`, { until: inHours(1) })).body.data;
    expect(pinnedSnoozed.pinned_at).not.toBeNull();
    expect(sectionOf(pinnedSnoozed)).toBe(SessionSection.Snoozed);
    const repinned = (await api(daemon).post(`/sessions/${id}/pin`)).body.data;
    expect(repinned.snoozed_until).toBeNull();
  });

  it('wakes early on a new question and on a new message, not on one already waiting (14)', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const held = gate();
    const question = {
      question: 'Which?',
      header: 'Pick',
      multiSelect: false,
      options: [{ label: 'a', description: 'a' }],
    };
    daemon.sdk.script(
      { wait: held.promise },
      { tool: 'AskUserQuestion', input: { questions: [question] } },
      { text: 'On it.' },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    // The Session reads working before its turn checkpoint is saved and Claude Code is called.
    await until(
      () => daemon.sdk.calls.length,
      (calls) => calls === 1,
      'the run to reach Claude Code',
    );
    // A snoozed Session keeps working.
    expect((await api(daemon).post(`/sessions/${id}/snooze`, { until: inHours(5) })).status).toBe(200);
    held.open();
    const asked = await until(
      () => read(daemon, id),
      (session) => session.state === 'waiting_input',
      'the question',
    );
    expect(asked.snoozed_until).toBeNull();

    // Snoozing the question already waiting means later: it stays snoozed.
    const later = (await api(daemon).post(`/sessions/${id}/snooze`, { until: inHours(5) })).body.data;
    expect(sectionOf(later)).toBe(SessionSection.Snoozed);
    // Answering it in the question panel is the operator back on it: it wakes.
    const [request] = (await api(daemon).get(`/sessions/${id}/questions`)).body.data;
    const answer = await api(daemon).post(`/sessions/${id}/questions/${request.request_id}`, {
      answers: { [request.questions[0].id]: ['a'] },
    });
    expect(answer.status).toBe(204);
    const answered = await until(
      () => read(daemon, id),
      (session) => session.state === 'idle',
      'the run to end',
    );
    expect(answered.snoozed_until).toBeNull();
  });

  it('wakes early when the run fails', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { executionError: 'boom' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    // The Session reads working before its turn checkpoint is saved and Claude Code is called.
    await until(
      () => daemon.sdk.calls.length,
      (calls) => calls === 1,
      'the run to reach Claude Code',
    );
    await api(daemon).post(`/sessions/${id}/snooze`, { until: inHours(5) });
    held.open();
    const failed = await until(
      () => read(daemon, id),
      (session) => session.state === 'failed',
      'the failure',
    );
    expect(failed.snoozed_until).toBeNull();
  });
});

describe('archive', () => {
  it('leaves the inbox and search, refuses messages and changes, and comes back on unarchive (17, 18, 19, 29)', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const other = daemon.createSession();
    await api(daemon).patch(`/sessions/${id}`, { title: 'Cart totals' });
    await api(daemon).post(`/sessions/${id}/settle`);
    // A settled Session stays in the list and its search.
    expect(await listed(daemon, '&q=cart')).toEqual([id]);

    const archived = (await api(daemon).post(`/sessions/${id}/archive`)).body.data;
    expect(sessionSection(archived, Date.now(), true)).toBeNull();
    expect(await listed(daemon)).toEqual([other]);
    expect(await listed(daemon, '&q=cart')).toEqual([]);
    expect(await listed(daemon, '&archived=true&q=cart')).toEqual([id]);

    const message = await api(daemon).post(`/sessions/${id}/messages`, { text: 'hello' });
    expect(message.status).toBe(409);
    expect(message.body.error.message).toMatch(/archived and cannot receive messages/);
    for (const route of ['pin', 'unpin', 'settle', 'unsettle', 'wake']) {
      expect((await api(daemon).post(`/sessions/${id}/${route}`)).status).toBe(409);
    }
    expect((await api(daemon).patch(`/sessions/${id}`, { auto_settle: false })).status).toBe(409);
    expect((await api(daemon).post(`/sessions/${id}/archive`)).status).toBe(409);

    const back = (await api(daemon).post(`/sessions/${id}/unarchive`)).body.data;
    expect(back).toMatchObject({ archived_at: null });
    expect(sectionOf(back)).toBe(SessionSection.Settled);
    expect((await api(daemon).post(`/sessions/${id}/unarchive`)).status).toBe(409);
    expect((await api(daemon).delete(`/sessions/${id}`)).status).toBe(204);
  });

  it('stops a run going and drops its queued message (17)', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    // The Session reads working before its turn checkpoint is saved and Claude Code is called.
    await until(
      () => daemon.sdk.calls.length,
      (calls) => calls === 1,
      'the run to reach Claude Code',
    );
    await api(daemon).post(`/sessions/${id}/queue`, { text: 'next' });
    expect((await api(daemon).post(`/sessions/${id}/archive`)).status).toBe(200);
    held.open();
    const stopped = await until(
      () => read(daemon, id),
      (session) => session.state !== 'working',
      'the stop',
    );
    expect(stopped).toMatchObject({ queued_messages: [] });
    expect(stopped.archived_at).not.toBeNull();
    expect(daemon.sdk.calls).toHaveLength(1);
  });
});

/** A daemon with the Workspace module, one Repo on GitHub and the fake host, for auto-settle. */
async function startWorkspace() {
  const host = new FakeGitHost();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: host }),
    ],
  });
  running.push(daemon);
  const store = daemon.app.get<Store>(STORE);
  const repoId = crypto.randomUUID();
  store.write((tx) => {
    tx.insert(repos)
      .values({
        id: repoId,
        name: 'orders-api',
        path: '/tmp/orders-api',
        host: GitHost.Github,
        remoteSlug: 'acme/orders-api',
        defaultBranch: 'main',
      })
      .run();
  });
  /** A `repo` Session last active `days` ago, with the pull requests the console opened for it. */
  const session = (days: number, pulls: number[] = [], values: Partial<typeof sessions.$inferInsert> = {}) => {
    const id = daemon.createSession({ kind: SessionKind.Repo, repoId, branch: 'main' });
    store.write((tx) => {
      tx.update(sessions)
        .set({ createdAt: ago(days + 1), lastActiveAt: ago(days), runStartedAt: ago(days), ...values })
        .where(eq(sessions.id, id))
        .run();
      for (const number of pulls) {
        tx.insert(sessionPullRequests)
          .values({
            sessionId: id,
            number,
            url: `https://github.com/acme/orders-api/pull/${number}`,
            branch: 'main',
            createdAt: ago(days),
          })
          .run();
      }
    });
    return id;
  };
  const settle = () => daemon.app.get(SessionAutoSettle).run();
  return { daemon, host, session, settle, store, repoId };
}

describe('auto-settle', () => {
  it('settles a Session inactive for 7 days, dated at its last activity, and leaves the exempt ones (20, 21, 25)', async () => {
    const { daemon, session, settle } = await startWorkspace();
    const old = session(8);
    const fresh = session(3);
    const never = session(8);
    const pinned = session(8, [], { pinnedAt: ago(8), pinOrder: 0 });
    const reopened = session(8, [], { reopenedAt: ago(8) });
    const queued = session(8);
    daemon.app.get(SessionsService).enqueue(queued, 'next');
    await api(daemon).patch(`/sessions/${never}`, { auto_settle: false });

    expect(await settle()).toBe(1);
    const settled = await read(daemon, old);
    expect(settled.settled_by).toBe('inactive');
    expect(Date.parse(settled.settled_at)).toBeLessThan(Date.now() - 7 * DAY);
    for (const id of [fresh, never, pinned, reopened, queued]) expect((await read(daemon, id)).settled_at).toBeNull();

    await api(daemon).patch('/settings', {
      session_lifecycle: {
        auto_settle_after_days: 2,
        auto_settle_on_merge: true,
        auto_settle_keep_pull_requests: false,
        snooze_presets: [],
      },
    });
    expect(await settle()).toBe(1);
    expect((await read(daemon, fresh)).settled_by).toBe('inactive');
  });

  it("settles when the Session's pull request merged or closed after its last message (22)", async () => {
    const { daemon, host, session, settle } = await startWorkspace();
    const merged = session(1, [41]);
    const mergedBefore = session(1, [42]);
    const stillOpen = session(1, [43, 44]);
    const closed = session(1, [45]);
    host.closed = [
      hostPr(41, { state: PrState.Merged, merged_at: ago(0.5), closed_at: ago(0.5) }),
      hostPr(42, { state: PrState.Merged, merged_at: ago(2), closed_at: ago(2) }),
      hostPr(44, { state: PrState.Merged, merged_at: ago(0.5), closed_at: ago(0.5) }),
      hostPr(45, { state: PrState.Closed, closed_at: ago(0.5) }),
    ];
    host.prs = [hostPr(43)];

    expect(await settle()).toBe(2);
    expect((await read(daemon, merged)).settled_by).toBe('pull_request');
    expect((await read(daemon, closed)).settled_by).toBe('pull_request');
    expect((await read(daemon, mergedBefore)).settled_at).toBeNull();
    expect((await read(daemon, stillOpen)).settled_at).toBeNull();
  });

  it('settles a merge only while the rule is on, and keeps Sessions with a pull request when asked (22, 24)', async () => {
    const { daemon, host, session, settle } = await startWorkspace();
    const merged = session(1, [41]);
    const oldWithPull = session(9, [43]);
    host.closed = [hostPr(41, { state: PrState.Merged, merged_at: ago(0.5), closed_at: ago(0.5) })];
    host.prs = [hostPr(43)];
    await api(daemon).patch('/settings', {
      session_lifecycle: {
        auto_settle_after_days: 7,
        auto_settle_on_merge: false,
        auto_settle_keep_pull_requests: true,
        snooze_presets: [],
      },
    });
    expect(await settle()).toBe(0);
    expect((await read(daemon, merged)).settled_at).toBeNull();
    expect((await read(daemon, oldWithPull)).settled_at).toBeNull();
  });

  it('skips inactivity for a snoozed Session but not its pull request, and counts a passed wake as activity (23)', async () => {
    const { daemon, host, session, settle } = await startWorkspace();
    const snoozedOld = session(9, [], { snoozedAt: ago(9), snoozedUntil: inHours(5) });
    const snoozedMerged = session(1, [41], { snoozedAt: ago(1), snoozedUntil: inHours(5) });
    const wokeRecently = session(9, [], { snoozedAt: ago(9), snoozedUntil: ago(1) });
    host.closed = [hostPr(41, { state: PrState.Merged, merged_at: ago(0.5), closed_at: ago(0.5) })];
    expect(await settle()).toBe(1);
    expect((await read(daemon, snoozedMerged)).settled_by).toBe('pull_request');
    expect((await read(daemon, snoozedOld)).settled_at).toBeNull();
    expect((await read(daemon, wokeRecently)).settled_at).toBeNull();
  });

  it("follows a Repo's own auto-settle rules for its Sessions, and the daemon's again once reset", async () => {
    const { daemon, host, session, settle, repoId } = await startWorkspace();
    const quiet = session(4);
    const merged = session(1, [41]);
    host.closed = [hostPr(41, { state: PrState.Merged, merged_at: ago(0.5), closed_at: ago(0.5) })];
    expect(
      (await api(daemon).put(`/repos/${repoId}/settings/session_lifecycle.auto_settle_on_merge`, { value: false }))
        .status,
    ).toBe(200);
    expect(await settle()).toBe(0);

    await api(daemon).put(`/repos/${repoId}/settings/session_lifecycle.auto_settle_after_days`, { value: 3 });
    expect(await settle()).toBe(1);
    expect((await read(daemon, quiet)).settled_by).toBe('inactive');

    expect((await api(daemon).delete(`/repos/${repoId}/settings`)).status).toBe(204);
    expect(await settle()).toBe(1);
    expect((await read(daemon, merged)).settled_by).toBe('pull_request');
  });

  it('leaves a Session whose pull request the host did not answer for to inactivity alone (26)', async () => {
    const { daemon, host, session, settle } = await startWorkspace();
    const unread = session(1, [41]);
    const unreadOld = session(9, [42]);
    host.closed = [hostPr(41, { state: PrState.Merged, merged_at: ago(0.5), closed_at: ago(0.5) })];
    host.unsupported.add(GitHost.Github);
    expect(await settle()).toBe(1);
    expect((await read(daemon, unread)).settled_at).toBeNull();
    expect((await read(daemon, unreadOld)).settled_by).toBe('inactive');
  });
});

describe('sections, snooze menu and undo', () => {
  const base = {
    state: 'idle',
    pinned_at: null,
    pin_order: null,
    active_order: null,
    settled_at: null,
    snoozed_until: null,
    archived_at: null,
    last_active_at: '2026-12-01T10:00:00.000Z',
  };
  const now = Date.parse('2026-12-02T10:00:00.000Z');

  it('puts each Session in one section, snooze first, Working only while it is on (1, 3)', () => {
    const later = '2026-12-03T10:00:00.000Z';
    expect(sessionSection({ ...base, pinned_at: later, snoozed_until: later }, now, true)).toBe(SessionSection.Snoozed);
    expect(sessionSection({ ...base, settled_at: later }, now, true)).toBe(SessionSection.Settled);
    expect(sessionSection({ ...base, pinned_at: later, state: 'working' }, now, true)).toBe(SessionSection.Pinned);
    expect(sessionSection({ ...base, state: 'working' }, now, true)).toBe(SessionSection.Working);
    expect(sessionSection({ ...base, state: 'working' }, now, false)).toBe(SessionSection.Active);
    expect(sessionSection({ ...base, state: 'waiting_input' }, now, true)).toBe(SessionSection.Active);
  });

  it('sorts Snoozed soonest first and Settled newest first (2)', () => {
    const one = {
      ...base,
      id: 'one',
      snoozed_until: '2026-12-05T00:00:00.000Z',
      settled_at: '2026-12-01T00:00:00.000Z',
    };
    const two = {
      ...base,
      id: 'two',
      snoozed_until: '2026-12-04T00:00:00.000Z',
      settled_at: '2026-12-02T00:00:00.000Z',
    };
    expect(sortSection(SessionSection.Snoozed, [one, two]).map((s) => s.id)).toEqual(['two', 'one']);
    expect(sortSection(SessionSection.Settled, [one, two]).map((s) => s.id)).toEqual(['two', 'one']);
  });

  it('lists presets soonest first, leaves out a passed time today, and ends with Indefinitely (12)', () => {
    const evening = new Date(2026, 11, 2, 19, 0);
    const choices = resolveSnoozeChoices(
      [
        { kind: 'at', day: 'today', time: '18:00' },
        { kind: 'after', minutes: 60 },
        { kind: 'at', day: 'today', time: '20:00' },
        { kind: 'at', day: 'tomorrow', time: '09:00' },
      ],
      evening,
    );
    expect(choices.map((choice) => choice.label)).toEqual(['In 1 hour', 'Tomorrow at 09:00', 'Indefinitely']);
    expect(choices[0]?.until).toBe(new Date(2026, 11, 2, 20, 0).toISOString());
    expect(resolveCustomSnooze({ mode: 'duration', amount: '0', unit: 'hours' }, evening)).toBeNull();
    expect(resolveCustomSnooze({ mode: 'date', date: '2026-12-02', time: '18:00' }, evening)).toBeNull();
    expect(resolveCustomSnooze({ mode: 'duration', amount: '1.5', unit: 'hours' }, evening)).toBe(
      new Date(evening.getTime() + 90 * 60_000).toISOString(),
    );
    expect(snoozeWakeLabel(INDEFINITE_SNOOZE_UNTIL, now)).toBe('∞');
    expect(snoozeWakeLabel('2026-12-02T13:00:00.000Z', now)).toBe('3h');
  });

  it('plans an Undo that restores place, pin and snooze, skipping a passed snooze (28)', () => {
    const snoozed = { pinned_at: 'x', pin_order: 5, active_order: 9, snoozed_until: '2026-12-03T00:00:00.000Z' };
    expect(planUndo('settle', snoozed, now)).toEqual([
      { action: 'unsettle' },
      { action: 'order', order: 9 },
      { action: 'pin', order: 5 },
      { action: 'snooze', until: '2026-12-03T00:00:00.000Z' },
    ]);
    expect(planUndo('unpin', snoozed, now)).toEqual([
      { action: 'pin', order: 5 },
      { action: 'snooze', until: '2026-12-03T00:00:00.000Z' },
    ]);
    expect(planUndo('snooze', { ...snoozed, snoozed_until: null }, now)).toEqual([{ action: 'unsnooze' }]);
    expect(planUndo('snooze', { ...snoozed, snoozed_until: '2026-12-01T00:00:00.000Z' }, now)).toEqual([
      { action: 'unsnooze' },
    ]);
    expect(planUndo('archive', snoozed, now)).toEqual([{ action: 'unarchive' }]);
  });
});
