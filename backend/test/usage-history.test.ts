import { FailureClass, PRIVACY_SETTING } from '@ops-console/shared';
import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { PrivacyModule } from '../src/privacy/privacy.module';
import { PrivacyService } from '../src/privacy/privacy.service';
import { ReposModule } from '../src/repos/repos.module';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon({ modules: [PrivacyModule.forRoot(), ReposModule.forRoot()] });
  running.push(daemon);
  return { daemon, store: daemon.app.get<Store>(STORE) };
}

/** The Usage history, then the run detail. */
const TABLES = ['usage_daily', 'run_daily', 'run_outcomes', 'run_usage', 'run_steps', 'run_agents'] as const;

const counts = (store: Store) =>
  Object.fromEntries(
    TABLES.map((table) => [table, store.db.get<{ c: number }>(sql`select count(*) c from ${sql.identifier(table)}`).c]),
  );

/** A finished run with a tool call, a subagent and usage, so each table holds some of it. */
async function finishedRun(daemon: AgentDaemon): Promise<string> {
  const id = daemon.createSession();
  daemon.sdk.script(
    { task: { id: 't1', description: 'Find reducers', type: 'Explore' } },
    { tool: 'Read', input: { file_path: 'package.json' } },
    { usage: { id: `m-${id}`, input: 1000, output: 100 } },
    { taskEnds: { id: 't1', status: 'completed' } },
    { text: 'done' },
  );
  await converse(daemon, id, 'go');
  return id;
}

const allTime = async (daemon: AgentDaemon) => (await api(daemon).get('/agent-accounts/usage?range=all')).body.data;

describe('deleting Sessions keeps the Usage history and the run detail', () => {
  it('one Session, the daily clean-up, ended, all, and a Repo removed with its Sessions delete no usage row', async () => {
    const { daemon, store } = await start();
    const [one, stale, ended] = [await finishedRun(daemon), await finishedRun(daemon), await finishedRun(daemon)];
    const kept = counts(store);
    for (const table of TABLES) expect(kept[table], table).toBeGreaterThan(0);
    const before = await allTime(daemon);
    expect(before.totals.runs).toBe(3);

    expect((await api(daemon).delete(`/sessions/${one}`)).status).toBe(204);
    expect(counts(store)).toEqual(kept);

    store.write((tx) =>
      tx
        .update(sessions)
        .set({ lastActiveAt: new Date(Date.now() - 100 * 86_400_000).toISOString() })
        .where(eq(sessions.id, stale))
        .run(),
    );
    await api(daemon).patch('/settings', {
      [PRIVACY_SETTING]: { delete_ended_sessions_after_days: 30, clear_resolved_alert_samples_after_days: null },
    });
    await daemon.app.get(PrivacyService, { strict: false }).cleanUp();
    expect((await api(daemon).get(`/sessions/${stale}`)).status).toBe(404);
    expect(counts(store)).toEqual(kept);

    expect((await api(daemon).post('/privacy/sessions/delete', { scope: 'ended' })).body.data.deleted).toBe(1);
    expect((await api(daemon).get(`/sessions/${ended}`)).status).toBe(404);
    expect(counts(store)).toEqual(kept);
    const after = await allTime(daemon);
    expect([after.totals, after.accounts]).toEqual([before.totals, before.accounts]);
    expect(after.runs.map((run: { title: string }) => run.title)).toEqual([
      'Deleted Session',
      'Deleted Session',
      'Deleted Session',
    ]);

    await finishedRun(daemon);
    const withFourth = counts(store);
    expect((await api(daemon).post('/privacy/sessions/delete', { scope: 'all' })).body.data.deleted).toBe(1);
    expect(counts(store)).toEqual(withFourth);

    const inRepo = await finishedRun(daemon);
    const withFifth = counts(store);
    const repoId = store.db
      .select({ repoId: sessions.repoId })
      .from(sessions)
      .where(eq(sessions.id, inRepo))
      .get()?.repoId;
    expect((await api(daemon).delete(`/repos/${repoId}?sessions=delete`)).status).toBe(204);
    expect((await api(daemon).get(`/sessions/${inRepo}`)).status).toBe(404);
    expect(counts(store)).toEqual(withFifth);
    expect((await allTime(daemon)).totals.runs).toBe(5);
  });
});

describe('every ended run counts', () => {
  it('counts a run that used no tokens, in the totals, its account and its work', async () => {
    const { daemon } = await start();
    daemon.sdk.script({ text: 'nothing to do' });
    await converse(daemon, daemon.createSession(), 'hi');

    const report = (await api(daemon).get('/agent-accounts/usage?range=today')).body.data;
    expect(report.totals).toMatchObject({ runs: 1, total_tokens: 0, cost_usd: 0 });
    expect(report.accounts.find((one: { label: string }) => one.label === 'operator@example.com')?.runs).toBe(1);
    expect(report.work.map((one: { work: string; runs: number }) => [one.work, one.runs])).toEqual([['chat', 1]]);
    expect((await api(daemon).get('/agent-runs/usage')).body.data.runs).toBe(1);
  });
});

describe('why a run failed', () => {
  it('keeps the exact error of a usage limit, an API error, a thrown error, a failed subagent and a sign-in failure, and lists them past their Session', async () => {
    const { daemon } = await start();
    const run = async (...script: Parameters<AgentDaemon['sdk']['script']>) => {
      const id = daemon.createSession();
      daemon.sdk.script(...script);
      await converse(daemon, id, 'go');
      return id;
    };
    const limited = await run({ rejected: true });
    const overloaded = await run({
      apiError: { code: 'overloaded', text: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}' },
    });
    const crashed = await run({ crash: 'Claude Code process exited with code 1' });
    const subagent = await run(
      { task: { id: 't1', description: 'Read the logs', type: 'Explore' } },
      { taskEnds: { id: 't1', status: 'failed', summary: 'ECONNRESET reading https://logs.example.com' } },
      { text: 'the logs did not load' },
    );
    const signedOut = await run({ signInExpired: true });

    const failures = (await api(daemon).get('/agent-runs/failures?range=today')).body;
    const of = (id: string, source = 'run') =>
      failures.data.find(
        (one: { session_id: string; source: string }) => one.session_id === id && one.source === source,
      );
    expect(of(limited)).toMatchObject({
      outcome: 'rate_limited',
      failure_class: FailureClass.UsageLimit,
      message: "You've hit your limit",
      code: 'rate_limit',
      retryable: true,
      session_exists: true,
    });
    expect(of(overloaded)).toMatchObject({
      outcome: 'failed',
      failure_class: FailureClass.ProviderError,
      code: 'overloaded',
      retryable: true,
    });
    expect(of(overloaded).message).toContain('API Error: 529');
    expect(of(crashed)).toMatchObject({
      failure_class: FailureClass.Unknown,
      message: 'Claude Code process exited with code 1',
    });
    expect(of(subagent, 'subagent')).toMatchObject({
      failure_class: FailureClass.TransportError,
      message: 'ECONNRESET reading https://logs.example.com',
      agent_id: 't1',
      agent_type: 'Explore',
      outcome: null,
    });
    expect(of(subagent)).toBeUndefined();
    expect(of(signedOut)).toMatchObject({
      outcome: 'signed_out',
      failure_class: FailureClass.SignedOut,
      code: 'authentication_failed',
      retryable: false,
    });
    expect(of(signedOut).message).toContain('OAuth session expired');
    expect(failures.meta).toEqual({ next_cursor: null });

    const title = of(overloaded).session_title;
    expect((await api(daemon).delete(`/sessions/${overloaded}`)).status).toBe(204);
    const provider = (await api(daemon).get('/agent-runs/failures?class=provider_error')).body.data;
    expect(provider).toEqual([
      expect.objectContaining({ session_id: overloaded, session_exists: false, session_title: title }),
    ]);
    const paged = (await api(daemon).get('/agent-runs/failures?limit=2')).body;
    expect(paged.data).toHaveLength(2);
    const rest = (await api(daemon).get(`/agent-runs/failures?limit=2&cursor=${paged.meta.next_cursor}`)).body.data;
    expect([...paged.data, ...rest].map((one: { id: string }) => one.id)).toEqual(
      failures.data.slice(0, 4).map((one: { id: string }) => one.id),
    );
    expect((await api(daemon).get('/agent-runs/failures?range=all')).status).toBe(400);
    expect((await api(daemon).get('/agent-runs/failures?account=none')).body.data).toEqual([]);
  });
});
