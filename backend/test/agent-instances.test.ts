import { existsSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AccessMode, Agent, Model } from '@ops-console/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { type AgentDaemon, api, converse, signIn, startAgentDaemon, until } from './agent-fixtures';
import { FakeKeychain } from './fakes/keychain';
import { tempDir, writeProgram } from './helpers';

const FAKE_CURSOR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fakes', 'cursor-agent.mjs');

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  vi.unstubAllEnvs();
});

/** The login Keychain's stand-in that reports each value it holds, as the real one does for the masking of secrets. */
class WatchedKeychain extends FakeKeychain {
  private readonly watchers = new Set<(key: string, value: string) => void>();

  override async set(key: string, value: string): Promise<void> {
    await super.set(key, value);
    for (const watcher of this.watchers) watcher(key, value);
  }

  watchValues(listener: (key: string, value: string) => void): void {
    this.watchers.add(listener);
    for (const [key, value] of this.values) listener(key, value);
  }
}

type Settings = {
  program: string | null;
  check_timeout_s: number | null;
  variables: { name: string; secret: boolean; value: string | null }[];
  models: { id: string; name: string | null; efforts: string[] }[];
};
type Account = { id: string; agent: string; signed_in: boolean; settings: Settings };

const accountOf = async (daemon: AgentDaemon, id: string): Promise<Account | undefined> =>
  ((await api(daemon).get('/agent-accounts')).body.data as Account[]).find((one) => one.id === id);
const claudeId = async (daemon: AgentDaemon) =>
  ((await api(daemon).get('/agent-accounts')).body.data as Account[]).find((one) => one.agent === Agent.Claude)?.id ??
  '';

/** A second signed-in Claude account, not active. */
async function secondClaude(daemon: AgentDaemon): Promise<{ id: string; configDir: string }> {
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Claude });
  const id: string = added.body.data.account.id;
  const configDir = path.join(daemon.dataDir, 'accounts', id);
  await signIn(configDir, 'second@example.com');
  await api(daemon).post(`/agent-accounts/${id}/checks`);
  return { id, configDir };
}

/** A program that runs the fake `cursor-agent`, and says it did through `VIA_PROGRAM`. */
async function cursorProgram(): Promise<string> {
  const folder = await tempDir('ops-console-program-');
  return writeProgram(
    path.join(folder, 'cursor-agent-beta'),
    `#!/bin/sh\nVIA_PROGRAM=1 exec "${process.execPath}" "${FAKE_CURSOR}" "$@"\n`,
  );
}

async function startCursor() {
  // A run copies the operator's Cursor settings from here, so never from the real folder.
  vi.stubEnv('XDG_CONFIG_HOME', await tempDir());
  vi.stubEnv('CURSOR_CONFIG_DIR', '');
  const daemon = await startAgentDaemon({
    cursor: { command: process.execPath, args: [FAKE_CURSOR] },
    signIns: { [Agent.Cursor]: { command: process.execPath, arg: FAKE_CURSOR } },
  });
  running.push(daemon);
  return daemon;
}

const cursorState = (daemon: AgentDaemon, id: string) =>
  path.join(daemon.app.get(AccountsService).get(id).configDir ?? '', '.fake-cursor');
const cursorLog = async (daemon: AgentDaemon, id: string) =>
  (await readFile(path.join(cursorState(daemon, id), 'log.jsonl'), 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** Adds a Cursor account, applies `before` to it, and signs it in through the fake `cursor-agent login`. */
async function cursorAccount(daemon: AgentDaemon, before: (id: string) => Promise<void> = async () => {}) {
  const added = await api(daemon).post('/agent-accounts', { agent: Agent.Cursor });
  const id: string = added.body.data.account.id;
  await before(id);
  const started = await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'link' });
  expect(started.status).toBe(200);
  await until(
    async () => (await cursorLog(daemon, id)).some((one) => one.command === 'login'),
    (done) => done,
    'cursor-agent login',
  );
  await writeFile(path.join(cursorState(daemon, id), 'approve'), '');
  return id;
}

describe('Account settings over HTTP', () => {
  it('starts empty, and sets and clears the Check timeout within 5 to 300 seconds', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    const id = await claudeId(daemon);
    expect((await accountOf(daemon, id))?.settings).toEqual({
      display_name: null,
      accent_color: null,
      program: null,
      launch_args: null,
      endpoint: null,
      check_timeout_s: null,
      variables: [],
      models: [],
    });

    const short = await api(daemon).patch(`/agent-accounts/${id}`, { check_timeout_s: 4 });
    expect([short.status, short.body.error.code]).toEqual([400, 'validation_failed']);
    const set = await api(daemon).patch(`/agent-accounts/${id}`, { check_timeout_s: 60 });
    expect(set.body.data.settings.check_timeout_s).toBe(60);
    const cleared = await api(daemon).patch(`/agent-accounts/${id}`, { check_timeout_s: null });
    expect(cleared.body.data.settings.check_timeout_s).toBeNull();
  });

  it('takes a Program for any agent, and only an absolute path to a file that runs', async () => {
    const daemon = await startCursor();
    const claude = await claudeId(daemon);
    const own = await api(daemon).patch(`/agent-accounts/${claude}`, { program: process.execPath });
    expect(own.body.data.settings.program).toBe(process.execPath);

    const cursor: string = (await api(daemon).post('/agent-accounts', { agent: Agent.Cursor })).body.data.account.id;
    for (const program of ['cursor-agent', '/nonexistent/cursor-agent', '/tmp']) {
      const bad = await api(daemon).patch(`/agent-accounts/${cursor}`, { program });
      expect([program, bad.status, bad.body.error.code]).toEqual([program, 422, 'invalid_program']);
    }
    const program = await cursorProgram();
    const ok = await api(daemon).patch(`/agent-accounts/${cursor}`, { program });
    expect(ok.body.data.settings.program).toBe(program);
  });

  it('keeps a secret value in the Keychain and never sends it back; refuses names the console sets', async () => {
    const keychain = new FakeKeychain();
    const daemon = await startAgentDaemon({ keychain });
    running.push(daemon);
    const id = await claudeId(daemon);

    const plain = await api(daemon).put(`/agent-accounts/${id}/variables/HTTPS_PROXY`, {
      value: 'http://proxy.example.com:3128',
      secret: false,
    });
    expect(plain.status).toBe(200);
    const secret = await api(daemon).put(`/agent-accounts/${id}/variables/COMPANY_TOKEN`, {
      value: 'tok-account-secret-1',
      secret: true,
    });
    expect(secret.body.data.settings.variables).toEqual([
      { name: 'HTTPS_PROXY', secret: false, value: 'http://proxy.example.com:3128' },
      { name: 'COMPANY_TOKEN', secret: true, value: null },
    ]);
    expect(JSON.stringify((await api(daemon).get('/agent-accounts')).body)).not.toContain('tok-account-secret-1');
    expect(keychain.values.get(`account-variable:${id}:COMPANY_TOKEN`)).toBe('tok-account-secret-1');

    for (const name of ['ANTHROPIC_BASE_URL', 'CLAUDE_CONFIG_DIR', 'HOME', 'OPS_CONSOLE_TOOLS_KEY']) {
      const reserved = await api(daemon).put(`/agent-accounts/${id}/variables/${name}`, { value: 'x', secret: false });
      expect([name, reserved.status, reserved.body.error.code]).toEqual([name, 422, 'reserved_variable']);
      expect(reserved.body.error.message).toContain(name);
    }
    const badName = await api(daemon).put(`/agent-accounts/${id}/variables/1BAD`, { value: 'x', secret: false });
    expect([badName.status, badName.body.error.code]).toEqual([400, 'validation_failed']);

    // A secret turned plain leaves the Keychain.
    await api(daemon).put(`/agent-accounts/${id}/variables/COMPANY_TOKEN`, { value: 'now-plain', secret: false });
    expect(keychain.values.has(`account-variable:${id}:COMPANY_TOKEN`)).toBe(false);
    await api(daemon).put(`/agent-accounts/${id}/variables/COMPANY_TOKEN`, { value: 'tok-again-1', secret: true });
    expect((await api(daemon).delete(`/agent-accounts/${id}/variables/COMPANY_TOKEN`)).status).toBe(204);
    expect(keychain.values.has(`account-variable:${id}:COMPANY_TOKEN`)).toBe(false);
    expect((await api(daemon).delete(`/agent-accounts/${id}/variables/COMPANY_TOKEN`)).status).toBe(404);
  });

  it('refuses CODEX_HOME on a Codex account and AGENT_CLI_CREDENTIAL_STORE on a Cursor one', async () => {
    const daemon = await startCursor();
    const codex: string = (await api(daemon).post('/agent-accounts', { agent: Agent.Codex })).body.data.account.id;
    const cursor: string = (await api(daemon).post('/agent-accounts', { agent: Agent.Cursor })).body.data.account.id;
    const put = (id: string, name: string) =>
      api(daemon).put(`/agent-accounts/${id}/variables/${name}`, { value: 'x', secret: false });
    expect((await put(codex, 'CODEX_HOME')).body.error.code).toBe('reserved_variable');
    expect((await put(cursor, 'AGENT_CLI_CREDENTIAL_STORE')).body.error.code).toBe('reserved_variable');
    // A name the console sets for Claude Code only is the operator's on Cursor.
    expect((await put(cursor, 'ANTHROPIC_BASE_URL')).status).toBe(200);
  });

  it("deletes a removed account's secret values from the Keychain; signing out keeps them", async () => {
    const keychain = new FakeKeychain();
    const daemon = await startAgentDaemon({ keychain });
    running.push(daemon);
    const { id } = await secondClaude(daemon);
    await api(daemon).put(`/agent-accounts/${id}/variables/COMPANY_TOKEN`, { value: 'tok-removed-1', secret: true });
    await api(daemon).post(`/agent-accounts/${id}/logout`);
    expect(keychain.values.get(`account-variable:${id}:COMPANY_TOKEN`)).toBe('tok-removed-1');

    expect((await api(daemon).delete(`/agent-accounts/${id}`)).status).toBe(204);
    expect(keychain.values.has(`account-variable:${id}:COMPANY_TOKEN`)).toBe(false);
  });
});

describe('a Display name, an Accent colour and Launch arguments', () => {
  it('saves and clears them, refusing a colour that is not #RRGGBB and a flag the console sets', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    const id = await claudeId(daemon);
    const set = await api(daemon).patch(`/agent-accounts/${id}`, {
      display_name: 'Work Claude',
      accent_color: '#30A46C',
      launch_args: '--chrome --max-turns 30',
    });
    expect(set.body.data.settings).toMatchObject({
      display_name: 'Work Claude',
      accent_color: '#30a46c',
      launch_args: '--chrome --max-turns 30',
    });
    const colour = await api(daemon).patch(`/agent-accounts/${id}`, { accent_color: 'green' });
    expect([colour.status, colour.body.error.code]).toEqual([400, 'validation_failed']);
    const flag = await api(daemon).patch(`/agent-accounts/${id}`, { launch_args: '--permission-mode=plan' });
    expect([flag.status, flag.body.error.message]).toEqual([
      422,
      expect.stringContaining('--permission-mode is set by the console'),
    ]);
    const cleared = await api(daemon).patch(`/agent-accounts/${id}`, { display_name: null, launch_args: null });
    expect(cleared.body.data.settings).toMatchObject({
      display_name: null,
      accent_color: '#30a46c',
      launch_args: null,
    });
  });

  it("starts a Claude run on the account's Program with its Launch arguments as flags", async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    const id = await claudeId(daemon);
    await api(daemon).patch(`/agent-accounts/${id}`, {
      program: process.execPath,
      launch_args: "--chrome --max-turns 30 --name 'two words'",
    });
    daemon.sdk.script({ text: 'Done.' });
    await converse(daemon, daemon.createSession({ access_mode: AccessMode.Full }), 'hi');
    const options = daemon.sdk.calls.at(-1)?.options;
    expect(options?.pathToClaudeCodeExecutable).toBe(process.execPath);
    expect(options?.extraArgs).toEqual({ chrome: null, 'max-turns': '30', name: 'two words' });
  });
});

describe('the Environment reaches the processes the console starts for the account', () => {
  it("sets a Claude run's variables over the daemon's, secrets read from the Keychain, the console's names kept", async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    const id = await claudeId(daemon);
    await api(daemon).put(`/agent-accounts/${id}/variables/HTTPS_PROXY`, {
      value: 'http://proxy.example.com:3128',
      secret: false,
    });
    await api(daemon).put(`/agent-accounts/${id}/variables/NO_PROXY`, { value: 'git.example.com', secret: false });
    await api(daemon).put(`/agent-accounts/${id}/variables/COMPANY_TOKEN`, { value: 'tok-run-1', secret: true });
    daemon.sdk.script({ text: 'Done.' });
    await converse(daemon, daemon.createSession({ access_mode: AccessMode.Full }), 'hi');

    const env = daemon.sdk.calls.at(-1)?.options.env ?? {};
    expect(env).toMatchObject({
      HTTPS_PROXY: 'http://proxy.example.com:3128',
      COMPANY_TOKEN: 'tok-run-1',
      CLAUDE_CONFIG_DIR: daemon.home,
      // The relay and CLIProxy are on this machine, so a run reaches them past the proxy.
      NO_PROXY: 'localhost,127.0.0.1,::1,git.example.com',
      no_proxy: 'localhost,127.0.0.1,::1,git.example.com',
    });
  });

  it('reaches this machine past a proxy that only the settings of Claude Code name', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    await writeFile(
      path.join(daemon.home, 'settings.json'),
      JSON.stringify({ env: { HTTPS_PROXY: 'http://proxy.example.com:3128' } }),
    );
    daemon.sdk.script({ text: 'Done.' });
    await converse(daemon, daemon.createSession({ access_mode: AccessMode.Full }), 'hi');

    const exempt = 'localhost,127.0.0.1,::1';
    expect(daemon.sdk.calls.at(-1)?.options.env).toMatchObject({ NO_PROXY: exempt, no_proxy: exempt });
  });

  it('masks a secret value the agent prints', async () => {
    const daemon = await startAgentDaemon({ keychain: new WatchedKeychain() });
    running.push(daemon);
    const id = await claudeId(daemon);
    await api(daemon).put(`/agent-accounts/${id}/variables/COMPANY_TOKEN`, {
      value: 'tok-printed-secret-77',
      secret: true,
    });
    daemon.sdk.script({ text: 'The token is tok-printed-secret-77.' });
    const session = daemon.createSession({ access_mode: AccessMode.Full });
    await converse(daemon, session, 'print it');

    const shown = JSON.stringify((await api(daemon).get(`/sessions/${session}/messages`)).body);
    expect(shown).toContain('The token is [redacted]');
    expect(shown).not.toContain('tok-printed-secret-77');
  });

  it("runs Cursor's sign-in and runs from the account's Program with its Environment", async () => {
    const daemon = await startCursor();
    const program = await cursorProgram();
    const id = await cursorAccount(daemon, async (account) => {
      await api(daemon).patch(`/agent-accounts/${account}`, { program });
      await api(daemon).put(`/agent-accounts/${account}/variables/ACCOUNT_PROBE`, {
        value: 'probe-value-1',
        secret: true,
      });
    });
    await until(
      () => accountOf(daemon, id),
      (one) => one?.signed_in === true,
      'signed in',
    );
    await writeFile(path.join(cursorState(daemon, id), 'script.json'), JSON.stringify({ turns: [[{ text: 'ok' }]] }));
    const session = daemon.createSession({ model: Model.CursorAuto, access_mode: AccessMode.Full });
    expect(await converse(daemon, session, 'hi')).toMatchObject({ state: 'idle' });

    const commands = (await cursorLog(daemon, id)).filter((one) => typeof one.command === 'string');
    for (const command of ['login', 'status', 'acp']) {
      expect(commands.find((one) => one.command === command)).toMatchObject({
        via: '1',
        probe: 'probe-value-1',
        store: 'file',
      });
    }
  });

  it('fails the next run and sign-in when the Program is gone, naming its path', async () => {
    const daemon = await startCursor();
    const program = await cursorProgram();
    const id = await cursorAccount(daemon, async (account) => {
      await api(daemon).patch(`/agent-accounts/${account}`, { program });
    });
    await until(
      () => accountOf(daemon, id),
      (one) => one?.signed_in === true,
      'signed in',
    );
    await rm(program);

    const session = daemon.createSession({ model: Model.CursorAuto, access_mode: AccessMode.Full });
    const ended = await converse(daemon, session, 'hi');
    expect(ended.state).toBe('failed');
    // JSON escapes a Windows path's backslashes, so the path is looked for as JSON writes it.
    expect(JSON.stringify(ended)).toContain(JSON.stringify(program).slice(1, -1));

    const signIn = await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'link' });
    expect([signIn.status, signIn.body.error.code]).toEqual([409, 'tool_missing']);
    expect(signIn.body.error.message).toContain(program);
  });

  it("gives up a sign-in status check that runs past the account's Check timeout", { timeout: 30_000 }, async () => {
    const daemon = await startCursor();
    const added = await api(daemon).post('/agent-accounts', { agent: Agent.Cursor });
    const id: string = added.body.data.account.id;
    await api(daemon).patch(`/agent-accounts/${id}`, { check_timeout_s: 5 });
    await api(daemon).post(`/agent-accounts/${id}/logins`, { via: 'link' });
    await until(
      async () => (await cursorLog(daemon, id)).some((one) => one.command === 'login'),
      (done) => done,
      'cursor-agent login',
    );
    // `status` answers after 8 s: past the 5 s wait, the sign-in fails and the new account goes.
    const folder = path.dirname(cursorState(daemon, id));
    await writeFile(path.join(cursorState(daemon, id), 'slow'), '');
    await writeFile(path.join(cursorState(daemon, id), 'approve'), '');
    const started = Date.now();
    await until(
      () => accountOf(daemon, id),
      (one) => one === undefined,
      'the account to go',
    );
    expect(Date.now() - started).toBeLessThan(7_500);
    // The sign-in ends once the account's folder is gone; stopping the daemon before that would cut it off.
    await until(
      () => existsSync(folder),
      (exists) => !exists,
      "the account's folder to go",
    );
  });
});

describe('Custom models', () => {
  it('lists a Custom model under its agent with the accounts that list it, and refuses ids that are not new', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    const id = await claudeId(daemon);
    const saved = await api(daemon).put(`/agent-accounts/${id}/models`, {
      models: [{ id: 'claude-next-preview', name: 'Claude Next', efforts: ['low', 'high'] }],
    });
    expect(saved.body.data.settings.models).toEqual([
      { id: 'claude-next-preview', name: 'Claude Next', efforts: ['low', 'high'] },
    ]);
    const models = (await api(daemon).get('/agent-accounts/models')).body.data as {
      id: string;
      custom: boolean;
      account_ids: string[] | null;
    }[];
    expect(models.find((one) => one.id === 'claude-next-preview')).toMatchObject({
      custom: true,
      account_ids: [id],
      agent: 'claude',
    });
    expect(models.find((one) => one.id === Model.Sonnet)).toMatchObject({ custom: false, account_ids: null });

    const taken = await api(daemon).put(`/agent-accounts/${id}/models`, { models: [{ id: Model.Opus }] });
    expect([taken.status, taken.body.error.code]).toEqual([409, 'model_exists']);
    const other = await api(daemon).put(`/agent-accounts/${id}/models`, { models: [{ id: 'gpt-9' }] });
    expect([other.status, other.body.error.code]).toEqual([422, 'validation_failed']);
    const effort = await api(daemon).put(`/agent-accounts/${id}/models`, {
      models: [{ id: 'claude-x', efforts: ['bogus'] }],
    });
    expect([effort.status, effort.body.error.code]).toEqual([400, 'validation_failed']);
  });

  it('runs a Session on a Custom model only on an account that lists it', async () => {
    const daemon = await startAgentDaemon();
    running.push(daemon);
    const second = await secondClaude(daemon);
    await api(daemon).put(`/agent-accounts/${second.id}/models`, { models: [{ id: 'claude-next-preview' }] });
    daemon.sdk.script({ text: 'Done.' });
    const session = daemon.createSession({ model: 'claude-next-preview', access_mode: AccessMode.Full });
    expect(await converse(daemon, session, 'hi')).toMatchObject({ state: 'idle' });

    const call = daemon.sdk.calls.at(-1);
    expect(call?.configDir).toBe(second.configDir);
    expect(call?.options.model).toBe('claude-next-preview');
  });

  it('sends a Cursor Custom model without the prefix, and fails the run when Cursor refuses it', async () => {
    const daemon = await startCursor();
    const id = await cursorAccount(daemon);
    await until(
      () => accountOf(daemon, id),
      (one) => one?.signed_in === true,
      'signed in',
    );
    const saved = await api(daemon).put(`/agent-accounts/${id}/models`, { models: [{ id: 'refused-model' }] });
    expect(saved.body.data.settings.models[0].id).toBe('cursor-refused-model');
    await writeFile(path.join(cursorState(daemon, id), 'script.json'), JSON.stringify({ turns: [[{ text: 'ok' }]] }));

    const session = daemon.createSession({ model: 'cursor-refused-model', access_mode: AccessMode.Full });
    const ended = await converse(daemon, session, 'hi');
    expect(ended.state).toBe('failed');
    // Cursor's own words reach the run's output and its Run outcome, as a provider_error.
    const output = JSON.stringify((await api(daemon).get(`/sessions/${session}/messages`)).body);
    expect(output).toContain('unknown model refused-model');
    const [run] = (await api(daemon).get('/agent-runs')).body.data;
    expect(run.reason).toMatchObject({ failure_class: 'provider_error', code: 'model_not_found' });
    expect(run.reason.message).toContain('unknown model refused-model');
  });
});
