import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ManagedPolicyError, Model } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { ManagedPolicy } from '../src/policy/managed-policy';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { FakeTailscale } from './fakes/tailscale';
import { freePort, startTestDaemon, type TestDaemon, tempDir } from './helpers';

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
          mcpClients: false,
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
        mcp_clients: false,
        otlp_export: true,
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

describe('Managed policy on Remote access', () => {
  const daemons: TestDaemon[] = [];
  afterEach(async () => {
    for (const daemon of daemons.splice(0)) await daemon.stop();
  });
  async function startRemote(document: object, options: { dataDir?: string; tailscale?: FakeTailscale } = {}) {
    const daemon = await startTestDaemon({ policy: document, ...options });
    daemons.push(daemon);
    return daemon;
  }
  const local = (daemon: TestDaemon) => ({ Authorization: `Bearer ${daemon.token}` });

  it('refuses a Remote access mode the policy leaves out, and keeps it off', async () => {
    const daemon = await startRemote(policy({ limits: { remoteAccess: { modes: ['tailscale'] } } }));
    const put = await request(daemon.url)
      .put('/api/remote-access')
      .set(local(daemon))
      .send({ mode: 'lan', port: await freePort() });
    expect(put.status).toBe(403);
    expect(put.body.error).toEqual({
      code: 'policy_denied',
      message: "Example Corp's policy does not allow Remote access on this network.",
    });
    const view = await request(daemon.url).get('/api/remote-access').set(local(daemon));
    expect(view.body.data.mode).toBe('off');
  });

  it('closes a mode left on before the policy, and takes down the Tailscale route this console added', async () => {
    const dataDir = await tempDir();
    const tailscale = new FakeTailscale();
    const before = await startTestDaemon({ dataDir, tailscale });
    const port = await freePort();
    await request(before.url).put('/api/remote-access').set(local(before)).send({ mode: 'tailscale', port });
    expect(tailscale.served).toBe(port);
    await before.stop();

    const daemon = await startRemote(policy({ limits: { remoteAccess: { modes: [] } } }), { dataDir, tailscale });
    expect(tailscale.served).toBeNull();
    const view = await request(daemon.url).get('/api/remote-access').set(local(daemon));
    expect(view.body.data).toMatchObject({ mode: 'off', error: expect.stringContaining('Example Corp') });
  });

  it('holds every new device to approval and refuses turning approval off', async () => {
    const daemon = await startRemote(policy({ limits: { remoteAccess: { requireApproval: true } } }));
    const view = await request(daemon.url).get('/api/remote-access').set(local(daemon));
    expect(view.body.data.require_approval).toBe(true);
    const off = await request(daemon.url)
      .patch('/api/remote-access')
      .set(local(daemon))
      .send({ require_approval: false });
    expect(off.status).toBe(409);
    expect(off.body.error.code).toBe('setting_locked');
  });

  it('refuses a Pairing code with a Scope beyond the policy; Read is always allowed', async () => {
    const daemon = await startRemote(policy({ limits: { remoteAccess: { scopes: ['sessions'] } } }));
    await request(daemon.url)
      .put('/api/remote-access')
      .set(local(daemon))
      .send({ mode: 'lan', port: await freePort() });
    const wide = await request(daemon.url)
      .post('/api/pairing-codes')
      .set(local(daemon))
      .send({ scopes: ['sessions', 'terminal'] });
    expect(wide.status).toBe(403);
    expect(wide.body.error.message).toBe(
      "Example Corp's policy does not allow pairing a device with the terminal Scope.",
    );
    const narrow = await request(daemon.url)
      .post('/api/pairing-codes')
      .set(local(daemon))
      .send({ scopes: ['read', 'sessions'] });
    expect(narrow.status).toBe(201);
  });
});
