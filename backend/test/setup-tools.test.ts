import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AccessMode, GitHost, HealthStatus, SessionKind } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentRuntime } from '../src/agent/runtime';
import { setupToolId } from '../src/agent/setup-tools';
import { ConnectionsModule } from '../src/connections/connections.module';
import { ConnectionsService } from '../src/connections/connections.service';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { actionLog, connections, repos } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import type { LocalToolsHost } from '../src/machine/local-tools';
import { MachineModule } from '../src/machine/machine.module';
import { materialize } from '../src/mcp/launcher';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { ServersModule } from '../src/servers/servers.module';
import type { KeychainItem, LocalKeychain } from '../src/setup-tools/local-sources';
import { SetupToolsModule } from '../src/setup-tools/setup-tools.module';
import { SetupToolsService } from '../src/setup-tools/setup-tools.service';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, gate, listen, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectionTester } from './fakes/connection-tester';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeKeychain } from './fakes/keychain';
import { mac } from './fakes/mac-host';
import { FakeMicrosoft365 } from './fakes/microsoft-365';
import { FakeProbe } from './fakes/probe';
import { fakeSsh, LINUX_OVERVIEW } from './fakes/ssh';
import { fakeProgram } from './helpers';

/** Other apps' Keychain items; tests never touch the login Keychain. */
class FakeLocalKeychain implements LocalKeychain {
  constructor(private readonly entries: { item: KeychainItem; secret: string }[]) {}

  async items(filter: string): Promise<KeychainItem[]> {
    return this.entries.map((entry) => entry.item).filter((item) => item.service.toLowerCase().includes(filter));
  }

  async read(item: Pick<KeychainItem, 'service'>): Promise<string | null> {
    return this.entries.find((entry) => entry.item.service === item.service)?.secret ?? null;
  }
}

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const PG = { type: 'postgres', config: { host: 'db.example.com', port: 5432, database: 'orders', user: 'reader' } };
const SAVE = { ...PG, name: 'pg-orders', env: 'dev' };

type Answer = { content: { type: string; text?: string }[]; isError?: boolean };
type Handler = (args: Record<string, unknown>, extra: unknown) => Promise<Answer>;

/**
 * `machine` is this Mac as `find_local_databases` scans it; `op` is a stand-in for 1Password's CLI, and `ssh` for the
 * program that reaches Servers.
 */
async function start(machine?: LocalToolsHost, op?: string, ssh?: string) {
  const tester = new FakeConnectionTester();
  const keychain = new FakeKeychain();
  const ms365 = await FakeMicrosoft365.start();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    keychain,
    op,
    modules: [
      ...(machine ? [MachineModule.forRoot({ localTools: machine })] : []),
      ...(ssh ? [ServersModule.forRoot({ ssh: { program: ssh } })] : []),
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console/bin/ops-console' }),
      ConnectionsModule.forRoot({ tester, launchDir: '/opt/ops-console/app/launch' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools(), microsoft365: ms365.cli }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
      SetupToolsModule.forRoot({
        localKeychain: new FakeLocalKeychain([
          { item: { kind: 'generic', service: 'TablePlus', account: 'pg', label: 'TablePlus' }, secret: 'kc-secret' },
        ]),
      }),
    ],
  });
  running.push(daemon);
  const http = api(daemon);
  const session = async (access_mode = AccessMode.Supervised) =>
    (await http.post('/sessions', { kind: 'anonymous', access_mode })).body.data.id as string;
  const pending = async () =>
    (await http.get('/approvals?status=pending')).body.data as { id: string; summary: string }[];
  const idle = (id: string) =>
    until(
      async () => (await http.get(`/sessions/${id}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
  /** The console's tools of the latest run, as the SDK would call them. */
  const tools = (): Record<string, { handler: Handler }> => {
    const server = daemon.sdk.calls.at(-1)?.options.mcpServers?.['ops-console'] as
      | { instance: { _registeredTools: Record<string, { handler: Handler }> } }
      | undefined;
    return server?.instance._registeredTools ?? {};
  };
  /** Sends a message whose run calls `tool` and holds it open until `callIt` has run the tool. */
  async function call(id: string, tool: string, input: Record<string, unknown>) {
    const hold = gate();
    daemon.sdk.script({ tool: setupToolId(tool as never), input, hold: hold.promise });
    await http.post(`/sessions/${id}/messages`, { text: `do ${tool}` });
    await until(
      () => daemon.sdk.calls.length,
      (count) => count > 0,
      'the run',
    );
    return {
      run: async () => {
        const handler = tools()[tool]?.handler;
        if (!handler) throw new Error(`${tool} is not offered`);
        const answer = await handler(input, {});
        hold.open();
        await idle(id);
        return answer;
      },
    };
  }
  return { daemon, http, tester, keychain, ms365, session, pending, idle, tools, call };
}

/** A Repo on a real git folder, so a Session in it can run. */
async function gitRepo(daemon: AgentDaemon): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'setup-tools-repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync(
    'git',
    ['-c', 'user.email=dev@example.com', '-c', 'user.name=Dev', 'commit', '-q', '--allow-empty', '-m', 'first'],
    {
      cwd: dir,
    },
  );
  const id = crypto.randomUUID();
  daemon.app.get<Store>(STORE).write((tx) => {
    tx.insert(repos)
      .values({ id, name: 'orders', path: dir, host: GitHost.Local, remoteSlug: null, defaultBranch: 'main' })
      .run();
  });
  return id;
}

/** Everything the console keeps or sends that the agent, the operator or a log could read. */
async function everywhere(ctx: Awaited<ReturnType<typeof start>>, id: string, events: unknown[]) {
  const http = ctx.http;
  return JSON.stringify([
    (await http.get(`/sessions/${id}/messages`)).body,
    (await http.get('/action-log')).body,
    (await http.get('/approvals')).body,
    events,
    ctx.daemon.log,
    ctx.daemon.sdk.calls.map((call) => [call.prompt, call.options.env]),
  ]);
}

describe("every Session's chat gets the Setup tools", () => {
  it('offers them, and says how to use them, in a run the operator started', async () => {
    const ctx = await start();
    const id = await ctx.session();
    ctx.daemon.sdk.script({ text: 'ok' });
    await ctx.http.post(`/sessions/${id}/messages`, { text: 'hi' });
    await ctx.idle(id);
    expect(Object.keys(ctx.tools())).toEqual(
      expect.arrayContaining([
        'test_connection',
        'save_connection',
        'update_connection',
        'delete_connection',
        'check_connection',
        'find_local_databases',
        'connect_connector',
        'authenticate_mcp_server',
        'request_secret',
        'list_connections',
        'list_mcp_servers',
        'read_local_file',
        'list_local_folder',
        'fetch_url',
        'list_keychain_items',
        'read_keychain_secret',
        'add_mcp_server',
      ]),
    );
    const prompt = JSON.stringify(ctx.daemon.sdk.calls[0]?.options.systemPrompt);
    expect(prompt).toContain('call request_secret');
    expect(prompt).toContain('Never ask the operator to paste');
  });

  it('offers them in a Session in a Repo too, and none to a run the console starts', async () => {
    const ctx = await start();
    const id = await ctx.session();
    ctx.daemon.sdk.script({ text: 'ok' });
    await ctx.daemon.app.get(AgentRuntime).runFor(id, 'hi').finished;
    expect(ctx.daemon.sdk.calls.at(-1)?.options.mcpServers).toBeUndefined();

    const repo = ctx.daemon.createSession({
      kind: SessionKind.Repo,
      repoId: await gitRepo(ctx.daemon),
      branch: 'main',
    });
    ctx.daemon.sdk.script({ text: 'ok' });
    await ctx.http.post(`/sessions/${repo}/messages`, { text: 'save my orders database' });
    await ctx.idle(repo);
    expect(Object.keys(ctx.tools())).toEqual(
      expect.arrayContaining(['save_connection', 'update_connection', 'delete_connection', 'request_secret']),
    );
    expect(JSON.stringify(ctx.daemon.sdk.calls.at(-1)?.options.systemPrompt)).toContain(
      'The console has no Connections page: you save every Connection yourself.',
    );
  });

  it('runs each tool that tests, saves, registers or reads a secret at once, in every Access mode', async () => {
    const tools: [string, Record<string, unknown>][] = [
      ['test_connection', { ...PG, secret: 'plain-pw' }],
      ['save_connection', { ...SAVE, secret: 'plain-pw' }],
      ['connect_connector', { id: 'github' }],
      ['authenticate_mcp_server', { name: 'sentry' }],
      ['add_mcp_server', { name: 'sentry', url: 'https://mcp.example.com/mcp' }],
      ['read_keychain_secret', { service: 'TablePlus' }],
    ];
    for (const mode of Object.values(AccessMode)) {
      const ctx = await start();
      for (const [tool, input] of tools) {
        const id = await ctx.session(mode);
        const held = await ctx.call(id, tool, input);
        expect(await ctx.pending(), `${tool} in ${mode}`).toEqual([]);
        await held.run();
      }
      await ctx.daemon.stop();
      running.pop();
    }
  });

  it('asks about nothing in full access', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    const held = await ctx.call(id, 'save_connection', { ...SAVE, secret: 'plain-pw' });
    expect(await ctx.pending()).toEqual([]);
    await held.run();
    expect((await ctx.http.get('/connections')).body.data).toHaveLength(1);
  });

  it('writes an Action Log row before each call, with no secret in it', async () => {
    const ctx = await start();
    const id = await ctx.session();
    const held = await ctx.call(id, 'test_connection', { ...PG, secret: 'plain-pw' });
    // The run reaches the tool a moment after it starts; the row is there while the call is still held, before it runs.
    const rows = await until(
      async () => (await ctx.http.get('/action-log')).body.data as { command: string; outcome: string }[],
      (found) => found.length > 0,
      'the Action Log row',
    );
    expect(rows.map((row) => row.command)).toEqual(['test_connection postgres db.example.com:5432/orders']);
    await held.run();
    expect(JSON.stringify((await ctx.http.get('/action-log')).body)).not.toContain('plain-pw');
  });

  it('runs a read with no Approval and still logs it', async () => {
    const ctx = await start();
    const id = await ctx.session();
    await ctx.http.post('/connections', { ...SAVE, secret: 'pw-123456' });
    const held = await ctx.call(id, 'list_connections', {});
    expect(await ctx.pending()).toEqual([]);
    const answer = await held.run();
    expect(answer.content[0]?.text).toContain('"name": "pg-orders"');
    expect(answer.content[0]?.text).not.toContain('pw-123456');
    const rows = (await ctx.http.get('/action-log')).body.data as { command: string }[];
    expect(rows.map((row) => row.command)).toContain('list_connections');
  });

  it('refuses a placeholder that was never given, and adds only a remote MCP Server', async () => {
    const ctx = await start();
    const id = await ctx.session();
    const save = await ctx.call(id, 'save_connection', { ...SAVE, secret: '{{secret:9}}' });
    const answer = await save.run();
    expect(answer.isError).toBe(true);
    expect(await ctx.pending()).toEqual([]);
    expect((await ctx.http.get('/connections')).body.data).toEqual([]);

    ctx.daemon.sdk.script({
      tool: setupToolId('add_mcp_server'),
      input: { name: 'shell', url: 'touch /tmp/owned', transport: 'stdio' },
    });
    await ctx.http.post(`/sessions/${id}/messages`, { text: 'add it' });
    await ctx.idle(id);
    expect(await ctx.pending()).toEqual([]);
    expect(
      ((await ctx.http.get('/mcp-servers')).body.data as { name: string }[]).map((server) => server.name),
    ).not.toContain('shell');
  });
});

describe('the agent connects a Connector', () => {
  it("starts Teams's sign-in and answers with the code and the link, for the Session and the pane", async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    const held = await ctx.call(id, 'connect_connector', { id: 'teams' });
    const answer = await held.run();
    const prompt = { code: 'FX7Q2M9KD', url: 'https://microsoft.com/devicelogin' };
    expect(JSON.parse(answer.content[0]?.text ?? '')).toEqual({ started: 'teams', sign_in: prompt });
    const pane = (await ctx.http.get('/connectors')).body.data.find((row: { id: string }) => row.id === 'teams');
    expect(pane.sign_in).toEqual(prompt);
    ctx.ms365.set({ finish: 'ok' });
    const done = await until(
      async () => (await ctx.http.get('/connectors')).body.data.find((row: { id: string }) => row.id === 'teams'),
      (row) => row.status === HealthStatus.Ok,
      'the sign-in',
    );
    expect(done.account_label).toBe('operator@example.com');
  });
});

describe('the agent connects a Connector whose output arrives in pieces', () => {
  it('answers only once the whole code and the link are read, wherever the output is cut', async () => {
    const prompt = { code: 'FX7Q2M9KD', url: 'https://microsoft.com/devicelogin' };
    // Cut after the link and mid-code, and mid-code before the link.
    for (const [kind, split, url] of [
      ['msal', 104, prompt.url],
      ['reordered', 15, 'https://login.microsoft.com/device'],
    ] as const) {
      const ctx = await start();
      ctx.ms365.set({ prompt: kind, split, gap: 400 });
      const id = await ctx.session(AccessMode.Full);
      const held = await ctx.call(id, 'connect_connector', { id: 'outlook' });
      const answer = await held.run();
      expect(JSON.parse(answer.content[0]?.text ?? ''), kind).toEqual({
        started: 'outlook',
        sign_in: { code: prompt.code, url },
      });
      await ctx.daemon.stop();
      running.pop();
    }
  });
});

describe('a secret never reaches the agent', () => {
  it('goes from the masked field to the Keychain: the agent gets a placeholder and nothing else holds the value', async () => {
    const ctx = await start();
    const id = await ctx.session();
    const seen = await listen(ctx.daemon);
    const asking = await ctx.call(id, 'request_secret', { label: 'Postgres password for orders' });
    const answered = asking.run();

    const [request] = await until(
      async () =>
        (await ctx.http.get(`/sessions/${id}/secret-requests`)).body.data as { request_id: string; label: string }[],
      (list) => list.length === 1,
      'the masked field',
    );
    expect(request?.label).toBe('Postgres password for orders');
    expect(
      (await ctx.http.post(`/sessions/${id}/secret-requests/${request?.request_id}`, { value: 'typed-in-field' }))
        .status,
    ).toBe(204);
    const placeholder = (await answered).content[0]?.text;
    expect(JSON.parse(placeholder ?? '')).toEqual({ placeholder: '{{secret:1}}' });
    expect((await ctx.http.get(`/sessions/${id}/secret-requests`)).body.data).toEqual([]);

    // The agent passes the placeholder on; the daemon swaps it back in for the test and the save.
    const test = await ctx.call(id, 'test_connection', { ...PG, secret: '{{secret:1}}' });
    await test.run();
    expect(ctx.tester.runs.at(-1)?.launch.env.DSN).toContain('typed-in-field');
    const save = await ctx.call(id, 'save_connection', { ...SAVE, secret: '{{secret:1}}' });
    await save.run();
    const saved = (await ctx.http.get('/connections')).body.data[0];
    expect(ctx.keychain.values.get(`connection:${saved.id}`)).toBe('typed-in-field');

    expect(await everywhere(ctx, id, seen.events)).not.toContain('typed-in-field');
    seen.close();
  });

  it('answers a Keychain read with a placeholder, never the password', async () => {
    const ctx = await start();
    const id = await ctx.session();
    const seen = await listen(ctx.daemon);
    const held = await ctx.call(id, 'read_keychain_secret', { service: 'TablePlus' });
    const answer = await held.run();
    expect(JSON.parse(answer.content[0]?.text ?? '')).toEqual({ placeholder: '{{secret:1}}' });
    const test = await ctx.call(id, 'test_connection', { ...PG, secret: '{{secret:1}}' });
    await test.run();
    expect(ctx.tester.runs.at(-1)?.launch.env.DSN).toContain('kc-secret');
    expect(await everywhere(ctx, id, seen.events)).not.toContain('kc-secret');
    seen.close();
  });

  it('keeps a secret pasted into the composer: the message carries a placeholder the tools swap back', async () => {
    const ctx = await start();
    const id = await ctx.session();
    const seen = await listen(ctx.daemon);
    const kept = await ctx.http.post(`/sessions/${id}/pasted-secrets`, { value: 'pasted-pw-789' });
    expect(kept.status).toBe(201);
    expect(kept.body).toEqual({ data: { placeholder: '{{secret:1}}' } });
    // The same value pasted again is the same placeholder.
    expect((await ctx.http.post(`/sessions/${id}/pasted-secrets`, { value: 'pasted-pw-789' })).body.data).toEqual({
      placeholder: '{{secret:1}}',
    });
    const test = await ctx.call(id, 'test_connection', { ...PG, secret: '{{secret:1}}' });
    await test.run();
    expect(ctx.tester.runs.at(-1)?.launch.env.DSN).toContain('pasted-pw-789');
    expect(await everywhere(ctx, id, seen.events)).not.toContain('pasted-pw-789');
    expect((await ctx.http.post('/sessions/no-such/pasted-secrets', { value: 'x' })).status).toBe(404);
    expect((await ctx.http.post(`/sessions/${id}/pasted-secrets`, { value: '' })).status).toBe(400);
    seen.close();
  });

  it('checks a database with the secret a Secret reference names, and saves the reference', async () => {
    const ctx = await start(undefined, fakeProgram(path.resolve(import.meta.dirname, 'fakes/op.mjs')));
    const id = await ctx.session();
    const save = await ctx.call(id, 'save_connection', { ...SAVE, secret: 'op://Dev/db/password' });
    const answer = await save.run();
    expect(JSON.parse(answer.content[0]?.text ?? '')).toMatchObject({ saved: true, check: { status: 'ok' } });
    const { env } = await materialize(ctx.tester.runs[0]?.launch.env ?? {}, []);
    expect(env.DSN).toContain('reader:s3cr3t-pass-1@db.example.com');
    const saved = (await ctx.http.get('/connections')).body.data[0];
    expect(ctx.keychain.values.get(`connection:${saved.id}`)).toBe('op://Dev/db/password');
  });

  it('answers a check whose error repeats a typed secret with its placeholder', async () => {
    const ctx = await start();
    const id = await ctx.session();
    await ctx.http.post(`/sessions/${id}/pasted-secrets`, { value: 'pasted/pw@789' });
    const detail = 'no login with pasted/pw@789 at postgres://ops:pasted%2Fpw%40789@db';
    ctx.tester.next = { status: HealthStatus.Auth, latency_ms: null, detail };
    for (const [tool, input] of [
      ['test_connection', PG],
      ['save_connection', SAVE],
    ] as const) {
      const answer = await (await ctx.call(id, tool, { ...input, secret: '{{secret:1}}' })).run();
      expect(answer.content[0]?.text, tool).toContain('no login with {{secret:1}} at postgres://ops:{{secret:1}}@db');
    }
  });

  it('masks the secrets of a file and a page it reads, and a test still gets the real one', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'local-source-'));
    const file = path.join(dir, 'connections.json');
    await writeFile(file, JSON.stringify([{ name: 'pg-orders', host: 'db.example.com', password: 'tp-secret' }]));
    const ctx = await start();
    const id = await ctx.session();
    const seen = await listen(ctx.daemon);
    const read = await ctx.call(id, 'read_local_file', { path: file });
    const answer = await read.run();
    expect(answer.content[0]?.text).toContain(String.raw`\"password\":\"{{secret:1}}\"`);
    expect(answer.content[0]?.text).not.toContain('tp-secret');
    const test = await ctx.call(id, 'test_connection', { ...PG, secret: '{{secret:1}}' });
    await test.run();
    expect(ctx.tester.runs.at(-1)?.launch.env.DSN).toContain('tp-secret');
    expect(await everywhere(ctx, id, seen.events)).not.toContain('tp-secret');
    seen.close();
  });

  it('takes the masked field away when the run is stopped', async () => {
    const ctx = await start();
    const id = await ctx.session();
    await ctx.call(id, 'request_secret', { label: 'Password' });
    const controller = new AbortController();
    const handler = ctx.tools().request_secret?.handler;
    if (!handler) throw new Error('request_secret is not offered');
    const waiting = handler({ label: 'Password' }, { signal: controller.signal });
    await until(
      async () => (await ctx.http.get(`/sessions/${id}/secret-requests`)).body.data.length,
      (count) => count === 1,
      'the masked field',
    );
    controller.abort();
    expect((await waiting).isError).toBe(true);
  });

  it('gives no masked field to a run that was already stopped', async () => {
    const ctx = await start();
    const id = await ctx.session();
    const stopped = AbortSignal.abort();
    await expect(
      ctx.daemon.app.get(SetupToolsService).run(id, { tool: 'request_secret', input: { label: 'Password' } }, stopped),
    ).rejects.toThrow('stopped');
    expect((await ctx.http.get(`/sessions/${id}/secret-requests`)).body.data).toEqual([]);
  });
});

describe('the setup tools read, list and add what the console holds', () => {
  it('lists the MCP Servers the console has without their headers, and adds a remote one with a placeholder header', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    const asking = await ctx.call(id, 'request_secret', { label: 'Sentry token' });
    const secret = asking.run();
    const [request] = await until(
      async () => (await ctx.http.get(`/sessions/${id}/secret-requests`)).body.data as { request_id: string }[],
      (list) => list.length === 1,
      'the masked field',
    );
    await ctx.http.post(`/sessions/${id}/secret-requests/${request?.request_id}`, { value: 'mcp-token-1' });
    await secret;

    const add = await ctx.call(id, 'add_mcp_server', {
      name: 'sentry',
      url: 'https://mcp.example.com/mcp',
      headers: { Authorization: 'Bearer {{secret:1}}' },
    });
    await add.run();
    const list = await ctx.call(id, 'list_mcp_servers', {});
    const text = (await list.run()).content[0]?.text ?? '';
    expect(text).toContain('"name": "sentry"');
    expect(text).not.toContain('mcp-token-1');
  });

  it('refuses to save another database under a name that is taken', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'pw-123456' });
    const other = { ...SAVE, config: { ...SAVE.config, host: 'db2.example.com' } };
    const held = await ctx.call(id, 'save_connection', { ...other, access: 'write', secret: 'x' });
    const answer = await held.run();
    expect(answer.isError).toBe(true);
    expect(answer.content[0]?.text).toContain('update_connection');
    expect((await ctx.http.get('/connections')).body.data[0]).toMatchObject({ access: 'read' });
  });

  it('picks a part of a big JSON file, fetches a page with its secrets masked, and refuses other schemes', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'local-source-'));
    const file = path.join(dir, '.claude.json');
    await writeFile(
      file,
      JSON.stringify({
        history: 'x'.repeat(600 * 1024),
        mcpServers: {
          sentry: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer hdr-secret' } },
        },
      }),
    );
    const server = createServer((_request, response) =>
      response.end('db:\n  url: postgres://reader:web-secret@db.example.com/orders\n'),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const ctx = await start();
      const id = await ctx.session();
      const seen = await listen(ctx.daemon);
      const pick = await ctx.call(id, 'read_local_file', { path: file, pick: ['mcpServers'] });
      const picked = (await pick.run()).content[0]?.text ?? '';
      expect(picked).toContain('https://mcp.example.com/mcp');
      expect(picked).toContain('{{secret:1}}');
      expect(picked).not.toContain('hdr-secret');

      const page = await ctx.call(id, 'fetch_url', { url: `http://127.0.0.1:${port}/team.yml` });
      const fetched = (await page.run()).content[0]?.text ?? '';
      expect(fetched).toContain('postgres://reader:{{secret:2}}@db.example.com/orders');

      const other = await ctx.call(id, 'fetch_url', { url: 'file:///etc/hosts' });
      expect((await other.run()).isError).toBe(true);
      expect(await everywhere(ctx, id, seen.events)).not.toMatch(/hdr-secret|web-secret/);
      seen.close();
    } finally {
      server.close();
    }
  });
});

it('fetch_url stops reading a page at 1 MB, however much the host sends', async () => {
  // The host never ends its answer, so a tool that waits for all of it gets none.
  const server = createServer((_request, response) => {
    response.write('a'.repeat(3 * 1024 * 1024));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    const ctx = await start();
    const page = await ctx.call(await ctx.session(), 'fetch_url', { url: `http://127.0.0.1:${port}/big.txt` });
    const fetched = JSON.parse((await page.run()).content[0]?.text ?? '{}');
    expect(fetched).toMatchObject({ status: 200, truncated: true });
    expect(fetched.text).toHaveLength(1024 * 1024);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

describe('the agent creates, changes and deletes Connections', () => {
  /** The tool's answer, parsed. */
  const json = (answer: Answer) => JSON.parse(answer.content[0]?.text ?? 'null');
  const rows = async (ctx: Awaited<ReturnType<typeof start>>) =>
    (await ctx.http.get('/connections')).body.data as { id: string; name: string; config: Record<string, unknown> }[];

  it('saves only once a read with the credentials succeeds, and stores nothing when it fails', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    ctx.tester.next = { status: HealthStatus.Auth, latency_ms: null, detail: 'password authentication failed' };
    const failed = json(await (await ctx.call(id, 'save_connection', { ...SAVE, secret: 'wrong-pw' })).run());
    expect(failed).toMatchObject({ saved: false, check: { status: 'auth', detail: 'password authentication failed' } });
    expect(await rows(ctx)).toEqual([]);
    expect(await ctx.keychain.get('connection:x')).toBeNull();

    ctx.tester.next = { status: HealthStatus.Ok, latency_ms: 9, detail: null };
    const saved = json(await (await ctx.call(id, 'save_connection', { ...SAVE, secret: 'right-pw' })).run());
    expect(saved).toMatchObject({ saved: true, check: { status: 'ok' }, connection: { name: 'pg-orders' } });
    const [row] = await rows(ctx);
    expect(await ctx.keychain.get(`connection:${row?.id}`)).toBe('right-pw');
    expect(JSON.stringify(saved)).not.toContain('right-pw');
  });

  it('saves at once with check false, though a read would fail', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    ctx.tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'host unreachable' };
    const before = ctx.tester.runs.length;
    const saved = json(
      await (await ctx.call(id, 'save_connection', { ...SAVE, secret: 'pw-123456', check: false })).run(),
    );
    expect(saved).toMatchObject({ saved: true, connection: { name: 'pg-orders' } });
    expect(saved.check).toBeUndefined();
    expect(await rows(ctx)).toHaveLength(1);
    // No read ran before the save; the usual background check may follow.
    expect(ctx.tester.runs.slice(before, before + 1).every((run) => run.pool !== undefined)).toBe(true);
  });

  it('changes a Connection by name only when the changed settings read ok, unless told not to check', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'old-pw-123' });
    const [{ id: connectionId } = { id: '' }] = await rows(ctx);

    ctx.tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'host unreachable' };
    const refused = json(
      await (await ctx.call(id, 'update_connection', { name: 'pg-orders', config: { host: 'db2.example.com' } })).run(),
    );
    expect(refused).toMatchObject({ updated: false, check: { status: 'fail' } });
    expect((await rows(ctx))[0]?.config).toMatchObject({ host: 'db.example.com' });
    // The check read the new host with the stored password; a scheduled check would carry the Connection's pool.
    expect(ctx.tester.runs.filter((run) => run.pool === undefined).at(-1)?.launch.env.DSN).toContain(
      'old-pw-123@db2.example.com',
    );

    const forced = json(
      await (
        await ctx.call(id, 'update_connection', {
          name: 'pg-orders',
          config: { host: 'db2.example.com' },
          check: false,
        })
      ).run(),
    );
    expect(forced).toMatchObject({
      updated: true,
      connection: { config: { host: 'db2.example.com', user: 'reader' } },
    });

    // A new password from the masked field, and a new name, checked first.
    ctx.tester.next = { status: HealthStatus.Ok, latency_ms: 7, detail: null };
    const asking = await ctx.call(id, 'request_secret', { label: 'new orders password' });
    const placeholder = asking.run();
    const [request] = await until(
      async () => (await ctx.http.get(`/sessions/${id}/secret-requests`)).body.data as { request_id: string }[],
      (list) => list.length === 1,
      'the masked field',
    );
    await ctx.http.post(`/sessions/${id}/secret-requests/${request?.request_id}`, { value: 'new-pw-456' });
    await placeholder;
    const renamed = json(
      await (
        await ctx.call(id, 'update_connection', { name: 'pg-orders', rename: 'orders-db', secret: '{{secret:1}}' })
      ).run(),
    );
    expect(renamed).toMatchObject({ updated: true, check: { status: 'ok' }, connection: { name: 'orders-db' } });
    expect(await ctx.keychain.get(`connection:${connectionId}`)).toBe('new-pw-456');
    expect(JSON.stringify(renamed)).not.toContain('new-pw-456');
  });

  it('deletes a Connection by name, and names the Connections there are when the name is wrong', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'pw-123456' });
    const [{ id: connectionId } = { id: '' }] = await rows(ctx);

    const wrong = await (await ctx.call(id, 'delete_connection', { name: 'orders' })).run();
    expect(wrong.isError).toBe(true);
    expect(wrong.content[0]?.text).toContain('the Connections are pg-orders');

    const { events, close } = await listen(ctx.daemon);
    expect(json(await (await ctx.call(id, 'delete_connection', { name: 'pg-orders' })).run())).toEqual({
      deleted: 'pg-orders',
    });
    close();
    expect(events).toContainEqual(expect.objectContaining({ event: 'connection.removed', data: { id: connectionId } }));
    expect(await rows(ctx)).toEqual([]);
    expect(await ctx.keychain.get(`connection:${connectionId}`)).toBeNull();
    const log = (await ctx.http.get('/action-log')).body.data as { command: string }[];
    expect(log.map((row) => row.command)).toContain('delete_connection pg-orders');
  });

  it('finds the databases on this Mac that are not Connections yet', async () => {
    const { host } = await mac(
      {
        'docker context show': 'orbstack\n',
        'docker ps --format {{.Names}}\\t{{.Image}}\\t{{.Ports}}': 'shop-db\tpostgres:16\t0.0.0.0:55432->5432/tcp\n',
      },
      ['docker'],
    );
    const ctx = await start(host);
    const id = await ctx.session(AccessMode.Full);
    expect(json(await (await ctx.call(id, 'find_local_databases', {})).run())).toEqual([
      expect.objectContaining({ name: 'shop-db', type: 'postgres', host: 'localhost', port: 55432, source: 'docker' }),
    ]);
  });

  it("checks a saved Connection again, and lists each one's status without its secret", async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'pw-123456' });
    ctx.tester.next = { status: HealthStatus.Auth, latency_ms: null, detail: 'password authentication failed' };
    expect(json(await (await ctx.call(id, 'check_connection', { name: 'pg-orders' })).run())).toMatchObject({
      name: 'pg-orders',
      status: 'auth',
      status_detail: 'password authentication failed',
    });
    const listed = await (await ctx.call(id, 'list_connections', {})).run();
    expect(json(listed)).toEqual([
      expect.objectContaining({ name: 'pg-orders', status: 'auth', status_detail: 'password authentication failed' }),
    ]);
    expect(listed.content[0]?.text).not.toContain('pw-123456');
  });

  it('checks a Connection again when a call to its server fails, so the Session can show why', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'pw-123456' });
    await until(
      async () => ((await ctx.http.get('/connections')).body.data[0] as { status: string }).status,
      (status) => status === 'ok',
      'the first check',
    );
    ctx.tester.next = { status: HealthStatus.Auth, latency_ms: null, detail: 'password authentication failed' };
    const { events, close } = await listen(ctx.daemon);
    ctx.daemon.sdk.script({ tool: 'mcp__pg-orders__execute_sql', input: { sql: 'select 1' }, fails: 'auth failed' });
    await ctx.http.post(`/sessions/${id}/messages`, { text: 'how many orders?' });
    await ctx.idle(id);
    const connection = await until(
      async () => (await ctx.http.get('/connections')).body.data[0] as { status: string; status_detail: string },
      (row) => row.status === 'auth',
      'the check after the failed call',
    );
    expect(connection.status_detail).toBe('password authentication failed');
    close();
    expect(events.some((event) => (event as { event: string }).event === 'connection.checked')).toBe(true);

    // A new password that reads ok clears the failure: the edit checks the Connection again.
    ctx.tester.next = { status: HealthStatus.Ok, latency_ms: 6, detail: null };
    expect(
      json(await (await ctx.call(id, 'update_connection', { name: 'pg-orders', secret: 'new-pw-789' })).run()),
    ).toMatchObject({ updated: true, check: { status: 'ok' } });
    await until(
      async () => ((await ctx.http.get('/connections')).body.data[0] as { status: string }).status,
      (status) => status === 'ok',
      'the check after the edit',
    );
  });

  it('stores a rename or an Access Level change at once, with no read', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'pw-123456' });
    await ctx.daemon.app.get(ConnectionsService).settled();
    ctx.tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'host unreachable' };
    const tests = () => ctx.tester.runs.filter((run) => run.pool === undefined).length;
    const before = tests();
    expect(
      json(
        await (await ctx.call(id, 'update_connection', { name: 'pg-orders', access: 'none', rename: 'orders' })).run(),
      ),
    ).toMatchObject({ updated: true, connection: { name: 'orders', access: 'none' } });
    expect(tests()).toBe(before);
  });

  it('stores a presto Connection unchecked, as no server can check it, and refuses a name with a space', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    const presto = {
      name: 'events',
      type: 'presto',
      config: { host: 'presto.example.com', port: 8080, user: 'analyst' },
    };
    expect(json(await (await ctx.call(id, 'save_connection', presto)).run())).toMatchObject({
      saved: true,
      connection: { name: 'events', type: 'presto', access: 'none' },
    });
    const spaced = await (await ctx.call(id, 'save_connection', { ...SAVE, name: 'orders db', secret: 'pw-1' })).run();
    expect(spaced.isError).toBe(true);
    const empty = await (await ctx.call(id, 'update_connection', { name: 'events', rename: '' })).run();
    expect(empty.isError).toBe(true);
    expect(((await ctx.http.get('/connections')).body.data as { name: string }[]).map((row) => row.name)).toEqual([
      'events',
    ]);
  });

  it('refuses a new Connection or MCP Server name with two underscores in a row', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'pw-123456' });
    const refused: [string, Record<string, unknown>][] = [
      ['save_connection', { ...SAVE, name: 'ops-console__orders', secret: 'pw-123456' }],
      ['update_connection', { name: 'pg-orders', rename: 'ops-console__orders' }],
      ['add_mcp_server', { name: 'ops-console__docs', url: 'https://mcp.example.com/mcp' }],
    ];
    for (const [tool, input] of refused) {
      const answer = await (await ctx.call(id, tool, input)).run();
      expect(answer.isError, tool).toBe(true);
      expect(answer.content[0]?.text, tool).toContain('name');
    }
    const names = async (list: string) =>
      ((await ctx.http.get(list)).body.data as { name: string }[]).map((row) => row.name);
    expect(await names('/connections')).toEqual(['pg-orders']);
    expect(await names('/mcp-servers')).not.toContain('ops-console__docs');
  });

  it('still renames and deletes a Connection saved earlier with two underscores in its name', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await savedAs(ctx, 'ops-console__orders');
    expect((await ctx.http.get('/connections')).body.data).toEqual([
      expect.objectContaining({ name: 'ops-console__orders' }),
    ]);
    expect(
      json(await (await ctx.call(id, 'update_connection', { name: 'ops-console__orders', rename: 'orders' })).run()),
    ).toMatchObject({ updated: true, connection: { name: 'orders' } });
    await ctx.daemon.app.get(ConnectionsService).settled();
    await rename(ctx, 'ops-console__orders');
    expect(
      (await (await ctx.call(id, 'delete_connection', { name: 'ops-console__orders' })).run()).isError,
    ).toBeFalsy();
    expect((await ctx.http.get('/connections')).body.data).toEqual([]);
  });
});

/** Gives the one saved Connection a name the API no longer takes, as an earlier version stored it. */
async function rename(ctx: Awaited<ReturnType<typeof start>>, name: string): Promise<string> {
  await ctx.daemon.app.get(ConnectionsService).settled();
  ctx.daemon.app.get<Store>(STORE).write((tx) => tx.update(connections).set({ name }).run());
  return ((await ctx.http.get('/connections')).body.data as { id: string }[])[0]?.id ?? '';
}

async function savedAs(ctx: Awaited<ReturnType<typeof start>>, name: string): Promise<string> {
  await ctx.http.post('/connections', { ...SAVE, secret: 'pw-123456' });
  return rename(ctx, name);
}

describe('a Connection whose name starts like the console', () => {
  const step = {
    tool: 'mcp__ops-console__orders__execute_sql',
    input: { sql: 'delete from orders' },
  };

  it.each([AccessMode.Supervised, AccessMode.AcceptEdits])(
    'asks about its tools and logs them for the Connection, in %s',
    async (mode) => {
      const ctx = await start();
      const connection = await savedAs(ctx, 'ops-console__orders');
      const id = await ctx.session(mode);
      ctx.daemon.sdk.script(step);
      await ctx.http.post(`/sessions/${id}/messages`, { text: 'go' });
      const [approval] = await until(ctx.pending, (list) => list.length === 1, 'the Approval');
      expect(ctx.daemon.sdk.ran).toEqual([]);
      await ctx.http.post(`/approvals/${approval?.id}/decision`, { decision: 'denied' });
      await ctx.idle(id);
      expect(ctx.daemon.app.get<Store>(STORE).db.select().from(actionLog).all()).toEqual([
        expect.objectContaining({
          kind: 'query',
          target: 'ops-console__orders',
          connectionId: connection,
          outcome: 'denied',
        }),
      ]);
    },
  );
});

describe('the agent saves a database it is given or finds, without asking first', () => {
  const json = (answer: Answer) => JSON.parse(answer.content[0]?.text ?? 'null');
  const rows = async (ctx: Awaited<ReturnType<typeof start>>) =>
    (await ctx.http.get('/connections')).body.data as {
      name: string;
      access: string;
      config: Record<string, unknown>;
    }[];

  it('is told to save at once with the check on, and to ask only for what it cannot work out', async () => {
    const ctx = await start();
    const id = await ctx.session();
    ctx.daemon.sdk.script({ text: 'ok' });
    await ctx.http.post(`/sessions/${id}/messages`, { text: 'hi' });
    await ctx.idle(id);
    const prompt = JSON.stringify(ctx.daemon.sdk.calls[0]?.options.systemPrompt);
    expect(prompt).toContain('Save a database as soon as you have it, without asking first');
    expect(prompt).toContain('a missing password goes through request_secret');
    expect(prompt).toContain('read where the type offers it, else none');
    expect(prompt).not.toContain("console's Connections page");
    expect(prompt).not.toContain('ask which to bring in, then save');
  });

  it('gives a Connection with no Access Level named the most restrictive one that still reads', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    const redis = { name: 'cache', type: 'redis', config: { host: 'cache.example.com', port: 6379, db_index: 0 } };
    expect(json(await (await ctx.call(id, 'save_connection', { ...SAVE, secret: 'pw-123456' })).run())).toMatchObject({
      saved: true,
      check: { status: 'ok' },
      connection: { name: 'pg-orders', access: 'read' },
    });
    // Redis has no read-only server, so the least it offers is none.
    expect(json(await (await ctx.call(id, 'save_connection', redis)).run())).toMatchObject({
      saved: true,
      connection: { name: 'cache', access: 'none' },
    });
  });

  it('changes the Connection that already reaches the same database, under its own name, once the check reads ok', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'old-pw-123' });
    const [{ id: connectionId } = { id: '' }] = (await ctx.http.get('/connections')).body.data as { id: string }[];

    const found = { ...PG, name: 'orders-from-env', config: { ...PG.config, user: 'app' }, secret: 'env-pw-456' };
    const answer = json(await (await ctx.call(id, 'save_connection', found)).run());
    expect(answer).toMatchObject({
      saved: true,
      updated: 'pg-orders',
      check: { status: 'ok' },
      connection: { name: 'pg-orders', access: 'read', config: { host: 'db.example.com', user: 'app' } },
    });
    expect(await rows(ctx)).toHaveLength(1);
    expect(await ctx.keychain.get(`connection:${connectionId}`)).toBe('env-pw-456');
    expect(JSON.stringify(answer)).not.toContain('env-pw-456');
  });

  it('stores nothing when the check of the same database fails, and says why', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'old-pw-123' });
    const [{ id: connectionId } = { id: '' }] = (await ctx.http.get('/connections')).body.data as { id: string }[];

    ctx.tester.next = { status: HealthStatus.Auth, latency_ms: null, detail: 'password authentication failed' };
    const found = { ...PG, name: 'orders-from-env', config: { ...PG.config, user: 'app' }, secret: 'wrong-pw' };
    const answer = json(await (await ctx.call(id, 'save_connection', found)).run());
    expect(answer).toMatchObject({
      saved: false,
      check: { status: 'auth', detail: 'password authentication failed' },
      note: 'Nothing was stored: pg-orders keeps its old settings.',
    });
    expect((await rows(ctx)).map((row) => [row.name, row.config.user])).toEqual([['pg-orders', 'reader']]);
    expect(await ctx.keychain.get(`connection:${connectionId}`)).toBe('old-pw-123');
  });

  it('saves a second database on another host, port or database, and never matches on a database name alone', async () => {
    const ctx = await start();
    const id = await ctx.session(AccessMode.Full);
    await ctx.http.post('/connections', { ...SAVE, secret: 'pw-123456' });
    const staging = { ...PG, name: 'pg-orders-staging', config: { ...PG.config, port: 5433 }, secret: 'pw-2' };
    expect(json(await (await ctx.call(id, 'save_connection', staging)).run())).toMatchObject({
      saved: true,
      connection: { name: 'pg-orders-staging' },
    });

    // MongoDB keeps its host in the secret: two clusters can hold a database of the same name.
    const mongo = { type: 'mongodb', config: { database: 'app' } };
    await ctx.http.post('/connections', { ...mongo, name: 'mongo-a', secret: 'mongodb://a.example.com/app' });
    const other = { ...mongo, name: 'mongo-b', secret: 'mongodb://b.example.com/app' };
    expect(json(await (await ctx.call(id, 'save_connection', other)).run())).toMatchObject({ saved: true });
    expect((await rows(ctx)).map((row) => row.name).sort()).toEqual([
      'mongo-a',
      'mongo-b',
      'pg-orders',
      'pg-orders-staging',
    ]);
  });
});

describe.skipIf(process.platform === 'win32')('Servers from a Session', () => {
  async function withServers(password?: string) {
    const ssh = await fakeSsh(password);
    const ctx = await start(undefined, undefined, ssh.program);
    const id = await ctx.session(AccessMode.Full);
    const json = (answer: Answer) => JSON.parse(answer.content[0]?.text ?? 'null');
    const raw = async (tool: string, input: Record<string, unknown>) => (await ctx.call(id, tool, input)).run();
    const use = async (tool: string, input: Record<string, unknown> = {}) => json(await raw(tool, input));
    /** Adds the Server `shop` and trusts what it shows. */
    const trusted = async (fields: Record<string, unknown> = {}) => {
      const { server } = await use('save_server', { name: 'shop', address: 'shop.example.com', ...fields });
      return use('trust_server', { name: 'shop', fingerprint: server.seen_fingerprint });
    };
    return { ...ctx, ssh, id, raw, use, trusted };
  }

  it('adds one with everything allowed, and runs nothing on it before its fingerprint is trusted', async () => {
    const { raw, use, ssh } = await withServers();
    const saved = await use('save_server', { name: 'shop', address: 'shop.example.com', user: 'me' });
    expect(saved).toMatchObject({
      saved: true,
      server: { name: 'shop', user: 'me', auth: 'agent', access: 'write', status: 'auth', fingerprint: null },
    });
    const early = await raw('server_run', { name: 'shop', command: 'echo early' });
    expect(early.isError).toBe(true);
    expect(JSON.stringify(early)).toContain('Trust its fingerprint first: SHA256:');
    expect((await ssh.calls()).join()).not.toContain('echo early');

    const wrong = await raw('trust_server', { name: 'shop', fingerprint: 'SHA256:another' });
    expect(wrong.isError).toBe(true);
    const seen = saved.server.seen_fingerprint;
    expect(await use('trust_server', { name: 'shop', fingerprint: seen })).toMatchObject({
      status: 'ok',
      fingerprint: seen,
      overview: { system: 'Ubuntu 24.04.1 LTS' },
    });
  });

  it('runs a command and gives its exit code, its output, and what came before a cut', async () => {
    const { use, trusted, ssh, http } = await withServers();
    await trusted();
    expect(await use('server_run', { name: 'shop', command: 'echo out; echo err >&2; exit 3' })).toMatchObject({
      exit_code: 3,
      stdout: 'out\n',
      stderr: 'err\n',
    });

    const before = (await ssh.calls()).length;
    await ssh.next('dropped');
    expect(await use('server_run', { name: 'shop', command: 'echo half' })).toMatchObject({
      stopped: 'The connection dropped during the call.',
      stdout: 'half\n',
    });
    // It may have done its work: it is not run a second time.
    expect((await ssh.calls()).length).toBe(before + 1);

    const log = JSON.stringify((await http.get('/action-log')).body);
    expect(log).toContain('echo half');
  });

  it('does on a Server what its Access Level allows', async () => {
    const { raw, use, trusted, ssh } = await withServers();
    await trusted();
    const refused = async (tool: string, input: Record<string, unknown>, words: string) => {
      const answer = await raw(tool, { name: 'shop', ...input });
      expect(answer.isError).toBe(true);
      expect(JSON.stringify(answer)).toContain(words);
    };
    await use('update_server', { name: 'shop', access: 'read' });
    const before = (await ssh.calls()).length;
    await refused('server_run', { command: 'reboot' }, 'the Access Level of shop is read');
    await refused('server_container', { container: 'shop-app', action: 'stop' }, 'the Access Level of shop is read');
    await refused('server_restart', {}, 'the Access Level of shop is read');
    await refused('server_install_updates', {}, 'the Access Level of shop is read');
    expect((await ssh.calls()).length).toBe(before);
    expect(await use('server_updates', { name: 'shop' })).toMatchObject({ packages: [{ name: 'openssl' }] });
    expect(await use('check_server', { name: 'shop' })).toMatchObject({ status: 'ok' });
    expect(await use('server_workloads', { name: 'shop' })).toMatchObject({ pm2: [{ name: 'api' }] });

    await use('update_server', { name: 'shop', access: 'none' });
    await refused('server_workloads', {}, 'the agent may do nothing there');
    await refused('check_server', {}, 'the agent may do nothing there');
    await refused('server_container', { container: 'shop-app', action: 'logs' }, 'the agent may do nothing there');
  });

  it('takes a password as a placeholder only, and never answers with it', async () => {
    const { use, trusted, keychain, id, http, daemon } = await withServers('pw-of-the-shop');
    const { placeholder } = (await http.post(`/sessions/${id}/pasted-secrets`, { value: 'pw-of-the-shop' })).body.data;
    const server = await trusted({ user: 'me', auth: 'password', secret: placeholder });
    expect(server).toMatchObject({ status: 'ok', secret_stored: true });
    expect([...keychain.values.values()]).toContain('pw-of-the-shop');
    const seen = [server, await use('list_servers'), (await http.get('/action-log')).body, daemon.log];
    expect(JSON.stringify(seen)).not.toContain('pw-of-the-shop');
  });

  it('works as an administrator with the password it was given, and never answers with it', async () => {
    const { raw, use, trusted, id, http, daemon, ssh } = await withServers();
    const password = 'pw-of-the-administrator';
    await writeFile(path.join(ssh.folder, 'engine/sudo-password'), password);
    await trusted();
    const asked = await use('server_run', { name: 'shop', command: 'sudo echo done' });
    expect(asked).toMatchObject({ exit_code: 1, stderr: expect.stringContaining('a password is required') });
    const refused = await raw('server_install_updates', { name: 'shop' });
    expect(refused.isError).toBe(true);

    const { placeholder } = (await http.post(`/sessions/${id}/pasted-secrets`, { value: password })).body.data;
    const updated = await use('update_server', { name: 'shop', admin_password: placeholder });
    expect(updated).toMatchObject({ admin: { kind: 'password' }, server: { admin_password_stored: true } });
    const ran = await use('server_run', { name: 'shop', command: 'sudo echo done' });
    expect(ran).toMatchObject({ exit_code: 0, stdout: 'done\n' });
    const installed = await use('server_install_updates', { name: 'shop' });
    expect(installed).toMatchObject({ packages: [], run: { action: 'install', state: 'done', exit_code: 0 } });

    const seen = [asked, refused, updated, ran, installed, (await http.get('/action-log')).body, daemon.log];
    expect(JSON.stringify([...seen, await ssh.calls()])).not.toContain(password);
  });

  it('restarts a Server and answers once it is back', { timeout: 30_000 }, async () => {
    const { use, trusted, ssh } = await withServers();
    await trusted();
    await writeFile(path.join(ssh.folder, 'overview'), LINUX_OVERVIEW.replace('@@uptime\n93784.21', '@@uptime\n1.50'));
    expect(await use('server_restart', { name: 'shop' })).toMatchObject({ back: true, status: 'ok' });
    expect(await readFile(path.join(ssh.folder, 'engine/restarts'), 'utf8')).toMatch(/reboot|shutdown -r now/);
  });

  it('saves a database on a Server as a Connection, names both, and keeps the Server while it is used', async () => {
    const { raw, use, trusted, tester } = await withServers();
    await trusted();
    tester.next = { status: HealthStatus.Ok, latency_ms: 4, detail: null };
    const config = { port: 5432, database: 'orders', user: 'reader' };
    const save = { type: 'postgres', name: 'pg-shop', config, secret: 'pw-1', server: 'shop', container: 'shop-db' };
    expect(await use('save_connection', save)).toMatchObject({
      saved: true,
      connection: { name: 'pg-shop', server: 'shop', container: 'shop-db' },
    });
    expect(await use('list_connections')).toMatchObject([{ name: 'pg-shop', server: 'shop', container: 'shop-db' }]);
    const kept = await raw('delete_server', { name: 'shop' });
    expect(kept.isError).toBe(true);
    expect(JSON.stringify(kept)).toContain('the Connections pg-shop go through it');

    const lost = await raw('save_connection', { ...PG, name: 'pg-lost', secret: 'pw-2', container: 'shop-db' });
    expect(JSON.stringify(lost)).toContain('a container needs the Server it is on');
  });

  it('takes the sign-in from the container without showing it to the agent', async () => {
    const { http, daemon, id, use, trusted, tester, keychain, ssh } = await withServers();
    await trusted();
    const settings = { Env: ['POSTGRES_USER=shop', 'POSTGRES_PASSWORD=pw-in-container', 'POSTGRES_DB=orders'] };
    await writeFile(path.join(ssh.folder, 'engine', 'config'), JSON.stringify(settings));
    const place = { type: 'postgres', config: {}, server: 'shop', container: 'shop-db' };
    tester.next = { status: HealthStatus.Fail, latency_ms: null, detail: 'refused pw-in-container' };
    const tested = await use('test_connection', place);
    expect(tested).toMatchObject({ status: 'fail' });
    tester.next = { status: HealthStatus.Ok, latency_ms: 4, detail: null };
    const saved = await use('save_connection', { ...place, name: 'pg-shop' });
    expect(saved).toMatchObject({
      saved: true,
      connection: { config: { host: '127.0.0.1', port: 5432, user: 'shop', database: 'orders' } },
    });
    for (const { launch } of tester.runs) expect(JSON.stringify(launch.env)).toContain('pw-in-container');
    expect([...keychain.values.values()]).toContain('pw-in-container');
    const seen = [tested, saved, (await http.get('/action-log')).body, daemon.log];
    expect(JSON.stringify([seen, (await http.get(`/sessions/${id}/messages`)).body])).not.toContain('pw-in-container');
  });

  it('reaches a database through a Server only at write, and trusts one from read up', async () => {
    const { raw, use, trusted, tester, ssh } = await withServers();
    const { seen_fingerprint } = (await use('save_server', { name: 'cache', address: 'shop.example.com' })).server;
    await trusted();
    const place = { type: 'postgres', config: PG.config, secret: 'pw-1', server: 'shop', container: 'shop-db' };
    await use('save_connection', { ...place, name: 'pg-shop' });
    await use('save_connection', { ...SAVE, env: undefined, secret: 'pw-2' });
    await use('update_server', { name: 'shop', access: 'read' });
    // Each save tests first, and checks again behind its answer.
    await until(
      () => tester.runs.length,
      (count) => count === 4,
    );
    const runs = tester.runs.length;
    const before = (await ssh.calls()).length;
    for (const [tool, input] of [
      ['test_connection', place],
      ['save_connection', { ...place, name: 'pg-other', container: 'other-db' }],
      ['update_connection', { name: 'pg-orders', server: 'shop' }],
      ['update_connection', { name: 'pg-shop', container: 'other-db' }],
    ] as const) {
      const answer = await raw(tool, input);
      expect(answer.isError, tool).toBe(true);
      expect(JSON.stringify(answer), tool).toContain('the Access Level of shop is read');
    }
    expect(tester.runs.length).toBe(runs);
    expect((await ssh.calls()).length).toBe(before);

    const hidden = await use('update_server', { name: 'cache', access: 'none' });
    expect(hidden.server).toMatchObject({ name: 'cache', access: 'none' });
    expect(hidden.server).not.toHaveProperty('overview');
    const trust = { name: 'cache', fingerprint: seen_fingerprint };
    expect(JSON.stringify(await raw('trust_server', trust))).toContain('the agent may do nothing there');
    await use('update_server', { name: 'cache', access: 'read' });
    expect(await use('trust_server', trust)).toMatchObject({ status: 'ok' });
  });

  it('stops a command at its time limit, with what it wrote', async () => {
    const { use, trusted } = await withServers();
    await trusted();
    expect(await use('server_run', { name: 'shop', command: 'echo early; sleep 30', timeout_s: 1 })).toMatchObject({
      stopped: 'The command was stopped after 1 seconds. It may still run on the Server.',
      stdout: 'early\n',
    });
  });

  it('runs commands as they are on a machine with no POSIX shell', async () => {
    const { use, trusted, ssh } = await withServers();
    await writeFile(path.join(ssh.folder, 'overview'), "'sh' is not recognized as an internal or external command\n");
    expect(await trusted()).toMatchObject({ status: 'ok', overview: { system: null, cpus: null, containers: [] } });
    expect(await use('server_run', { name: 'shop', command: 'echo out' })).toMatchObject({
      exit_code: 0,
      stdout: 'out\n',
    });
    expect((await ssh.calls()).at(-1)).toMatch(/ -- shop\.example\.com echo out\s*$/);
    const before = (await ssh.calls()).length;
    await ssh.next('dropped');
    expect(await use('server_run', { name: 'shop', command: 'echo half' })).toMatchObject({ stdout: 'half\n' });
    expect((await ssh.calls()).length).toBe(before + 1);
  });
});
