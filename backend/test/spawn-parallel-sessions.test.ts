import { execFileSync } from 'node:child_process';
import { mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AccessMode, Effort, InteractionMode, Model, SessionKind, splitAttachments } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import {
  runSpawnSessions,
  SPAWN_LIMIT,
  SPAWN_SESSIONS_TOOL,
  spawnSessionsInputSchema,
} from '../src/agent/pull-request-tool';
import { AgentRuntime } from '../src/agent/runtime';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ReposModule } from '../src/repos/repos.module';
import { SessionSpawnService } from '../src/workspace/session-spawn.service';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, gate, startAgentDaemon, until } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' })
    .toString()
    .trim();

/** A daemon with three imported Repos, `orders-api`, `web` and `billing`, each on `main`. */
async function start() {
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
    ],
  });
  running.push(daemon);
  const http = api(daemon);
  const root = await realpath(await tempDir('ops-console-git-'));
  const repo = async (name: string) => {
    const dir = path.join(root, name);
    await mkdir(dir, { recursive: true });
    git(dir, 'init', '-q', '-b', 'main');
    await writeFile(path.join(dir, 'README.md'), 'hello\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-q', '-m', 'first');
    git(dir, 'remote', 'add', 'origin', `git@github.com:acme/${name}.git`);
    return { name, dir, id: (await http.post('/repos', { path: dir })).body.data.id as string };
  };
  const repos = { orders: await repo('orders-api'), web: await repo('web'), billing: await repo('billing') };
  const anonymous = async (access_mode = AccessMode.Supervised) =>
    (await http.post('/sessions', { kind: 'anonymous', access_mode })).body.data.id as string;
  const session = async (id: string) => (await http.get(`/sessions/${id}`)).body.data;
  const idle = (id: string) =>
    until(
      async () => (await session(id)).state,
      (state) => state === 'idle',
      'the run to end',
    );
  /** The agent calls `spawn_sessions` in `id`; the call stays open until the test opens `hold`. */
  const call = async (id: string, input: unknown, hold = gate()) => {
    daemon.sdk.script({ tool: SPAWN_SESSIONS_TOOL, input: input as Record<string, unknown>, hold: hold.promise });
    await http.post(`/sessions/${id}/messages`, { text: 'split this across the Repos' });
    return hold;
  };
  /** The children's runs. A child that finishes first starts a run of its parent with its report, which is not one. */
  const childRuns = () => daemon.sdk.calls.filter((one) => one.prompt.includes('You are one of several Sessions'));
  return {
    daemon,
    http,
    repos,
    anonymous,
    session,
    idle,
    call,
    childRuns,
    repo,
    spawner: daemon.app.get(SessionSpawnService),
  };
}

const batch = (ctx: Awaited<ReturnType<typeof start>>) => ({
  sessions: [
    { repo: 'web', task: 'Fix the cart total.\nIt drops cents.' },
    { repo: ctx.repos.billing.dir, task: 'Round invoices to two places.' },
  ],
});

describe('spawn parallel Sessions', () => {
  it('is offered in an operator chat of an Anonymous or a repo Session, and not in a run the console starts (1, 2)', async () => {
    const ctx = await start();
    const anonymous = await ctx.anonymous();
    const inRepo = ctx.daemon.createSession({ repoId: ctx.repos.orders.id, branch: 'main' });
    for (const id of [anonymous, inRepo]) {
      ctx.daemon.sdk.script({ text: 'ok' });
      await ctx.http.post(`/sessions/${id}/messages`, { text: 'hi' });
      await ctx.idle(id);
    }
    for (const call of ctx.daemon.sdk.calls)
      expect(Object.keys(call.options.mcpServers ?? {})).toEqual(['ops-console']);
    expect(ctx.spawner.offers(anonymous)).toBe(true);
    expect(ctx.spawner.offers(inRepo)).toBe(true);

    // A run the console starts (a job's run, a Verification) has no such tool.
    const before = ctx.daemon.sdk.calls.length;
    ctx.daemon.sdk.script({ text: 'ok' });
    await ctx.daemon.app.get(AgentRuntime).runFor(anonymous, 'hi').finished;
    expect(ctx.daemon.sdk.calls.slice(before).every((call) => call.options.mcpServers === undefined)).toBe(true);
  });

  it('refuses the whole list, and starts nothing, when an entry is unknown, repeated, blank or the Session own Repo (3)', async () => {
    const ctx = await start();
    const parent = ctx.daemon.createSession({ repoId: ctx.repos.orders.id, branch: 'main' });
    const refused = (sessions: { repo: string; task: string }[], why: RegExp) =>
      expect(ctx.spawner.spawn(parent, { sessions }, 'call-1')).rejects.toThrow(why);
    await refused(
      [
        { repo: 'web', task: 'a' },
        { repo: 'shipping', task: 'b' },
      ],
      /no imported Repo matches "shipping"/,
    );
    await refused(
      [
        { repo: 'web', task: 'a' },
        { repo: 'acme/web', task: 'b' },
      ],
      /web is listed twice/,
    );
    await refused([{ repo: 'orders-api', task: 'a' }], /orders-api is this Session's own Repo/);

    // An empty list and a blank task fail the tool's input, so the tool never runs.
    for (const sessions of [[], [{ repo: 'web', task: '  ' }]])
      expect(spawnSessionsInputSchema.safeParse({ sessions }).success).toBe(false);
    expect((await ctx.http.get('/sessions')).body.data).toHaveLength(1);
  });

  it('starts a Session per Repo at once in every Access mode, with no Approval (4, 6, 7)', async () => {
    for (const mode of Object.values(AccessMode)) {
      const ctx = await start();
      const parent = await ctx.anonymous(mode);
      await ctx.http.patch(`/sessions/${parent}`, { model: Model.Haiku, effort: Effort.Low });
      const hold = await ctx.call(parent, batch(ctx));
      await until(
        () => ctx.daemon.sdk.calls.length,
        (count) => count === 1,
        `the run in ${mode}`,
      );
      // The fake SDK does not run the tool, so the test calls it as the tool would.
      const answer = await runSpawnSessions(ctx.spawner, parent, batch(ctx), 'call-1');
      expect(answer.isError).toBeUndefined();
      expect(answer.content[0]?.text).toMatch(/^started web as Session .+\nstarted billing as Session /);
      hold.open();
      await ctx.idle(parent);
      expect((await ctx.http.get('/approvals')).body.data).toEqual([]);
      expect(ctx.daemon.sdk.ran.map((call) => call.tool)).toEqual([SPAWN_SESSIONS_TOOL]);

      // The parent's run and both children start with no waiting for one another.
      await until(
        () => ctx.childRuns().length,
        (count) => count === 2,
        'the children runs',
      );
      const children = ctx.childRuns();
      for (const call of children) {
        expect(Object.keys(call.options.mcpServers ?? {})).toEqual(['ops-console']);
        expect(call.prompt).toContain('git switch -c');
        expect(call.prompt).toContain('open_pull_request');
        expect(call.prompt).toContain('leave them alone');
        expect(call.options.model).toBe(Model.Haiku);
      }
      const prompts = children.map((call) => call.prompt);
      expect(prompts.some((prompt) => prompt.startsWith('Fix the cart total.\nIt drops cents.'))).toBe(true);
      expect(prompts.some((prompt) => prompt.startsWith('Round invoices to two places.'))).toBe(true);

      const parentView = await ctx.session(parent);
      expect(parentView.spawned).toHaveLength(2);
      for (const child of parentView.spawned) {
        const view = await ctx.session(child.id);
        expect(view).toMatchObject({
          kind: SessionKind.Repo,
          branch: 'main',
          access_mode: mode,
          effort: Effort.Low,
          spawned_by: { id: parent },
        });
      }
    }
  });

  it('hands a Session the files listed for it, copied into its own folder, and refuses a file not attached or written here', async () => {
    const ctx = await start();
    const parent = await ctx.anonymous();
    const outputs = path.join(ctx.daemon.dataDir, 'outputs', parent);
    await mkdir(outputs, { recursive: true });
    const report = path.join(outputs, 'failing-request.log');
    await writeFile(report, 'GET /cart 500');
    const stray = path.join(await tempDir('ops-console-stray-'), 'secrets.env');
    await writeFile(stray, 'TOKEN=x');

    for (const file of [stray, 'failing-request.log', path.join(outputs, 'none.log')]) {
      await expect(
        ctx.spawner.spawn(parent, { sessions: [{ repo: 'web', task: 'Fix it.', files: [file] }] }, 'call-1'),
      ).rejects.toThrow(/not attached to this Session|not an absolute path|does not exist/);
    }
    expect((await ctx.http.get('/sessions')).body.data).toHaveLength(1);

    const answer = await runSpawnSessions(
      ctx.spawner,
      parent,
      {
        sessions: [
          { repo: 'web', task: 'Fix the cart total.', files: [report] },
          { repo: 'billing', task: 'Round.' },
        ],
      },
      'call-1',
    );
    expect(answer.isError).toBeUndefined();
    await until(
      () => ctx.childRuns().length,
      (count) => count === 2,
      'the children runs',
    );
    const web = ctx.daemon.sdk.calls.find((call) => call.prompt.startsWith('Fix the cart total.'));
    const listed = splitAttachments(web?.prompt ?? '').attachments;
    expect(listed).toHaveLength(1);
    const child = (await ctx.session(parent)).spawned.find((one: { repo_name: string }) => one.repo_name === 'web');
    expect(path.dirname(listed[0]?.path ?? '')).toBe(path.join(ctx.daemon.dataDir, 'attachments', child.id));
    expect(listed[0]?.name).toBe('failing-request.log');
    expect(await readFile(listed[0]?.path ?? '', 'utf8')).toBe('GET /cart 500');
    const billing = ctx.daemon.sdk.calls.find((call) => call.prompt.startsWith('Round.'));
    expect(splitAttachments(billing?.prompt ?? '').attachments).toEqual([]);
  });

  it('starts an entry on the model the operator named with @model, the rest on the parent model (context-chips 5)', async () => {
    const ctx = await start();
    const parent = await ctx.anonymous();
    await ctx.http.patch(`/sessions/${parent}`, { model: Model.Haiku });
    const answer = await runSpawnSessions(
      ctx.spawner,
      parent,
      {
        sessions: [
          { repo: 'web', task: 'Fix the cart total.', model: Model.Sonnet },
          { repo: 'billing', task: 'Round.' },
        ],
      },
      'call-1',
    );
    expect(answer.isError).toBeUndefined();
    const spawned = (await ctx.session(parent)).spawned as { id: string; repo_name: string }[];
    const modelOf = async (name: string) =>
      (await ctx.session(spawned.find((one) => one.repo_name === name)?.id ?? '')).model;
    expect(await modelOf('web')).toBe(Model.Sonnet);
    expect(await modelOf('billing')).toBe(Model.Haiku);
  });

  it('keeps the Session whose Repo folder is gone, failed with the reason, and the others run (8)', async () => {
    const ctx = await start();
    const parent = await ctx.anonymous();
    await rm(ctx.repos.web.dir, { recursive: true });
    const answer = await runSpawnSessions(ctx.spawner, parent, batch(ctx), 'call-1');
    expect(answer.content[0]?.text).toMatch(/^started web as Session .+\nstarted billing as Session /);
    const spawned = (await ctx.session(parent)).spawned as { id: string; repo_name: string }[];
    const web = spawned.find((one) => one.repo_name === 'web');
    const billing = spawned.find((one) => one.repo_name === 'billing');
    await until(
      async () => (await ctx.session(web?.id ?? '')).state,
      (state) => state === 'failed',
      'the web Session to fail',
    );
    expect((await ctx.session(web?.id ?? '')).last_error).toBeTruthy();
    await until(
      async () => (await ctx.session(billing?.id ?? '')).state,
      (state) => state === 'idle',
      'the billing Session to finish',
    );
    // Billing's result reaches the parent as a message, which starts the parent's turn.
    await until(
      () => ctx.daemon.sdk.calls.map((call) => call.prompt),
      (prompts) => prompts.some((prompt) => prompt.includes(`<session_message from="${billing?.id}"`)),
      'the report to reach the parent',
    );
  });

  it('shows each child to its parent by call, and the parent to each child, until the parent is deleted (9, 10, 11)', async () => {
    const ctx = await start();
    const parent = await ctx.anonymous();
    const first = await runSpawnSessions(ctx.spawner, parent, { sessions: [{ repo: 'web', task: 'one' }] }, 'call-a');
    const second = await runSpawnSessions(
      ctx.spawner,
      parent,
      { sessions: [{ repo: 'billing', task: 'two' }] },
      'call-b',
    );
    expect(first.isError).toBeUndefined();
    expect(second.isError).toBeUndefined();
    await until(
      () => ctx.childRuns().length,
      (count) => count === 2,
      'the children runs',
    );
    const { spawned } = await ctx.session(parent);
    expect(spawned.map((child: { call_id: string; repo_name: string }) => [child.call_id, child.repo_name])).toEqual([
      ['call-a', 'web'],
      ['call-b', 'billing'],
    ]);
    const child = spawned[0].id as string;
    await ctx.idle(child);
    expect((await ctx.session(child)).spawned_by).toMatchObject({ id: parent });
    // The child is an ordinary Session: it sits in the Repo's list and stops or deletes alone.
    const listed = (await ctx.http.get('/sessions')).body.data as { id: string; repo_id: string | null }[];
    expect(listed.find((one) => one.id === child)?.repo_id).toBe(ctx.repos.web.id);
    // A Session whose run is still going cannot be deleted (409), so the second child finishes first.
    await ctx.idle(spawned[1].id as string);
    expect((await ctx.http.delete(`/sessions/${spawned[1].id}`)).status).toBe(204);
    expect((await ctx.session(parent)).spawned).toHaveLength(1);

    await ctx.idle(parent);
    expect((await ctx.http.delete(`/sessions/${parent}`)).status).toBe(204);
    expect((await ctx.session(child)).spawned_by).toBeNull();
  });

  it('puts the call in the transcript, so the card survives a reload (9)', async () => {
    const ctx = await start();
    const parent = await ctx.anonymous();
    const hold = await ctx.call(parent, batch(ctx));
    hold.open();
    await ctx.idle(parent);
    const messages = (await ctx.http.get(`/sessions/${parent}/messages`)).body.data as {
      parts: { kind: string; call_id?: string; entries?: { repo: string }[] }[];
    }[];
    const part = messages.flatMap((message) => message.parts).find((one) => one.kind === 'spawn');
    expect(part?.entries?.map((entry) => entry.repo)).toEqual(['web', ctx.repos.billing.dir]);
    expect(part?.call_id).not.toBe('');
  });

  it('asks before the call in plan mode, in Full access too, and ties a Session to the call the operator approved', async () => {
    const ctx = await start();
    const parent = await ctx.anonymous(AccessMode.Full);
    await ctx.http.patch(`/sessions/${parent}`, { interaction_mode: InteractionMode.Plan });
    const input = { sessions: [{ repo: 'web', task: 'Fix the cart total.' }] };
    const spawn = { tool: SPAWN_SESSIONS_TOOL, input };
    // Claude Code runs the tool itself once the call is allowed.
    const runTool = async () => {
      const server = ctx.daemon.sdk.calls[0]?.options.mcpServers?.['ops-console'] as McpSdkServerConfigWithInstance;
      const [inside, outside] = InMemoryTransport.createLinkedPair();
      await server.instance.connect(inside);
      const client = new Client({ name: 'test', version: '1' });
      await client.connect(outside);
      await client.callTool({ name: 'spawn_sessions', arguments: input });
      await client.close();
    };
    ctx.daemon.sdk.script(spawn, spawn, { act: runTool });
    await ctx.http.post(`/sessions/${parent}/messages`, { text: 'split this across the Repos' });
    for (const decision of ['denied', 'approved']) {
      const [asked] = await until(
        async () => (await ctx.http.get('/approvals?status=pending')).body.data as { id: string; summary: string }[],
        (list) => list.length === 1,
        'the Approval',
      );
      expect(asked?.summary).toContain('spawn_sessions');
      expect((await ctx.session(parent)).spawned).toEqual([]);
      await ctx.http.post(`/approvals/${asked?.id}/decision`, { decision });
    }
    const { spawned } = await until(
      () => ctx.session(parent),
      (one) => one.spawned.length === 1,
      'the Session to start',
    );
    await ctx.idle(parent);
    const messages = (await ctx.http.get(`/sessions/${parent}/messages`)).body.data as {
      parts: { kind: string; call_id?: string }[];
    }[];
    const calls = messages.flatMap((message) => message.parts).filter((part) => part.kind === 'spawn');
    expect(calls).toHaveLength(2);
    expect(spawned[0].call_id).toBe(calls[1]?.call_id);
    // The operator said yes to this Session's work, so it starts out of plan mode.
    expect((await ctx.session(spawned[0].id)).interaction_mode).toBe(InteractionMode.Default);
  });

  it('does not let a spawned Session spawn, join or lose the single-Session flow (2, 15)', async () => {
    const ctx = await start();
    const parent = await ctx.anonymous();
    await runSpawnSessions(ctx.spawner, parent, { sessions: [{ repo: 'web', task: 'one' }] }, 'call-a');
    const [child] = (await ctx.session(parent)).spawned as { id: string }[];
    expect(ctx.spawner.offers(child?.id ?? '')).toBe(false);
    await expect(
      ctx.spawner.spawn(child?.id ?? '', { sessions: [{ repo: 'billing', task: 'x' }] }, 'call-b'),
    ).rejects.toThrow(/cannot start other Sessions/);
    expect(ctx.spawner.offers(parent)).toBe(true);
  });

  it.each(['/side', '/btw'])('runs a task that opens with %s in its own Session, under the limit', async (command) => {
    const ctx = await start();
    const parent = await ctx.anonymous();
    const names = [...Array(SPAWN_LIMIT + 1).keys()].map((n) => `service-${n}`);
    for (const name of names) await ctx.repo(name);
    const hold = gate();
    for (const _ of names) ctx.daemon.sdk.script({ wait: hold.promise }, { text: 'done' });
    const sessions = names.slice(0, SPAWN_LIMIT).map((repo) => ({ repo, task: `${command} fix ${repo}` }));
    expect((await runSpawnSessions(ctx.spawner, parent, { sessions }, 'call-a')).isError).toBeUndefined();

    const { spawned } = await ctx.session(parent);
    expect(spawned).toHaveLength(SPAWN_LIMIT);
    for (const child of spawned as { id: string }[]) {
      expect(await ctx.session(child.id)).toMatchObject({ state: 'working', side_chats: [] });
    }
    await expect(
      ctx.spawner.spawn(parent, { sessions: [{ repo: `service-${SPAWN_LIMIT}`, task: `${command} fix it` }] }, 'b'),
    ).rejects.toThrow(/at most 8 started Sessions work at once/);
    hold.open();
  });

  it('offers a side chat what its own Session may start', async () => {
    const ctx = await start();
    const parent = await ctx.anonymous();
    await runSpawnSessions(ctx.spawner, parent, { sessions: [{ repo: 'web', task: 'one' }] }, 'call-a');
    const [child] = (await ctx.session(parent)).spawned as { id: string }[];
    const sideChat = async (id: string) =>
      (await ctx.http.post(`/sessions/${id}/messages`, { text: '/side what changed?' })).body.data.side_chat_id;
    const beside = await sideChat(child?.id ?? '');
    expect(ctx.spawner.offers(beside)).toBe(false);
    await expect(ctx.spawner.spawn(beside, { sessions: [{ repo: 'billing', task: 'x' }] }, 'call-b')).rejects.toThrow(
      /cannot start other Sessions/,
    );
    expect(ctx.spawner.offers(await sideChat(beside))).toBe(false);
    expect(ctx.spawner.offers(await sideChat(parent))).toBe(true);
  });
});
