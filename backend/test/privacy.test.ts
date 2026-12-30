import { existsSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent, AlertStatus, PRIVACY_SETTING } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { alertSamples, alerts, clearedConversations, routes, services, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { PrivacyModule } from '../src/privacy/privacy.module';
import { PrivacyService } from '../src/privacy/privacy.service';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const FAKE_CODEX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', 'codex-app-server.mjs');

async function start() {
  const daemon = await startAgentDaemon({
    modules: [PrivacyModule.forRoot()],
    codex: { command: process.execPath, args: [FAKE_CODEX, await tempDir()] },
  });
  running.push(daemon);
  return daemon;
}

const folders = ['attachments', 'outputs', 'anonymous', 'session-worktrees'] as const;
/** What the agent module removes with a Session; the worktree and the no-Repo folder go by the workspace module's hooks, which have their own tests. */
const agentFolders = ['attachments', 'outputs'] as const;

/** Puts a file in each folder the console keeps for a Session id, as a Session leaves them. */
async function leaveFiles(daemon: AgentDaemon, id: string, text = 'saved for this Session') {
  for (const folder of folders) {
    const dir = path.join(daemon.dataDir, folder, id);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'file.txt'), text.repeat(200));
  }
}

const held = (daemon: AgentDaemon, folder: (typeof folders)[number], id: string) =>
  existsSync(path.join(daemon.dataDir, folder, id));

const NOT_A_SESSION = '11111111-2222-3333-4444-555555555555';

/** Writes a thread as Codex does, under `home`. */
async function codexThread(home: string, id: string) {
  const day = path.join(home, 'sessions', '2026', '12', '20');
  await mkdir(day, { recursive: true });
  const file = path.join(day, `rollout-2026-12-20T10-00-00-${id}.jsonl`);
  await writeFile(file, `${JSON.stringify({ type: 'session_meta', payload: { id, source: 'vscode' } })}\n`.repeat(200));
  return file;
}

describe('Privacy: what the console keeps', () => {
  it('reports each kind of data with its bytes, the Sessions it holds, and what belongs to no Session', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await leaveFiles(daemon, id);
    await leaveFiles(daemon, NOT_A_SESSION, 'left behind by a Session that is gone');

    const { status, body } = await api(daemon).get('/privacy/storage');
    expect(status).toBe(200);
    const item = Object.fromEntries(body.data.items.map((one: { id: string }) => [one.id, one]));
    expect(Object.keys(item).sort()).toEqual(
      [
        'anonymous',
        'attachments',
        'browser',
        'database',
        'outputs',
        'packages',
        'session_worktrees',
        'subagent_worktrees',
        'transcripts',
      ].sort(),
    );
    expect(item.database.bytes).toBeGreaterThan(0);
    for (const kind of ['attachments', 'outputs', 'anonymous']) {
      expect(item[kind].bytes, kind).toBeGreaterThan(0);
      // Only the folder of the id no Session has counts as left over, not the live Session's.
      expect(item[kind].leftover_bytes, kind).toBeGreaterThan(0);
      expect(item[kind].leftover_bytes, kind).toBeLessThan(item[kind].bytes);
    }
    // The worktrees and transcripts are not kept apart from live Sessions' by name, so no leftover is claimed.
    expect(item.session_worktrees.leftover_bytes).toBeNull();
    expect(item.transcripts.leftover_bytes).toBeNull();
    expect(body.data.total_bytes).toBe(
      body.data.items.reduce((sum: number, one: { bytes: number }) => sum + one.bytes, 0),
    );
    expect(body.data.sessions).toEqual({ total: 1, running: 0 });
    expect(body.data.alerts).toEqual({ resolved_with_samples: 0, resolved_sample_bytes: 0 });
  });

  it('counts the Codex threads under Agent transcripts, in the shared home and in a Codex account’s folder', async () => {
    const daemon = await start();
    const { account } = await daemon.app.get(AccountsService).add(Agent.Codex);
    const transcripts = async () => {
      const { body } = await api(daemon).get('/privacy/storage');
      return body.data.items.find((one: { id: string }) => one.id === 'transcripts').bytes as number;
    };
    const none = await transcripts();
    await codexThread(path.join(daemon.dataDir, 'codex-home'), NOT_A_SESSION);
    const shared = await transcripts();
    expect(shared).toBeGreaterThan(none);
    await codexThread(path.join(daemon.dataDir, 'accounts', account.id), NOT_A_SESSION);
    expect(await transcripts()).toBeGreaterThan(shared);
  });

  it('shows a Session whose run is going as running', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    expect((await api(daemon).get('/privacy/storage')).body.data.sessions).toEqual({ total: 1, running: 1 });
    hold.open();
  });
});

describe('Privacy: deleting Sessions', () => {
  it('deleting one Session now deletes its attached files too, which it used to leave in the data folder', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const other = daemon.createSession();
    await leaveFiles(daemon, id);
    await leaveFiles(daemon, other);

    expect((await api(daemon).delete(`/sessions/${id}`)).status).toBe(204);
    expect(held(daemon, 'attachments', id)).toBe(false);
    expect(held(daemon, 'outputs', id)).toBe(false);
    expect(held(daemon, 'attachments', other)).toBe(true);
  });

  it('"ended" deletes every Session with no run going, with its folders, and leaves the Session that is working', async () => {
    const daemon = await start();
    const idle = daemon.createSession();
    const second = daemon.createSession();
    const busy = daemon.createSession();
    for (const id of [idle, second, busy]) await leaveFiles(daemon, id);
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${busy}/messages`, { text: 'work' });

    const res = await api(daemon).post('/privacy/sessions/delete', { scope: 'ended' });
    expect([res.status, res.body.data.deleted, res.body.data.skipped]).toEqual([200, 2, 0]);
    expect(res.body.data.freed_bytes).toBeGreaterThan(0);
    for (const id of [idle, second]) {
      expect((await api(daemon).get(`/sessions/${id}`)).status, id).toBe(404);
      for (const folder of agentFolders) expect(held(daemon, folder, id), `${folder}/${id}`).toBe(false);
    }
    expect((await api(daemon).get(`/sessions/${busy}`)).status).toBe(200);
    for (const folder of folders) expect(held(daemon, folder, busy), `${folder}/${busy}`).toBe(true);
    hold.open();
  });

  it('"all" stops the run that is going, waits for it to end, and deletes that Session too', async () => {
    const daemon = await start();
    const idle = daemon.createSession();
    const busy = daemon.createSession();
    for (const id of [idle, busy]) await leaveFiles(daemon, id);
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${busy}/messages`, { text: 'work' });

    const res = await api(daemon).post('/privacy/sessions/delete', { scope: 'all' });
    expect([res.status, res.body.data.deleted, res.body.data.skipped]).toEqual([200, 2, 0]);
    for (const id of [idle, busy]) {
      expect((await api(daemon).get(`/sessions/${id}`)).status, id).toBe(404);
      for (const folder of agentFolders) expect(held(daemon, folder, id), `${folder}/${id}`).toBe(false);
    }
    expect((await api(daemon).get('/privacy/storage')).body.data.sessions).toEqual({ total: 0, running: 0 });
    hold.open();
  });

  it('takes only "ended" or "all", and deletes nothing for any other body', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await leaveFiles(daemon, id);
    for (const body of [{}, { scope: 'everything' }, { scope: 7 }, { scope: ['all'] }]) {
      const res = await api(daemon).post('/privacy/sessions/delete', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.error.code).toBe('validation_failed');
    }
    expect((await api(daemon).get(`/sessions/${id}`)).status).toBe(200);
    expect(held(daemon, 'attachments', id)).toBe(true);
  });

  it('deletes a Session’s conversation with it', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'hello');
    const before = daemon.sdk.calls.length;
    expect(before).toBeGreaterThan(0);
    const res = await api(daemon).post('/privacy/sessions/delete', { scope: 'all' });
    expect(res.body.data.deleted).toBe(1);
    expect((await api(daemon).get(`/sessions/${id}`)).status).toBe(404);
  });

  it('deletes the Codex threads of a Session, of its cleared conversations and of another agent’s run on Codex', async () => {
    const daemon = await start();
    const store = daemon.app.get<Store>(STORE);
    const home = path.join(daemon.dataDir, 'codex-home');
    const { account } = await daemon.app.get(AccountsService).add(Agent.Codex);
    const accountHome = path.join(daemon.dataDir, 'accounts', account.id);
    const threadId = (n: number) => `019b0000-0000-7000-8000-00000000000${n}`;
    const current = threadId(1);
    const cleared = threadId(2);
    const deepseek = threadId(3);
    const kept = threadId(4);
    const onCodex = daemon.createSession();
    const onDeepseek = daemon.createSession();
    const other = daemon.createSession();
    store.write((tx) => {
      const thread = (id: string, codexThreadId: string, agent: Agent) =>
        tx.update(sessions).set({ codexThreadId, agent, harness: Agent.Codex }).where(eq(sessions.id, id)).run();
      thread(onCodex, current, Agent.Codex);
      thread(onDeepseek, deepseek, Agent.DeepSeek);
      thread(other, kept, Agent.Codex);
      const closed = { id: 'closed', sessionId: onCodex, messages: '[]', clearedAt: new Date().toISOString() };
      tx.insert(clearedConversations)
        .values({ ...closed, codexThreadId: cleared })
        .run();
    });
    const gone = await Promise.all([
      codexThread(home, current),
      codexThread(accountHome, current),
      codexThread(home, cleared),
      codexThread(home, deepseek),
    ]);
    const stays = await codexThread(home, kept);

    for (const id of [onCodex, onDeepseek]) expect((await api(daemon).delete(`/sessions/${id}`)).status).toBe(204);
    await until(
      () => gone.filter((file) => existsSync(file)),
      (left) => left.length === 0,
      'the threads to go',
    );
    expect(existsSync(stays)).toBe(true);
  });

  it('deletes no file by a thread id of another shape, and follows no link out of the Codex home', async () => {
    const daemon = await start();
    const store = daemon.app.get<Store>(STORE);
    const home = path.join(daemon.dataDir, 'codex-home');
    const own = await tempDir();
    const linked = '019b0000-0000-7000-8000-000000000001';
    const outside = await codexThread(own, linked);
    const inside = await codexThread(home, '019b0000-0000-7000-8000-000000000002');
    const note = path.join(path.dirname(inside), 'notes.jsonl');
    await writeFile(note, 'not a thread');
    await symlink(path.join(own, 'sessions', '2026'), path.join(home, 'sessions', '2025'));
    const ids = [linked, '', '.', '../../notes', 'notes', '000000000002', '*'];
    for (const codexThreadId of ids) {
      const id = daemon.createSession();
      store.write((tx) => tx.update(sessions).set({ codexThreadId }).where(eq(sessions.id, id)).run());
    }
    expect((await api(daemon).post('/privacy/sessions/delete', { scope: 'all' })).body.data.deleted).toBe(ids.length);
    // One more, with a real thread: once its file is gone, the deletes before it are over too.
    const codexThreadId = '019b0000-0000-7000-8000-000000000003';
    const last = await codexThread(home, codexThreadId);
    const id = daemon.createSession();
    store.write((tx) => tx.update(sessions).set({ codexThreadId }).where(eq(sessions.id, id)).run());
    expect((await api(daemon).delete(`/sessions/${id}`)).status).toBe(204);
    await until(
      () => existsSync(last),
      (there) => !there,
      'the last thread to go',
    );
    expect([outside, inside, note].map((file) => existsSync(file))).toEqual([true, true, true]);
  });
});

describe('Privacy: clearing what no Session holds', () => {
  it('deletes folders named by an id no Session has, and nothing else', async () => {
    const daemon = await start();
    const live = daemon.createSession();
    await leaveFiles(daemon, live);
    await leaveFiles(daemon, NOT_A_SESSION);
    // Names that are not Session ids are never touched, and neither is a plain file.
    const odd = path.join(daemon.dataDir, 'attachments', 'not-a-session-id');
    await mkdir(odd, { recursive: true });
    await writeFile(path.join(odd, 'keep.txt'), 'mine');
    await writeFile(
      path.join(daemon.dataDir, 'attachments', '22222222-3333-4444-5555-666666666666'),
      'a file, not a folder',
    );

    const res = await api(daemon).post('/privacy/leftovers/clean');
    expect([res.status, res.body.data.folders]).toEqual([200, 3]);
    expect(res.body.data.freed_bytes).toBeGreaterThan(0);
    for (const folder of ['attachments', 'outputs', 'anonymous'] as const) {
      expect(held(daemon, folder, NOT_A_SESSION), folder).toBe(false);
      expect(held(daemon, folder, live), folder).toBe(true);
    }
    // The worktrees are not cleared by name: one may belong to work that is not a Session.
    expect(held(daemon, 'session-worktrees', NOT_A_SESSION)).toBe(true);
    expect(existsSync(path.join(odd, 'keep.txt'))).toBe(true);
    expect(existsSync(path.join(daemon.dataDir, 'attachments', '22222222-3333-4444-5555-666666666666'))).toBe(true);
    expect(
      (await api(daemon).get('/privacy/storage')).body.data.items.find(
        (one: { id: string }) => one.id === 'attachments',
      ).leftover_bytes,
    ).toBe(0);
  });

  it('never follows a link out of the data folder', async () => {
    const daemon = await start();
    const outside = await tempDir('privacy-outside-');
    await writeFile(path.join(outside, 'precious.txt'), 'not the console’s');
    await mkdir(path.join(daemon.dataDir, 'attachments'), { recursive: true });
    await symlink(outside, path.join(daemon.dataDir, 'attachments', NOT_A_SESSION));

    const res = await api(daemon).post('/privacy/leftovers/clean');
    expect(res.body.data.folders).toBe(0);
    expect(existsSync(path.join(outside, 'precious.txt'))).toBe(true);
  });
});

describe('Privacy: the Monitor’s Alerts', () => {
  /** Alerts with sample log lines, by status and last-seen day, in one Service and Route. */
  function seed(daemon: AgentDaemon, rows: { status: AlertStatus; lastSeen: string }[]): string[] {
    const store = daemon.app.get<Store>(STORE);
    const ids: string[] = [];
    store.write((tx) => {
      const serviceId = crypto.randomUUID();
      const routeId = crypto.randomUUID();
      tx.insert(services).values({ id: serviceId, name: 'shop', env: 'prod' }).run();
      tx.insert(routes).values({ id: routeId, serviceId, method: 'GET', path: '/v1/items/:id' }).run();
      for (const [at, row] of rows.entries()) {
        const id = crypto.randomUUID();
        ids.push(id);
        tx.insert(alerts)
          .values({
            id,
            routeId,
            fingerprint: `fingerprint-${at}`,
            httpStatus: 500,
            severity: 'low' as never,
            status: row.status,
            title: `GET /v1/items/${at}/:id fails`,
            logLine: 'NullPointerException in OrderService',
            eventCount: 3,
            firstSeenAt: row.lastSeen,
            lastSeenAt: row.lastSeen,
          })
          .run();
        tx.insert(alertSamples)
          .values({
            alertId: id,
            sourceQuery: 'status:error',
            samples: JSON.stringify([{ message: 'x'.repeat(2000) }]),
          })
          .run();
      }
    });
    return ids;
  }

  const linesOf = (daemon: AgentDaemon, id: string) =>
    daemon.app
      .get<Store>(STORE)
      .db.select({ samples: alertSamples.samples, logLine: alerts.logLine })
      .from(alerts)
      .innerJoin(alertSamples, eq(alertSamples.alertId, alerts.id))
      .where(eq(alerts.id, id))
      .get();

  it('clears the log lines of old resolved Alerts only, and keeps the Alerts themselves', async () => {
    const daemon = await start();
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const [oldResolved, recentResolved, oldOpen, lineOnly] = seed(daemon, [
      { status: AlertStatus.Resolved, lastSeen: old },
      { status: AlertStatus.Resolved, lastSeen: recent },
      { status: AlertStatus.Open, lastSeen: old },
      { status: AlertStatus.Resolved, lastSeen: old },
    ]) as [string, string, string, string];
    const store = daemon.app.get<Store>(STORE);
    store.write((tx) => tx.update(alertSamples).set({ samples: '[]' }).where(eq(alertSamples.alertId, lineOnly)).run());
    expect((await api(daemon).get('/privacy/storage')).body.data.alerts.resolved_with_samples).toBe(3);

    const res = await api(daemon).post('/privacy/monitor/compact', { older_than_days: 30 });
    expect([res.status, res.body.data.alerts]).toEqual([200, 2]);
    expect(linesOf(daemon, oldResolved)).toEqual({ samples: '[]', logLine: '' });
    expect(linesOf(daemon, lineOnly)).toEqual({ samples: '[]', logLine: '' });
    // A recent resolved Alert and an open one, however old, keep their lines: Verify still reads them.
    for (const id of [recentResolved, oldOpen]) {
      expect(linesOf(daemon, id)?.samples).toContain('xxxx');
      expect(linesOf(daemon, id)?.logLine).toBe('NullPointerException in OrderService');
    }
    expect(store.db.select().from(alerts).all()).toHaveLength(4);
    expect((await api(daemon).get('/privacy/storage')).body.data.alerts.resolved_with_samples).toBe(1);
  });

  it('with 0 days clears every resolved Alert’s samples, and the database file gives the space back', async () => {
    const daemon = await start();
    const day = new Date(Date.now() - 86_400_000).toISOString();
    seed(
      daemon,
      Array.from({ length: 300 }, () => ({ status: AlertStatus.Resolved, lastSeen: day })),
    );
    const before = (await api(daemon).get('/privacy/storage')).body.data.items.find(
      (one: { id: string }) => one.id === 'database',
    ).bytes;
    const res = await api(daemon).post('/privacy/monitor/compact', { older_than_days: 0 });
    expect(res.body.data.alerts).toBe(300);
    expect(res.body.data.freed_bytes).toBeGreaterThan(300_000);
    const after = (await api(daemon).get('/privacy/storage')).body.data.items.find(
      (one: { id: string }) => one.id === 'database',
    ).bytes;
    expect(after).toBeLessThan(before);
  });

  it('takes whole days from 0 to 365', async () => {
    const daemon = await start();
    for (const body of [
      {},
      { older_than_days: -1 },
      { older_than_days: 366 },
      { older_than_days: 1.5 },
      { older_than_days: '7' },
    ]) {
      const res = await api(daemon).post('/privacy/monitor/compact', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('Privacy: cleaning up by itself', () => {
  it('does nothing until the operator turns it on, and the setting starts off', async () => {
    const daemon = await start();
    expect((await api(daemon).get('/settings')).body.data[PRIVACY_SETTING]).toEqual({
      delete_ended_sessions_after_days: null,
      clear_resolved_alert_samples_after_days: null,
    });
    const id = daemon.createSession();
    await daemon.app.get(PrivacyService, { strict: false }).cleanUp(new Date(Date.now() + 400 * 86_400_000));
    expect((await api(daemon).get(`/sessions/${id}`)).status).toBe(200);
  });

  it('deletes ended Sessions idle for longer than the days set, and keeps newer ones and the one that is working', async () => {
    const daemon = await start();
    const stale = daemon.createSession();
    const fresh = daemon.createSession();
    const busy = daemon.createSession();
    await leaveFiles(daemon, stale);
    const store = daemon.app.get<Store>(STORE);
    const longAgo = new Date(Date.now() - 100 * 86_400_000).toISOString();
    store.write((tx) => {
      for (const id of [stale, busy])
        tx.update(sessions).set({ lastActiveAt: longAgo }).where(eq(sessions.id, id)).run();
    });
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${busy}/messages`, { text: 'work' });
    await api(daemon).patch('/settings', {
      [PRIVACY_SETTING]: { delete_ended_sessions_after_days: 30, clear_resolved_alert_samples_after_days: null },
    });

    await daemon.app.get(PrivacyService, { strict: false }).cleanUp();
    expect((await api(daemon).get(`/sessions/${stale}`)).status).toBe(404);
    expect(held(daemon, 'attachments', stale)).toBe(false);
    expect((await api(daemon).get(`/sessions/${fresh}`)).status).toBe(200);
    expect((await api(daemon).get(`/sessions/${busy}`)).status).toBe(200);
    hold.open();
  });

  it('takes 1 to 365 days or off, and refuses the rest', async () => {
    const daemon = await start();
    for (const value of [0, 366, 1.5, '30', false]) {
      const res = await api(daemon).patch('/settings', {
        [PRIVACY_SETTING]: { delete_ended_sessions_after_days: value, clear_resolved_alert_samples_after_days: null },
      });
      expect(res.status, String(value)).toBe(400);
    }
    const ok = await api(daemon).patch('/settings', {
      [PRIVACY_SETTING]: { delete_ended_sessions_after_days: 90, clear_resolved_alert_samples_after_days: 7 },
    });
    expect(ok.status).toBe(200);
  });
});
