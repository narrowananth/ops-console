import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessMode, Agent, InteractionMode, Model } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { type AgentDaemon, api, converse, gate, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', 'codex-app-server.mjs');

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return daemon;
}

type Said = { id: string; role: string; parts: { kind: string; text?: string }[] };
const said = async (daemon: AgentDaemon, id: string) =>
  ((await api(daemon).get(`/sessions/${id}/messages`)).body.data as Said[]).map(
    (message) =>
      `${message.role}: ${message.parts.map((part) => (part.kind === 'divider' ? `--${part.text}--` : part.kind === 'step' ? `[${part.text}]` : (part.text ?? ''))).join(' ')}`,
  );
const view = async (daemon: AgentDaemon, id: string) => (await api(daemon).get(`/sessions/${id}`)).body.data;

describe('goals on Claude Code', () => {
  it('passes /goal to Claude Code and follows the goal from its replies and checks', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script(
      { synthetic: 'Goal set: all tests in packages/api pass' },
      { text: 'Running the tests.' },
      { stopHook: '[all tests in packages/api pass]: two tests still fail' },
      { text: 'Fixed both.' },
    );
    await converse(daemon, id, '/goal all tests in packages/api pass');
    expect(daemon.sdk.calls.at(-1)?.prompt).toBeDefined();
    const session = await view(daemon, id);
    expect(session.supports).toMatchObject({ goals: 'native', compact: true });
    expect(session.goal).toMatchObject({
      objective: 'all tests in packages/api pass',
      status: 'active',
      checks: 1,
      last_check: 'two tests still fail',
    });
    // The acknowledgement is not part of the conversation: the goal row shows it.
    const lines = await said(daemon, id);
    expect(lines.join('\n')).not.toContain('Goal set:');

    daemon.sdk.script({ synthetic: 'Goal cleared: all tests in packages/api pass' });
    await converse(daemon, id, '/goal clear');
    expect((await view(daemon, id)).goal).toBeNull();
  });

  it('refuses /goal pause and resume, which Claude Code does not have', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const paused = await api(daemon).post(`/sessions/${id}/messages`, { text: '/goal pause' });
    expect(paused.status).toBe(409);
    expect(paused.body.error.message).toMatch(/Stop ends the turn and keeps the goal/);
    expect((await api(daemon).post(`/sessions/${id}/queue`, { text: '/goal resume' })).status).toBe(409);
    expect(daemon.sdk.calls).toHaveLength(0);
  });

  it('passes /compact to Claude Code and shows where it compacted', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    await converse(daemon, id, 'read the handler');
    daemon.sdk.script({ compactBoundary: true }, { text: 'Compacted.' });
    await converse(daemon, id, '/compact');
    expect(daemon.sdk.calls.at(-1)?.options.resume).toBeDefined();
    expect((await said(daemon, id)).join('\n')).toContain('[Compacted the conversation]');
  });

  it('keeps plan mode through /compact and after it', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Full });
    await api(daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Plan });
    await converse(daemon, id, 'plan the change');
    daemon.sdk.script({ compactBoundary: true }, { text: 'Compacted.' });
    await converse(daemon, id, '/compact');
    await converse(daemon, id, 'go on with the plan');
    expect(daemon.sdk.calls.map(({ options }) => options.permissionMode)).toEqual(['plan', 'plan', 'plan']);
    expect((await view(daemon, id)).interaction_mode).toBe('plan');
  });

  it('a goal command interrupts the running turn and starts next; Stop keeps a Claude goal', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise }, { text: 'never' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'long work' });
    await until(
      () => view(daemon, id),
      (session) => session.state === 'working',
      'the run',
    );
    await until(
      () => daemon.sdk.calls.length,
      (calls) => calls === 1,
      'the turn to start',
    );
    daemon.sdk.script({ synthetic: 'Goal set: ship it' }, { text: 'On it.' });
    const steered = await api(daemon).post(`/sessions/${id}/steer`, { text: '/goal ship it' });
    expect(steered.body.data).toMatchObject({ steered: false, queued: true });
    expect(steered.body.data.note).toMatch(/stops the current turn/);
    await until(
      () => view(daemon, id),
      (session) => session.goal?.objective === 'ship it' && session.state === 'idle',
      'the goal to start',
    );
    hold.open();
  });
});

describe('/clear and Restart agent session', () => {
  it('starts a fresh agent conversation and keeps the old one above a New session line', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    daemon.sdk.script({ synthetic: 'Goal set: first goal' }, { text: 'First answer.' });
    await converse(daemon, id, '/goal first goal');
    const before = daemon.sdk.calls.at(-1)?.sessionId;
    expect((await api(daemon).post(`/sessions/${id}/messages`, { text: '/clear' })).status).toBe(202);
    const cleared = await view(daemon, id);
    expect(cleared.goal).toBeNull();
    expect(daemon.sdk.calls).toHaveLength(1);

    daemon.sdk.script({ text: 'Fresh answer.' });
    await converse(daemon, id, 'start over');
    const call = daemon.sdk.calls.at(-1);
    expect(call?.options.resume).toBeUndefined();
    expect(call?.sessionId).not.toBe(before);
    const lines = await said(daemon, id);
    expect(lines.at(-3)).toBe('agent: --New session--');
    expect(lines.slice(-2)).toEqual(['user: start over', 'agent: Fresh answer.']);
    expect(lines.filter((line) => line === 'user: /goal first goal')).toHaveLength(1);
  });

  it('restarts the agent session between runs, and refuses while one goes', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    expect((await api(daemon).post(`/sessions/${id}/agent/restart`)).status).toBe(204);
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    await until(
      () => view(daemon, id),
      (session) => session.state === 'working',
      'the run',
    );
    expect((await api(daemon).post(`/sessions/${id}/agent/restart`)).status).toBe(409);
    hold.open();
  });

  it('refuses /goal and /compact for an agent without them', async () => {
    const daemon = await start();
    const id = daemon.createSession({ model: Model.CursorAuto });
    expect((await view(daemon, id)).supports).toMatchObject({ goals: 'none', compact: false });
    expect((await api(daemon).post(`/sessions/${id}/messages`, { text: '/goal win' })).status).toBe(409);
    expect((await api(daemon).post(`/sessions/${id}/messages`, { text: '/compact' })).status).toBe(409);
  });
});

describe('goals and /compact on Codex', () => {
  async function codexDaemon() {
    const state = await tempDir('ops-console-codex-');
    const daemon = await startAgentDaemon({ codex: { command: process.execPath, args: [FAKE, state] } });
    running.push(daemon);
    const added = await api(daemon).post('/agent-accounts', { agent: Agent.Codex });
    const accountId: string = added.body.data.account.id;
    await daemon.app.get(AgentSignIns).save(Agent.Codex, accountId, {
      access_token: 'at-codex',
      refresh_token: 'rt-codex',
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
      email: 'codex@example.com',
      plan: 'plus',
      account_id: 'acct-1',
      extra: {},
    });
    await api(daemon).post(`/agent-accounts/${accountId}/checks`);
    const codex = {
      script: (turns: object[][], extra: object = {}) =>
        writeFile(path.join(state, 'script.json'), JSON.stringify({ turns, ...extra })),
      sent: async (method: string) =>
        (await readFile(path.join(state, 'log.jsonl'), 'utf8').catch(() => ''))
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { method?: string; params?: Record<string, unknown> })
          .filter((one) => one.method === method),
    };
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    return { daemon, codex, id };
  }

  it('sets a goal through the app-server, follows the turns Codex starts toward it, then pauses and clears it', async () => {
    const { daemon, codex, id } = await codexDaemon();
    await codex.script(
      [[{ text: 'Hello.' }], [{ text: 'First step toward it.' }], [{ goalComplete: true }, { text: 'All green.' }]],
      {
        continueGoal: 1,
      },
    );
    await converse(daemon, id, 'hi');
    expect((await view(daemon, id)).supports).toMatchObject({ goals: 'controls', compact: true });

    await converse(daemon, id, '/goal all tests pass');
    expect((await codex.sent('thread/goal/set'))[0]?.params).toMatchObject({
      objective: 'all tests pass',
      status: 'active',
    });
    expect((await codex.sent('turn/start')).length).toBe(1);
    const done = await view(daemon, id);
    expect(done.goal).toMatchObject({ objective: 'all tests pass', status: 'complete' });
    expect(done.last_message_preview).toBe('First step toward it.');
    expect((await said(daemon, id)).join('\n')).toContain('All green.');

    expect((await api(daemon).post(`/sessions/${id}/messages`, { text: '/goal pause' })).status).toBe(202);
    expect((await codex.sent('thread/goal/set')).at(-1)?.params).toMatchObject({ status: 'paused' });
    expect((await view(daemon, id)).goal).toMatchObject({ status: 'paused' });
    expect((await api(daemon).post(`/sessions/${id}/messages`, { text: '/goal clear' })).status).toBe(202);
    expect(await codex.sent('thread/goal/clear')).toHaveLength(1);
    expect((await view(daemon, id)).goal).toBeNull();
  });

  it('says how to turn Codex goals on when they are off, and refuses a goal over 4,000 characters', async () => {
    const { daemon, codex, id } = await codexDaemon();
    await codex.script([[{ text: 'Hello.' }]], { goalsDisabled: true });
    await converse(daemon, id, 'hi');
    const failed = await converse(daemon, id, '/goal ship it');
    expect(failed.state).toBe('failed');
    expect(failed.last_error).toMatch(/goals turned off/);
    const long = await api(daemon).post(`/sessions/${id}/messages`, { text: `/goal ${'x'.repeat(4001)}` });
    expect(long.status).toBe(409);
    expect(long.body.error.message).toMatch(/at most 4000/);
  });

  it('refuses to set or resume a goal in plan mode, whose turns would work outside it', async () => {
    const { daemon, codex, id } = await codexDaemon();
    await api(daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Plan });
    for (const text of ['/goal ship it', '/goal resume']) {
      const refused = await api(daemon).post(`/sessions/${id}/messages`, { text });
      expect(refused.status).toBe(409);
      expect(refused.body.error.message).toMatch(/Leave plan mode, then send \/goal again/);
    }
    expect(await codex.sent('thread/goal/set')).toHaveLength(0);
  });

  it('compacts the thread with thread/compact/start', async () => {
    const { daemon, codex, id } = await codexDaemon();
    await codex.script([[{ text: 'Hello.' }]]);
    await converse(daemon, id, 'hi');
    const after = await converse(daemon, id, '/compact');
    expect(after.state).toBe('idle');
    expect(await codex.sent('thread/compact/start')).toHaveLength(1);
  });

  it('keeps plan mode through /compact and after it', async () => {
    const { daemon, codex, id } = await codexDaemon();
    await codex.script([[{ text: 'A plan.' }], [{ text: 'More of it.' }]]);
    await api(daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Plan });
    await converse(daemon, id, 'plan the change');
    await converse(daemon, id, '/compact');
    await converse(daemon, id, 'go on with the plan');
    expect(await codex.sent('thread/compact/start')).toHaveLength(1);
    // The compaction and the message after it each resume the thread, which asks before a command or an edit.
    expect((await codex.sent('thread/resume')).map((one) => one.params?.approvalPolicy)).toEqual([
      'untrusted',
      'untrusted',
    ]);
    expect((await codex.sent('turn/start')).map((one) => one.params?.collaborationMode)).toEqual([
      expect.objectContaining({ mode: 'plan' }),
      expect.objectContaining({ mode: 'plan' }),
    ]);
    expect((await view(daemon, id)).interaction_mode).toBe('plan');
  });
});
