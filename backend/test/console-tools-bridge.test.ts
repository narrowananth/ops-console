import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { DynamicModule } from '@nestjs/common';
import { AccessMode, Agent, InteractionMode, Model, PrAction, ReviewVerdict } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleRelay } from '../src/accounts/console-relay';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { CONSOLE_BRIDGE_ENV } from '../src/agent/console-tools-bridge';
import { AgentRuntime } from '../src/agent/runtime';
import { SessionsService } from '../src/agent/sessions.service';
import { BrowserModule } from '../src/browser/browser.module';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ProcessesModule } from '../src/processes/processes.module';
import { ProcessesService } from '../src/processes/processes.service';
import { ReposModule } from '../src/repos/repos.module';
import { forgetSecrets, rememberSecret } from '../src/secrets/secret-values';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, converse, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir, writeProgram } from './helpers';
import { node, writeFixtures } from './process-fixtures';

const BACKEND = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(BACKEND, 'test', 'fakes', 'codex-app-server.mjs');
/** The bridge from source, as `ops-console console-mcp` runs it built. */
const BRIDGE = {
  command: process.execPath,
  args: [
    path.join(BACKEND, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    '--tsconfig',
    path.join(BACKEND, 'tsconfig.json'),
    path.join(BACKEND, 'src', 'console-mcp.ts'),
  ],
};
const LAUNCHER = '/usr/local/bin/ops-console';

type Logged = {
  start?: { args: string[]; toolsKey: string | null };
  method?: string;
  params?: { config?: { mcp_servers?: Record<string, unknown> } };
  mcpTools?: object[];
  mcpResult?: { content: { text?: string }[]; isError?: boolean } | null;
  mcpError?: string | null;
};

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  vi.unstubAllEnvs();
  forgetSecrets();
});

/** A daemon with a Claude account and a signed-in ChatGPT account, the browser and process tools, and the fake Codex. */
async function start(workspace: DynamicModule[] = []) {
  const state = await tempDir('ops-console-bridge-');
  const daemon = await startAgentDaemon({
    fixtureKinds: workspace.length === 0,
    codex: { command: process.execPath, args: [FAKE, state] },
    consoleToolsBridge: BRIDGE,
    modules: [BrowserModule.forRoot({ chromePath: '/nonexistent/chrome' }), ProcessesModule.forRoot(), ...workspace],
  });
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
  const log = async (): Promise<Logged[]> =>
    (await readFile(path.join(state, 'log.jsonl'), 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  return {
    daemon,
    script: (turns: object[][]) => writeFile(path.join(state, 'script.json'), JSON.stringify({ turns })),
    log,
    starts: async () => (await log()).flatMap((one) => (one.start ? [one.start] : [])),
    /** The MCP servers each `thread/start` or `thread/resume` named, in order. */
    servers: async () =>
      (await log()).flatMap((one) =>
        one.method === 'thread/start' || one.method === 'thread/resume' ? [one.params?.config?.mcp_servers ?? {}] : [],
      ),
    codexSession: () => daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Supervised }),
  };
}

const call = (tool: string, args: object, list = false) => ({
  mcp: { server: 'ops-console', tool, arguments: args, ...(list ? { list } : {}) },
});

/** The tools a server lists, read in process. */
async function listed(server: McpSdkServerConfigWithInstance): Promise<object[]> {
  const [inside, outside] = InMemoryTransport.createLinkedPair();
  await server.instance.connect(inside);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(outside);
  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
  }
}

describe("a Codex run reaches the console's own tools through the Console tools bridge", () => {
  it('hands Codex the ops-console entry, with the run key in its environment and in no argument', async () => {
    const ctx = await start();
    await ctx.script([[{ text: 'Hello.' }]]);
    await converse(ctx.daemon, ctx.codexSession(), 'hi');

    const [first] = await ctx.starts();
    const [servers] = await ctx.servers();
    expect(servers?.['ops-console']).toMatchObject({
      command: process.execPath,
      env_vars: [CONSOLE_BRIDGE_ENV.key, CONSOLE_BRIDGE_ENV.runtime],
    });
    expect(first?.toolsKey).toMatch(/^[\w-]{40,}$/);
    expect(JSON.stringify([first?.args, servers])).not.toContain(first?.toolsKey);
  });

  it('lists the very tools a Claude chat run of the same kind gets', async () => {
    const ctx = await start();
    const claude = ctx.daemon.createSession({ model: Model.Sonnet, access_mode: AccessMode.Supervised });
    await converse(ctx.daemon, claude, 'hi');
    const server = ctx.daemon.sdk.calls.at(-1)?.options.mcpServers?.['ops-console'] as McpSdkServerConfigWithInstance;
    const expected = await listed(server);

    await ctx.script([[call('process_output', { name: 'none' }, true), { text: 'Listed.' }]]);
    await converse(ctx.daemon, ctx.codexSession(), 'list your tools');

    const tools = (await ctx.log()).find((one) => one.mcpTools)?.mcpTools;
    expect(tools).toEqual(expected);
    expect((tools as { name: string }[]).map((tool) => tool.name)).toEqual(
      expect.arrayContaining(['save_file', 'run_integration', 'start_process', 'process_output', 'stop_process']),
    );
  });

  it("runs a call with the daemon's handler, as a step with its Action Log row, with no Approval", async () => {
    const { server } = await writeFixtures();
    const ctx = await start();
    const id = ctx.codexSession();
    const command = node(server);
    await ctx.script([[call('start_process', { name: 'api', command }), { text: 'Started.' }]]);
    await converse(ctx.daemon, id, 'start the api');

    expect((await ctx.log()).find((one) => 'mcpResult' in one)).toMatchObject({
      mcpError: null,
      mcpResult: { content: [{ text: expect.stringContaining('Started api') }] },
    });
    expect((await api(ctx.daemon).get(`/sessions/${id}/processes`)).body.data).toEqual([
      expect.objectContaining({ name: 'api', started_by: 'agent' }),
    ]);
    const rows = (await api(ctx.daemon).get(`/action-log?session_id=${id}`)).body.data;
    expect(rows).toEqual([expect.objectContaining({ command, outcome: 'ok' })]);
    expect((await api(ctx.daemon).get('/approvals')).body.data).toEqual([]);
    await ctx.daemon.app.get(ProcessesService).stopByName(id, 'api');
  });

  it('asks the operator before a call that acts in a plan mode Session, in Full access too, and runs one that reads', async () => {
    const ctx = await start();
    const id = ctx.daemon.createSession({ model: Model.GptAstra, access_mode: AccessMode.Full });
    const outputs = path.join(ctx.daemon.dataDir, 'outputs', id);
    await mkdir(outputs, { recursive: true });
    await writeFile(path.join(outputs, 'report.txt'), 'dummy report');
    const folder = await tempDir();
    const save = { ...call('save_file', { name: 'report.txt', folder }), approval: 'policy' };
    await ctx.script([[{ ...call('read_session', {}), approval: 'policy' }, save], [save], [save]]);
    const saved = () => readFile(path.join(folder, 'report.txt'), 'utf8').catch(() => null);
    const setMode = (interaction_mode: InteractionMode) =>
      api(ctx.daemon).patch(`/sessions/${id}`, { interaction_mode });
    /** Sends a message, waits for the Approval its run asks for, and decides it. */
    const decided = async (decision: 'approved' | 'denied') => {
      await api(ctx.daemon).post(`/sessions/${id}/messages`, { text: 'save the report' });
      const [asked] = await until(
        async () => (await api(ctx.daemon).get('/approvals?status=pending')).body.data as { id: string }[],
        (list) => list.length === 1,
        'the Approval',
      );
      expect(asked).toMatchObject({
        kind: 'command',
        summary: `ops-console: save_file\n${JSON.stringify({ name: 'report.txt', folder })}`,
      });
      expect(await saved()).toBeNull();
      await api(ctx.daemon).post(`/approvals/${asked?.id}/decision`, { decision });
      await until(
        async () => (await api(ctx.daemon).get(`/sessions/${id}`)).body.data.state,
        (state) => state === 'idle',
        'the run to end',
      );
    };

    await setMode(InteractionMode.Plan);
    await decided('denied');
    expect(await saved()).toBeNull();
    // The read before it ran with no question of its own.
    expect((await ctx.log()).filter((one) => 'mcpResult' in one).map((one) => one.mcpError)).toEqual([
      null,
      'user rejected MCP tool call',
    ]);
    await decided('approved');
    expect(await saved()).toBe('dummy report');

    await setMode(InteractionMode.Default);
    await converse(ctx.daemon, id, 'save it again');
    expect((await api(ctx.daemon).get('/approvals')).body.data).toHaveLength(2);
    const rows = (await api(ctx.daemon).get(`/action-log?session_id=${id}`)).body.data as { outcome: string }[];
    expect(rows.map((row) => row.outcome).sort()).toEqual(['denied', 'ok', 'ok']);
  });

  it('asks before each spawn_sessions call in plan mode, shows its tasks, and ties a Session to the call that was approved', async () => {
    const ctx = await start([
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: LAUNCHER }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
    ]);
    const http = api(ctx.daemon);
    const repo = path.join(await realpath(await tempDir('ops-console-git-')), 'web');
    await mkdir(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '--allow-empty', '-m', 'first');
    git('remote', 'add', 'origin', 'git@github.com:acme/web.git');
    expect((await http.post('/repos', { path: repo })).status).toBe(201);
    const parent: string = (
      await http.post('/sessions', { kind: 'anonymous', access_mode: AccessMode.Full, model: Model.GptAstra })
    ).body.data.id;
    await http.patch(`/sessions/${parent}`, { interaction_mode: InteractionMode.Plan });
    rememberSecret('dummy-stored-secret');
    const calls = ['Deploy with dummy-stored-secret.', 'Fix the cart total.'].map(
      (task) => call('spawn_sessions', { sessions: [{ repo: 'web', task }] }).mcp,
    );
    await ctx.script([[{ together: calls, approval: 'policy' }]]);
    await http.post(`/sessions/${parent}/messages`, { text: 'split this across the Repos' });

    const spawned = async () => (await http.get(`/sessions/${parent}`)).body.data.spawned as { call_id: string }[];
    for (const { decision, shown, hidden } of [
      { decision: 'denied', shown: 'Deploy with [redacted].', hidden: true },
      { decision: 'approved', shown: 'Fix the cart total.', hidden: false },
    ]) {
      const [asked] = await until(
        async () => (await http.get('/approvals?status=pending')).body.data as { id: string; summary: string }[],
        (list) => list.length === 1,
        'the Approval',
      );
      expect(asked?.summary).toContain(`ops-console: spawn_sessions\n{"sessions":[{"repo":"web","task":"${shown}"}]}`);
      expect(asked?.summary.includes('Part of this is hidden')).toBe(hidden);
      expect(await spawned()).toEqual([]);
      await http.post(`/approvals/${asked?.id}/decision`, { decision });
    }
    const [child] = await until(spawned, (list) => list.length === 1, 'the Session to start');
    await until(
      async () => (await http.get(`/sessions/${parent}`)).body.data.state,
      (state) => state === 'idle',
      'the run to end',
    );
    const messages = (await http.get(`/sessions/${parent}/messages`)).body.data as {
      parts: { text?: string; call_id?: string }[];
    }[];
    const steps = messages
      .flatMap((message) => message.parts)
      .filter((part) => part.text === 'ops-console: spawn_sessions');
    expect(steps).toHaveLength(2);
    expect(child?.call_id).toBe(steps[1]?.call_id);
    const rows = (await http.get(`/action-log?session_id=${parent}`)).body.data as { outcome: string }[];
    expect(rows.map((row) => row.outcome).sort()).toEqual(['denied', 'ok']);
  });

  it('keeps a page under its own call after a call the tool refused', async () => {
    const ctx = await start();
    const page = { html: '<!doctype html><html><body>Chart</body></html>', title: 'Chart', height: 300 };
    await ctx.script([[call('html_render', { ...page, title: '' }), call('html_render', page)]]);
    const id = ctx.codexSession();
    await converse(ctx.daemon, id, 'draw it');

    const [refused, shown] = (await ctx.log()).filter((one) => 'mcpResult' in one);
    expect(refused?.mcpError ?? refused?.mcpResult?.isError).toBeTruthy();
    expect(shown?.mcpResult?.isError).not.toBe(true);
    const messages = (await api(ctx.daemon).get(`/sessions/${id}/messages`)).body.data as {
      parts: { kind: string; call_id?: string }[];
    }[];
    const calls = messages.flatMap((message) => message.parts).filter((part) => part.kind === 'html_render');
    const pages = (await api(ctx.daemon).get(`/sessions/${id}/html-renders`)).body.data as { call_id: string }[];
    expect(pages.map((one) => one.call_id)).toEqual([calls.at(-1)?.call_id]);
  });

  it('logs a saved file and an integration command once each, with how they ended', async () => {
    const programs = await tempDir();
    await writeProgram(
      path.join(programs, 'gh'),
      "#!/usr/bin/env node\nconsole.error('no such PR'); process.exit(1);\n",
    );
    vi.stubEnv('PATH', `${programs}${path.delimiter}${process.env.PATH}`);
    const ctx = await start();
    const id = ctx.codexSession();
    const outputs = path.join(ctx.daemon.dataDir, 'outputs', id);
    await mkdir(outputs, { recursive: true });
    await writeFile(path.join(outputs, 'report.txt'), 'dummy report');
    const folder = await tempDir();
    await ctx.script([
      [
        call('save_file', { name: 'report.txt', folder }),
        call('run_integration', { cli: 'gh', args: ['pr', 'comment', '1', '--body', 'dummy'] }),
      ],
    ]);
    await converse(ctx.daemon, id, 'save the report and comment');

    expect(await readFile(path.join(folder, 'report.txt'), 'utf8')).toBe('dummy report');
    const rows = (await api(ctx.daemon).get(`/action-log?session_id=${id}`)).body.data;
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ command: `save_file report.txt to ${folder}`, outcome: 'ok' }),
        expect.objectContaining({
          command: 'in the console: gh pr comment 1 --body dummy',
          outcome: 'failed',
          error_message: 'no such PR',
        }),
      ]),
    );
  });

  it("reads the Session's own conversation with read_session, as the page shows it", async () => {
    const ctx = await start();
    await ctx.script([[{ text: 'Read the code.' }], [call('read_session', { limit: 2 })]]);
    const id = ctx.codexSession();
    await converse(ctx.daemon, id, 'read it');
    await converse(ctx.daemon, id, 'what did I ask first?');

    const result = (await ctx.log()).find((one) => 'mcpResult' in one)?.mcpResult;
    expect(result?.isError).not.toBe(true);
    const answer = JSON.parse(result?.content[0]?.text ?? '{}');
    expect(answer.items.map((one: { role: string; text: string }) => [one.role, one.text])).toEqual([
      ['operator', 'read it'],
      ['agent', 'Read the code.'],
    ]);
    // The turn going is not kept yet: the earlier ones are all there is to read.
    expect(answer.next).toBeNull();
  });

  it('refuses a wrong key, and the run key once its run has ended', async () => {
    const ctx = await start();
    await ctx.script([[{ text: 'Done.' }]]);
    await converse(ctx.daemon, ctx.codexSession(), 'hi');
    const ended = (await ctx.starts())[0]?.toolsKey as string;

    for (const key of [ended, 'not-a-run-key']) {
      const answer = await api(ctx.daemon).post('/console-tools/tools', { key });
      expect(answer.status).toBe(403);
      expect(answer.body.error.message).toMatch(/ended/);
    }
    // The bridge process itself, started with the ended key, gets nothing either.
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StdioClientTransport({
        ...BRIDGE,
        env: {
          PATH: process.env.PATH ?? '',
          [CONSOLE_BRIDGE_ENV.key]: ended,
          [CONSOLE_BRIDGE_ENV.runtime]: path.join(ctx.daemon.dataDir, 'runtime.json'),
        },
      }),
    );
    try {
      await expect(client.listTools()).rejects.toThrow(/ended/);
    } finally {
      await client.close();
    }
  });

  it("ends a pull request Round when Codex calls the Round's submit tool", async () => {
    const ctx = await start();
    const submitted: { sessionId: string; action: PrAction; input: unknown }[] = [];
    ctx.daemon.app.get(AgentRuntime).setPrActionTools({
      submit: async (sessionId, action, input) => {
        submitted.push({ sessionId, action, input });
        ctx.daemon.app.get(SessionsService).write(sessionId, { prActionSubmittedAt: new Date().toISOString() });
        return 'Posted the review.';
      },
    });
    const id = ctx.codexSession();
    ctx.daemon.app.get<Store>(STORE).write((tx) => {
      tx.update(sessions).set({ prAction: PrAction.Review }).where(eq(sessions.id, id)).run();
    });
    const review = { decision: ReviewVerdict.Approve, verdict: 'Looks right.', findings: [], report: 'All good.' };
    await ctx.script([[call('submit_review', review), { text: 'Submitted.' }]]);
    await converse(ctx.daemon, id, 'review the pull request');

    expect(submitted).toEqual([{ sessionId: id, action: PrAction.Review, input: review }]);
    expect(ctx.daemon.app.get(SessionsService).get(id).prActionSubmittedAt).not.toBeNull();
    // No reminder turn: the Round ended with its submit.
    expect((await ctx.log()).filter((one) => (one as { method?: string }).method === 'turn/start')).toHaveLength(1);
    const rows = (await api(ctx.daemon).get(`/action-log?session_id=${id}`)).body.data;
    expect(rows).toEqual([expect.objectContaining({ command: 'submit the results of review', outcome: 'ok' })]);
  });
});

describe('a hosted MCP server the console signed in to serves Codex too', () => {
  it('hands Codex the Hosted bridge entry the console registered, so one sign-in serves both agents', async () => {
    const ctx = await start();
    const home = ctx.daemon.app.get(ConsoleRelay).home;
    await mkdir(home, { recursive: true });
    const args = [
      'mcp-exec',
      'tracker',
      '--',
      LAUNCHER,
      'hosted-mcp',
      'tracker',
      'http',
      'https://mcp.example.com/mcp',
    ];
    await writeFile(
      path.join(home, '.claude.json'),
      JSON.stringify({ mcpServers: { tracker: { type: 'stdio', command: LAUNCHER, args, env: {} } } }),
    );
    await ctx.script([[{ text: 'Hello.' }]]);
    await converse(ctx.daemon, ctx.codexSession(), 'hi');

    expect((await ctx.servers())[0]?.tracker).toEqual({ command: LAUNCHER, args });
  });
});

it("keeps an MCP server's environment, headers and address off Codex's command line, on a new thread and a resumed one", async () => {
  const ctx = await start();
  const home = ctx.daemon.app.get(ConsoleRelay).home;
  await mkdir(home, { recursive: true });
  const env = { ORDERS_TOKEN: 'dummy-env-token' };
  const headers = { Authorization: 'Bearer dummy-header-token' };
  const url = 'https://mcp.example.com/mcp?token=dummy-url-token';
  await writeFile(
    path.join(home, '.claude.json'),
    JSON.stringify({
      mcpServers: {
        orders: { type: 'stdio', command: '/usr/bin/true', args: [], env },
        tickets: { type: 'http', url, headers },
      },
    }),
  );
  await ctx.script([[{ text: 'Hello.' }], [{ text: 'Again.' }]]);
  const id = ctx.codexSession();
  await converse(ctx.daemon, id, 'hi');
  await converse(ctx.daemon, id, 'hi again');

  const starts = await ctx.starts();
  expect(starts.length).toBeGreaterThanOrEqual(2);
  expect(starts.flatMap((one) => one.args).filter((arg) => /dummy-|ORDERS_TOKEN/.test(arg))).toEqual([]);
  const threads = await ctx.servers();
  expect(threads).toHaveLength(2);
  for (const servers of threads) {
    expect(servers).toMatchObject({ orders: { env }, tickets: { url, http_headers: headers } });
  }
});
