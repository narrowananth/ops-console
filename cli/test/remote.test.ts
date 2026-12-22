import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { terminalQr } from '../src/remote';
import { cli } from './admin-daemon';
import { tempDir } from './helpers';

const DEVICE = {
  id: 'dev_one',
  name: 'Laptop · Firefox',
  scopes: ['read', 'sessions'],
  route: 'lan',
  state: 'active',
  created_at: '2026-12-21T10:00:00.000Z',
  last_seen_at: '2026-12-21T10:05:00.000Z',
  last_address: '192.0.2.10',
  verification_code: 'AB12-CD34',
  approval_expires_at: null,
  approved_at: '2026-12-21T10:00:00.000Z',
  current: false,
};

/** Waiting for approval: its wait ends nine minutes from now. */
const WAITING = () => ({
  ...DEVICE,
  id: 'dev_two',
  name: 'Phone · Safari',
  state: 'pending',
  verification_code: 'K7QF-M2XP',
  approval_expires_at: new Date(Date.now() + 9 * 60_000).toISOString(),
  approved_at: null,
});

/** A second device waiting that shows the same code as `WAITING`, so a code alone is ambiguous. */
const TWIN = () => ({ ...WAITING(), id: 'dev_three', name: 'Tablet · Chrome' });

type Call = { method: string; url: string; body: unknown };

/** A daemon with the Remote access routes as the spec gives them, recording each call. */
async function fakeDaemon(listed: () => unknown[] = () => [DEVICE, WAITING()]) {
  const calls: Call[] = [];
  let mode = 'off';
  let requireApproval = false;
  const view = () => ({
    mode,
    port: 4546,
    addresses: mode === 'off' ? [] : ['http://192.0.2.1:4546'],
    error: null,
    active_devices: 1,
    pending_devices: 1,
    require_approval: requireApproval,
    machine: 'devbox',
    device: null,
    tailnet: null,
  });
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
      if (key === 'GET /api/remote-access') return send(200, { data: view() });
      if (key === 'PUT /api/remote-access') {
        const next = (body as { mode: string }).mode;
        if (next === 'tailscale') {
          return send(424, { error: { code: 'tailscale_unavailable', message: 'Tailscale is not running.' } });
        }
        mode = next;
        return send(200, { data: view() });
      }
      if (key === 'POST /api/pairing-codes') {
        if (mode === 'off')
          return send(409, { error: { code: 'remote_access_off', message: 'Turn on Remote access first' } });
        const scopes = ['read', ...(body as { scopes: string[] }).scopes];
        return send(201, {
          data: {
            code: 'K7QF-M2XP-9H',
            link: 'http://192.0.2.1:4546/pair#code=secret',
            expires_at: '2026-12-21T10:10:00.000Z',
            scopes,
          },
        });
      }
      if (key === 'PATCH /api/remote-access') {
        requireApproval = (body as { require_approval: boolean }).require_approval;
        return send(200, { data: view() });
      }
      if (key === 'GET /api/paired-devices') return send(200, { data: listed() });
      if (key === 'DELETE /api/paired-devices/dev_one' || key === 'DELETE /api/paired-devices/dev_two')
        return send(204);
      if (key === 'POST /api/paired-devices/dev_two/approve')
        return send(200, { data: { ...WAITING(), state: 'active' } });
      send(404, { error: { code: 'not_found', message: 'no' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dataDir = await tempDir('remote-data-');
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
async function started(listed?: () => unknown[]) {
  const daemon = await fakeDaemon(listed);
  daemons.push(daemon);
  return daemon;
}

describe('ops-console remote, pair and devices', () => {
  it('prints Remote access and sets it, with the port', async () => {
    const daemon = await started();
    const shown = await cli(daemon.dataDir, ['remote']);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain('mode       off');

    const set = await cli(daemon.dataDir, ['remote', 'lan', '--port', '4600']);
    expect(set.code).toBe(0);
    expect(set.stdout).toContain('http://192.0.2.1:4546');
    expect(set.stdout).toContain('unencrypted');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PUT', body: { mode: 'lan', port: 4600 } });
  });

  it('says why a change failed and exits 1', async () => {
    const daemon = await started();
    const result = await cli(daemon.dataDir, ['remote', 'tailscale']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('Tailscale is not running.');
    expect((await cli(daemon.dataDir, ['remote', 'everywhere'])).code).toBe(2);
  });

  it('makes a Pairing code with the scopes asked, printed as a QR, a link and a code', async () => {
    const daemon = await started();
    expect((await cli(daemon.dataDir, ['pair'])).stderr).toContain('Turn on Remote access first');

    await cli(daemon.dataDir, ['remote', 'lan']);
    const result = await cli(daemon.dataDir, [
      'pair',
      '--scope',
      'sessions',
      '--scope',
      'terminal',
      '--name',
      'Laptop',
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('█');
    expect(result.stdout).toContain('code     K7QF-M2XP-9H');
    expect(result.stdout).toContain('link     http://192.0.2.1:4546/pair#code=secret');
    expect(result.stdout).toContain('The agent can run commands');
    expect(daemon.calls.at(-1)?.body).toEqual({ scopes: ['sessions', 'terminal'], label: 'Laptop' });

    expect((await cli(daemon.dataDir, ['pair', '--scope', 'root'])).code).toBe(2);
  });

  it('lists Paired devices and revokes one', async () => {
    const daemon = await started();
    const list = await cli(daemon.dataDir, ['devices']);
    expect(list.code).toBe(0);
    expect(list.stdout).toContain('dev_one  AB12-CD34  active  lan');
    expect(list.stdout).toContain('Laptop · Firefox');
    expect(list.stdout).toMatch(/dev_two {2}K7QF-M2XP {2}pending \((9:00|8:5\d) left\)/);

    const revoke = await cli(daemon.dataDir, ['devices', 'revoke', 'dev_one']);
    expect(revoke.code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/paired-devices/dev_one' });
  });

  it('shows the approval rule and the devices waiting, and turns approval on', async () => {
    const daemon = await started();
    const shown = await cli(daemon.dataDir, ['remote']);
    expect(shown.stdout).toContain('1 active, 1 waiting for approval');
    expect(shown.stdout).toContain('approval   off');

    const on = await cli(daemon.dataDir, ['remote', 'approval', 'on']);
    expect(on.code).toBe(0);
    expect(on.stdout).toContain('approval   required for new devices');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PATCH', body: { require_approval: true } });
    expect((await cli(daemon.dataDir, ['remote', 'approval', 'maybe'])).code).toBe(2);
  });

  it('approves or denies the waiting device that shows a code, typed in any case and without the dash', async () => {
    const daemon = await started();
    const approved = await cli(daemon.dataDir, ['devices', 'approve', 'k7qfm2xp']);
    expect(approved.code).toBe(0);
    expect(approved.stdout).toContain('Approved Phone · Safari (K7QF-M2XP)');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'POST', url: '/api/paired-devices/dev_two/approve' });

    const denied = await cli(daemon.dataDir, ['devices', 'deny', 'K7QF-M2XP']);
    expect(denied.code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/paired-devices/dev_two' });

    // An active device's code is not one to approve.
    const active = await cli(daemon.dataDir, ['devices', 'approve', 'AB12-CD34']);
    expect(active.code).toBe(1);
    expect(active.stderr).toContain('No device waiting for approval shows AB12-CD34.');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'GET' });
  });

  it('approves neither of two waiting devices that show the same code', async () => {
    const daemon = await started(() => [WAITING(), TWIN()]);
    const result = await cli(daemon.dataDir, ['devices', 'approve', 'K7QF-M2XP']);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('More than one device shows K7QF-M2XP');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'GET' });
  });

  it('up --lan writes OPS_CONSOLE_LAN to service.env and listens on the network; --no-lan turns it off', async () => {
    const daemon = await started();
    const lan = await cli(daemon.dataDir, ['up', '--lan']);
    expect(lan.code).toBe(0);
    expect(await readFile(path.join(daemon.dataDir, 'service.env'), 'utf8')).toBe('OPS_CONSOLE_LAN=true\n');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PUT', body: { mode: 'lan' } });
    expect(lan.stdout).toContain('mode       lan');
    expect(lan.stdout).toContain('ops-console pair');

    const off = await cli(daemon.dataDir, ['up', '--no-lan']);
    expect(off.code).toBe(0);
    expect(await readFile(path.join(daemon.dataDir, 'service.env'), 'utf8')).toBe('OPS_CONSOLE_LAN=false\n');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PUT', body: { mode: 'off' } });

    // Without a flag it only shows how other devices reach the console.
    const shown = await cli(daemon.dataDir, ['up']);
    expect(shown.stdout).toContain('mode       off');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'GET', url: '/api/remote-access' });
    expect((await cli(daemon.dataDir, ['up', '--lan', '--no-lan'])).code).toBe(2);
  });

  it('trace summary reads the data folder the CLI runs on', async () => {
    const daemon = await started();
    const end = `${BigInt(Date.now() - 1000) * 1_000_000n}`;
    await mkdir(path.join(daemon.dataDir, 'traces'));
    await writeFile(
      path.join(daemon.dataDir, 'traces', 'daemon.trace.ndjson'),
      `${JSON.stringify({ name: 'GET /api/health', durationMs: 4, endTimeUnixNano: end })}\n`,
    );
    const result = await cli(daemon.dataDir, ['trace', 'summary', '--since', '5m']);
    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^GET \/api\/health +1 +- +4ms +4ms +4ms +0 +0$/m);
  });

  it('draws a square QR code with a quiet zone', () => {
    const lines = terminalQr('http://192.0.2.1:4546/pair#code=secret').split('\n');
    expect(new Set(lines.map((line) => line.length)).size).toBe(1);
    expect(lines[0]).toMatch(/^█+$/);
  });
});
