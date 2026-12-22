import { AccessMode, Scope } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { environmentAgentTools } from '../src/agent/environment-tools';
import { AgentEnvironmentTools } from '../src/environments/agent-environment-tools';
import { EnvironmentsModule } from '../src/environments/environments.module';
import type { MachineFacts } from '../src/environments/machine-facts';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { freePort } from './helpers';

const running: AgentDaemon[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

const FACTS: MachineFacts = {
  platform: 'linux',
  computerName: null,
  hostname: 'devbox',
  procVersion: null,
  container: false,
  vendor: null,
  product: null,
  chassis: null,
  battery: false,
  hypervisor: false,
  headless: true,
};

async function start(): Promise<AgentDaemon> {
  const daemon = await startAgentDaemon({
    modules: [
      EnvironmentsModule.forRoot({ facts: async () => FACTS, tools: { programs: { ssh: 'false', wsl: 'false' } } }),
    ],
  });
  running.push(daemon);
  return daemon;
}

async function lan(daemon: AgentDaemon): Promise<string> {
  const port = await freePort();
  const put = await api(daemon).put('/remote-access', { mode: 'lan', port });
  expect(put.status).toBe(200);
  return `http://127.0.0.1:${port}`;
}

/** A PNG's first bytes, then anything. */
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);

describe('Environment', () => {
  it('names itself after the machine until the operator renames it', async () => {
    const daemon = await start();
    const first = await api(daemon).get('/environment');
    expect(first.body.data).toMatchObject({ label: 'devbox', label_set: false, machine_kind: 'server' });
    const renamed = await api(daemon).patch('/environment', { label: 'Build box' });
    expect(renamed.body.data).toMatchObject({ id: first.body.data.id, label: 'Build box', label_set: true });
    const back = await api(daemon).patch('/environment', { label: null });
    expect(back.body.data.label).toBe('devbox');
  });

  it('lists no Linked environments at first, and refuses a pairing link without a code', async () => {
    const daemon = await start();
    expect((await api(daemon).get('/environments')).body.data).toEqual([]);
    const bad = await api(daemon).post('/environments', { kind: 'console', link: 'https://devbox.example.com/pair' });
    expect(bad.status).toBe(400);
  });
});

describe('Guest links', () => {
  it('needs Remote access on', async () => {
    const daemon = await start();
    const session = daemon.createSession();
    const made = await api(daemon).post(`/sessions/${session}/guest-shares`);
    expect(made.status).toBe(409);
  });

  it('lets a guest watch one Session and propose a message the operator sends', async () => {
    const daemon = await start();
    const remote = await lan(daemon);
    const session = daemon.createSession();
    const made = await api(daemon).post(`/sessions/${session}/guest-shares`);
    expect(made.status).toBe(201);
    const link = String(made.body.data.link);
    const token = new URLSearchParams(link.slice(link.indexOf('#') + 1)).get('guest') ?? '';
    expect(token).toMatch(/^gsh_/);
    const guest = { Authorization: `Guest ${token}` };

    const view = await request(remote).get('/api/guest').set(guest);
    expect(view.status).toBe(200);
    expect(view.body.data).toMatchObject({ working: false, messages: [] });
    // The token reaches nothing but its Session's guest routes.
    expect((await request(remote).get('/api/sessions').set(guest)).status).toBe(401);
    expect(
      (
        await request(remote)
          .get('/api/guest')
          .set({ Authorization: `Guest ${token}x` })
      ).status,
    ).toBe(401);

    const refused = await request(remote)
      .post('/api/guest/proposals')
      .set(guest)
      .send({
        name: 'Sam',
        text: 'Try the staging build',
        attachments: [{ name: 'a.png', data: Buffer.from('<svg/>').toString('base64') }],
      });
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe('attachment_refused');
    const network = await request(remote)
      .post('/api/guest/proposals')
      .set(guest)
      .send({
        name: 'Sam',
        text: 'x',
        attachments: [{ name: '\\\\server\\share\\a.png', data: PNG.toString('base64') }],
      });
    expect(network.status).toBe(400);

    const proposed = await request(remote)
      .post('/api/guest/proposals')
      .set(guest)
      .send({
        name: 'Sam',
        text: 'Try the staging build',
        attachments: [{ name: 'shot.png', data: PNG.toString('base64') }],
      });
    expect(proposed.status).toBe(201);
    const waiting = (await api(daemon).get(`/sessions/${session}/guest-proposals`)).body.data;
    expect(waiting).toEqual([
      expect.objectContaining({
        name: 'Sam',
        text: 'Try the staging build',
        attachments: [{ name: 'shot.png', type: 'image/png', size: PNG.length }],
      }),
    ]);
    expect((await api(daemon).get(`/sessions/${session}/guest-shares`)).body.data[0]).toMatchObject({
      pending_proposals: 1,
      link: null,
    });

    daemon.sdk.script({ text: 'On it.' });
    const sent = await api(daemon).post(`/guest-proposals/${waiting[0].id}/send`);
    expect(sent.body.data.state).toBe('sent');
    const prompt = await until(
      () => daemon.sdk.calls.at(-1)?.prompt ?? '',
      (text) => text.includes('proposed'),
      'the run to start',
    );
    expect(prompt).toContain('Sam (guest) proposed:\n\nTry the staging build');
    expect(prompt).toContain('shot.png');

    const revoked = await api(daemon).delete(`/guest-shares/${made.body.data.id}`);
    expect(revoked.body.data.revoked).toBe(true);
    expect((await request(remote).get('/api/guest').set(guest)).status).toBe(401);
  });
});

describe('linked consoles', () => {
  it('starts a Delegated task and answers the Environment tools for a Link, fenced to what it started', async () => {
    const host = await start();
    const remote = await lan(host);
    const made = await api(host).post('/pairing-codes', { scopes: [Scope.Sessions] });
    const paired = await request(remote)
      .post('/api/pairings')
      .send({ code: made.body.data.code, name: 'other console', kind: 'console' });
    expect(paired.status).toBe(201);
    const link = { Authorization: `Bearer ${paired.body.data.token}` };
    const other = host.createSession();

    host.sdk.script({ text: 'Fixed and pushed to fix/login.' });
    const delegated = await request(remote)
      .post('/api/delegations')
      .set(link)
      .set('ops-console-access-limit', 'supervised')
      .send({ repo: 'fixture', task: 'Fix the login page', from: { environment: 'laptop', session: 'Login bug' } });
    expect(delegated.status).toBe(201);
    expect(delegated.body.data).toMatchObject({ repo: 'fixture', access_mode: 'supervised' });
    const id = delegated.body.data.session_id;

    const read = await until(
      async () =>
        (await request(remote).post('/api/environment-tools/read_session').set(link).send({ session_id: id })).body
          .data,
      (view) => view?.state === 'idle' && view.replies.length > 0,
      'the delegated Session to reply',
    );
    expect(read.replies.at(-1)).toContain('fix/login');

    const listed = await request(remote).post('/api/environment-tools/list_sessions').set(link).send({});
    expect(listed.body.data.map((one: { id: string }) => one.id)).toEqual([id]);
    const fenced = await request(remote)
      .post('/api/environment-tools/stop_session')
      .set(link)
      .send({ session_id: other });
    expect(fenced.status).toBe(403);
    const environment = await request(remote).post('/api/environment-tools/read_environment').set(link).send({});
    expect(environment.body.data).toMatchObject({ label: 'devbox', running_sessions: 0 });
  });

  it('links another console by its pairing link and proxies calls to it', async () => {
    const host = await start();
    const remote = await lan(host);
    await api(host).patch('/environment', { label: 'Build box' });
    const code = (await api(host).post('/pairing-codes', { scopes: [Scope.Sessions] })).body.data.code;
    const linker = await start();
    const linked = await api(linker).post('/environments', { kind: 'console', link: `${remote}/pair#code=${code}` });
    expect(linked.status).toBe(201);
    const view = await until(
      async () => (await api(linker).get(`/environments/${linked.body.data.id}`)).body.data,
      (one) => one.state === 'connected',
      'the link to connect',
    );
    expect(view).toMatchObject({ kind: 'console', label: 'Build box', scopes: expect.arrayContaining(['sessions']) });
    const proxied = await api(linker).get(`/environments/${view.id}/proxy/environment`);
    expect(proxied.body.data.label).toBe('Build box');
    const devices = (await api(host).get('/paired-devices')).body.data as { kind: string }[];
    expect(devices.map((device) => device.kind)).toEqual(['console']);

    // The linker's agent hands a task to the Build box and follows it there.
    const asker = linker.createSession();
    const tools = environmentAgentTools(linker.app.get(AgentEnvironmentTools), asker, AccessMode.AcceptEdits);
    const call = async (name: string, args: Record<string, unknown>) => {
      const found = tools.find((one) => one.name === name);
      if (!found) throw new Error(`no tool ${name}`);
      const answer = await found.handler(args as never, {});
      const said = (answer.content[0] as { text: string }).text;
      if (answer.isError === true) throw new Error(said);
      return JSON.parse(said);
    };
    expect((await call('read_environment', {})).linked_environments).toMatchObject([{ label: 'Build box' }]);
    host.createSession(); // imports the fixture Repo there
    host.sdk.script({ text: 'Done: the build passes.' });
    const task = await call('delegate_task', { environment: 'Build box', repo: 'fixture', task: 'Run the build' });
    expect(task).toMatchObject({ environment_label: 'Build box', repo: 'fixture', state: 'working' });
    const there = await call('environment_call', {
      environment: 'Build box',
      tool: 'read_session',
      session_id: task.remote_session_id,
    });
    expect(there.access_mode).toBe(AccessMode.AcceptEdits);
    const other = linker.createSession();
    const theirs = environmentAgentTools(linker.app.get(AgentEnvironmentTools), other, AccessMode.Full);
    const refused = await theirs
      .find((one) => one.name === 'cancel_delegated_task')
      ?.handler({ task_id: task.id } as never, {});
    expect(refused?.isError).toBe(true);

    await api(linker).delete(`/environments/${view.id}`);
    expect((await api(linker).get('/environments')).body.data).toEqual([]);
  });
});
