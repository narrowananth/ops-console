import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AccessMode,
  Agent,
  Effort,
  InteractionMode,
  Model,
  type QuestionRequest,
  RunPurpose,
  type WsEvent,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { CLIPROXY_KEY } from '../src/accounts/cliproxy.service';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { AgentRuntime } from '../src/agent/runtime';
import { SessionsService } from '../src/agent/sessions.service';
import { actionLog, clearedConversations, runs, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, converse, listen, startAgentDaemon, until, WORKING_DIR } from './agent-fixtures';
import { tempDir, writeProgram } from './helpers';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', 'codex-app-server.mjs');

type Logged = { method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> };
type RunStart = { args: string[]; relayKey: string | null; noProxy: [string | null, string | null] };

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

/** A daemon with a Claude account and a signed-in ChatGPT account, whose Codex is the fake app-server. */
async function start(plan = 'plus', options: Partial<Parameters<typeof startAgentDaemon>[0]> = {}) {
  const state = await tempDir('ops-console-codex-');
  const daemon = await startAgentDaemon({ codex: { command: process.execPath, args: [FAKE, state] }, ...options });
  running.push(daemon);
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Codex });
  const accountId: string = added.body.data.account.id;
  await daemon.app.get(AgentSignIns).save(Agent.Codex, accountId, {
    access_token: 'at-codex',
    refresh_token: 'rt-codex',
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    email: 'codex@example.com',
    plan,
    account_id: 'acct-1',
    extra: {},
  });
  await api(daemon).post(`/agent-accounts/${accountId}/checks`);
  const codex = {
    /** The turns the fake plays, in order, and anything else its script holds. */
    script: (turns: object[][], extra: object = {}) =>
      writeFile(path.join(state, 'script.json'), JSON.stringify({ turns, ...extra })),
    /** Every message the console sent the fake. */
    log: async (): Promise<Logged[]> =>
      (await readFile(path.join(state, 'log.jsonl'), 'utf8').catch(() => ''))
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    sent: async (method: string) => (await codex.log()).filter((one) => one.method === method),
    /**
     * How Codex was last started for a run. Message search reads a finished run's thread with a Codex of its own, which
     * may start after the next run's; only a run's names a model provider.
     */
    lastRun: async () =>
      (await codex.log())
        .flatMap((one) => ('start' in one ? [one.start as RunStart] : []))
        .filter((start) => start.args.some((arg) => arg.startsWith('model_provider=')))
        .at(-1),
  };
  return { daemon, accountId, codex, state };
}

const session = (daemon: AgentDaemon, id: string) => daemon.app.get(SessionsService).get(id);

/** Turns the daemon's Claude Code account off, so a limited run has no other agent to move to. */
async function withoutClaude(daemon: AgentDaemon): Promise<void> {
  const accounts = (await api(daemon).get('/agent-accounts')).body.data as { id: string; agent: string }[];
  const claude = accounts.find((one) => one.agent === Agent.Claude);
  if (claude) await api(daemon).patch(`/agent-accounts/${claude.id}`, { enabled: false });
}

const USAGE_LIMIT = { fail: { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' } };

describe('a Codex Session runs on the Codex app-server', () => {
  it('streams its text, signs in through the Console relay, and resumes its thread on the next message', async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ text: 'Hello from Codex.' }], [{ text: 'Second answer.' }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    const socket = await listen(daemon);

    const first = await converse(daemon, id, 'hi');
    expect(first).toMatchObject({ state: 'idle', agent: 'codex', last_message_preview: 'Hello from Codex.' });
    const streamed = socket.events.flatMap((event: WsEvent) =>
      event.event === 'session.output' && event.data.session_id === id ? [event.data.part] : [],
    );
    expect(streamed).toContainEqual({ kind: 'text', text: 'Hello from Codex.' });
    // The app-server gets no sign-in: its model requests go through the Console relay (relay-shared-accounts).
    expect(await codex.sent('account/login/start')).toHaveLength(0);
    const [startLog] = (await codex.log()).flatMap((one) => ('start' in one ? [one.start as { args: string[] }] : []));
    expect(startLog?.args).toContain('cli_auth_credentials_store="ephemeral"');
    expect(startLog?.args).toContain('model_provider="ops-console"');
    expect(session(daemon, id).codexThreadId).toBe('thread-1');

    await converse(daemon, id, 'again');
    const [resumed] = await codex.sent('thread/resume');
    expect(resumed?.params).toMatchObject({
      threadId: 'thread-1',
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
    });
    const begun = await codex.sent('thread/start');
    expect(begun).toHaveLength(1);
    for (const thread of [begun[0], resumed]) {
      const rules = { developerInstructions: expect.stringMatching(/Secure code\.[\s\S]*be the orchestrator/) };
      expect(thread?.params).toMatchObject(rules);
    }

    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as {
      role: string;
      parts: { kind: string; text?: string }[];
    }[];
    expect(messages.map((one) => [one.role, one.parts[0]?.text])).toEqual([
      ['user', 'hi'],
      ['agent', 'Hello from Codex.'],
      ['user', 'again'],
      ['agent', 'Second answer.'],
    ]);
  });

  it('makes each command a step with an Action Log row, and counts the tokens for the ChatGPT account', async () => {
    const { daemon, codex, accountId } = await start();
    await codex.script([
      [
        { command: 'ls -la', output: 'README.md' },
        { usage: { inputTokens: 1200, cachedInputTokens: 200, outputTokens: 300 } },
        { text: 'Listed.' },
      ],
    ]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await converse(daemon, id, 'list the files');

    const rows = (await api(daemon).get(`/action-log?session_id=${id}`)).body.data as {
      command: string;
      outcome: string;
    }[];
    expect(rows).toEqual([expect.objectContaining({ command: 'ls -la', outcome: 'ok' })]);
    const usage = daemon.app.get<Store>(STORE).db.select().from(runs).where(eq(runs.sessionId, id)).get();
    expect(usage).toMatchObject({ accountId, tokens: 1500, costUsd: 0 });
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as { parts: object[] }[];
    expect(messages.at(-1)?.parts).toEqual([
      {
        kind: 'step',
        text: '$ ls -la',
        tool: expect.objectContaining({ kind: 'command', command: 'ls -la', output: 'README.md', status: 'completed' }),
      },
      { kind: 'text', text: 'Listed.' },
    ]);
  });

  it('removes an account whose Session ran on it, leaving the Session with no account', async () => {
    const { daemon, codex, accountId } = await start();
    await codex.script([[{ text: 'Done.' }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await converse(daemon, id, 'hello');
    expect(session(daemon, id).accountId).toBe(accountId);

    expect((await api(daemon).delete(`/agent-accounts/${accountId}`)).status).toBe(204);
    expect(session(daemon, id).accountId).toBeNull();
    expect((await api(daemon).get('/agent-accounts')).body.data.map((one: { id: string }) => one.id)).not.toContain(
      accountId,
    );
  });

  it('asks an Approval for a command in Supervised mode and hands the answer to Codex', async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ command: 'rm -rf build', approval: true }, { text: 'Cleaned.' }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Supervised });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'clean up' });

    const [pending] = await until(
      async (): Promise<{ id: string; summary: string }[]> =>
        (await api(daemon).get('/approvals?status=pending')).body.data,
      (list) => list.length === 1,
      'the Approval',
    );
    expect(pending?.summary).toContain('rm -rf build');
    await api(daemon).post(`/approvals/${pending?.id}/decision`, { decision: 'approved' });
    await until(
      () => session(daemon, id).state,
      (state) => state === 'idle',
      'the run to end',
    );
    const answered = (await codex.log()).find((one) => one.result && 'decision' in one.result);
    expect(answered?.result).toEqual({ decision: 'accept' });
    const [started] = await codex.sent('thread/start');
    expect(started?.params).toMatchObject({ approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
  });

  it('names the Session interaction mode on every turn, and shows the plan Codex proposed as a plan part', async () => {
    const { daemon, codex } = await start();
    const plan = '# Ship it\n\n1. Build.\n2. Release.';
    await codex.script([[{ plan }], [{ text: 'Shipped.' }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await api(daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Plan });
    await converse(daemon, id, 'plan the release');
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as { parts: object[] }[];
    expect(messages.at(-1)?.parts).toEqual([{ kind: 'plan', text: plan }]);

    await api(daemon).post(`/sessions/${id}/plan/approve`, { markdown: plan });
    await until(
      async () => (await codex.sent('turn/start')).length,
      (count) => count === 2,
      'the approved turn',
    );
    await until(
      () => session(daemon, id).state,
      (state) => state === 'idle',
      'the run to end',
    );
    const turns = await codex.sent('turn/start');
    expect(turns.map((one) => one.params?.collaborationMode)).toEqual([
      { mode: 'plan', settings: { model: Model.GptAstra, reasoning_effort: turns[0]?.params?.effort } },
      { mode: 'default', settings: { model: Model.GptAstra, reasoning_effort: turns[1]?.params?.effort } },
    ]);
    // In plan mode Codex asks before every edit and command; the approved turn is back on the Session's Access mode.
    const full = { sandbox: 'danger-full-access' };
    expect((await codex.sent('thread/start')).map((one) => one.params)).toEqual([
      expect.objectContaining({ ...full, approvalPolicy: 'untrusted' }),
    ]);
    expect((await codex.sent('thread/resume')).map((one) => one.params)).toEqual([
      expect.objectContaining({ ...full, approvalPolicy: 'never' }),
    ]);
  });

  it('interrupts the turn on Stop', async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ text: 'Working on it.' }, { hang: true }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'long job' });
    await until(
      () => codex.sent('turn/start'),
      (sent) => sent.length === 1,
      'the turn to start',
    );
    expect((await api(daemon).post(`/sessions/${id}/stop`)).status).toBeLessThan(300);
    await until(
      () => session(daemon, id),
      (row) => row.state === 'idle',
      'the run to stop',
    );
    expect(await codex.sent('turn/interrupt')).toHaveLength(1);
    expect(session(daemon, id).runOutcome).toBe('stopped');
  });

  it('steers a message into the running turn with turn/steer, and shows it in the turn after a reload', async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ text: 'Looking.' }, { waitSteer: true }, { text: 'Skipped the migration.' }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'fix the bug' });
    const [turn] = await until(
      () => codex.sent('turn/start'),
      (sent) => sent.length === 1,
      'the turn to start',
    );
    await until(
      async () => (await api(daemon).get(`/sessions/${id}/messages`)).body.data.at(-1)?.parts.length ?? 0,
      (count) => count > 0,
      'the turn to stream',
    );

    const steer = await api(daemon).post(`/sessions/${id}/steer`, { text: 'skip the migration' });
    expect(steer.body.data).toEqual({ steered: true, queued: false, id: null, note: null });
    await until(
      () => session(daemon, id).state,
      (state) => state === 'idle',
      'the run to end',
    );
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as {
      id: string;
      role: string;
      parts: object[];
    }[];
    // The agent message of a Codex turn carries the turn's id.
    const [sent] = await codex.sent('turn/steer');
    expect(sent?.params).toEqual({
      threadId: turn?.params?.threadId,
      expectedTurnId: messages[1]?.id,
      input: [{ type: 'text', text: 'skip the migration', text_elements: [] }],
    });
    expect(messages.map((one) => [one.role, one.parts])).toEqual([
      ['user', [{ kind: 'text', text: 'fix the bug' }]],
      [
        'agent',
        [
          { kind: 'text', text: 'Looking.' },
          { kind: 'steer', text: 'skip the migration' },
          { kind: 'text', text: 'Skipped the migration.' },
        ],
      ],
    ]);
  });

  it('queues a steer the turn refuses, and says why', async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ unsteerable: true }, { text: 'Reviewing.' }, { hang: true }], [{ text: 'Next.' }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'review it' });
    await until(
      () => codex.sent('turn/start'),
      (sent) => sent.length === 1,
      'the turn to start',
    );

    const steer = await api(daemon).post(`/sessions/${id}/steer`, { text: 'and the tests' });
    expect(steer.body.data).toMatchObject({
      steered: false,
      queued: true,
      note: expect.stringContaining('did not take it'),
    });
    expect((await api(daemon).get(`/sessions/${id}`)).body.data.queued_messages).toEqual([
      expect.objectContaining({ id: steer.body.data.id, text: 'and the tests' }),
    ]);
  });

  it("reads a Codex account's windows outside runs, on the Accounts timer", async () => {
    const { daemon, codex, accountId } = await start();
    const reset = Math.floor(Date.now() / 1000) + 3600;
    await codex.script([], {
      rateLimits: {
        primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: reset },
        secondary: { usedPercent: 34, windowDurationMins: 10080, resetsAt: reset + 86_400 },
      },
    });

    await daemon.app.get(AccountsService).pollUsage();

    const account = (await api(daemon).get('/agent-accounts')).body.data.find(
      (one: { id: string }) => one.id === accountId,
    );
    expect(account).toMatchObject({
      five_hour_pct: 12,
      five_hour_resets_at: new Date(reset * 1000).toISOString(),
      weekly_pct: 34,
    });
    expect(await codex.sent('account/rateLimits/read')).toHaveLength(1);
  });

  it('ends a turn over the usage limit rate limited when no other agent has room, keeping the windows and the reset', async () => {
    const { daemon, codex, accountId } = await start();
    await withoutClaude(daemon);
    const reset = Math.floor(Date.now() / 1000) + 3600;
    await codex.script([
      [
        {
          rateLimits: {
            primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: reset },
            secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: reset + 86_400 },
          },
        },
        { fail: { message: "You've hit your usage limit.", codexErrorInfo: 'usageLimitExceeded' } },
      ],
    ]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    const ended = await converse(daemon, id, 'go');

    expect(ended).toMatchObject({ state: 'failed' });
    const row = session(daemon, id);
    expect(row.runOutcome).toBe('rate_limited');
    expect(row.runLimitResetsAt).toBe(new Date(reset * 1000).toISOString());
    const account = (await api(daemon).get('/agent-accounts')).body.data.find(
      (one: { id: string }) => one.id === accountId,
    );
    expect(account).toMatchObject({ five_hour_pct: 100, weekly_pct: 40 });
  });

  it('carries a turn over the usage limit on to Claude Code, which gets the Codex turns it has not seen', async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ text: 'Codex read the code.' }], [USAGE_LIMIT]]);
    daemon.sdk.script({ text: 'Claude finished it.' });
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await converse(daemon, id, 'read it');
    const socket = await listen(daemon);

    const ended = await converse(daemon, id, 'now fix it');
    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Claude, last_message_preview: 'Claude finished it.' });
    const prompt = daemon.sdk.calls[0]?.prompt ?? '';
    expect(prompt).toMatch(/^This Session moved from Codex to Claude Code/);
    expect(prompt).toMatch(/Codex:\n\[[^\]]+\] Codex read the code\./);
    expect(prompt).toMatch(/Operator:\n\[[^\]]+\] now fix it/);
    expect(prompt).toContain('The agent before you ran out of tokens');
    const streamed = socket.events.flatMap((event: WsEvent) =>
      event.event === 'session.output' && event.data.session_id === id ? [event.data.part] : [],
    );
    expect(streamed).toContainEqual({ kind: 'step', text: 'Moved from Codex to Claude Code' });
    // Both stores' turns, in time order, the handoff left out of what the page shows.
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as {
      role: string;
      parts: { kind: string; text?: string }[];
    }[];
    expect(messages.map((one) => [one.role, one.parts.find((part) => part.kind === 'text')?.text])).toEqual([
      ['user', 'read it'],
      ['agent', 'Codex read the code.'],
      ['user', 'now fix it'],
      ['user', expect.stringMatching(/^The agent before you ran out of tokens/)],
      ['agent', 'Claude finished it.'],
    ]);
  });

  it('moves a Session that ran on Claude Code to Codex by its model and Runs on, handing over the turns Codex has not seen', async () => {
    const { daemon, codex } = await start();
    daemon.sdk.script({ text: 'Claude wrote the plan.' });
    const id = daemon.createSession({ model: Model.Sonnet, access_mode: AccessMode.Full });
    await converse(daemon, id, 'plan it');

    // Runs on Codex: Claude Code could carry the GPT model on and keep its transcript; the operator picks Codex itself.
    const moved = await api(daemon).patch(`/sessions/${id}`, { model: Model.GptAstra, harness: Agent.Codex });
    expect(moved.body.data).toMatchObject({ agent: Agent.Codex, model: Model.GptAstra, harness: Agent.Codex });
    await codex.script([[{ text: 'Codex built it.' }]]);
    expect(await converse(daemon, id, 'build it')).toMatchObject({ state: 'idle', agent: Agent.Codex });
    const [turn] = await codex.sent('turn/start');
    const sent = JSON.stringify(turn?.params);
    expect(sent).toContain('This Session moved from Claude Code to Codex');
    expect(sent).toContain('Claude wrote the plan.');
    expect(sent).toContain('build it');

    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as {
      id: string;
      role: string;
      parts: { kind: string; text?: string }[];
    }[];
    expect(messages.map((one) => [one.role, one.parts.find((part) => part.kind === 'text')?.text])).toEqual([
      ['user', 'plan it'],
      ['agent', 'Claude wrote the plan.'],
      ['user', 'build it'],
      ['agent', 'Codex built it.'],
    ]);

    // Back on Claude Code, neither store can go back or be copied with the other.
    await api(daemon).patch(`/sessions/${id}`, { model: Model.Sonnet });
    const first = messages[0]?.id ?? '';
    const edited = await api(daemon).post(`/sessions/${id}/messages/${first}/edit`, { text: 'plan again' });
    expect(edited.status).toBe(409);
    expect(edited.body.error.message).toBe(
      'a message of a Session that moved to or from Codex or Cursor cannot be edited',
    );
    const forked = await api(daemon).post(`/sessions/${id}/messages/${first}/fork`);
    expect(forked.status).toBe(409);
  });
});

describe('a Codex Session through CLIProxy', () => {
  it("sends its requests to CLIProxy's Responses API with CLIProxy's key, and uses no ChatGPT sign-in", async () => {
    const { daemon, codex } = await start();
    await daemon.app.get<Keychain>(KEYCHAIN).set(CLIPROXY_KEY, 'sk-cliproxy-test');
    await api(daemon).patch('/settings', { cliproxy: { enabled: true, address: 'http://127.0.0.1:8317' } });
    await codex.script([[{ text: 'Through CLIProxy.' }]]);
    const id = daemon.createSession({ model: Model.GptLuna, access_mode: AccessMode.Full });

    expect(await converse(daemon, id, 'hi')).toMatchObject({ state: 'idle', agent: Agent.Codex, model: Model.GptLuna });
    const [started] = (await codex.log()).flatMap((one) =>
      'start' in one ? [one.start as { args: string[]; cliproxyKey: string | null }] : [],
    );
    expect(started?.args).toContain('model_provider="cliproxy"');
    expect(started?.args.join(' ')).toContain('"base_url" = "http://127.0.0.1:8317/v1"');
    expect(started?.args.join(' ')).not.toContain('sk-cliproxy-test');
    expect(started?.cliproxyKey).toBe('sk-cliproxy-test');
    expect(await codex.sent('account/login/start')).toHaveLength(0);
  });
});

describe("Codex models come from the account's catalog", () => {
  it("lists Codex's own enabled skills in a Codex Session's menu and runs one picked as $name", async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ text: 'Notes written.' }]], {
      skills: [
        {
          name: 'release-notes',
          description: 'Long text.',
          shortDescription: 'Write release notes.',
          enabled: true,
          path: '/x',
          scope: 'user',
        },
        { name: 'switched-off', description: 'Off.', enabled: false, path: '/y', scope: 'user' },
      ],
    });
    const id = daemon.createSession({ model: Model.GptAstra });
    const items = (await api(daemon).get(`/skill-menu?session_id=${id}`)).body.data.items as {
      kind: string;
      name: string;
      description: string;
      pack: string;
    }[];
    expect(items.filter((item) => item.kind === 'agent')).toEqual([
      { kind: 'agent', name: 'release-notes', description: 'Write release notes.', pack: 'Codex' },
    ]);
    await api(daemon).post(`/sessions/${id}/messages`, {
      text: 'for v2',
      skill: { kind: 'agent', name: 'release-notes' },
    });
    const turn = await until(
      () => codex.sent('turn/start'),
      (sent) => sent.length === 1,
      'the turn',
    );
    expect(JSON.stringify(turn[0]?.params)).toContain('$release-notes for v2');
  });

  it('names a Project skill only the operator may start as it is, with no copy of it', async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ text: 'Done.' }]]);
    const folder = path.join(WORKING_DIR, '.claude', 'skills', 'plan-work');
    await mkdir(folder, { recursive: true });
    try {
      await writeFile(
        path.join(folder, 'SKILL.md'),
        '---\nname: plan-work\ndescription: Plan it.\ndisable-model-invocation: true\n---\n\nBody.\n',
      );
      const id = daemon.createSession({ model: Model.GptAstra });
      await api(daemon).post(`/sessions/${id}/messages`, {
        text: 'for v2',
        skill: { kind: 'project', name: 'plan-work' },
      });
      const turn = await until(
        () => codex.sent('turn/start'),
        (sent) => sent.length === 1,
        'the turn',
      );
      expect(JSON.stringify(turn[0]?.params)).toContain('Use the \\"plan-work\\" skill for this task.');
    } finally {
      await rm(path.join(WORKING_DIR, '.claude'), { recursive: true, force: true });
    }
  });

  it('lists the catalog with each model’s efforts, hidden models left out', async () => {
    const { daemon } = await start();
    const models = (await api(daemon).get('/agent-accounts/models')).body.data as {
      id: string;
      agent: string;
      efforts: string[];
    }[];
    expect(models.filter((one) => one.agent === 'codex')).toEqual([
      {
        id: 'gpt-6.3-astra',
        agent: 'codex',
        name: 'GPT 6.3 Astra',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        custom: false,
        account_ids: null,
        capabilities: { fast: true, thinking: false, context_1m: false, ultracode: false },
      },
      {
        id: 'gpt-6-luna',
        agent: 'codex',
        name: 'GPT 6.0 Luna',
        efforts: ['low', 'medium'],
        custom: false,
        account_ids: null,
        capabilities: { fast: true, thinking: false, context_1m: false, ultracode: false },
      },
    ]);
    expect(models.some((one) => one.agent === 'claude')).toBe(true);
  });

  it("falls back to the console's list for the plan when the catalog does not answer", async () => {
    const { daemon, codex } = await start('free');
    await codex.script([], { modelListHangs: true });
    const models = (await api(daemon).get('/agent-accounts/models')).body.data as { id: string; agent: string }[];
    expect(models.filter((one) => one.agent === 'codex').map((one) => one.id)).toEqual([Model.GptLuna]);
  }, 20_000);

  it('runs a Session whose model the plan no longer offers on the offered one, at its nearest effort', async () => {
    const { daemon, codex } = await start('free');
    await codex.script([[{ text: 'On Luna.' }]], {
      models: [
        {
          model: 'gpt-6-luna',
          displayName: 'GPT 6.0 Luna',
          hidden: false,
          isDefault: true,
          efforts: ['minimal', 'low', 'medium'],
        },
      ],
    });
    const id = daemon.createSession({ model: Model.GptAstra, effort: Effort.High, access_mode: AccessMode.Full });
    const ended = await converse(daemon, id, 'hi');

    expect(ended).toMatchObject({ state: 'idle', model: 'gpt-6-luna' });
    const [turn] = await codex.sent('turn/start');
    expect(turn?.params).toMatchObject({ model: 'gpt-6-luna', effort: 'medium' });
  });

  it('leaves a Claude Session on Claude Code', async () => {
    const { daemon, codex } = await start();
    daemon.sdk.script({ text: 'From Claude.' });
    const id = daemon.createSession({ model: Model.Sonnet });
    expect(await converse(daemon, id, 'hi')).toMatchObject({ agent: 'claude', last_message_preview: 'From Claude.' });
    expect(daemon.sdk.calls).toHaveLength(1);
    expect(await codex.sent('turn/start')).toHaveLength(0);
  });

  it('asks its questions in the question panel, a secret one in a Masked field, and hands Codex each answer', async () => {
    const { daemon, codex } = await start();
    const questions = [
      {
        id: 'env',
        header: 'Env',
        question: 'Which environment?',
        isOther: true,
        isSecret: false,
        options: [{ label: 'staging', description: 'The staging stack' }],
      },
      { id: 'key', header: 'Key', question: 'Paste the API key', isOther: false, isSecret: true, options: null },
    ];
    await codex.script([
      [{ questions }, { text: 'Configured.' }],
      [{ questions }, { text: 'Skipped.' }],
    ]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    // The Setup tools module keeps a Masked field's secret; this daemon has no such module, so a stand-in keeps it.
    const kept: string[] = [];
    daemon.app.get(AgentRuntime).setSetupTools({
      offers: () => false,
      plan: () => ({ target: '', command: '' }),
      run: async () => null,
      keepSecret: (_session, value) => `{{secret:${kept.push(value)}}}`,
    });
    const open = () =>
      until(
        async () => (await api(daemon).get(`/sessions/${id}/questions`)).body.data,
        (list: QuestionRequest[]) => list.length === 1,
        'the question',
      );

    await api(daemon).post(`/sessions/${id}/messages`, { text: 'set it up' });
    const [request] = await open();
    expect(request?.questions).toEqual([
      {
        id: 'env',
        header: 'Env',
        text: 'Which environment?',
        multi_select: false,
        secret: false,
        options: [{ label: 'staging', description: 'The staging stack' }],
      },
      { id: 'key', header: 'Key', text: 'Paste the API key', multi_select: false, secret: true, options: [] },
    ]);
    const answered = await api(daemon).post(`/sessions/${id}/questions/${request?.request_id}`, {
      answers: { env: ['staging'], key: ['sk-live-0123456789'] },
    });
    expect(answered.status).toBe(204);
    await until(
      () => session(daemon, id).state,
      (state) => state === 'idle',
      'the run to end',
    );
    const replies = () => codex.log().then((log) => log.filter((one) => one.result && 'answers' in one.result));
    // The secret stays in the daemon: Codex gets its placeholder.
    expect((await replies()).map((one) => one.result)).toEqual([
      { answers: { env: { answers: ['staging'] }, key: { answers: ['{{secret:1}}'] } } },
    ]);
    expect(JSON.stringify(await codex.log())).not.toContain('sk-live-0123456789');
    expect(kept).toEqual(['sk-live-0123456789']);

    await api(daemon).post(`/sessions/${id}/messages`, { text: 'again' });
    const [second] = await open();
    expect((await api(daemon).delete(`/sessions/${id}/questions/${second?.request_id}`)).status).toBe(204);
    await until(
      () => session(daemon, id).state,
      (state) => state === 'idle',
      'the run to end',
    );
    expect((await replies()).at(-1)?.result).toEqual({ answers: {} });
  });
});

describe("a Codex account's own Program, Launch arguments and Custom endpoint", () => {
  it("starts the account's Program, with its Launch arguments after app-server", async () => {
    const { daemon, accountId, codex, state } = await start();
    const program = await writeProgram(
      path.join(await tempDir('ops-console-codex-program-'), 'codex'),
      `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "${state}" "$@"\n`,
    );
    expect((await api(daemon).patch(`/agent-accounts/${accountId}`, { program })).status).toBe(200);
    const args = await api(daemon).patch(`/agent-accounts/${accountId}`, { launch_args: '--listen "stdio://"' });
    expect(args.body.data.settings.launch_args).toBe('--listen "stdio://"');
    const taken = await api(daemon).patch(`/agent-accounts/${accountId}`, { launch_args: '-c model=o3' });
    expect([taken.status, taken.body.error.message]).toEqual([
      422,
      expect.stringContaining('-c is set by the console'),
    ]);

    await codex.script([[{ text: 'From my own codex.' }]]);
    await converse(daemon, daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full }), 'hi');
    const last = await codex.lastRun();
    expect(last?.args.slice(-3)).toEqual(['app-server', '--listen', 'stdio://']);
  });

  it("reaches the relay past the account's proxy, whose own exempt hosts stay", async () => {
    const { daemon, accountId, codex } = await start();
    const variable = (name: string, value: string) =>
      api(daemon).put(`/agent-accounts/${accountId}/variables/${name}`, { value, secret: false });
    await variable('ALL_PROXY', 'http://proxy.example.com:3128');
    await variable('NO_PROXY', 'git.example.com');
    await codex.script([[{ text: 'Direct.' }]]);
    await converse(daemon, daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full }), 'hi');
    const exempt = 'localhost,127.0.0.1,::1,git.example.com';
    expect((await codex.lastRun())?.noProxy).toEqual([exempt, exempt]);
  });

  it('sends a run on a Custom endpoint through the Console relay, which listens with or without Anthropic upstream', async () => {
    const on = await start();
    await api(on.daemon).put(`/agent-accounts/${on.accountId}/endpoint`, {
      base_url: 'https://llm.example.com/v1',
      auth: 'bearer',
      api_key: 'sk-endpoint',
    });
    await on.codex.script([[{ text: 'Through the relay.' }]]);
    await converse(on.daemon, on.daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full }), 'hi');
    const started = await on.codex.lastRun();
    expect(started?.relayKey).toMatch(/^ocr-/);
    expect(started?.args.join(' ')).toMatch(/model_provider="ops-console"/);
    expect(started?.args.join(' ')).toMatch(/127\.0\.0\.1:\d+\/v1"/);
    expect(started?.args.join(' ')).not.toContain('sk-endpoint');
    // No ChatGPT sign-in goes to an endpoint run.
    expect(await on.codex.sent('account/login/start')).toHaveLength(0);
  });
});

describe('an Approval on Codex', () => {
  type Shown = { id: string; kind: string; summary: string; command: string | null };
  /** Sends a message to a new Session in `mode` and returns it with the Approval its run waits on. */
  async function asked(on: Awaited<ReturnType<typeof start>>, mode: AccessMode, plan = false) {
    const id = on.daemon.createSession({ model: Model.GptAstra, access_mode: mode });
    if (plan) await api(on.daemon).patch(`/sessions/${id}`, { interaction_mode: InteractionMode.Plan });
    await api(on.daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    const [approval] = await until(
      async (): Promise<Shown[]> => (await api(on.daemon).get('/approvals?status=pending')).body.data,
      (list) => list.length === 1,
      'the Approval',
    );
    return { id, approval: approval as Shown };
  }
  /** Decides it, and waits for the run to end. */
  async function decide(daemon: AgentDaemon, id: string, approval: Shown, decision: 'approved' | 'denied') {
    await api(daemon).post(`/approvals/${approval.id}/decision`, { decision });
    await until(
      () => session(daemon, id).state,
      (state) => state === 'idle',
      'the run to end',
    );
  }
  const rowsOf = async (daemon: AgentDaemon, id: string) =>
    (await api(daemon).get(`/action-log?session_id=${id}`)).body.data as { command: string; outcome: string }[];

  it('shows the command as it runs, and its reason', async () => {
    const on = await start();
    const command = 'API_TOKEN="$(cat token.txt)" deploy --key 7';
    await on.codex.script([
      [{ command, approval: true, reason: 'Deploys the build.' }],
      [{ command: 'pnpm test', approval: true }],
    ]);
    const deploy = await asked(on, AccessMode.Supervised);
    expect(deploy.approval.summary).toBe(`$ ${command}\nDeploys the build.`);
    await decide(on.daemon, deploy.id, deploy.approval, 'denied');

    const plain = await asked(on, AccessMode.Supervised);
    expect(plain.approval.summary).toBe('$ pnpm test');
    await decide(on.daemon, plain.id, plain.approval, 'approved');
  });

  it('lists the network and every path a request for more access names', async () => {
    const on = await start();
    const permissions = {
      network: { enabled: true },
      fileSystem: { read: ['/dummy/shared'], write: ['/dummy/outside-the-worktree'] },
    };
    await on.codex.script([[{ permissions, reason: 'Needs a package.' }]]);
    const { id, approval } = await asked(on, AccessMode.Supervised);
    expect(approval.summary.split('\n')).toEqual([
      'Allow Codex more access until its turn ends: Needs a package.',
      'Use the network',
      'Read /dummy/shared',
      'Write /dummy/outside-the-worktree',
    ]);
    await decide(on.daemon, id, approval, 'denied');
  });

  it('shows the access, host or folder a request names, and says when it is input for a running command', async () => {
    const on = await start();
    const access = { network: { enabled: true }, fileSystem: { read: null, write: ['/dummy/outside-the-worktree'] } };
    await on.codex.script([
      [{ command: 'pnpm install', approval: true, access, reason: 'Needs a package.' }],
      [{ command: 'pnpm fetch', approval: true, access: { network: { enabled: true } } }],
      [{ command: 'pnpm install', approval: true, host: { host: 'registry.example.com', protocol: 'https' } }],
      [{ command: 'yes', approval: true, input: true }],
      [{ fileChange: { path: 'src/a.ts', diff: '+one' }, approval: true, grantRoot: '/dummy/outside-the-worktree' }],
    ]);
    for (const summary of [
      '$ pnpm install\nUse the network\nWrite /dummy/outside-the-worktree\nNeeds a package.',
      '$ pnpm fetch\nUse the network',
      'Reach registry.example.com (https)',
      'Send input to a command that is already running\n$ yes',
      'Edit src/a.ts\nWrite anything under /dummy/outside-the-worktree from now on',
    ]) {
      const { id, approval } = await asked(on, AccessMode.Supervised);
      expect(approval.summary).toBe(summary);
      await decide(on.daemon, id, approval, 'denied');
    }
  });

  it('names the folder a command runs in when it is not the Session’s own', async () => {
    const on = await start();
    await on.codex.script([
      [{ command: 'rm -rf *', approval: true, cwd: '/dummy/outside-the-worktree', reason: 'Clears the build.' }],
    ]);
    const { id, approval } = await asked(on, AccessMode.Supervised);
    expect(approval.summary).toBe('$ rm -rf *\nIn /dummy/outside-the-worktree\nClears the build.');
    await decide(on.daemon, id, approval, 'denied');
  });

  it('asks about each command of one script, and goes on when all are approved', async () => {
    const on = await start();
    const script = { command: 'pnpm build && pnpm test', parts: ['pnpm build', 'pnpm test'], approval: true };
    await on.codex.script([[script, { text: 'Tested.' }]]);
    const first = await asked(on, AccessMode.Supervised);
    expect(first.approval.summary).toBe('$ pnpm build');
    await api(on.daemon).post(`/approvals/${first.approval.id}/decision`, { decision: 'approved' });
    const [second] = await until(
      async (): Promise<Shown[]> => (await api(on.daemon).get('/approvals?status=pending')).body.data,
      (list) => list.length === 1,
      'the second Approval',
    );
    expect(second?.summary).toBe('$ pnpm test');
    await decide(on.daemon, first.id, second as Shown, 'approved');
    expect(await rowsOf(on.daemon, first.id)).toEqual([expect.objectContaining({ outcome: 'ok' })]);
  });

  it('names the tool an MCP call asks to run', async () => {
    const on = await start();
    await on.codex.script([[{ mcp: { server: 'orders', tool: 'execute_sql', arguments: {} }, approval: true }]]);
    const { id, approval } = await asked(on, AccessMode.Supervised);
    expect(approval.summary).toContain('run tool "execute_sql"');
    await decide(on.daemon, id, approval, 'denied');
  });

  it('keeps the end of a failed command’s output and the start of an MCP tool call’s error in the Action Log', async () => {
    const on = await start();
    const output = `${'x'.repeat(20)}${'b'.repeat(500)}`;
    const server = 'a'.repeat(520);
    await on.codex.script([
      [{ command: 'deploy', output, exitCode: 1 }, { mcp: { server, tool: 'run', arguments: {} } }],
    ]);
    const id = on.daemon.createSession({ model: Model.GptAstra });
    await converse(on.daemon, id, 'go');
    // Sorted by their text: two rows of one millisecond have no order of their own.
    const rows = on.daemon.app.get<Store>(STORE).db.select().from(actionLog).all();
    expect(rows.map((row) => row.errorMessage).sort()).toEqual([
      expect.stringMatching(/^exit 1: b{492}$/),
      expect.stringMatching(/^no MCP server a{486}$/),
    ]);
  });

  it('marks the Action Log row of a declined MCP tool call denied', async () => {
    const on = await start();
    await on.codex.script([
      [{ mcp: { server: 'orders', tool: 'execute_sql', arguments: { sql: 'select 1' } }, approval: true }],
    ]);
    const { id, approval } = await asked(on, AccessMode.Supervised);
    expect(approval.command).toContain('select 1');
    await decide(on.daemon, id, approval, 'denied');
    expect(await rowsOf(on.daemon, id)).toEqual([expect.objectContaining({ outcome: 'denied' })]);
  });

  it('asks for a file change in Auto-accept edits only while the Session is in plan mode', async () => {
    const on = await start();
    const change = { fileChange: { path: 'src/a.ts', diff: '+one' }, approval: true };
    await on.codex.script([[change], [change]]);
    const planned = await asked(on, AccessMode.AcceptEdits, true);
    expect(planned.approval).toMatchObject({ kind: 'edit', summary: expect.stringContaining('src/a.ts') });
    await decide(on.daemon, planned.id, planned.approval, 'denied');

    const usual = on.daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.AcceptEdits });
    await converse(on.daemon, usual, 'edit it');
    expect((await api(on.daemon).get('/approvals')).body.data).toHaveLength(1);
    const answers = (await on.codex.log()).flatMap((one) =>
      one.result && 'decision' in one.result ? [one.result.decision] : [],
    );
    expect(answers).toEqual(['decline', 'accept']);
  });
});

describe('a Codex run on pull request code', () => {
  it('trusts nothing in its folder and reads no project document, unlike a chat', async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ text: 'Hello.' }], [{ text: 'Reviewed.' }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await converse(daemon, id, 'hi');
    expect((await codex.lastRun())?.args.join('\n')).not.toMatch(/trust_level|project_doc_max_bytes/);

    const review = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await daemon.app.get(AgentRuntime).runFor(review, 'review', null, { projectSettings: false }).finished;
    const [opened] = (await codex.sent('thread/start')).slice(-1);
    const args = (await codex.lastRun())?.args;
    expect(args).toContain('project_doc_max_bytes=0');
    expect(args).toContain(`projects={${JSON.stringify(opened?.params?.cwd)} = {"trust_level" = "untrusted"}}`);
  });

  it('keeps Codex’s memories off, as a Verification does, whatever a config file says', async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ text: 'Hello.' }], [{ text: 'Reviewed.' }], [{ text: 'Verified.' }]]);
    const memories = async () => (await codex.lastRun())?.args.filter((arg) => arg.includes('memories'));
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await converse(daemon, id, 'hi');
    expect(await memories()).toEqual([]);

    const off = ['features.memories=false', 'memories.generate_memories=false'];
    const runtime = daemon.app.get(AgentRuntime);
    const review = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await runtime.runFor(review, 'review', null, { projectSettings: false }).finished;
    expect(await memories()).toEqual(off);
    const verify = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await runtime.runFor(verify, 'verify', null, { projectSettings: true, purpose: RunPurpose.Verify }).finished;
    expect(await memories()).toEqual(off);
  });
});

describe('deleting a Session that ran on Codex', () => {
  it('has Codex delete its threads before their files go, on one app-server for Sessions deleted at once', async () => {
    const { daemon, codex, state } = await start();
    const day = path.join(daemon.dataDir, 'codex-home', 'sessions', '2026', '12', '20');
    await mkdir(day, { recursive: true });
    const threadId = (n: number) => `019b0000-0000-7000-8000-00000000000${n}`;
    const fileOf = (id: string) => path.join(day, `rollout-2026-12-20T10-00-00-${id}.jsonl`);
    const [first, cleared, second, unlisted, kept] = [1, 2, 3, 4, 5].map(threadId) as [
      string,
      string,
      string,
      string,
      string,
    ];
    for (const id of [first, cleared, second, unlisted, kept]) await writeFile(fileOf(id), '{}\n');
    await writeFile(
      path.join(state, 'threads.json'),
      JSON.stringify(Object.fromEntries([first, cleared, second, kept].map((id) => [id, []]))),
    );
    const store = daemon.app.get<Store>(STORE);
    const onThread = (codexThreadId: string) => {
      const id = daemon.createSession({ model: Model.GptAstra });
      store.write((tx) => tx.update(sessions).set({ codexThreadId }).where(eq(sessions.id, id)).run());
      return id;
    };
    const ids = [onThread(first), onThread(second), onThread(unlisted)];
    onThread(kept);
    store.write((tx) =>
      tx
        .insert(clearedConversations)
        .values({
          id: 'closed',
          sessionId: ids[0] as string,
          messages: '[]',
          codexThreadId: cleared,
          clearedAt: new Date().toISOString(),
        })
        .run(),
    );
    const starts = async () => (await codex.log()).filter((one) => 'start' in one).length;
    const before = await starts();

    for (const id of ids) daemon.app.get(SessionsService).remove(id);
    await until(
      () => [first, cleared, second, unlisted].filter((id) => existsSync(fileOf(id))),
      (left) => left.length === 0,
      'the thread files to go',
    );
    expect(Object.keys(JSON.parse(await readFile(path.join(state, 'threads.json'), 'utf8')))).toEqual([kept]);
    expect(existsSync(fileOf(kept))).toBe(true);
    expect((await starts()) - before).toBe(1);
  });

  it('deletes the thread file all the same when Codex does not start', async () => {
    const { daemon } = await start('plus', { codex: { command: process.execPath, args: ['-e', 'process.exit(1)'] } });
    const day = path.join(daemon.dataDir, 'codex-home', 'sessions', '2026', '12', '20');
    await mkdir(day, { recursive: true });
    const codexThreadId = '019b0000-0000-7000-8000-000000000001';
    const file = path.join(day, `rollout-2026-12-20T10-00-00-${codexThreadId}.jsonl`);
    await writeFile(file, '{}\n');
    const id = daemon.createSession({ model: Model.GptAstra });
    daemon.app
      .get<Store>(STORE)
      .write((tx) => tx.update(sessions).set({ codexThreadId }).where(eq(sessions.id, id)).run());
    daemon.app.get(SessionsService).remove(id);
    await until(
      () => existsSync(file),
      (there) => !there,
      'the thread file to go',
    );
  });
});

describe('Codex fast mode', () => {
  it("asks for Codex's fast service tier on a turn of a Session with fast mode on, and none without it", async () => {
    const { daemon, codex } = await start();
    await codex.script([[{ text: 'Quick.' }], [{ text: 'Usual.' }]]);
    const id = daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    await api(daemon).patch(`/sessions/${id}`, { model_options: { fast: true } });
    await converse(daemon, id, 'fast one');
    await api(daemon).patch(`/sessions/${id}`, { model_options: { fast: false } });
    await converse(daemon, id, 'usual one');
    const turns = await codex.sent('turn/start');
    expect(turns.map((one) => one.params?.serviceTier)).toEqual(['fast', undefined]);
  });
});
