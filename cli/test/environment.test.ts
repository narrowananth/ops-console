import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { LAUNCH_MARKER } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { type SshHelperDeps, sshHelper } from '../src/environment';
import { cli } from './admin-daemon';
import { tempDir } from './helpers';

const OWN = {
  id: 'env_here',
  label: 'Studio',
  detected_label: 'studio-mac',
  label_set: true,
  version: '1.0.0',
  platform: 'darwin',
  machine_kind: 'laptop',
  capabilities: ['delegation', 'handoff', 'environment_tools', 'ssh'],
};

const LINK = {
  id: 'lnk_one',
  kind: 'ssh',
  label: 'devbox',
  target: { kind: 'ssh', host: 'devbox.example.com', user: 'ops', port: 2222, install: true },
  state: 'connected',
  error: null,
  remote_id: 'env_there',
  remote_version: '0.9.0',
  machine_kind: 'server',
  platform: 'linux',
  capabilities: [],
  outdated: true,
  scopes: ['read'],
  verification_code: null,
  password_prompt: null,
  addresses: [],
  created_at: '2026-12-22T10:00:00.000Z',
  last_connected_at: '2026-12-22T10:01:00.000Z',
};

const TWIN = { ...LINK, id: 'lnk_two', target: { kind: 'wsl', distro: 'Ubuntu', install: true }, kind: 'wsl' };

type Call = { method: string; url: string; body: unknown };

/** A daemon with the environment routes as the spec gives them, recording each call. */
async function fakeDaemon(links: unknown[] = [LINK]) {
  const calls: Call[] = [];
  const server: Server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      const body: unknown = raw === '' ? undefined : JSON.parse(raw);
      calls.push({ method: request.method ?? '', url: request.url ?? '', body });
      const send = (status: number, value?: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(value === undefined ? undefined : JSON.stringify(value));
      };
      if (request.headers.authorization !== 'Bearer t0ken')
        return send(401, { error: { code: 'unauthorized', message: 'no' } });
      const key = `${request.method} ${request.url}`;
      if (key === 'GET /api/health') return send(200, { data: { status: 'ok', version: '1.0.0', started_at: '' } });
      if (key === 'GET /api/environment') return send(200, { data: OWN });
      if (key === 'PATCH /api/environment') {
        const label = (body as { label: string | null }).label;
        return send(200, { data: { ...OWN, label: label ?? OWN.detected_label, label_set: label !== null } });
      }
      if (key === 'GET /api/environments') return send(200, { data: links });
      if (key === 'POST /api/environments') {
        const made = body as { kind: string; host?: string };
        if (made.host === 'nowhere.example.com')
          return send(409, { error: { code: 'invalid_state', message: 'That host is linked already.' } });
        return send(201, { data: { ...LINK, state: 'connecting', label: made.host ?? 'linked' } });
      }
      if (key === 'DELETE /api/environments/lnk_one') return send(204);
      if (key === 'POST /api/environments/lnk_one/reconnect')
        return send(200, { data: { ...LINK, state: 'connecting' } });
      send(404, { error: { code: 'not_found', message: 'no' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dataDir = await tempDir('environment-data-');
  await writeFile(
    path.join(dataDir, 'runtime.json'),
    JSON.stringify({
      pid: process.pid,
      port: (server.address() as AddressInfo).port,
      version: '1.0.0',
      started_at: '',
      token: 't0ken',
    }),
  );
  return { calls, dataDir, close: () => new Promise((resolve) => server.close(resolve)) };
}

const daemons: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close();
});
async function started(links?: unknown[]) {
  const daemon = await fakeDaemon(links);
  daemons.push(daemon);
  return daemon;
}

describe('ops-console environment', () => {
  it('prints this Environment and its Linked environments', async () => {
    const daemon = await started();
    const shown = await cli(daemon.dataDir, ['environment']);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain('label      Studio');
    expect(shown.stdout).toContain('machine    laptop, darwin');
    expect(shown.stdout).toContain('ssh ops@devbox.example.com:2222');
    expect(shown.stdout).toContain('runs 0.9.0');
  });

  it('says so when nothing is linked', async () => {
    const daemon = await started([]);
    const shown = await cli(daemon.dataDir, ['environment']);
    expect(shown.stdout).toContain('linked     (none)');
  });

  it('names this machine and goes back to its own name', async () => {
    const daemon = await started();
    const named = await cli(daemon.dataDir, ['environment', 'name', 'Work', 'laptop']);
    expect(named.code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { label: 'Work laptop' } });

    const reset = await cli(daemon.dataDir, ['environment', 'name', '--reset']);
    expect(reset.code).toBe(0);
    expect(reset.stdout).toContain('(the machine name)');
    expect(daemon.calls.at(-1)).toMatchObject({ body: { label: null } });

    const both = await cli(daemon.dataDir, ['environment', 'name', 'Work', '--reset']);
    expect(both.code).toBe(2);
  });

  it('links over SSH with its user, port and label', async () => {
    const daemon = await started();
    const linked = await cli(daemon.dataDir, [
      'environment',
      'link',
      'ssh',
      'devbox.example.com',
      '--user',
      'ops',
      '--port',
      '2222',
      '--no-install',
      '--label',
      'Build box',
    ]);
    expect(linked.code).toBe(0);
    expect(linked.stdout).toContain('connecting');
    expect(daemon.calls.at(-1)).toMatchObject({
      method: 'POST',
      url: '/api/environments',
      body: { kind: 'ssh', host: 'devbox.example.com', user: 'ops', port: 2222, install: false, label: 'Build box' },
    });
  });

  it('links WSL and a console by its pairing link', async () => {
    const daemon = await started();
    expect((await cli(daemon.dataDir, ['environment', 'link', 'wsl', 'Ubuntu'])).code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({ body: { kind: 'wsl', distro: 'Ubuntu', install: true } });

    const link = 'https://devbox.example.com/pair#code=secret';
    expect((await cli(daemon.dataDir, ['environment', 'link', 'console', link])).code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({ body: { kind: 'console', link } });
  });

  it('refuses a bad port, an unknown kind and passes on the daemon refusal', async () => {
    const daemon = await started();
    const port = await cli(daemon.dataDir, ['environment', 'link', 'ssh', 'devbox', '--port', 'x']);
    expect(port.code).toBe(2);
    expect(port.stderr).toContain('--port takes a port number.');

    const kind = await cli(daemon.dataDir, ['environment', 'link', 'telnet', 'devbox']);
    expect(kind.code).toBe(2);
    expect(kind.stderr).toContain('Usage: ops-console environment');

    const refused = await cli(daemon.dataDir, ['environment', 'link', 'ssh', 'nowhere.example.com']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('Not linked: That host is linked already.');
  });

  it('reconnects and unlinks by label or id', async () => {
    const daemon = await started();
    const again = await cli(daemon.dataDir, ['environment', 'reconnect', 'DEVBOX']);
    expect(again.code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/environments/lnk_one/reconnect' });

    const gone = await cli(daemon.dataDir, ['environment', 'unlink', 'lnk_one']);
    expect(gone.code).toBe(0);
    expect(gone.stdout).toContain('Unlinked devbox.');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/environments/lnk_one' });

    const none = await cli(daemon.dataDir, ['environment', 'unlink', 'elsewhere']);
    expect(none.code).toBe(1);
    expect(none.stderr).toContain('No Linked environment is named elsewhere.');
  });

  it('asks for the id when two links share a label', async () => {
    const daemon = await started([LINK, TWIN]);
    const both = await cli(daemon.dataDir, ['environment', 'unlink', 'devbox']);
    expect(both.code).toBe(1);
    expect(both.stderr).toContain('Several are named devbox: give its id.');
  });
});

describe('ops-console __ssh-helper launch', () => {
  const RUNNING = { pid: 1, port: 4545, version: '1.0.0', started_at: '', token: 't0ken' };

  function deps(overrides: Partial<SshHelperDeps> = {}) {
    const printed: string[] = [];
    let starts = 0;
    const made: SshHelperDeps = {
      running: async () => RUNNING,
      start: async () => {
        starts += 1;
        return 0;
      },
      updating: () => false,
      print: (line) => printed.push(line),
      ...overrides,
    };
    const answer = () => JSON.parse((printed.at(-1) ?? '').slice(LAUNCH_MARKER.length)) as unknown;
    return { deps: made, printed, answer, starts: () => starts };
  }

  it('prints the running console port, token and version on a marked line', async () => {
    const helper = deps();
    expect(await sshHelper(['launch'], helper.deps)).toBe(0);
    expect(helper.printed.at(-1)?.startsWith(LAUNCH_MARKER)).toBe(true);
    expect(helper.answer()).toEqual({ port: 4545, token: 't0ken', version: '1.0.0' });
    expect(helper.starts()).toBe(0);
  });

  it('starts a console that is not running, then answers', async () => {
    let up = false;
    const helper = deps({
      running: async () => (up ? RUNNING : null),
      start: async () => {
        up = true;
        return 0;
      },
    });
    await sshHelper(['launch'], helper.deps);
    expect(helper.answer()).toMatchObject({ port: 4545 });
  });

  it('answers not_started when the console does not come up', async () => {
    const helper = deps({ running: async () => null, start: async () => 1 });
    await sshHelper(['launch'], helper.deps);
    expect(helper.answer()).toEqual({ error: 'not_started' });
  });

  it('answers updating while an update replaces the install', async () => {
    const helper = deps({ updating: () => true });
    await sshHelper(['launch'], helper.deps);
    expect(helper.answer()).toEqual({ error: 'updating' });
  });

  it('refuses anything but launch', async () => {
    const helper = deps();
    expect(await sshHelper([], helper.deps)).toBe(2);
    expect(helper.printed[0]).toContain('Usage');
  });

  it('reads the update marker a live update leaves, and ignores a dead one', async () => {
    const daemon = await started();
    await writeFile(path.join(daemon.dataDir, 'updating'), String(process.pid));
    const live = await cli(daemon.dataDir, ['__ssh-helper', 'launch']);
    expect(live.stdout).toContain(`${LAUNCH_MARKER}{"error":"updating"}`);

    await writeFile(path.join(daemon.dataDir, 'updating'), '999999999');
    const dead = await cli(daemon.dataDir, ['__ssh-helper', 'launch']);
    expect(dead.stdout).toContain(`${LAUNCH_MARKER}{"port":`);
    expect(dead.stdout).toContain('"token":"t0ken"');
  });
});
