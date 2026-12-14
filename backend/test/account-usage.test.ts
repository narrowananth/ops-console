import path from 'node:path';
import { SubagentStatus, UsageRange } from '@ops-console/shared';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { accountUsageOf, rangeDays } from '../src/agent/account-usage';
import type { UsageLine } from '../src/agent/pricing';
import { sumTokens } from '../src/agent/pricing';
import type { AgentRow, UsageRow } from '../src/agent/run-steps';
import { agentsOf } from '../src/agent/run-usage';
import { localDay, rollupOf } from '../src/agent/usage-history';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, signIn, startAgentDaemon } from './agent-fixtures';

const now = new Date(2026, 10, 6, 15, 0, 0);
const at = (day: number, hour = 10) => new Date(2026, 10, day, hour, 0, 0).toISOString();

const line = (agent: string | null, input: number, extra: Partial<UsageLine> = {}): UsageLine => ({
  agent_id: agent,
  model: 'claude-sonnet-5-5',
  input,
  output: 100,
  cache_read: 1000,
  cache_write: 0,
  ...extra,
});

const row = (
  id: string,
  account: string | null,
  day: number,
  lines: UsageLine[] | null,
  purpose: string | null = null,
): UsageRow => ({
  sessionId: id,
  accountId: account,
  purpose,
  runStartedAt: at(day, 9),
  finishedAt: at(day),
  costUsd: 99,
  tokens: 777,
  lines,
});

const accounts = [
  { id: 'a1', label: 'ops@example.com', email: 'ops@example.com', enabled: true, position: 1 },
  { id: 'a2', label: 'sam@example.com', email: 'sam@example.com', enabled: false, position: 2 },
];

const sessions = new Map([
  ['s1', { title: 'Fix cart', kind: 'repo' }],
  ['s2', { title: 'Review 12', kind: 'pr_review' }],
  ['s3', { title: 'Old run', kind: 'repo' }],
]);

/** The Usage history the rows' runs add, each written as its run ends. */
const historyOf = (rows: UsageRow[], agents: AgentRow[] = []) => {
  const rollups = rows.map((one) =>
    rollupOf({
      usage: one,
      agents: agents.filter((task) => task.sessionId === one.sessionId && task.runStartedAt === one.runStartedAt),
      kind: sessions.get(one.sessionId)?.kind ?? 'unknown',
      outcome: 'done',
    }),
  );
  return { usage: rollups.flatMap((rollup) => rollup.usage), runs: rollups.map((rollup) => rollup.run) };
};

describe('the ranges of account usage', () => {
  it('counts the machine’s local days: today, 7, 30 and 90, and All time from the first day of the history', () => {
    expect(localDay(now)).toBe('2026-11-06');
    expect(rangeDays(UsageRange.Today, now)).toEqual({ from: '2026-11-06', to: '2026-11-06' });
    expect(rangeDays(UsageRange.Week, now)).toEqual({ from: '2026-10-31', to: '2026-11-06' });
    expect(rangeDays(UsageRange.Month, now)).toEqual({ from: '2026-10-08', to: '2026-11-06' });
    expect(rangeDays(UsageRange.Quarter, now)).toEqual({ from: '2026-08-09', to: '2026-11-06' });
    expect(rangeDays(UsageRange.All, now, '2025-02-01')).toEqual({ from: '2025-02-01', to: '2026-11-06' });
    expect(rangeDays(UsageRange.All, now, null)).toEqual({ from: '2026-11-06', to: '2026-11-06' });
    expect(Object.values(UsageRange)).toEqual(['today', '7d', '30d', '90d', 'all']);
  });
});

describe('what the rows add up to', () => {
  const rows = [
    row('s1', 'a1', 6, [
      line(null, 5000),
      line('t1', 2000, { agent_type: 'Explore', agent_description: 'Find reducers' }),
    ]),
    row('s2', 'a2', 5, [line(null, 1000)]),
    row('s3', null, 6, null),
    row('s1', 'gone', 3, [line(null, 300)]),
    row('s1', 'a1', -9, [line(null, 10)]),
  ];
  const report = (query: { range?: UsageRange; account?: string } = {}) =>
    accountUsageOf({
      history: historyOf(rows),
      rows,
      sessions,
      accounts,
      query: { range: UsageRange.Week, ...query },
      now,
    });

  it('adds days, accounts and kinds up to the same totals', () => {
    const all = report();
    expect(all.totals.runs).toBe(4);
    expect(all.totals.subagents).toBe(1);
    const sum = (values: number[]) => values.reduce((total, one) => total + one, 0);
    expect(sum(all.days.map((day) => day.cost_usd))).toBeCloseTo(all.totals.cost_usd, 8);
    expect(sum(all.accounts.map((one) => one.cost_usd))).toBeCloseTo(all.totals.cost_usd, 8);
    expect(sum(all.work.map((one) => one.cost_usd))).toBeCloseTo(all.totals.cost_usd, 8);
    expect(sum(all.subagent_types.map((one) => one.cost_usd))).toBeCloseTo(all.totals.cost_usd, 8);
    expect(all.days).toHaveLength(7);
    expect(all.totals.total_tokens).toBe(
      rows
        .slice(0, 4)
        .reduce((total, one) => total + (one.lines ? one.lines.reduce((s, l) => s + sumTokens(l), 0) : 777), 0),
    );
  });

  it('groups runs by what they were for, and a run from before purposes by its Session’s kind', () => {
    const rows = [
      row('s1', 'a1', 6, [line(null, 100), line('t1', 50)], 'fix'),
      row('s1', 'a1', 6, [line(null, 100)], 'chat'),
      row('s2', 'a2', 5, [line(null, 100)], null),
      row('s3', null, 6, null),
    ];
    const work = accountUsageOf({
      history: historyOf(rows),
      rows,
      sessions,
      accounts,
      query: { range: UsageRange.Week },
      now,
    });
    expect(work.work.map((one) => [one.work, one.runs, one.subagents]).sort()).toEqual([
      ['chat', 1, 0],
      ['fix', 1, 1],
      ['kind:pr_review', 1, 0],
      ['kind:repo', 1, 0],
    ]);
    expect(work.runs.find((one) => one.session_id === 's2')?.work).toBe('kind:pr_review');
    expect(
      work.days
        .at(-1)
        ?.by_work.map((one) => one.work)
        .sort(),
    ).toEqual(['chat', 'fix', 'kind:repo']);
  });

  it('lists every account, the removed ones, and runs with none, in that order', () => {
    expect(report().accounts.map((one) => [one.label, one.removed, one.enabled, one.runs])).toEqual([
      ['ops@example.com', false, true, 1],
      ['sam@example.com', false, false, 1],
      ['Unknown account', true, true, 1],
      ['Not attributed', false, true, 1],
    ]);
  });

  it('lists removed accounts by when they were removed, then email, and Unknown account last', () => {
    const spent = [
      row('s1', 'lost', 6, [line(null, 100)]),
      row('s1', 'late', 6, [line(null, 100)]),
      row('s1', 'b', 6, [line(null, 100)]),
      row('s1', 'a', 6, [line(null, 100)]),
    ];
    const kept = (id: string, email: string, removed_at: string) => ({ id, email, label: email, removed_at });
    const listed = accountUsageOf({
      history: historyOf(spent),
      rows: spent,
      sessions,
      accounts,
      removed: [
        kept('late', 'a@example.com', '2026-11-03T00:00:00.000Z'),
        kept('b', 'b@example.com', '2026-11-01T00:00:00.000Z'),
        kept('a', 'a@example.com', '2026-11-01T00:00:00.000Z'),
      ],
      query: { range: UsageRange.Week },
      now,
    });
    expect(listed.accounts.filter((one) => one.removed).map((one) => one.account_id)).toEqual([
      'a',
      'b',
      'late',
      'lost',
    ]);
  });

  it('names a removed account by the email kept when it was removed', () => {
    const kept = accountUsageOf({
      history: historyOf(rows),
      rows,
      sessions,
      accounts,
      removed: [
        { id: 'gone', email: 'left@example.com', label: 'left@example.com', removed_at: '2026-11-02T00:00:00.000Z' },
      ],
      query: { range: UsageRange.Week },
      now,
    });
    expect(kept.accounts.find((one) => one.account_id === 'gone')).toMatchObject({
      label: 'left@example.com',
      removed: true,
      runs: 1,
    });
  });

  it('shows one account only, or the runs with no account', () => {
    const one = report({ account: 'a1' });
    expect(one.accounts.map((entry) => entry.account_id)).toEqual(['a1']);
    expect(one.totals.runs).toBe(1);
    expect(one.runs.map((entry) => entry.session_id)).toEqual(['s1']);
    const none = report({ account: 'none' });
    expect(none.accounts.map((entry) => entry.label)).toEqual(['Not attributed']);
    expect(none.totals.runs).toBe(1);
  });

  it('keeps CLIProxy runs under their own bucket, after the accounts and before the removed ones', () => {
    const both = [row('s1', 'a1', 6, [line(null, 100)]), row('s2', 'cliproxy', 6, [line(null, 100)])];
    const proxied = accountUsageOf({
      history: historyOf(both),
      rows: both,
      sessions,
      accounts,
      query: { range: UsageRange.Week },
      now,
    });
    expect(proxied.accounts.map((one) => [one.label, one.removed, one.runs])).toEqual([
      ['ops@example.com', false, 1],
      ['sam@example.com', false, 0],
      ['CLIProxy', false, 1],
    ]);
    expect(
      accountUsageOf({
        history: historyOf([row('s2', 'cliproxy', 6, [line(null, 100)])]),
        rows: [row('s2', 'cliproxy', 6, [line(null, 100)])],
        sessions,
        accounts,
        query: { range: UsageRange.Week, account: 'cliproxy' },
        now,
      }).totals.runs,
    ).toBe(1);
  });

  it('keeps the range: Today holds today’s run only, 30 days adds the earlier one', () => {
    expect(report({ range: UsageRange.Today }).totals.runs).toBe(2);
    expect(report({ range: UsageRange.Month }).totals.runs).toBe(5);
    expect(report({ range: UsageRange.Today }).days.map((day) => day.date)).toEqual(['2026-11-06']);
  });

  it('splits agents by type, with main agents and untyped lines on their own', () => {
    const types = report().subagent_types.map((one) => [one.type, one.main, one.agents]);
    expect(types).toContainEqual(['Explore', false, 1]);
    expect(types).toContainEqual([null, true, 4]);
  });

  it('opens a run to its main agent and subagents, and prices a run kept without raw counts as one main agent', () => {
    const top = report().runs.find((one) => one.session_id === 's1' && one.account_id === 'a1');
    expect(top?.agents.map((agent) => [agent.agent_id, agent.type, agent.description])).toEqual([
      [null, null, null],
      ['t1', 'Explore', 'Find reducers'],
    ]);
    expect(agentsOf(rows[2] as UsageRow)).toEqual([
      {
        agent_id: null,
        parent_id: null,
        type: null,
        description: null,
        status: null,
        started_at: null,
        finished_at: null,
        tokens: 777,
        cost_usd: 99,
      },
    ]);
  });

  it('counts a subagent that used no tokens, nests it, and says how each ended and how long it took', () => {
    const task = (id: string, parent: string | null, type: string, status: SubagentStatus, seconds: number | null) => ({
      id: `r-${id}`,
      sessionId: 's1',
      runStartedAt: at(6, 9),
      taskId: id,
      parentId: parent,
      type,
      description: `Task ${id}`,
      status,
      startedAt: at(6, 9),
      finishedAt: seconds === null ? null : new Date(new Date(at(6, 9)).getTime() + seconds * 1000).toISOString(),
      error: null,
      toolUseId: null,
    });
    const started = [row('s1', 'a1', 6, [line(null, 100), line('t1', 50)])];
    const tasks = [
      task('t1', null, 'Explore', SubagentStatus.Done, 30),
      task('t2', 't1', 'Explore', SubagentStatus.Failed, 90),
      task('t3', null, 'general-purpose', SubagentStatus.Stopped, null),
    ];
    const withAgents = accountUsageOf({
      history: historyOf(started, tasks),
      rows: started,
      agents: tasks,
      sessions,
      accounts,
      query: { range: UsageRange.Week },
      now,
    });
    expect(withAgents.totals.subagents).toBe(3);
    const explore = withAgents.subagent_types.find((one) => one.type === 'Explore');
    expect(explore).toMatchObject({ agents: 2, failed: 1, avg_ms: 60_000 });
    expect(withAgents.subagent_types.find((one) => one.type === 'general-purpose')).toMatchObject({
      agents: 1,
      failed: 0,
      avg_ms: null,
    });
    const agents = withAgents.runs[0]?.agents ?? [];
    expect(agents.map((agent) => [agent.agent_id, agent.parent_id, agent.status])).toEqual([
      [null, null, null],
      ['t1', null, 'done'],
      ['t2', 't1', 'failed'],
      ['t3', null, 'stopped'],
    ]);
    expect(agents.find((agent) => agent.agent_id === 't1')?.tokens).toBeGreaterThan(0);
    expect(agents.find((agent) => agent.agent_id === 't2')?.tokens).toBe(0);
  });

  it('keeps in the history the subagents that failed with an error, not the ones the run’s end cut off', () => {
    const task = (id: string, error: string | null) => ({
      id: `r-${id}`,
      sessionId: 's1',
      runStartedAt: at(6, 9),
      taskId: id,
      parentId: null,
      type: 'Explore',
      description: id,
      status: SubagentStatus.Failed,
      startedAt: at(6, 9),
      finishedAt: at(6, 10),
      error,
      toolUseId: null,
    });
    const { usage } = historyOf([row('s1', 'a1', 6, [line(null, 100)])], [task('t1', 'ECONNRESET'), task('t2', null)]);
    const explore = usage.filter((one) => one.agentType === 'Explore');
    expect(explore.reduce((sum, one) => sum + one.agentsRun, 0)).toBe(2);
    expect(explore.reduce((sum, one) => sum + one.agentsFailed, 0)).toBe(1);
  });

  it('is empty, with every day of the range at zero, when nothing ran', () => {
    const empty = accountUsageOf({
      history: historyOf([]),
      rows: [],
      sessions,
      accounts,
      query: { range: UsageRange.Week },
      now,
    });
    expect(empty.totals).toMatchObject({ runs: 0, cost_usd: 0, total_tokens: 0 });
    expect(empty.days).toHaveLength(7);
    expect(empty.accounts.map((one) => one.label)).toEqual(['ops@example.com', 'sam@example.com']);
  });
});

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

describe('account usage from real runs', () => {
  it('counts a run for the account it ended on, with its subagent, and the day total agrees', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    const added = await api(daemon).post('/agent-accounts');
    const personal = added.body.data.account.id;
    await signIn(path.join(daemon.dataDir, 'accounts', personal), 'personal@example.com', 'pro');
    await api(daemon).post(`/agent-accounts/${personal}/checks`);
    const id = daemon.createSession();
    daemon.sdk.script(
      { task: { id: 't1', description: 'Find reducers', type: 'Explore' } },
      { usage: { id: 'm1', input: 1000, output: 100 } },
      { usage: { id: 'm2', task: 't1', input: 4000, output: 400 } },
      { text: 'done' },
    );
    await converse(daemon, id, 'go');
    await api(daemon).post(`/agent-accounts/${personal}/activate`);
    daemon.sdk.script({ usage: { id: 'm3', input: 500, output: 50 } }, { text: 'again' });
    await converse(daemon, daemon.createSession(), 'next');

    const report = (await api(daemon).get('/agent-accounts/usage?range=7d')).body.data;
    const first = report.accounts.find((one: { label: string }) => one.label === 'operator@example.com');
    const second = report.accounts.find((one: { label: string }) => one.label === 'personal@example.com');
    expect(first).toMatchObject({ runs: 1, subagents: 1 });
    expect(second).toMatchObject({ runs: 1, subagents: 0 });
    expect(report.subagent_types.find((one: { type: string | null }) => one.type === 'Explore')).toMatchObject({
      agents: 1,
    });
    const today = (await api(daemon).get('/agent-runs/usage')).body.data;
    expect(report.totals.cost_usd).toBeCloseTo(today.cost_usd, 8);
    expect(report.totals.total_tokens).toBe(today.tokens);
    expect(report.work.map((one: { work: string; runs: number }) => [one.work, one.runs])).toEqual([['chat', 2]]);
    expect((await api(daemon).get('/agent-accounts/usage?range=year')).status).toBe(400);
  });

  it('reads All time from the Usage history alone: the four figures, days and accounts, and no run detail', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    daemon.sdk.script({ usage: { id: 'm1', input: 1000, output: 100 } }, { text: 'done' });
    await converse(daemon, daemon.createSession(), 'go');
    // A day older than the run detail keeps, from an account removed since.
    daemon.app.get<Store>(STORE).write((tx) => {
      tx.run(
        sql`insert into usage_daily (day, account_id, model, purpose, session_kind, agent_type, price_version, input, tokens, cost_usd)
            values ('2025-03-01', 'gone', 'claude-sonnet-5-5', 'fix', 'repo', '', 1, 2000, 2000, 0.5)`,
      );
      tx.run(
        sql`insert into run_daily (day, account_id, purpose, session_kind, outcome, runs, subagents)
            values ('2025-03-01', 'gone', 'fix', 'repo', 'done', 3, 2)`,
      );
    });

    const quarter = (await api(daemon).get('/agent-accounts/usage?range=90d')).body.data;
    const all = (await api(daemon).get('/agent-accounts/usage?range=all')).body.data;
    expect(quarter.totals).toMatchObject({ runs: 1, subagents: 0 });
    expect(all.from).toBe('2025-03-01');
    expect(all.totals).toMatchObject({ runs: 4, subagents: 2, total_tokens: quarter.totals.total_tokens + 2000 });
    expect(all.totals.cost_usd).toBeCloseTo(quarter.totals.cost_usd + 0.5, 8);
    expect(all.days[0]).toMatchObject({ date: '2025-03-01', runs: 3, cost_usd: 0.5 });
    expect(all.accounts.find((one: { removed: boolean }) => one.removed)).toMatchObject({
      label: 'Unknown account',
      runs: 3,
      subagents: 2,
      cost_usd: 0.5,
    });
    expect([all.work, all.subagent_types, all.runs]).toEqual([[], [], []]);
    expect(quarter.work.map((one: { work: string; runs: number }) => [one.work, one.runs])).toEqual([['chat', 1]]);
  });

  it('keeps every subagent of a run, nested ones too, with how each ended; one still going when the run ends ends with it', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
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

    const report = (await api(daemon).get('/agent-accounts/usage?range=today')).body.data;
    expect(report.totals.subagents).toBe(3);
    const types = Object.fromEntries(
      report.subagent_types.map((one: { type: string | null; agents: number; failed: number }) => [one.type, one]),
    );
    expect(types.Explore).toMatchObject({ agents: 2, failed: 1 });
    expect(types['general-purpose']).toMatchObject({ agents: 1, failed: 0 });
    const agents = report.runs[0].agents as {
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
    const daemon = await startAgentDaemon();
    running.push(daemon);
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

    const report = (await api(daemon).get('/agent-accounts/usage?range=today')).body.data;
    type Agent = { agent_id: string | null; type: string | null; status: string | null; tokens: number };
    const later = (report.runs as { agents: Agent[] }[]).find((run) => run.agents.some((one) => one.tokens === 440));
    expect(later?.agents.find((one) => one.agent_id === 't1')).toMatchObject({ status: 'done', tokens: 440 });
    expect(later?.agents.find((one) => one.agent_id === 't2')).toMatchObject({ type: 'Explore', tokens: 220 });
    expect(later?.agents.map((one) => one.agent_id).filter((one) => one?.startsWith('tu-'))).toEqual([]);
    expect(report.subagent_types.find((one: { type: string | null }) => one.type === 'Explore')).toMatchObject({
      tokens: 220,
    });
  });

  it("shows usage kept under a subagent's call under the subagent, and a call no subagent made as not tracked", async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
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
      tx.run(sql`update run_usage set breakdown = ${JSON.stringify(lines)} where session_id = ${id}`);
    });

    const report = (await api(daemon).get('/agent-accounts/usage?range=today')).body.data;
    const agents = report.runs[0].agents as {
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
