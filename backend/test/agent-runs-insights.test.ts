import { AccessMode, FailureClass } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { runDaily, usageDaily } from '../src/db/schema';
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
      { date: body.to, done: 3, failed: 2, stopped: 0, other: 0, tokens: 3150, cost_usd: body.totals.cost_usd },
    ]);
    // Today's previous range is yesterday, which ran nothing.
    expect(body.previous).toMatchObject({ runs: 0, done: 0, failed: 0, success_rate: null, tokens: 0, cost_usd: 0 });
    expect(body.previous.from).toBe(body.previous.to);
    expect(body.previous.to < body.from).toBe(true);

    expect(body.by_account).toEqual([expect.objectContaining({ runs: 5, failed: 2, tokens: 3150 })]);
    expect(body.by_model.map((one: { model: string; tokens: number }) => [one.model, one.tokens]).sort()).toEqual([
      ['claude-haiku-5-5', 2050],
      ['claude-sonnet-5-5', 1100],
    ]);
    expect(body.by_repo).toEqual([
      expect.objectContaining({ repo_name: 'fixture', session_exists: true, runs: 5, failed: 2, tokens: 3150 }),
    ]);
    const read = body.by_tool.find((one: { tool: string }) => one.tool === 'Read');
    expect(read).toMatchObject({ calls: 2, failed: 0, waited_calls: 0, avg_wait_ms: null });
    expect(read.total_ms).toBeGreaterThanOrEqual(0);
    expect(body.by_subagent_type).toEqual([
      expect.objectContaining({ type: 'Explore', agents: 2, failed: 1, cost_usd: expect.any(Number) }),
    ]);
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
    expect(body.by_tool).toEqual([expect.objectContaining({ tool: 'Read', calls: 1, failed: 0 })]);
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
});
