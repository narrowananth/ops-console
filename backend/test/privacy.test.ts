import { existsSync } from 'node:fs';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AlertStatus, PRIVACY_SETTING } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { alerts, routes, services, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { PrivacyModule } from '../src/privacy/privacy.module';
import { PrivacyService } from '../src/privacy/privacy.service';
import { type AgentDaemon, api, converse, gate, startAgentDaemon } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon({ modules: [PrivacyModule.forRoot()] });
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
            sourceQuery: 'status:error',
            logLine: 'NullPointerException in OrderService',
            eventCount: 3,
            firstSeenAt: row.lastSeen,
            lastSeenAt: row.lastSeen,
            samples: JSON.stringify([{ message: 'x'.repeat(2000) }]),
          })
          .run();
      }
    });
    return ids;
  }

  const samplesOf = (daemon: AgentDaemon, id: string) =>
    daemon.app.get<Store>(STORE).db.select({ samples: alerts.samples }).from(alerts).where(eq(alerts.id, id)).get()
      ?.samples;

  it('clears the sample lines of old resolved Alerts only, and keeps the Alerts themselves', async () => {
    const daemon = await start();
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    const recent = new Date(Date.now() - 2 * 86_400_000).toISOString();
    const [oldResolved, recentResolved, oldOpen] = seed(daemon, [
      { status: AlertStatus.Resolved, lastSeen: old },
      { status: AlertStatus.Resolved, lastSeen: recent },
      { status: AlertStatus.Open, lastSeen: old },
    ]) as [string, string, string];
    expect((await api(daemon).get('/privacy/storage')).body.data.alerts.resolved_with_samples).toBe(2);

    const res = await api(daemon).post('/privacy/monitor/compact', { older_than_days: 30 });
    expect([res.status, res.body.data.alerts]).toEqual([200, 1]);
    expect(samplesOf(daemon, oldResolved)).toBe('[]');
    // A recent resolved Alert and an open one, however old, keep their samples: Verify still reads them.
    expect(samplesOf(daemon, recentResolved)).toContain('xxxx');
    expect(samplesOf(daemon, oldOpen)).toContain('xxxx');
    const store = daemon.app.get<Store>(STORE);
    expect(store.db.select().from(alerts).all()).toHaveLength(3);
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
