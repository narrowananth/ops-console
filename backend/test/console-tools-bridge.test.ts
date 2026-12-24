import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AccessMode, Agent, Model, PrAction, ReviewVerdict } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsoleRelay } from '../src/accounts/console-relay';
import { AgentSignIns } from '../src/accounts/sign-in/agent-sign-ins';
import { CONSOLE_BRIDGE_ENV } from '../src/agent/console-tools-bridge';
import { AgentRuntime } from '../src/agent/runtime';
import { SessionsService } from '../src/agent/sessions.service';
import { BrowserModule } from '../src/browser/browser.module';
import { sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { ProcessesModule } from '../src/processes/processes.module';
import { ProcessesService } from '../src/processes/processes.service';
import { type AgentDaemon, api, converse, startAgentDaemon } from './agent-fixtures';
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
  mcpTools?: object[];
  mcpResult?: { content: { text?: string }[]; isError?: boolean } | null;
  mcpError?: string | null;
};

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  vi.unstubAllEnvs();
});

/** A daemon with a Claude account and a signed-in ChatGPT account, the browser and process tools, and the fake Codex. */
async function start() {
  const state = await tempDir('ops-console-bridge-');
  const daemon = await startAgentDaemon({
    codex: { command: process.execPath, args: [FAKE, state] },
    consoleToolsBridge: BRIDGE,
    modules: [BrowserModule.forRoot({ chromePath: '/nonexistent/chrome' }), ProcessesModule.forRoot()],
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
    const entry = first?.args.find((arg) => arg.startsWith('mcp_servers.ops-console='));
    expect(entry).toContain(`"command" = ${JSON.stringify(process.execPath)}`);
    expect(entry).toContain(`"env_vars" = ["${CONSOLE_BRIDGE_ENV.key}", "${CONSOLE_BRIDGE_ENV.runtime}"]`);
    expect(first?.toolsKey).toMatch(/^[\w-]{40,}$/);
    expect(first?.args.some((arg) => arg.includes(first.toolsKey as string))).toBe(false);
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

    const servers = (await ctx.starts())[0]?.args.find((arg) => arg.startsWith('mcp_servers='));
    expect(servers).toContain(
      `"tracker" = {"command" = "${LAUNCHER}", "args" = [${args.map((arg) => JSON.stringify(arg)).join(', ')}]}`,
    );
  });
});
