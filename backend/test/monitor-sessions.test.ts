import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ConnectorId, HealthStatus } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { alerts, connectors, services, sessions } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { MonitorModule } from '../src/monitor/monitor.module';
import { ReposModule } from '../src/repos/repos.module';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, converse, gate, skillRun, startAgentDaemon, until } from './agent-fixtures';
import type { Step } from './fakes/agent-sdk';
import { AWS_BIN } from './fakes/aws-logs';
import { FakeCodeHosts } from './fakes/code-hosts';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeDatadog, route, service } from './fakes/datadog';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd, stdio: 'pipe' });

const json = (body: object): Step => ({ text: `\`\`\`json\n${JSON.stringify(body)}\n\`\`\`` });
const REPORT = {
  kind: 'bug',
  slug: 'Null Order Total!',
  root_cause: 'OrderService reads a missing total',
  proposed_fix: 'Default the total to zero',
  replay: { request: 'curl -X POST localhost:8080/orders', response: '500' },
  diff: [{ sign: '+', text: 'const total = order.total ?? 0;' }],
};

/** A Service with one failing Route and an imported Repo, and the Alert raised for it. */
async function start() {
  const datadog = new FakeDatadog();
  const daemon = await startAgentDaemon({
    fixtureKinds: false,
    modules: [
      McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
      ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
      ReposModule.forRoot(),
      WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
      MonitorModule.forRoot({
        datadog,
        codeHosts: new FakeCodeHosts(),
        cloudWatch: { bin: AWS_BIN, pollMs: 10 },
      }),
    ],
  });
  running.push(daemon);
  const store = daemon.app.get<Store>(STORE);
  store.write((tx) => {
    for (const id of [ConnectorId.Datadog, ConnectorId.Jira, ConnectorId.Github]) {
      tx.update(connectors).set({ status: HealthStatus.Ok, login: 'octo-operator' }).where(eq(connectors.id, id)).run();
    }
  });
  const http = api(daemon);
  datadog.readings = [service('orders-api', [route('POST', '/orders', 12)])];
  const scanned = await http.post('/scans', { service_id: null, connector: 'datadog' });
  await until(
    () => http.get(`/scans/${scanned.body.data.id}`).then((res) => res.body.data.status),
    (status) => status !== 'running',
    'the Scan to end',
  );
  const [alert] = (await http.get('/alerts')).body.data;
  const root = await tempDir('ops-console-monitor-');
  const dir = path.join(root, 'orders-api');
  const bare = path.join(root, 'orders-api.git');
  await mkdir(dir, { recursive: true });
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  git(dir, 'init', '-q', '-b', 'main');
  await writeFile(path.join(dir, 'README.md'), 'hello\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'first');
  git(dir, 'remote', 'add', 'origin', 'git@github.com:acme/orders-api.git');
  const repo = await http.post('/repos', { path: dir });
  git(dir, 'remote', 'set-url', 'origin', bare);
  git(dir, 'push', '-q', 'origin', 'main');
  await http.patch(`/services/${alert.service.id}`, { repo_id: repo.body.data.id });
  return { daemon, store, http, alertId: alert.id as string, serviceId: alert.service.id as string, bare };
}

type Ctx = Awaited<ReturnType<typeof start>>;

const alertSession = (ctx: Ctx) =>
  ctx.http.get(`/alerts/${ctx.alertId}`).then((res) => res.body.data.session_id as string | null);

const verify = async (ctx: Ctx) => {
  ctx.daemon.sdk.script(...skillRun());
  ctx.daemon.sdk.script(json(REPORT));
  expect((await ctx.http.post(`/alerts/${ctx.alertId}/verifications`)).status).toBe(202);
  await until(
    () => ctx.http.get(`/alerts/${ctx.alertId}`).then((res) => res.body.data.status),
    (status) => status !== 'verifying',
    'the Verification to end',
  );
};

/** Confirms the Alert's Report and runs its Fix to the end. */
const fix = async (ctx: Ctx) => {
  ctx.daemon.sdk.script(...skillRun());
  ctx.daemon.sdk.script(json({ description: 'Defaults the order total.' }));
  const confirmed = await ctx.http.post(`/alerts/${ctx.alertId}/review`, { decision: 'confirmed', kind: 'bug' });
  await until(
    () => ctx.http.get(`/fixes/${confirmed.body.data.fix.id}`).then((res) => res.body.data.status),
    (status) => status !== 'running',
    'the Fix to end',
  );
};

describe('the Alert Session', () => {
  it("takes the Alert's title on one line, cut at a word", async () => {
    const ctx = await start();
    ctx.store.write((tx) => {
      tx.update(alerts)
        .set({ title: 'POST /orders\nanswers with a server error whenever the discount code is empty' })
        .where(eq(alerts.id, ctx.alertId))
        .run();
    });
    await verify(ctx);
    const session = await ctx.http.get(`/sessions/${await alertSession(ctx)}`);
    expect(session.body.data.title).toBe('POST /orders answers with a server error whenever…');
  });

  it('serves Verify, Verify again and Fix in one Session, and a deleted Session is made again on the next use', async () => {
    const ctx = await start();
    const sessionCount = () => ctx.store.db.select().from(sessions).all().length;
    expect(await alertSession(ctx)).toBeNull();

    await verify(ctx);
    const first = await alertSession(ctx);
    expect(first).not.toBeNull();
    expect(sessionCount()).toBe(1);

    await verify(ctx);
    expect(await alertSession(ctx)).toBe(first);

    // Deleting the Session leaves the Alert with none; the next Verify makes a new one.
    expect((await ctx.http.delete(`/sessions/${first}`)).status).toBe(204);
    expect(await alertSession(ctx)).toBeNull();
    await verify(ctx);
    const second = await alertSession(ctx);
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
    expect(sessionCount()).toBe(1);

    ctx.daemon.sdk.script(...skillRun());
    ctx.daemon.sdk.script(json({ description: 'Defaults the order total.' }));
    const confirmed = await ctx.http.post(`/alerts/${ctx.alertId}/review`, { decision: 'confirmed', kind: 'bug' });
    expect(confirmed.status).toBe(200);
    const fix = await until(
      () => ctx.http.get(`/fixes/${confirmed.body.data.fix.id}`).then((res) => res.body.data),
      (found) => found.status !== 'running',
      'the Fix to end',
    );
    expect(fix.session_id).toBe(second);
    expect(await alertSession(ctx)).toBe(second);
    expect(sessionCount()).toBe(1);
  });

  it('gives every turn of a Verify and a Fix its Trigger skill and the Default skills as its whole skill list, with the bundled skills blocked', async () => {
    const ctx = await start();
    await verify(ctx);
    ctx.daemon.sdk.script(...skillRun());
    ctx.daemon.sdk.script(json({ description: 'Defaults the order total.' }));
    const confirmed = await ctx.http.post(`/alerts/${ctx.alertId}/review`, { decision: 'confirmed', kind: 'bug' });
    await until(
      () => ctx.http.get(`/fixes/${confirmed.body.data.fix.id}`).then((res) => res.body.data.status),
      (status) => status !== 'running',
      'the Fix to end',
    );

    const calls = ctx.daemon.sdk.calls;
    // Each job's run of its Trigger skill, the Verification's closing turn and the Fix's commit turn.
    expect(calls).toHaveLength(4);
    const job = (skill: string) => [
      `ops-console-skills:${skill}`,
      'ops-console-defaults:docs',
      'ops-console-defaults:diagrams',
    ];
    expect(calls.map((call) => call.options.skills)).toEqual([
      job('monitor-log-verify'),
      job('monitor-log-verify'),
      job('monitor-log-fix'),
      job('monitor-log-fix'),
    ]);
    for (const { prompt, options } of calls) {
      expect(options.disallowedTools, prompt).toEqual(
        expect.arrayContaining(['Skill(ship)', 'Skill(steward)', 'Skill(verify)', 'Skill(run)', 'Skill(code-review)']),
      );
    }
  });

  it('loads no settings from a clone of a Git URL in any run: the Verification, the Fix, a message, a side chat', async () => {
    const ctx = await start();
    ctx.store.write((tx) =>
      tx
        .update(services)
        .set({ repoId: null, repoUrl: `file://${ctx.bare}` })
        .where(eq(services.id, ctx.serviceId))
        .run(),
    );
    await verify(ctx);
    await fix(ctx);
    const session = await alertSession(ctx);
    const calls = ctx.daemon.sdk.calls;
    expect(calls).toHaveLength(4);
    ctx.daemon.sdk.script({ text: 'It reads a missing total.' });
    await converse(ctx.daemon, session as string, 'Why did it fail?');
    ctx.daemon.sdk.script({ text: 'The sum of its lines.' });
    await ctx.http.post(`/sessions/${session}/side-chats`, { text: 'What is an order total?' });
    await until(
      async () => calls.length,
      (count) => count === 6,
      'the side chat to answer',
    );
    expect(calls.map((call) => call.options.settingSources)).toEqual(calls.map(() => ['user']));
  });

  it('takes go as the answer to a Report only when it was sent after that Report', async () => {
    const ctx = await start();
    const { sdk } = ctx.daemon;
    const status = () => ctx.http.get(`/alerts/${ctx.alertId}`).then((res) => res.body.data.status);
    const working = gate();
    sdk.script(...skillRun({ wait: working.promise }));
    sdk.script(json(REPORT));
    await ctx.http.post(`/alerts/${ctx.alertId}/verifications`);
    await until(
      async () => sdk.calls.length,
      (count) => count === 1,
      'the Verification to run',
    );
    const session = await alertSession(ctx);
    sdk.script({ text: 'Two so far.' });
    sdk.script({ text: 'Carrying on.' });
    for (const text of ['How many orders failed?', 'go']) {
      expect((await ctx.http.post(`/sessions/${session}/queue`, { text })).status).toBe(200);
    }
    working.open();
    await until(
      async () => sdk.calls.map((call) => call.prompt),
      (prompts) => prompts.at(-1) === 'go',
      'the queued messages to run',
    );
    expect(await status()).toBe('verified');

    await until(
      () => ctx.http.get(`/sessions/${session}`).then((res) => res.body.data.state),
      (state) => state === 'idle',
      'the last run to end',
    );
    sdk.script(...skillRun());
    sdk.script(json({ description: 'Defaults the order total.' }));
    await ctx.http.post(`/sessions/${session}/messages`, { text: 'go' });
    await until(status, (now) => now === 'fixing' || now === 'fixed', 'the Fix to start');
    await until(
      async () => sdk.calls.length,
      (count) => count === 6,
      'the Fix to run',
    );
  });

  it("loads an imported Repo's settings in its Fix", async () => {
    const ctx = await start();
    await verify(ctx);
    await fix(ctx);
    expect(ctx.daemon.sdk.calls.map((call) => call.options.settingSources)).toEqual(Array(4).fill(undefined));
  });
});
