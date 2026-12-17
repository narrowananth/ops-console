import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessMode, Agent, Effort, Model, type WsEvent } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { SessionsService } from '../src/agent/sessions.service';
import { runUsage } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { type AgentDaemon, api, converse, listen, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', 'codex-app-server.mjs');

type Logged = { method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> };

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

/** A daemon with a Claude account and a signed-in ChatGPT account, whose Codex is the fake app-server. */
async function start(plan = 'plus') {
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
  };
  return { daemon, accountId, codex };
}

const session = (daemon: AgentDaemon, id: string) => daemon.app.get(SessionsService).get(id);

describe('a Codex Session runs on the Codex app-server', () => {
  it('streams its text, signs in with the account tokens, and resumes its thread on the next message', async () => {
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
    const [login] = await codex.sent('account/login/start');
    expect(login?.params).toMatchObject({
      type: 'chatgptAuthTokens',
      accessToken: 'at-codex',
      chatgptAccountId: 'acct-1',
    });
    const [startLog] = (await codex.log()).flatMap((one) => ('start' in one ? [one.start as { args: string[] }] : []));
    expect(startLog?.args).toContain('cli_auth_credentials_store="ephemeral"');
    expect(session(daemon, id).sdkSessionId).toBe('thread-1');

    await converse(daemon, id, 'again');
    const [resumed] = await codex.sent('thread/resume');
    expect(resumed?.params).toMatchObject({
      threadId: 'thread-1',
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
    });
    expect(await codex.sent('thread/start')).toHaveLength(1);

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
    const usage = daemon.app.get<Store>(STORE).db.select().from(runUsage).where(eq(runUsage.sessionId, id)).get();
    expect(usage).toMatchObject({ accountId, tokens: 1500, costUsd: 0 });
    const messages = (await api(daemon).get(`/sessions/${id}/messages`)).body.data as { parts: object[] }[];
    expect(messages.at(-1)?.parts).toEqual([
      { kind: 'step', text: '$ ls -la' },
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

  it('ends a turn over the usage limit rate limited, keeping the windows and the reset', async () => {
    const { daemon, codex, accountId } = await start();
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
});

describe("Codex models come from the account's catalog", () => {
  it('lists the catalog with each model’s efforts, hidden models left out', async () => {
    const { daemon } = await start();
    const models = (await api(daemon).get('/agent-accounts/models')).body.data as {
      id: string;
      agent: string;
      efforts: string[];
    }[];
    expect(models.filter((one) => one.agent === 'codex')).toEqual([
      { id: 'gpt-6.3-astra', agent: 'codex', name: 'GPT 6.3 Astra', efforts: ['low', 'medium', 'high', 'xhigh'] },
      { id: 'gpt-6-luna', agent: 'codex', name: 'GPT 6.0 Luna', efforts: ['low', 'medium'] },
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
});
