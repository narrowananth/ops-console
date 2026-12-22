import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessMode, Agent, Model, type WsEvent } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { cursorReading } from '../src/agent/agent-usage-readers';
import { SessionsService } from '../src/agent/sessions.service';
import { type AgentDaemon, api, converse, listen, startAgentDaemon, until } from './agent-fixtures';

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', 'cursor-agent.mjs');

const running: { stop: () => Promise<void> }[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start() {
  const daemon = await startAgentDaemon({
    cursor: { command: process.execPath, args: [FAKE] },
    signIns: { [Agent.Cursor]: { command: process.execPath, arg: FAKE } },
  });
  running.push(daemon);
  return daemon;
}

type Account = { id: string; agent: string; email: string | null; signed_in: boolean; signing_in: boolean };
const accountOf = async (daemon: AgentDaemon, id: string) =>
  ((await api(daemon).get('/agent-accounts')).body.data as Account[]).find((one) => one.id === id);
/** The fake's state, in the account's own folder. */
const stateOf = (daemon: AgentDaemon, id: string) =>
  path.join(daemon.app.get(AccountsService).get(id).configDir ?? '', '.fake-cursor');
const logOf = async (daemon: AgentDaemon, id: string) =>
  (await readFile(path.join(stateOf(daemon, id), 'log.jsonl'), 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** Adds a Cursor account and signs it in through the fake `cursor-agent login`, by link. */
async function signIn(daemon: AgentDaemon): Promise<string> {
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Cursor });
  const id: string = added.body.data.account.id;
  const started = await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'link' });
  expect(started.body.data.sign_in_link.url).toBe('https://cursor.example.com/login?code=fake');
  await writeFile(path.join(stateOf(daemon, id), 'approve'), '');
  await until(
    () => accountOf(daemon, id),
    (one) => one?.signed_in === true,
    'signed in',
  );
  return id;
}

const script = (daemon: AgentDaemon, id: string, value: object) =>
  writeFile(path.join(stateOf(daemon, id), 'script.json'), JSON.stringify(value));

describe('Cursor accounts sign in through cursor-agent', () => {
  it("signs in by link in the account's own folder, names its email, and signs out there", async () => {
    const daemon = await start();
    const id = await signIn(daemon);
    expect(await accountOf(daemon, id)).toMatchObject({ agent: 'cursor', email: 'dev@cursor.example' });
    // The CLI keeps the sign-in in a file in the account's folder, never the login Keychain; the commands it runs still
    // find the operator's own configuration.
    expect((await logOf(daemon, id)).find((one) => one.command === 'login')).toMatchObject({
      store: 'file',
      gitConfig: expect.stringMatching(/\.gitconfig$/),
    });
    expect(existsSync(path.join(stateOf(daemon, id), 'auth.json'))).toBe(true);

    await api(daemon).post(`/agent-accounts/${id}/logout`);
    expect(existsSync(path.join(stateOf(daemon, id), 'auth.json'))).toBe(false);
    expect((await accountOf(daemon, id))?.signed_in).toBe(false);
  });

  it("answers 409 tool_missing when Cursor's CLI is not installed, and leaves no account behind", async () => {
    const daemon = await startAgentDaemon({ signIns: { [Agent.Cursor]: { command: '/nonexistent/cursor-agent' } } });
    running.push(daemon);
    const added = await api(daemon).post('/agent-accounts', { agent: Agent.Cursor });
    const id: string = added.body.data.account.id;
    const refused = await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'browser' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('tool_missing');
    expect(await accountOf(daemon, id)).toBeUndefined();
  });
});

describe('a Cursor Session runs on cursor-agent acp', () => {
  it('streams its text and steps, keeps its Cursor session, and shows its turns', async () => {
    const daemon = await start();
    const id = await signIn(daemon);
    await script(daemon, id, {
      turns: [
        [{ text: 'Reading ' }, { text: 'the code.' }, { tool: { id: 't1', title: 'Read a.ts', kind: 'read' } }],
        [{ text: 'Second answer.' }],
      ],
    });
    const session = daemon.createSession({ model: Model.CursorAuto, access_mode: AccessMode.Supervised });
    const socket = await listen(daemon);

    expect(await converse(daemon, session, 'hi')).toMatchObject({ state: 'idle', agent: Agent.Cursor });
    const streamed = socket.events.flatMap((event: WsEvent) =>
      event.event === 'session.output' && event.data.session_id === session ? [event.data.part] : [],
    );
    expect(streamed).toContainEqual({ kind: 'text', text: 'Reading the code.' });
    const cursorSession = daemon.app.get(SessionsService).get(session).cursorSessionId;
    expect(cursorSession).toMatch(/^cursor-session-/);

    await converse(daemon, session, 'again');
    const sent = (await logOf(daemon, id)).flatMap((one) =>
      one.received ? [one.received as Record<string, unknown>] : [],
    );
    expect(sent.find((one) => one.method === 'session/load')).toMatchObject({ params: { sessionId: cursorSession } });
    // The Console tools bridge goes in the request with its key, never on an argument list.
    const opened = sent.find((one) => one.method === 'session/new') as { params: { mcpServers: { name: string }[] } };
    expect(opened.params.mcpServers.map((one) => one.name)).toContain('ops-console');

    const messages = (await api(daemon).get(`/sessions/${session}/messages`)).body.data as {
      role: string;
      parts: { kind: string; text?: string }[];
    }[];
    expect(messages.map((one) => [one.role, one.parts.find((part) => part.kind === 'text')?.text])).toEqual([
      ['user', expect.stringContaining('hi')],
      ['agent', 'Reading the code.'],
      ['user', 'again'],
      ['agent', 'Second answer.'],
    ]);
  });

  it('hands the recorded turns to a new Cursor session when Cursor cannot load the old one', async () => {
    const daemon = await start();
    const id = await signIn(daemon);
    await script(daemon, id, { turns: [[{ text: 'First answer.' }], [{ text: 'Carried on.' }]] });
    const session = daemon.createSession({ model: Model.CursorAuto, access_mode: AccessMode.Full });
    await converse(daemon, session, 'first');
    await script(daemon, id, { unloadable: true, turns: [[{ text: 'First answer.' }], [{ text: 'Carried on.' }]] });

    expect(await converse(daemon, session, 'second')).toMatchObject({ state: 'idle' });
    const prompts = (await logOf(daemon, id)).flatMap((one) => {
      const received = one.received as { method?: string; params?: { prompt?: { text: string }[] } } | undefined;
      return received?.method === 'session/prompt' ? [received.params?.prompt?.[0]?.text ?? ''] : [];
    });
    expect(prompts.at(-1)).toContain('This Session moved from an earlier Cursor session to a new one');
    expect(prompts.at(-1)).toMatch(/Cursor:\n\[[^\]]+\] First answer\./);
  });

  it('Edit from here drops the turns from the prompt on and the Cursor session; the next turn starts anew with the rest', async () => {
    const daemon = await start();
    const id = await signIn(daemon);
    await script(daemon, id, {
      turns: [[{ text: 'First answer.' }], [{ text: 'Second answer.' }], [{ text: 'Fresh answer.' }]],
    });
    const session = daemon.createSession({ model: Model.CursorAuto, access_mode: AccessMode.Full });
    await converse(daemon, session, 'first');
    await converse(daemon, session, 'second');
    const listed = (await api(daemon).get(`/sessions/${session}/messages`)).body.data as { id: string; role: string }[];
    const second = listed.filter((one) => one.role === 'user')[1];

    const rewound = await api(daemon).post(`/sessions/${session}/messages/${second?.id}/rewind`, {
      restore_files: false,
    });
    expect(rewound.status).toBe(200);
    expect(daemon.app.get(SessionsService).get(session).cursorSessionId).toBeNull();
    const kept = (await api(daemon).get(`/sessions/${session}/messages`)).body.data as { role: string }[];
    expect(kept.map((one) => one.role)).toEqual(['user', 'agent']);

    await converse(daemon, session, 'third');
    const sent = (await logOf(daemon, id)).flatMap((one) => {
      const received = one.received as { method?: string; params?: { prompt?: { text: string }[] } } | undefined;
      return received?.method ? [received] : [];
    });
    const prompts = sent.filter((one) => one.method === 'session/prompt');
    expect(prompts.at(-1)?.params?.prompt?.[0]?.text).toMatch(/Cursor:\n\[[^\]]+\] First answer\./);
    expect(prompts.at(-1)?.params?.prompt?.[0]?.text).not.toContain('Second answer.');
    expect(sent.filter((one) => one.method === 'session/new')).toHaveLength(2);
  });

  it("asks before a command in Supervised, and Cursor gets the operator's answer", async () => {
    const daemon = await start();
    const id = await signIn(daemon);
    await script(daemon, id, {
      turns: [
        [{ tool: { id: 'c1', title: 'pnpm test', kind: 'execute', rawInput: { command: 'pnpm test' }, ask: true } }],
      ],
    });
    const session = daemon.createSession({ model: Model.CursorAuto, access_mode: AccessMode.Supervised });
    await api(daemon).post(`/sessions/${session}/messages`, { text: 'test it' });
    const approval = await until(
      async () => (await api(daemon).get('/approvals?status=pending')).body.data as { id: string; summary: string }[],
      (list) => list.length > 0,
      'the Approval',
    );
    expect(approval[0]?.summary).toBe('pnpm test');
    await api(daemon).post(`/approvals/${approval[0]?.id}/decision`, { decision: 'approved' });
    await until(
      async () => (await api(daemon).get(`/sessions/${session}`)).body.data,
      (one) => one.state === 'idle',
      'the run to end',
    );
    expect((await logOf(daemon, id)).find((one) => one.permission)).toMatchObject({
      permission: { outcome: { outcome: 'selected', optionId: 'yes' } },
    });
  });

  it("ends a turn Cursor stops for a usage limit rate limited, and moves to Claude Code with Cursor's turns", async () => {
    const daemon = await start();
    const id = await signIn(daemon);
    await script(daemon, id, {
      turns: [[{ text: 'Cursor started it.' }], [{ fail: 'You have hit your usage limit. It resets in 3 days.' }]],
    });
    const session = daemon.createSession({ model: Model.CursorAuto, access_mode: AccessMode.Full });
    await converse(daemon, session, 'start it');
    daemon.sdk.script({ text: 'Claude finished it.' });

    const ended = await converse(daemon, session, 'finish it');
    expect(ended).toMatchObject({ state: 'idle', agent: Agent.Claude });
    const prompt = daemon.sdk.calls[0]?.prompt ?? '';
    expect(prompt).toMatch(/^This Session moved from Cursor to Claude Code/);
    expect(prompt).toMatch(/Cursor:\n\[[^\]]+\] Cursor started it\./);
  });

  it('refuses a run while Use CLIProxy is on: CLIProxy has no Cursor sign-in', async () => {
    const daemon = await start();
    await signIn(daemon);
    const { CLIPROXY_KEY } = await import('../src/accounts/cliproxy.service');
    const { KEYCHAIN } = await import('../src/keychain/keychain');
    await daemon.app.get(KEYCHAIN).set(CLIPROXY_KEY, 'sk-cliproxy-test');
    await api(daemon).patch('/settings', { cliproxy: { enabled: true, address: 'http://127.0.0.1:8317' } });
    const session = daemon.createSession({ model: Model.CursorAuto });
    const refused = await api(daemon).post(`/sessions/${session}/messages`, { text: 'hi' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toMatch(/^Cursor has no CLIProxy sign-in/);
  });
});

describe("a Cursor account's usage", () => {
  it('reads the monthly plan usage outside runs on the sign-in the CLI kept, in the long window', async () => {
    const seen: { auth: string | undefined; url: string | undefined }[] = [];
    const end = Date.now() + 10 * 86_400_000;
    const cursorApi = createServer((req, res) => {
      seen.push({ auth: req.headers.authorization, url: req.url });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ billingCycleEnd: String(end), planUsage: { totalPercentUsed: 42.5 } }));
    });
    await new Promise<void>((resolve) => cursorApi.listen(0, '127.0.0.1', resolve));
    const { port } = cursorApi.address() as AddressInfo;
    const daemon = await startAgentDaemon({
      cursor: { command: process.execPath, args: [FAKE] },
      signIns: { [Agent.Cursor]: { command: process.execPath, arg: FAKE } },
      cursorApi: `http://127.0.0.1:${port}`,
    });
    running.push(daemon, { stop: () => new Promise<void>((resolve) => cursorApi.close(() => resolve())) });
    const id = await signIn(daemon);
    const home = daemon.app.get(AccountsService).get(id).configDir ?? '';
    await mkdir(path.join(home, '.cursor'), { recursive: true });
    await writeFile(path.join(home, '.cursor', 'auth.json'), JSON.stringify({ accessToken: 'cursor-token' }));

    await daemon.app.get(AccountsService).pollUsage();

    expect(seen).toEqual([{ auth: 'Bearer cursor-token', url: '/aiserver.v1.DashboardService/GetCurrentPeriodUsage' }]);
    expect(await accountOf(daemon, id)).toMatchObject({
      five_hour_pct: null,
      weekly_pct: 42.5,
      weekly_resets_at: new Date(end).toISOString(),
    });
  });

  it('reads nothing for a plan usage with no percent', () => {
    expect(cursorReading({ planUsage: {} })).toBeNull();
    expect(cursorReading({ planUsage: { totalPercentUsed: 140 } })).toEqual({
      fiveHour: null,
      weekly: { pct: 100, resetsAt: null },
    });
  });
});
