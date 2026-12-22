import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AccessMode } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type AgentDaemon, api, gate, startAgentDaemon, until } from './agent-fixtures';

const running: AgentDaemon[] = [];
async function start() {
  const daemon = await startAgentDaemon();
  running.push(daemon);
  return daemon;
}

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  delete process.env.OPS_CONSOLE_POLICY_FILE;
});

const stateOf = (daemon: AgentDaemon, id: string, state: string) =>
  until(
    async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
    (now) => now === state,
    `the Session to be ${state}`,
  );

const pendingFor = (daemon: AgentDaemon, command: string) =>
  until(
    async () => (await api(daemon).get('/approvals?status=pending')).body.data,
    (list: { id: string; summary: string }[]) => list.some((one) => one.summary.includes(command)),
    `the Approval for ${command}`,
  ).then((list: { id: string; summary: string }[]) => list.find((one) => one.summary.includes(command)));

describe('Command ids', () => {
  it('runs a send repeated with the same id once, and answers the repeat with the first answer', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { text: 'Done.' });
    const body = { text: 'look at the cart', command_id: 'send-0001-cart' };
    const [first, again] = await Promise.all([
      api(daemon).post(`/sessions/${id}/messages`, body),
      api(daemon).post(`/sessions/${id}/messages`, body),
    ]);
    expect(first.status).toBe(202);
    expect(again.status).toBe(202);
    expect(again.body.data.message_id).toBe(first.body.data.message_id);
    held.open();
    await stateOf(daemon, id, 'idle');
    const late = await api(daemon).post(`/sessions/${id}/messages`, body);
    expect(late.body.data.message_id).toBe(first.body.data.message_id);
    expect(daemon.sdk.calls).toHaveLength(1);
  });

  it('refuses an id used for another command, and repeats a refusal the same way', async () => {
    const daemon = await start();
    const id = daemon.createSession();
    const held = gate();
    daemon.sdk.script({ wait: held.promise }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'first', command_id: 'send-0002-first' });
    const reused = await api(daemon).post(`/sessions/${id}/steer`, { text: 'more', command_id: 'send-0002-first' });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe('duplicate');

    // The run is going, so the second send is refused; its repeat after the run ends is refused alike, not run.
    const busy = { text: 'second', command_id: 'send-0003-busy' };
    expect((await api(daemon).post(`/sessions/${id}/messages`, busy)).body.error.code).toBe('session_busy');
    held.open();
    await stateOf(daemon, id, 'idle');
    expect((await api(daemon).post(`/sessions/${id}/messages`, busy)).body.error.code).toBe('session_busy');
    expect(daemon.sdk.calls).toHaveLength(1);
  });

  it('answers a repeated Approval decision with the decided Approval', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'pnpm test' } }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    const pending = await pendingFor(daemon, 'pnpm test');
    const decision = { decision: 'approved', command_id: 'decide-0001' };
    const first = await api(daemon).post(`/approvals/${pending?.id}/decision`, decision);
    const again = await api(daemon).post(`/approvals/${pending?.id}/decision`, decision);
    expect(again.status).toBe(first.status);
    expect(again.body.data).toEqual(first.body.data);
    // Without an id a second decision is refused: the Approval is already decided.
    expect((await api(daemon).post(`/approvals/${pending?.id}/decision`, { decision: 'approved' })).status).toBe(409);
    await stateOf(daemon, id, 'idle');
  });
});

describe('Approval decisions', () => {
  it('remembers a yes for the Session: the same command runs there without asking, and asks in another', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'pnpm lint' } }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'lint' });
    const pending = await pendingFor(daemon, 'pnpm lint');
    const decided = await api(daemon).post(`/approvals/${pending?.id}/decision`, {
      decision: 'approved',
      remember: 'session',
    });
    expect(decided.body.data.remember).toBe('session');
    await stateOf(daemon, id, 'idle');

    daemon.sdk.script({ tool: 'Bash', input: { command: 'pnpm lint' } }, { text: 'Done again.' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'lint again' });
    await stateOf(daemon, id, 'idle');
    expect((await api(daemon).get('/approvals?status=pending')).body.data).toEqual([]);

    const other = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'pnpm lint' } }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${other}/messages`, { text: 'lint' });
    const asked = await pendingFor(daemon, 'pnpm lint');
    await api(daemon).post(`/approvals/${asked?.id}/decision`, { decision: 'approved' });
    await stateOf(daemon, other, 'idle');
  });

  it('remembers a yes always until the grant is removed from Settings', async () => {
    const daemon = await start();
    const first = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'git status' } }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${first}/messages`, { text: 'status' });
    const pending = await pendingFor(daemon, 'git status');
    await api(daemon).post(`/approvals/${pending?.id}/decision`, { decision: 'approved', remember: 'always' });
    await stateOf(daemon, first, 'idle');

    const second = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'git status' } }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${second}/messages`, { text: 'status' });
    await stateOf(daemon, second, 'idle');

    const grants = (await api(daemon).get('/approvals/grants')).body.data;
    expect(grants).toEqual([
      expect.objectContaining({ session_id: null, session_title: null, kind: 'command', match: '$ git status' }),
    ]);
    expect((await api(daemon).delete(`/approvals/grants/${grants[0].id}`)).status).toBe(204);
    daemon.sdk.script({ tool: 'Bash', input: { command: 'git status' } }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${second}/messages`, { text: 'status again' });
    const asked = await pendingFor(daemon, 'git status');
    await api(daemon).post(`/approvals/${asked?.id}/decision`, { decision: 'denied' });
    await stateOf(daemon, second, 'idle');
  });

  it('refuses to remember a no, and a yes on an Approval its kind asks every time', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script({ tool: 'Bash', input: { command: 'pnpm build' } }, { text: 'Done.' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'build' });
    const pending = await pendingFor(daemon, 'pnpm build');
    const no = await api(daemon).post(`/approvals/${pending?.id}/decision`, { decision: 'denied', remember: 'always' });
    expect(no.status).toBe(400);
    const cancelYes = await api(daemon).post(`/approvals/${pending?.id}/decision`, {
      decision: 'approved',
      cancel: true,
    });
    expect(cancelYes.status).toBe(400);
    await api(daemon).post(`/approvals/${pending?.id}/decision`, { decision: 'approved' });
    await stateOf(daemon, id, 'idle');
  });

  it('cancels the turn with a no: the run stops and the Session goes idle', async () => {
    const daemon = await start();
    const id = daemon.createSession({ access_mode: AccessMode.Supervised });
    daemon.sdk.script(
      { tool: 'Bash', input: { command: 'rm -rf build' } },
      { tool: 'Bash', input: { command: 'pnpm build' } },
      { text: 'Done.' },
    );
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'clean' });
    const pending = await pendingFor(daemon, 'rm -rf build');
    const decided = await api(daemon).post(`/approvals/${pending?.id}/decision`, { decision: 'denied', cancel: true });
    expect(decided.body.data.status).toBe('denied');
    await stateOf(daemon, id, 'idle');
    const run = (await api(daemon).get('/agent-runs')).body.data.find(
      (one: { session: { id: string } }) => one.session.id === id,
    );
    expect(run?.outcome).toBe('stopped');
    expect((await api(daemon).get('/approvals?status=pending')).body.data).toEqual([]);
  });
});

describe('Access ceiling', () => {
  async function ceiling(max: string) {
    const dir = await mkdtemp(path.join(tmpdir(), 'ops-policy-'));
    const file = path.join(dir, 'policy.json');
    await writeFile(
      file,
      JSON.stringify({ schemaVersion: 1, organization: 'Example Corp', limits: { maxAccessMode: max } }),
    );
    process.env.OPS_CONSOLE_POLICY_FILE = file;
    return () => rm(dir, { recursive: true, force: true });
  }

  it('refuses a Session set above the ceiling, and a run of one left above it, and lowers new defaults', async () => {
    const daemon = await start();
    const before = daemon.createSession({ access_mode: AccessMode.Full });
    const cleanup = await ceiling('accept_edits');
    try {
      expect((await api(daemon).get('/access-ceiling')).body.data).toEqual({
        max_access_mode: 'accept_edits',
        message: 'Example Corp limits Sessions to Accept edits.',
      });
      const raised = await api(daemon).patch(`/sessions/${before}`, { access_mode: 'auto' });
      expect(raised.status).toBe(409);
      expect(raised.body.error).toEqual({
        code: 'access_mode_above_ceiling',
        message: 'Example Corp limits Sessions to Accept edits.',
      });
      const run = await api(daemon).post(`/sessions/${before}/messages`, { text: 'go' });
      expect(run.body.error.message).toBe(
        "Example Corp limits Sessions to Accept edits. Switch this Session's Access mode to continue.",
      );
      expect(daemon.sdk.calls).toHaveLength(0);
      expect((await api(daemon).patch(`/sessions/${before}`, { access_mode: 'supervised' })).status).toBe(200);

      // The defaults name Full access; a new Session starts at the ceiling.
      const fresh = (await api(daemon).get(`/sessions/${daemon.createSession()}`)).body.data;
      expect(fresh.access_mode).toBe('accept_edits');
    } finally {
      await cleanup();
    }
  });

  it('caps at Supervised when the policy file cannot be read, and has no ceiling with no file', async () => {
    const daemon = await start();
    process.env.OPS_CONSOLE_POLICY_FILE = path.join(tmpdir(), 'no-such-ops-policy.json');
    expect((await api(daemon).get('/access-ceiling')).body.data).toEqual({ max_access_mode: null, message: null });
    const dir = await mkdtemp(path.join(tmpdir(), 'ops-policy-'));
    const file = path.join(dir, 'policy.json');
    await writeFile(file, 'not json');
    process.env.OPS_CONSOLE_POLICY_FILE = file;
    try {
      expect((await api(daemon).get('/access-ceiling')).body.data.max_access_mode).toBe('supervised');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
