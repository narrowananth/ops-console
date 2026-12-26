import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { AccessMode, Effort, ManagedPolicyError, Model, SESSION_LIFECYCLE_DEFAULTS } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { BrowserModule } from '../src/browser/browser.module';
import { BrowserProfiles } from '../src/browser/browser-profiles';
import { ConnectorsModule } from '../src/connectors/connectors.module';
import { McpServersModule } from '../src/mcp/mcp-servers.module';
import { ManagedPolicy } from '../src/policy/managed-policy';
import { ReposModule } from '../src/repos/repos.module';
import { WorkspaceModule } from '../src/workspace/workspace.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { FakeConnectorTools } from './fakes/connector-tools';
import { FakeGitHost } from './fakes/git-host';
import { FakeProbe } from './fakes/probe';
import { startTestDaemon, tempDir } from './helpers';

const running: AgentDaemon[] = [];
async function start(policy: object) {
  const daemon = await startAgentDaemon({ policy });
  running.push(daemon);
  return daemon;
}

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const policy = (rest: object) => ({ schemaVersion: 1, organization: 'Example Corp', ...rest });

describe('Managed policy at startup', () => {
  it('stops the start on a policy file with an unknown key, and names the key', async () => {
    const file = path.join(await tempDir(), 'policy.json');
    await writeFile(file, JSON.stringify(policy({ limits: { telemetry: false } })));
    expect(() => ManagedPolicy.load({ OPS_CONSOLE_POLICY_FILE: file })).toThrow(ManagedPolicyError);
    expect(() => ManagedPolicy.load({ OPS_CONSOLE_POLICY_FILE: file })).toThrow(/unknown key telemetry/);
  });

  it('stops the start on a managed setting no Settings key takes', async () => {
    await expect(
      startTestDaemon({ policy: policy({ settings: { no_such_setting: { value: 1, locked: true } } }) }),
    ).rejects.toThrow(/settings.no_such_setting is not an Ops Console setting/);
  });
});

describe('Managed policy limits', () => {
  it('summarises the policy for clients, without its values', async () => {
    const daemon = await start(
      policy({
        supportUrl: 'https://help.example.com',
        settings: { 'session_defaults.access_mode': { value: 'supervised', locked: true } },
        limits: {
          agents: { allowed: ['claude'], accounts: { claude: { locked: true, launchArgs: '--verbose' } } },
          otlpExport: false,
        },
      }),
    );
    const summary = (await api(daemon).get('/policy')).body.data;
    expect(summary).toMatchObject({
      managed: true,
      organization: 'Example Corp',
      support_url: 'https://help.example.com',
      source: '/test/policy.json',
      locked_settings: ['session_defaults.access_mode'],
      limits: {
        allowed_agents: ['claude'],
        locked_account_fields: { claude: ['launch_args'] },
        otlp_export: false,
      },
    });
    expect(summary.fingerprint).toMatch(/^[0-9a-f]{12}$/);
  });

  it('locks a managed setting: it reads as the policy says and a change answers 409', async () => {
    const daemon = await start(
      policy({ settings: { 'session_defaults.access_mode': { value: 'supervised', locked: true } } }),
    );
    const read = (await api(daemon).get('/settings')).body.data;
    expect(read.session_defaults.access_mode).toBe('supervised');
    const changed = await api(daemon).patch('/settings', {
      session_defaults: { ...read.session_defaults, access_mode: 'full' },
    });
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('setting_locked');
    // The rest of the setting stays the operator's.
    const effort = await api(daemon).patch('/settings', {
      session_defaults: { ...read.session_defaults, effort: 'low' },
    });
    expect(effort.status).toBe(200);
  });

  it('checks a draft as a start would, managed settings included, without applying it', async () => {
    const daemon = await start(policy({}));
    const check = async (draft: object) =>
      (await api(daemon).post('/policy/check', { text: JSON.stringify(policy(draft)) })).body.data;
    expect(
      await check({ settings: { 'session_defaults.access_mode': { value: 'supervised', locked: true } } }),
    ).toEqual({ ok: true, reason: null });
    expect(await check({ settings: { no_such_setting: { value: 1, locked: true } } })).toEqual({
      ok: false,
      reason: 'settings.no_such_setting is not an Ops Console setting',
    });
    expect((await check({ limits: { telemetry: false } })).reason).toMatch(/unknown key telemetry/);
    expect((await api(daemon).get('/policy')).body.data.locked_settings).toEqual([]);
    const manageable = (await api(daemon).get('/policy/settings')).body.data as { key: string }[];
    expect(manageable.map((setting) => setting.key)).toContain('session_defaults');
  });

  it('refuses a move on an agent the policy leaves out', async () => {
    const daemon = await start(policy({ limits: { agents: { allowed: ['codex'] } } }));
    const id = daemon.createSession({ model: Model.GptSol });
    const moved = await api(daemon).patch(`/sessions/${id}`, { model: Model.Sonnet });
    expect(moved.status).toBe(403);
    expect(moved.body.error).toEqual({
      code: 'policy_denied',
      message: "Example Corp's policy does not allow Claude Code.",
    });
    expect(() => daemon.createSession({ model: Model.Sonnet })).toThrow(/does not allow Claude Code/);
  });

  it('refuses a run of a Session left on an agent the policy now leaves out', async () => {
    const dataDir = await tempDir();
    const before = await startAgentDaemon({ dataDir });
    const id = before.createSession({ model: Model.Sonnet });
    await before.stop();
    const daemon = await startAgentDaemon({ dataDir, policy: policy({ limits: { agents: { allowed: ['codex'] } } }) });
    running.push(daemon);
    const sent = await api(daemon).post(`/sessions/${id}/messages`, { text: 'go' });
    expect(sent.body.error.code).toBe('policy_denied');
    expect(daemon.sdk.calls).toHaveLength(0);
  });
});

describe("a locked setting and a Repo's own value", () => {
  const LOCKED = policy({
    settings: {
      'session_defaults.model': { value: Model.Sonnet, locked: true },
      'session_defaults.effort': { value: Effort.Low, locked: true },
      'session_defaults.access_mode': { value: AccessMode.Supervised, locked: true },
      'browser.agent_access': { value: false, locked: true },
    },
  });

  /** A daemon on `dataDir` that adds Repos and starts Sessions in them, under `rules` when there are any. */
  async function startWithRepos(dataDir: string, rules?: object) {
    const daemon = await startAgentDaemon({
      dataDir,
      fixtureKinds: false,
      ...(rules ? { policy: rules } : {}),
      modules: [
        McpServersModule.forRoot({ probe: new FakeProbe(), launcher: '/opt/ops-console' }),
        ConnectorsModule.forRoot({ tools: new FakeConnectorTools() }),
        ReposModule.forRoot(),
        WorkspaceModule.forRoot({ hosts: new FakeGitHost() }),
        BrowserModule.forRoot({ chromePath: '/nonexistent/chrome' }),
      ],
    });
    running.push(daemon);
    const http = api(daemon);
    return {
      daemon,
      http,
      addRepo: async (name: string) => {
        const dir = path.join(await tempDir('ops-console-git-'), name);
        await mkdir(dir);
        const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
        git('init', '-q', '-b', 'main');
        git(
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          'commit',
          '-q',
          '--allow-empty',
          '-m',
          'first',
        );
        return (await http.post('/repos', { path: dir })).body.data.id as string;
      },
      newSession: async (repoId: string) =>
        (await http.post('/sessions', { repo_id: repoId, branch: 'main', workspace_mode: 'folder' })).body.data,
      agentBrowses: (repoId: string) => daemon.app.get(BrowserProfiles).agentAccess(repoId),
    };
  }

  it('answers 409 on every path that saves one, and saves nothing', async () => {
    const { http, addRepo } = await startWithRepos(await tempDir(), LOCKED);
    const repoId = await addRepo('orders-api');
    const refused = [
      await http.put(`/repos/${repoId}/settings/browser.agent_access`, { value: true }),
      await http.put(`/repos/${repoId}/settings/session_defaults.access_mode`, { value: AccessMode.Full }),
      await http.put(`/repos/${repoId}/session-defaults`, { model: Model.Opus, effort: null }),
      await http.put(`/repos/${repoId}/session-defaults`, { model: null, effort: Effort.Max }),
      await http.patch(`/repos/${repoId}`, { name: 'Orders', default_access_mode: AccessMode.Full }),
    ];
    expect(refused.map((answer) => [answer.status, answer.body.error?.code, answer.body.error?.message])).toEqual(
      [
        'browser.agent_access',
        'session_defaults.access_mode',
        'session_defaults.model',
        'session_defaults.effort',
        'session_defaults.access_mode',
      ].map((id) => [409, 'setting_locked', `Example Corp manages ${id}: it cannot be changed here.`]),
    );
    expect((await http.get('/settings/repo-overrides')).body.data).toEqual([]);
    expect((await http.get(`/repos/${repoId}/session-defaults`)).body.data).toEqual({ model: null, effort: null });
    expect((await http.get('/repos')).body.data).toEqual([
      expect.objectContaining({ name: 'orders-api', default_access_mode: null }),
    ]);
    // A setting the policy leaves alone stays the Repo's to set.
    expect((await http.put(`/repos/${repoId}/settings/continue_after_restart`, { value: false })).status).toBe(200);
  });

  it('refuses each field of a setting locked as a whole', async () => {
    const { http, addRepo } = await startWithRepos(
      await tempDir(),
      policy({
        settings: {
          continue_after_restart: { value: true, locked: true },
          session_lifecycle: { value: SESSION_LIFECYCLE_DEFAULTS, locked: true },
        },
      }),
    );
    const repoId = await addRepo('orders-api');
    for (const id of ['continue_after_restart', 'session_lifecycle.auto_settle_on_merge']) {
      const answer = await http.put(`/repos/${repoId}/settings/${id}`, { value: false });
      expect([id, answer.status, answer.body.error?.code]).toEqual([id, 409, 'setting_locked']);
    }
  });

  it('does not use one saved before the policy, and can still clear it', async () => {
    const dataDir = await tempDir();
    const before = await startWithRepos(dataDir);
    const [orders, billing] = [await before.addRepo('orders-api'), await before.addRepo('billing')];
    const ownOrders = { model: Model.Opus, effort: Effort.Max };
    await before.http.put(`/repos/${orders}/session-defaults`, ownOrders);
    await before.http.patch(`/repos/${orders}`, { default_access_mode: AccessMode.AcceptEdits });
    const ownBilling = {
      'session_defaults.model': Model.Opus,
      'session_defaults.effort': Effort.Max,
      'session_defaults.access_mode': AccessMode.AcceptEdits,
      'browser.agent_access': true,
    };
    for (const [id, value] of Object.entries(ownBilling)) {
      await before.http.put(`/repos/${billing}/settings/${id}`, { value });
    }
    const own = { ...ownOrders, access_mode: AccessMode.AcceptEdits };
    expect(await before.newSession(orders)).toMatchObject(own);
    expect(await before.newSession(billing)).toMatchObject(own);
    await before.daemon.stop();

    const { http, newSession, agentBrowses } = await startWithRepos(dataDir, LOCKED);
    const managed = { model: Model.Sonnet, effort: Effort.Low, access_mode: AccessMode.Supervised };
    expect(await newSession(orders)).toMatchObject(managed);
    expect(await newSession(billing)).toMatchObject(managed);
    expect(agentBrowses(billing)).toBe(false);

    const cleared = [
      await http.put(`/repos/${orders}/session-defaults`, { model: null, effort: null }),
      await http.patch(`/repos/${orders}`, { default_access_mode: null }),
      await http.delete(`/repos/${billing}/settings/browser.agent_access`),
      await http.delete(`/repos/${billing}/settings`),
    ];
    expect(cleared.map((answer) => answer.status)).toEqual([200, 200, 204, 204]);
    expect((await http.get('/settings/repo-overrides')).body.data).toEqual([]);
  });
});
