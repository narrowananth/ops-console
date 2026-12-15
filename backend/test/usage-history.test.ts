import path from 'node:path';
import {
  FailureClass,
  PRIVACY_SETTING,
  RunPhase,
  SessionKind,
  SessionState,
  SubagentStatus,
} from '@ops-console/shared';
import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { Retention } from '../src/agent/retention';
import { SessionKinds } from '../src/agent/session-kinds';
import { SessionsService } from '../src/agent/sessions.service';
import { runAgents, runOutcomes, runSteps, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { PrivacyModule } from '../src/privacy/privacy.module';
import { PrivacyService } from '../src/privacy/privacy.service';
import { ReposModule } from '../src/repos/repos.module';
import { type AgentDaemon, api, converse, signIn, startAgentDaemon } from './agent-fixtures';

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

/** Every row of a table, as it is: the Usage history must not change at all, the run detail only lose rows. */
const rowsOf = (store: Store, table: string) =>
  store.db.all<Record<string, unknown>>(sql`select * from ${sql.identifier(table)} order by 1, 2, 3`);
const snapshot = (store: Store) => Object.fromEntries(TABLES.map((table) => [table, rowsOf(store, table)]));

describe('the Usage history and the run detail are kept apart from everything that deletes', () => {
  it('no delete, dismiss, prompt delete, fork, clean-up or compaction removes a row; only the 90-day prune clears old run detail', async () => {
    const { daemon, store } = await start();
    const sessionsService = daemon.app.get(SessionsService);
    const handler = daemon.app.get(SessionKinds).get(SessionKind.Repo);
    if (handler) {
      handler.create = (body) => {
        const input = body as { repo_id: string; branch: string };
        return sessionsService.view(
          sessionsService.create({ kind: SessionKind.Repo, repoId: input.repo_id, branch: input.branch }),
        );
      };
    }
    const [kept, one, stale, ended] = [
      await finishedRun(daemon),
      await finishedRun(daemon),
      await finishedRun(daemon),
      await finishedRun(daemon),
    ];
    const failed = daemon.createSession();
    daemon.sdk.script({ crash: 'Claude Code process exited with code 1' });
    await converse(daemon, failed, 'go');
    const first = snapshot(store);
    for (const table of TABLES) expect(first[table], table).not.toHaveLength(0);
    const unchanged = (step: string) => expect(snapshot(store), step).toEqual(first);
    const before = await allTime(daemon);

    expect((await api(daemon).delete(`/agent-runs/${failed}`)).status).toBe(204);
    unchanged('dismiss one');
    expect((await api(daemon).delete('/agent-runs')).status).toBe(200);
    unchanged('dismiss all');

    const messages = (await api(daemon).get(`/sessions/${kept}/messages`)).body.data as { id: string; role: string }[];
    const prompt = messages.findLast((message) => message.role === 'user');
    expect((await api(daemon).delete(`/sessions/${kept}/messages/${prompt?.id}`)).status).toBe(200);
    unchanged('prompt delete');

    const answer = (await api(daemon).get(`/sessions/${ended}/messages`)).body.data.find(
      (message: { role: string }) => message.role === 'agent',
    );
    const fork = await api(daemon).post(`/sessions/${ended}/messages/${answer.id}/fork`);
    expect(fork.status).toBe(201);
    unchanged('fork');
    // A fork whose set-up fails is taken back through the same removal.
    sessionsService.remove(fork.body.data.id);
    unchanged('fork rollback');

    expect((await api(daemon).delete(`/sessions/${one}`)).status).toBe(204);
    unchanged('delete one Session');

    store.write((tx) =>
      tx
        .update(sessions)
        .set({ lastActiveAt: new Date(Date.now() - 100 * 86_400_000).toISOString() })
        .where(eq(sessions.id, stale))
        .run(),
    );
    await api(daemon).patch('/settings', {
      [PRIVACY_SETTING]: { delete_ended_sessions_after_days: 30, clear_resolved_alert_samples_after_days: 1 },
    });
    await daemon.app.get(PrivacyService, { strict: false }).cleanUp();
    expect((await api(daemon).get(`/sessions/${stale}`)).status).toBe(404);
    unchanged('daily clean-up');

    expect((await api(daemon).post('/privacy/leftovers/clean')).status).toBe(200);
    unchanged('clear leftovers');
    expect((await api(daemon).post('/privacy/monitor/compact', { older_than_days: 0 })).status).toBe(200);
    unchanged('compact the Monitor');

    expect((await api(daemon).post('/privacy/sessions/delete', { scope: 'ended' })).body.data.deleted).toBe(3);
    unchanged('delete ended');
    const after = await allTime(daemon);
    expect([after.totals, after.accounts]).toEqual([before.totals, before.accounts]);
    const quarter = (await api(daemon).get('/agent-runs/insights?range=90d')).body.data;
    expect(new Set(quarter.top_runs.map((run: { session_exists: boolean }) => run.session_exists))).toEqual(
      new Set([false]),
    );

    await finishedRun(daemon);
    const withSixth = snapshot(store);
    expect((await api(daemon).post('/privacy/sessions/delete', { scope: 'all' })).body.data.deleted).toBe(1);
    expect(snapshot(store), 'delete all').toEqual(withSixth);

    const inRepo = await finishedRun(daemon);
    const withSeventh = snapshot(store);
    const repoId = store.db
      .select({ repoId: sessions.repoId })
      .from(sessions)
      .where(eq(sessions.id, inRepo))
      .get()?.repoId;
    expect((await api(daemon).delete(`/repos/${repoId}?sessions=delete`)).status).toBe(204);
    expect((await api(daemon).get(`/sessions/${inRepo}`)).status).toBe(404);
    expect(snapshot(store), 'Repo removal').toEqual(withSeventh);
    expect((await allTime(daemon)).totals.runs).toBe(7);

    // Rows past 90 days: the prune clears the run detail of them and keeps the Usage history whole.
    const old = new Date(Date.now() - 120 * 86_400_000).toISOString();
    store.write((tx) => {
      for (const table of ['run_steps', 'run_agents', 'run_usage', 'run_outcomes'] as const) {
        const copy = (first[table]?.[0] ?? {}) as Record<string, unknown>;
        const row: Record<string, unknown> = { ...copy, id: `old-${table}`, run_started_at: old };
        for (const column of ['started_at', 'finished_at', 'ended_at']) if (column in row) row[column] = old;
        if ('task_id' in row) row.task_id = 'old-task';
        const columns = Object.keys(row);
        tx.run(
          sql`insert into ${sql.identifier(table)} (${sql.join(
            columns.map((column) => sql.identifier(column)),
            sql`, `,
          )}) values (${sql.join(
            columns.map((column) => sql`${row[column] as string | number | null}`),
            sql`, `,
          )})`,
        );
      }
    });
    store.write((tx) => {
      tx.run(
        sql`insert into usage_daily (day, account_id, model, purpose, session_kind, agent_type, price_version, tokens, cost_usd)
            values ('2025-01-01', '', 'claude-sonnet-5-5', 'chat', 'repo', '', 1, 10, 1)`,
      );
      tx.run(
        sql`insert into run_daily (day, account_id, purpose, session_kind, outcome, runs, subagents)
            values ('2025-01-01', '', 'chat', 'repo', 'done', 1, 0)`,
      );
    });
    const beforePrune = snapshot(store);
    await daemon.app.get(Retention).run({ pauseMs: 0 });
    const pruned = snapshot(store);
    for (const table of TABLES) {
      const expected = (beforePrune[table] ?? []).filter((row) => row.id !== `old-${table}`);
      expect(pruned[table], `prune: ${table}`).toEqual(expected);
    }
    expect(pruned.usage_daily).toHaveLength((withSeventh.usage_daily ?? []).length + 1);
    expect(pruned.run_daily).toHaveLength((withSeventh.run_daily ?? []).length + 1);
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
    expect((await api(daemon).get('/agent-runs/usage')).body.data.runs).toBe(1);
    const insights = (await api(daemon).get('/agent-runs/insights?range=today')).body.data;
    expect(insights.by_work.map((one: { work: string; runs: number }) => [one.work, one.runs])).toEqual([['chat', 1]]);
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

describe('a run retried on another account', () => {
  it('classes its error by the attempt that ended it, not by the error of the first attempt', async () => {
    const { daemon } = await start();
    const added = await api(daemon).post('/agent-accounts');
    const personal = added.body.data.account.id;
    await signIn(path.join(daemon.dataDir, 'accounts', personal), 'personal@example.com', 'pro');
    await api(daemon).post(`/agent-accounts/${personal}/checks`);
    const id = daemon.createSession();
    daemon.sdk.script({ signInExpired: true });
    daemon.sdk.script({ executionError: 'the tool loop broke' });
    await converse(daemon, id, 'go');

    expect(daemon.sdk.calls).toHaveLength(2);
    const [failure] = (await api(daemon).get('/agent-runs/failures')).body.data;
    expect(failure).toMatchObject({
      session_id: id,
      outcome: 'failed',
      failure_class: FailureClass.Unknown,
      code: 'error_during_execution',
      message: 'the tool loop broke',
    });
  });
});

describe('a run the daemon’s restart cut off', () => {
  it('ends at the last thing it saved, with its open step and subagent, and counts once as interrupted', async () => {
    const first = await start();
    const id = first.daemon.createSession();
    const hourAgo = Date.now() - 3_600_000;
    const at = (minutes: number) => new Date(hourAgo + minutes * 60_000).toISOString();
    first.store.write((tx) => {
      tx.update(sessions)
        .set({ state: SessionState.Working, runStartedAt: at(0) })
        .where(eq(sessions.id, id))
        .run();
      tx.insert(runSteps)
        .values([
          {
            id: 'done',
            sessionId: id,
            runStartedAt: at(0),
            tool: 'Read',
            summary: 'r',
            phase: RunPhase.Reading,
            startedAt: at(1),
            finishedAt: at(2),
            ok: true,
          },
          {
            id: 'open',
            sessionId: id,
            runStartedAt: at(0),
            tool: 'Bash',
            summary: '$ make',
            phase: RunPhase.Commands,
            startedAt: at(5),
          },
        ])
        .run();
      tx.insert(runAgents)
        .values({
          id: 'g1',
          sessionId: id,
          runStartedAt: at(0),
          taskId: 't1',
          type: 'Explore',
          description: 'd',
          status: SubagentStatus.Working,
          startedAt: at(3),
        })
        .run();
    });
    await first.daemon.stop();
    running.splice(running.indexOf(first.daemon), 1);

    const { daemon, store } = await (async () => {
      const again = await startAgentDaemon({
        dataDir: first.daemon.dataDir,
        modules: [PrivacyModule.forRoot(), ReposModule.forRoot()],
      });
      running.push(again);
      return { daemon: again, store: again.app.get<Store>(STORE) };
    })();

    const outcome = store.db.select().from(runOutcomes).where(eq(runOutcomes.sessionId, id)).get();
    expect(outcome).toMatchObject({ outcome: 'interrupted', failureClass: FailureClass.Interrupted, endedAt: at(5) });
    expect(store.db.select().from(runSteps).where(eq(runSteps.id, 'open')).get()?.finishedAt).toBe(at(5));
    expect(store.db.select().from(runAgents).where(eq(runAgents.id, 'g1')).get()).toMatchObject({
      status: 'interrupted',
      finishedAt: at(5),
    });
    const report = (await api(daemon).get('/agent-accounts/usage?range=all')).body.data;
    expect(report.totals).toMatchObject({ runs: 1, subagents: 1 });
  });
});
