import { AccessMode, ErrorCode, FailureClass, RunPhase } from '@ops-console/shared';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { RunStepsLog } from '../src/agent/run-steps';
import { runDaily, runSteps, runs, usageDaily } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];

/** The local `YYYY-MM-DD` before `day`. */
function dayBefore(day: string): string {
  const [year, month, date] = day.split('-').map(Number);
  const at = new Date(year ?? 1970, (month ?? 1) - 1, (date ?? 1) - 1);
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
}
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return daemon;
}

async function runOnce(daemon: AgentDaemon, ...script: Parameters<AgentDaemon['sdk']['script']>) {
  const id = daemon.createSession();
  daemon.sdk.script(...script);
  await converse(daemon, id, 'go');
  return id;
}

type Failure = { session_id: string; source: string; failure_class: string; agent_type: string | null };
const failures = async (daemon: AgentDaemon, query = '') =>
  (await api(daemon).get(`/agent-runs/failures?range=today${query}`)).body.data as Failure[];

describe('the failures list, filtered', () => {
  it('narrows by several classes, by subagent type and by source', async () => {
    const daemon = await start();
    const limited = await runOnce(daemon, { rejected: true });
    const crashed = await runOnce(daemon, { crash: 'Claude Code process exited with code 1' });
    const reader = await runOnce(
      daemon,
      { task: { id: 't1', description: 'Read the logs', type: 'Explore' } },
      { taskEnds: { id: 't1', status: 'failed', summary: 'ECONNRESET reading https://logs.example.com' } },
      { text: 'the logs did not load' },
    );
    const writer = await runOnce(
      daemon,
      { task: { id: 't2', description: 'Write the notes', type: 'general-purpose' } },
      { taskEnds: { id: 't2', status: 'failed', summary: 'the notes folder is read-only' } },
      { text: 'no notes' },
    );

    expect(await failures(daemon)).toHaveLength(4);
    const some = await failures(daemon, '&class=usage_limit,unknown');
    expect(some.map((one) => one.session_id).sort()).toEqual([limited, crashed, writer].sort());
    expect(await failures(daemon, '&class=transport_error')).toEqual([
      expect.objectContaining({ session_id: reader, source: 'subagent', agent_type: 'Explore' }),
    ]);
    expect(await failures(daemon, '&agent_type=general-purpose')).toEqual([
      expect.objectContaining({ session_id: writer, source: 'subagent' }),
    ]);
    expect((await failures(daemon, '&source=run')).map((one) => one.session_id).sort()).toEqual(
      [limited, crashed].sort(),
    );
    expect(await failures(daemon, '&source=subagent&class=usage_limit')).toEqual([]);
    expect((await api(daemon).get('/agent-runs/failures?class=usage_limit,nonsense')).status).toBe(400);
    expect((await api(daemon).get('/agent-runs/failures?source=other')).status).toBe(400);
  });
});

describe('why a run failed, on the run list and its detail', () => {
  it('puts the exact error and its class on a failed run, and why a failed subagent failed in the detail', async () => {
    const daemon = await start();
    const done = await runOnce(daemon, { text: 'all good' });
    const overloaded = await runOnce(daemon, {
      apiError: { code: 'overloaded', text: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}' },
    });
    const reader = await runOnce(
      daemon,
      { task: { id: 't1', description: 'Read the logs', type: 'Explore' } },
      { taskEnds: { id: 't1', status: 'failed', summary: 'ECONNRESET reading https://logs.example.com' } },
      { text: 'the logs did not load' },
    );

    const runs = (await api(daemon).get('/agent-runs')).body.data as {
      session: { id: string };
      reason: { failure_class: string; message: string; retryable: boolean } | null;
    }[];
    const reasonOf = (id: string) => runs.find((one) => one.session.id === id)?.reason;
    expect(reasonOf(overloaded)).toMatchObject({
      failure_class: FailureClass.ProviderError,
      retryable: true,
      code: 'overloaded',
    });
    expect(reasonOf(overloaded)?.message).toContain('API Error: 529');
    // A run that finished leaves the list; one that finished with a failed subagent is not itself a failure.
    expect(runs.find((one) => one.session.id === done)).toBeUndefined();
    expect(reasonOf(reader) ?? null).toBeNull();

    const detail = (await api(daemon).get(`/agent-runs/${reader}`)).body.data;
    expect(detail.facts.subagent_errors).toEqual([
      {
        agent_id: 't1',
        failure_class: FailureClass.TransportError,
        message: 'ECONNRESET reading https://logs.example.com',
        retryable: true,
      },
    ]);
    const failed = (await api(daemon).get(`/agent-runs/${overloaded}`)).body.data;
    expect(failed.run.reason.failure_class).toBe(FailureClass.ProviderError);
  });

  it('says what a run ran on: its account, purpose, models, skill and Approvals', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script(
      { tool: 'Bash', input: { command: 'rm -rf build' } },
      { usage: { id: 'm1', input: 1000, output: 100 } },
      { usage: { id: 'm2', model: 'claude-haiku-5-5', input: 4000, output: 200 } },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'clean' });
    const [approval] = await until(
      async () => (await api(daemon).get('/approvals?status=pending')).body.data,
      (pending) => pending.length > 0,
      'an Approval',
    );
    await api(daemon).post(`/approvals/${approval.id}/decision`, { decision: 'approved' });
    await until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );

    const { facts } = (await api(daemon).get(`/agent-runs/${id}`)).body.data;
    expect(facts).toMatchObject({ purpose: 'chat', approvals: 1, skill: null });
    expect(facts.account_id).toEqual(expect.any(String));
    expect(facts.models.map((one: { model: string }) => one.model).sort()).toEqual([
      'claude-haiku-5-5',
      'claude-sonnet-5-5',
    ]);
    const sonnet = facts.models.find((one: { model: string }) => one.model === 'claude-sonnet-5-5');
    expect(sonnet).toMatchObject({ tokens: 1100 });
    expect(sonnet.cost_usd).toBeGreaterThan(0);
  });
});

describe('GET /agent-runs/insights', () => {
  it('adds up runs, outcomes, time, cost and each split', async () => {
    const daemon = await start();
    await runOnce(
      daemon,
      { task: { id: 't1', description: 'Find reducers', type: 'Explore' } },
      { tool: 'Read', input: { file_path: 'package.json' } },
      { usage: { id: 'm1', input: 1000, output: 100 } },
      { usage: { id: 'm2', task: 't1', model: 'claude-haiku-5-5', input: 2000, output: 50 } },
      { taskEnds: { id: 't1', status: 'completed' } },
      { text: 'done' },
    );
    await runOnce(daemon, { tool: 'Read', input: { file_path: 'a.ts' } }, { text: 'done' });
    await runOnce(
      daemon,
      { task: { id: 't2', description: 'Read the logs', type: 'Explore' } },
      { taskEnds: { id: 't2', status: 'failed', summary: 'ECONNRESET reading the logs' } },
      { text: 'the logs did not load' },
    );
    await runOnce(daemon, { rejected: true });
    await runOnce(daemon, { crash: 'Claude Code process exited with code 1' });

    const body = (await api(daemon).get('/agent-runs/insights?range=today')).body.data;
    expect(body.range).toBe('today');
    expect(body.totals).toMatchObject({ runs: 5, done: 3, failed: 2, stopped: 0, success_rate: 0.6, timed_runs: 5 });
    expect(body.totals.tokens).toBe(3150);
    expect(body.totals.cost_usd).toBeGreaterThan(0);
    expect(body.totals.median_ms).toBeGreaterThanOrEqual(0);
    expect(body.totals.p90_ms).toBeGreaterThanOrEqual(body.totals.median_ms);
    expect(body.days).toEqual([
      {
        date: body.to,
        done: 3,
        failed: 2,
        stopped: 0,
        other: 0,
        tokens: 3150,
        cost_usd: body.totals.cost_usd,
        median_ms: body.totals.median_ms,
      },
    ]);
    expect(body.from_detail).toBe(false);
    // Today's previous range is yesterday, which ran nothing.
    expect(body.previous).toMatchObject({ runs: 0, done: 0, failed: 0, success_rate: null, tokens: 0, cost_usd: 0 });
    expect(body.previous.from).toBe(body.previous.to);
    expect(body.previous.to < body.from).toBe(true);

    expect(body.by_model.map((one: { model: string; tokens: number }) => [one.model, one.tokens]).sort()).toEqual([
      ['claude-haiku-5-5', 2050],
      ['claude-sonnet-5-5', 1100],
    ]);
    expect(body.by_repo).toEqual([
      expect.objectContaining({ repo_name: 'fixture', session_exists: true, runs: 5, failed: 2, tokens: 3150 }),
    ]);
    const read = body.tool_agents.find((one: { tool: string }) => one.tool === 'Read');
    expect(read).toMatchObject({ agent_type: null, calls: 2, failed: 0, waited_calls: 0, avg_wait_ms: null });
    expect(read.total_ms).toBeGreaterThanOrEqual(0);
    expect(body.agents.find((one: { type: string | null }) => one.type === 'Explore')).toMatchObject({
      agents: 2,
      failed: 1,
      cost_usd: expect.any(Number),
    });
    expect(body.by_work).toEqual([expect.objectContaining({ work: 'chat', runs: 5, failed: 2, subagents: 2 })]);
    expect(body.run_costs.runs).toHaveLength(5);
    expect(body.latest_failures.map((one: { failure_class: string }) => one.failure_class).sort()).toEqual(
      [FailureClass.UsageLimit, FailureClass.Unknown].sort(),
    );

    // A filter reads the run detail: the two runs that started an Explore subagent.
    const explore = (await api(daemon).get('/agent-runs/insights?range=today&agent_type=Explore')).body.data;
    expect(explore).toMatchObject({ from_detail: true, totals: { runs: 2, done: 2, failed: 0 } });
    const reads = (await api(daemon).get('/agent-runs/insights?range=today&tool=Read&tool_agent=main')).body.data;
    expect(reads.totals.runs).toBe(2);
  });

  it('refuses a day outside the range, and a tool’s agent without the tool', async () => {
    const daemon = await start();
    const week = (await api(daemon).get('/agent-runs/insights?range=7d')).body.data;
    expect((await api(daemon).get(`/agent-runs/insights?range=7d&day=${week.to}`)).status).toBe(200);
    const outside = await api(daemon).get(`/agent-runs/insights?range=7d&day=${dayBefore(week.from)}`);
    expect(outside.status).toBe(400);
    expect(outside.body.error.code).toBe(ErrorCode.ValidationFailed);
    expect((await api(daemon).get('/agent-runs/insights?range=7d&tool_agent=main')).status).toBe(400);
  });

  it("reads the totals of the range just before, out of that range's days only", async () => {
    const daemon = await start();
    const week = (await api(daemon).get('/agent-runs/insights?range=7d')).body.data;
    const store = daemon.app.get<Store>(STORE);
    const row = { accountId: 'a', purpose: '', sessionKind: 'chat' };
    store.write((tx) => {
      for (const [day, outcome, runs] of [
        [week.previous.from, 'done', 3],
        [week.previous.to, 'failed', 1],
        // The day before the previous range starts, so outside it.
        [dayBefore(week.previous.from), 'done', 50],
      ] as const) {
        tx.insert(runDaily)
          .values({ ...row, day, outcome, runs })
          .run();
      }
      tx.insert(usageDaily)
        .values({ ...row, day: week.previous.to, model: 'm', agentType: '', priceVersion: 1, tokens: 900, costUsd: 2 })
        .run();
    });
    const body = (await api(daemon).get('/agent-runs/insights?range=7d')).body.data;
    expect(body.days).toHaveLength(7);
    expect(body.previous).toMatchObject({ runs: 4, done: 3, failed: 1, success_rate: 0.75, tokens: 900, cost_usd: 2 });
    expect(body.totals.runs).toBe(0);
  });

  it('leaves a run a restart cut off out of the run time, and its open tool call out of the failed calls', async () => {
    const first = await start();
    const { dataDir } = first;
    let release: (() => void) | undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const id = first.createSession();
    first.sdk.script({ tool: 'Read', input: { file_path: 'a.ts' }, hold });
    await api(first).post(`/sessions/${id}/messages`, { text: 'work' });
    await until(
      async () => (await api(first).get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'working',
      'the run to start',
    );
    await running.pop()?.stop();
    release?.();

    const again = running[running.push(await startAgentDaemon({ dataDir })) - 1] as AgentDaemon;
    const body = (await api(again).get('/agent-runs/insights?range=today')).body.data;
    expect(body.totals).toMatchObject({ runs: 1, failed: 1, timed_runs: 0, median_ms: null, p90_ms: null });
    expect(body.tool_agents).toEqual([expect.objectContaining({ tool: 'Read', calls: 1, failed: 0 })]);
  });

  it('counts the wait of a call whose Approval is decided after its run ended', async () => {
    const daemon = await start();
    await runOnce(daemon, { tool: 'Read', input: { file_path: 'a.ts' } }, { text: 'done' });
    const step = daemon.app.get<Store>(STORE).db.select({ id: runSteps.id }).from(runSteps).get();
    daemon.app.get(RunStepsLog).waited(step?.id ?? '', 5000);

    const body = (await api(daemon).get('/agent-runs/insights?range=today')).body.data;
    expect(body.tool_agents).toEqual([
      expect.objectContaining({ tool: 'Read', calls: 1, waited_calls: 1, avg_wait_ms: 5000 }),
    ]);
  });

  it('counts the recent calls of a run with no Run outcome, however long ago it began', async () => {
    const daemon = await start();
    const sessionId = daemon.createSession();
    const now = new Date().toISOString();
    const longAgo = new Date(Date.now() - 20 * 86_400_000).toISOString();
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.insert(runs).values({ id: 'long', sessionId, startedAt: longAgo, finishedAt: now, tokens: 10 }).run();
      const step = { runId: 'long', tool: 'Read', summary: 'a.ts', phase: RunPhase.Reading, ok: true };
      tx.insert(runSteps)
        .values([
          { ...step, id: 'old', startedAt: longAgo, finishedAt: longAgo },
          { ...step, id: 'new', startedAt: now, finishedAt: now },
        ])
        .run();
    });

    const body = (await api(daemon).get('/agent-runs/insights?range=today')).body.data;
    expect(body.tool_agents).toEqual([expect.objectContaining({ tool: 'Read', calls: 1 })]);
  });

  it('counts a Session deleted since as a deleted Session, and refuses all time', async () => {
    const daemon = await start();
    const id = await runOnce(daemon, { text: 'hi' });
    expect((await api(daemon).delete(`/sessions/${id}`)).status).toBe(204);
    const body = (await api(daemon).get('/agent-runs/insights?range=90d')).body.data;
    expect(body.totals.runs).toBe(1);
    expect(body.by_repo).toEqual([expect.objectContaining({ repo_id: null, session_exists: false, runs: 1 })]);
    expect(body.days).toHaveLength(90);
    expect((await api(daemon).get('/agent-runs/insights?range=all')).status).toBe(400);
  });

  it('keeps every subagent of a run, nested ones too, with how each ended; one still going when the run ends ends with it', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script(
      { task: { id: 't1', description: 'Find reducers', type: 'Explore' } },
      { task: { id: 't2', description: 'Read the store', type: 'Explore', parent: 't1' } },
      { task: { id: 't3', description: 'Write the test', type: 'general-purpose' } },
      { usage: { id: 'm1', input: 100, output: 10 } },
      { usage: { id: 'm2', task: 't1', input: 400, output: 40 } },
      { taskEnds: { id: 't2', status: 'failed' } },
      { taskEnds: { id: 't1', status: 'completed' } },
      { text: 'done' },
    );
    await converse(daemon, id, 'go');

    const report = (await api(daemon).get('/agent-runs/insights?range=today')).body.data;
    expect(report.totals.subagents).toBe(3);
    const types = Object.fromEntries(
      report.agents.map((one: { type: string | null; agents: number; failed: number }) => [one.type, one]),
    );
    expect(types.Explore).toMatchObject({ agents: 2, failed: 1 });
    expect(types['general-purpose']).toMatchObject({ agents: 1, failed: 0 });
    const agents = report.top_runs[0].agents as {
      agent_id: string | null;
      parent_id: string | null;
      status: string | null;
      finished_at: string | null;
      tokens: number;
    }[];
    const by = (task: string) => agents.find((one) => one.agent_id === task);
    expect(by('t2')).toMatchObject({ parent_id: 't1', status: 'failed' });
    expect(by('t1')).toMatchObject({ status: 'done' });
    expect(by('t3')).toMatchObject({ status: 'done' });
    expect(by('t3')?.finished_at).not.toBeNull();
    expect(by('t1')?.tokens).toBe(440);
    expect(by('t3')?.tokens).toBe(0);
  });
  it("counts a subagent's usage in a later run under the subagent: resumed under a new call, or still going in the background", async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script(
      { task: { id: 't1', description: 'Build the fix', type: 'general-purpose' } },
      { task: { id: 't2', description: 'Watch the logs', type: 'Explore' } },
      { usage: { id: 'm1', task: 't1', input: 100, output: 10 } },
      { taskEnds: { id: 't1', status: 'completed' } },
      { text: 'started' },
    );
    await converse(daemon, id, 'go');
    // SendMessage resumes t1 under its own call; t1's messages still name the call that started it, and so do t2's.
    daemon.sdk.script(
      { task: { id: 't1', description: 'Build the fix', type: 'general-purpose', toolUseId: 'tu-send' } },
      { usage: { id: 'm2', toolUseId: 'tu-t1', input: 400, output: 40 } },
      { usage: { id: 'm3', toolUseId: 'tu-t2', input: 200, output: 20 } },
      { taskEnds: { id: 't1', status: 'completed' } },
      { text: 'finished' },
    );
    await converse(daemon, id, 'carry on');

    const report = (await api(daemon).get('/agent-runs/insights?range=today')).body.data;
    type Agent = { agent_id: string | null; type: string | null; status: string | null; tokens: number };
    const later = (report.top_runs as { agents: Agent[] }[]).find((run) =>
      run.agents.some((one) => one.tokens === 440),
    );
    expect(later?.agents.find((one) => one.agent_id === 't1')).toMatchObject({ status: 'done', tokens: 440 });
    expect(later?.agents.find((one) => one.agent_id === 't2')).toMatchObject({ type: 'Explore', tokens: 220 });
    expect(later?.agents.map((one) => one.agent_id).filter((one) => one?.startsWith('tu-'))).toEqual([]);
    expect(report.agents.find((one: { type: string | null }) => one.type === 'Explore')).toMatchObject({
      tokens: 220,
    });
  });

  it("shows usage kept under a subagent's call under the subagent, and a call no subagent made as not tracked", async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script(
      { task: { id: 't1', description: 'Review the diff', type: 'reviewer' } },
      { usage: { id: 'm1', task: 't1', input: 100, output: 10 } },
      { taskEnds: { id: 't1', status: 'completed' } },
      { text: 'done' },
    );
    await converse(daemon, id, 'go');
    // A run kept before the call was linked: its lines name the calls.
    const lines = [
      { agent_id: 'tu-t1', model: 'claude-sonnet-5-5', input: 300, output: 30, cache_read: 0, cache_write: 0 },
      { agent_id: 'tu-nobody', model: 'claude-sonnet-5-5', input: 50, output: 5, cache_read: 0, cache_write: 0 },
    ];
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.run(sql`update runs set breakdown = ${JSON.stringify(lines)} where session_id = ${id}`);
    });

    const report = (await api(daemon).get('/agent-runs/insights?range=today')).body.data;
    const agents = report.top_runs[0].agents as {
      agent_id: string | null;
      type: string | null;
      status: string | null;
      tokens: number;
    }[];
    expect(agents.find((one) => one.agent_id === 't1')).toMatchObject({
      type: 'reviewer',
      status: 'done',
      tokens: 330,
    });
    expect(agents.find((one) => one.agent_id === 'tu-nobody')).toMatchObject({ status: null, tokens: 55 });
    expect(agents.some((one) => one.agent_id === 'tu-t1')).toBe(false);
  });
});
