import path from 'node:path';
import { AccessMode } from '@ops-console/shared';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(options: Parameters<typeof startAgentDaemon>[0] = {}) {
  const daemon = await startAgentDaemon(options);
  running.push(daemon);
  return daemon;
}

const overloaded = { apiError: { code: 'overloaded', text: 'API Error: 529 {"type":"overloaded_error"}' } };
const RETRY =
  /^Your last turn was cut short by an error between the console and Claude\. Continue where you left off\./;
const RESTART =
  /^The console restarted\. Continue where you left off\. Before you repeat anything that changes state, confirm it did not take effect\./;

/** Stops the daemon, then drops the record of a planned stop, so the next start sees what a crash leaves. */
async function crash(daemon: AgentDaemon): Promise<void> {
  running.splice(running.indexOf(daemon), 1);
  await daemon.stop();
  const db = new Database(path.join(daemon.dataDir, 'state.db'));
  db.prepare("DELETE FROM settings WHERE key = 'planned_restart'").run();
  db.close();
}

const tray = async (daemon: AgentDaemon) => (await api(daemon).get('/agent-runs')).body.data;
const stateOf = (daemon: AgentDaemon, id: string, state: string) =>
  until(
    async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
    (value) => value === state,
    state,
  );

describe('automatic retry of a failure that passes', () => {
  it('waits, says so on the run, then carries on the same conversation with its cut subagents named', async () => {
    const daemon = await start({ retryDelaysMs: [400, 20, 20] });
    const id = daemon.createSession();
    daemon.sdk.script({ task: { id: 't1', description: 'Run the tests' } }, overloaded);
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });

    const [waiting] = await until(
      () => tray(daemon),
      (runs) => runs[0]?.retry?.attempt === 1,
      'the retry wait',
    );
    expect(waiting).toMatchObject({ running: true, retry: { attempt: 1, max_retries: 3 } });
    await stateOf(daemon, id, 'idle');
    const [cut, retried] = daemon.sdk.calls;
    expect(retried?.sessionId).toBe(cut?.sessionId);
    expect(retried?.prompt).toMatch(RETRY);
    expect(retried?.prompt).toContain('- `t1` (general-purpose): Run the tests');
    expect(retried?.prompt).toContain('check whether it already took effect');
  });

  it('gives up after 3 retries and ends failed with the reason', async () => {
    const daemon = await start({ retryDelaysMs: [10, 10, 10] });
    const id = daemon.createSession();
    for (let at = 0; at < 4; at++) daemon.sdk.script(overloaded);
    expect((await converse(daemon, id, 'go')).state).toBe('failed');
    expect(daemon.sdk.calls).toHaveLength(4);
    const [run] = await tray(daemon);
    expect(run).toMatchObject({ outcome: 'failed', can_retry: true });
  });

  it('ends stopped when the operator stops it during the wait', async () => {
    const daemon = await start({ retryDelaysMs: [60_000] });
    const id = daemon.createSession();
    daemon.sdk.script(overloaded);
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    await until(
      () => tray(daemon),
      (runs) => runs[0]?.retry !== null && runs[0]?.retry !== undefined,
      'the retry wait',
    );
    expect((await api(daemon).post(`/sessions/${id}/stop`, {})).status).toBe(204);
    await stateOf(daemon, id, 'idle');
    expect(daemon.sdk.calls).toHaveLength(1);
    expect((await tray(daemon))[0]).toMatchObject({ outcome: 'stopped' });
  });
});

describe('the silence watchdog', () => {
  it('cuts a turn that heard nothing for the silence limit, and the retry carries it on', async () => {
    const daemon = await start({ silenceMs: 200, retryDelaysMs: [10] });
    const id = daemon.createSession();
    daemon.sdk.script({ wait: gate().promise });
    expect((await converse(daemon, id, 'go')).state).toBe('idle');
    expect(daemon.sdk.calls).toHaveLength(2);
    expect(daemon.sdk.calls[1]?.prompt).toMatch(RETRY);
  });

  it('leaves a long tool call and a wait on an Approval alone', async () => {
    const daemon = await start({ silenceMs: 200, retryDelaysMs: [10] });
    const slow = gate();
    const id = daemon.createSession();
    daemon.sdk.script({ tool: 'Grep', input: { pattern: 'router' }, hold: slow.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'search' });
    await new Promise((resolve) => setTimeout(resolve, 600));
    slow.open();
    await stateOf(daemon, id, 'idle');
    expect(daemon.sdk.calls).toHaveLength(1);

    const asking = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'pnpm test' } });
    await api(daemon).post(`/sessions/${asking}/messages`, { text: 'test' });
    const [pending] = await until(
      async () => (await api(daemon).get('/approvals?status=pending')).body.data,
      (list) => list.length === 1,
      'the Approval',
    );
    await new Promise((resolve) => setTimeout(resolve, 600));
    await api(daemon).post(`/approvals/${pending.id}/decision`, { decision: 'approved' });
    await stateOf(daemon, asking, 'idle');
    expect(daemon.sdk.calls).toHaveLength(2);
  });

  it('leaves a turn that waits on a background task alone, and counts silence again once it ends', async () => {
    const daemon = await start({ silenceMs: 200, retryDelaysMs: [10] });
    const benchmark = gate();
    const id = daemon.createSession();
    daemon.sdk.script(
      { background: [{ id: 'b1' }] },
      { text: 'The benchmark runs in the background; I will report when it ends.' },
      { wait: benchmark.promise },
      { background: [] },
      { wait: gate().promise },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'benchmark it' });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(daemon.sdk.calls).toHaveLength(1);
    benchmark.open();
    await until(
      async () => daemon.sdk.calls.length,
      (calls) => calls === 2,
      'the retry after the task ended',
    );
    expect(daemon.sdk.calls[1]?.prompt).toMatch(RETRY);
  });

  it('cuts a silent turn whose only background tasks are ambient', async () => {
    const daemon = await start({ silenceMs: 200, retryDelaysMs: [10] });
    const id = daemon.createSession();
    daemon.sdk.script({ background: [{ id: 'w1', type: 'local_watcher', ambient: true }] }, { wait: gate().promise });
    expect((await converse(daemon, id, 'go')).state).toBe('idle');
    expect(daemon.sdk.calls).toHaveLength(2);
    expect(daemon.sdk.calls[1]?.prompt).toMatch(RETRY);
  });
});

describe('carrying on after a console restart', () => {
  it('carries a cut-off run on, as Play does, with its interrupted subagents, and says so in the Session', async () => {
    const first = await start();
    const id = first.createSession();
    first.sdk.script({ task: { id: 't1', description: 'Search the repo' } }, { wait: gate().promise });
    await api(first).post(`/sessions/${id}/messages`, { text: 'look around' });
    await until(
      () => tray(first),
      (runs) => runs[0]?.subagents.length === 1,
      'the subagent',
    );
    const conversation = first.sdk.calls[0]?.sessionId;
    await running.pop()?.stop();

    const hold = gate();
    const again = await start({ dataDir: first.dataDir, scripts: [[{ wait: hold.promise }]] });
    await until(
      () => again.sdk.calls.length,
      (count) => count === 1,
      'the carry-on',
    );
    const [call] = again.sdk.calls;
    expect(call?.sessionId).toBe(conversation);
    expect(call?.prompt).toMatch(RESTART);
    expect(call?.prompt).toContain('- `t1` (general-purpose): Search the repo');
    expect(call?.options.env?.CLAUDE_CODE_RESUME_INTERRUPTED_TURN).toBe('1');
    const messages = (await api(again).get(`/sessions/${id}/messages`)).body.data;
    expect(messages.at(-1).parts[0]).toEqual({ kind: 'step', text: 'Resumed after the console restarted' });
    hold.open();
    await stateOf(again, id, 'idle');
  });

  it('skips a run the operator stopped, and carries on after a crash at most 3 times in 5 minutes', async () => {
    let daemon = await start();
    const stopped = daemon.createSession();
    daemon.sdk.script({ wait: gate().promise });
    await api(daemon).post(`/sessions/${stopped}/messages`, { text: 'one' });
    await stateOf(daemon, stopped, 'working');
    await api(daemon).post(`/sessions/${stopped}/stop`, {});
    await stateOf(daemon, stopped, 'idle');
    const cut = daemon.createSession();
    daemon.sdk.script({ wait: gate().promise });
    await api(daemon).post(`/sessions/${cut}/messages`, { text: 'two' });
    await stateOf(daemon, cut, 'working');

    for (let restart = 1; restart <= 4; restart++) {
      await crash(daemon);
      daemon = await start({ dataDir: daemon.dataDir, scripts: [[{ wait: gate().promise }]] });
      if (restart <= 3) {
        const restarted = daemon;
        await until(
          () => restarted.sdk.calls.length,
          (count) => count === 1,
          `carry-on ${restart}`,
        );
      }
    }
    // The fourth crash within 5 minutes leaves the run interrupted.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(daemon.sdk.calls).toHaveLength(0);
    expect((await api(daemon).get(`/sessions/${cut}`)).body.data.state).toBe('failed');
  });

  it('carries on after every planned stop, which never counts toward the cap', async () => {
    let daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script({ wait: gate().promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'long work' });
    await stateOf(daemon, id, 'working');
    for (let restart = 1; restart <= 5; restart++) {
      await running.pop()?.stop();
      daemon = await start({ dataDir: daemon.dataDir, scripts: [[{ wait: gate().promise }]] });
      const restarted = daemon;
      await until(
        () => restarted.sdk.calls.length,
        (count) => count === 1,
        `carry-on ${restart}`,
      );
    }
  });

  it('leaves cut runs interrupted with Carry on runs after a restart off, and never carries on one waiting on the operator', async () => {
    const first = await start();
    const asking = first.createSession({ access_mode: AccessMode.Supervised });
    first.sdk.script({ tool: 'Bash', input: { command: 'pnpm test' } });
    await api(first).post(`/sessions/${asking}/messages`, { text: 'test' });
    await stateOf(first, asking, 'waiting_approval');
    await running.pop()?.stop();
    const second = await start({ dataDir: first.dataDir });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(second.sdk.calls).toHaveLength(0);
    expect((await api(second).get(`/sessions/${asking}`)).body.data.state).toBe('failed');

    const working = second.createSession();
    second.sdk.script({ wait: gate().promise });
    await api(second).post(`/sessions/${working}/messages`, { text: 'work' });
    await stateOf(second, working, 'working');
    await api(second).patch('/settings', { continue_after_restart: false });
    await running.pop()?.stop();
    const third = await start({ dataDir: first.dataDir });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(third.sdk.calls).toHaveLength(0);
    expect((await api(third).get(`/sessions/${working}`)).body.data.state).toBe('failed');

    // On for the console, off for the Session's Repo: the Repo's own choice wins.
    const inRepo = third.createSession();
    const repoId = (await api(third).get(`/sessions/${inRepo}`)).body.data.repo_id as string;
    await api(third).patch('/settings', { continue_after_restart: true });
    await api(third).put(`/repos/${repoId}/settings/continue_after_restart`, { value: false });
    third.sdk.script({ wait: gate().promise });
    await api(third).post(`/sessions/${inRepo}/messages`, { text: 'work' });
    await stateOf(third, inRepo, 'working');
    await running.pop()?.stop();
    const fourth = await start({ dataDir: first.dataDir });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fourth.sdk.calls).toHaveLength(0);
    expect((await api(fourth).get(`/sessions/${inRepo}`)).body.data.state).toBe('failed');
  });
});

describe('the follow-up about unresumed subagents', () => {
  async function stoppedWithSubagent(daemon: AgentDaemon) {
    const id = daemon.createSession();
    daemon.sdk.script({ task: { id: 't1', description: 'Search the repo' } }, { wait: gate().promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'look around' });
    await until(
      () => tray(daemon),
      (runs) => runs[0]?.subagents.length === 1,
      'the subagent',
    );
    await api(daemon).post(`/sessions/${id}/stop`, {});
    await stateOf(daemon, id, 'idle');
    return id;
  }

  it('goes out once when the resumed turn left an interrupted subagent unresumed, and not when it was resumed', async () => {
    const daemon = await start();
    const left = await stoppedWithSubagent(daemon);
    daemon.sdk.script({ text: 'Carried on.' });
    await api(daemon).post(`/sessions/${left}/resume`, {});
    await stateOf(daemon, left, 'idle');
    const calls = daemon.sdk.calls.slice(1);
    expect(calls.map((call) => call.prompt.split('\n')[0])).toEqual([
      'Carry on from where you stopped.',
      'These subagents are still unfinished:',
    ]);
    expect(calls[1]?.prompt).toContain('Resume each with SendMessage by its id; do not start them again.');
    expect((await api(daemon).get(`/sessions/${left}`)).body.data.subagents).toEqual([
      expect.objectContaining({ id: 't1', status: 'interrupted' }),
    ]);

    const resumed = await stoppedWithSubagent(daemon);
    const before = daemon.sdk.calls.length;
    daemon.sdk.script(
      { task: { id: 't1', description: 'Search the repo' } },
      { taskEnds: { id: 't1', status: 'completed' } },
    );
    await api(daemon).post(`/sessions/${resumed}/resume`, {});
    await stateOf(daemon, resumed, 'idle');
    expect(daemon.sdk.calls).toHaveLength(before + 1);
  });

  it("the operator's Resume on one interrupted subagent names it alone and keeps the others listed", async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script(
      { task: { id: 't1', description: 'Search the repo' } },
      { task: { id: 't2', description: 'Read the docs' } },
      { wait: gate().promise },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'look around' });
    await until(
      () => tray(daemon),
      (runs) => runs[0]?.subagents.length === 2,
      'the subagents',
    );
    await api(daemon).post(`/sessions/${id}/stop`, {});
    await stateOf(daemon, id, 'idle');

    daemon.sdk.script(
      { task: { id: 't2', description: 'Read the docs' } },
      { taskEnds: { id: 't2', status: 'completed' } },
    );
    expect((await api(daemon).post(`/sessions/${id}/subagents/t2/resume`, {})).status).toBe(202);
    await stateOf(daemon, id, 'idle');
    const [resume] = daemon.sdk.calls.slice(1);
    expect(resume?.prompt).toContain('- `t2` (general-purpose): Read the docs');
    expect(resume?.prompt).not.toContain('t1');
    expect((await api(daemon).post(`/sessions/${id}/subagents/t9/resume`, {})).status).toBe(404);
  });
});
