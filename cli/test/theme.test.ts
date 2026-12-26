import { writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cli } from './admin-daemon';
import { tempDir } from './helpers';

type Call = { method: string; url: string; body: unknown };

/** A daemon with the themes routes, recording each call; `harbour` is published. */
async function fakeDaemon() {
  const calls: Call[] = [];
  let defaults = { theme: '', theme_set_at: '', appearance: '', appearance_set_at: '' };
  const themes = [{ id: 'harbour', name: 'Harbour', appearance: 'dark', canvas: '#101820', accent: '#3aa0ff' }];
  const state = () => ({ defaults, themes, themes_dir: '/data/themes' });
  const server: Server = createServer((request, response) => {
    let raw = '';
    request.on('data', (chunk) => {
      raw += chunk;
    });
    request.on('end', () => {
      const body = raw === '' ? undefined : (JSON.parse(raw) as Record<string, string>);
      calls.push({ method: request.method ?? '', url: request.url ?? '', body });
      const send = (status: number, value: unknown) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(value));
      };
      const key = `${request.method} ${request.url}`;
      if (key === 'GET /api/health') return send(200, { data: { status: 'ok', version: '1.0.0', started_at: '' } });
      if (key === 'GET /api/themes') return send(200, { data: state() });
      if (key === 'DELETE /api/themes/defaults') {
        defaults = { ...defaults, theme: '', appearance: '' };
        return send(200, { data: state() });
      }
      if (key === 'PUT /api/themes/defaults' && body) {
        if (body.theme_id === 'nowhere') {
          return send(404, {
            error: { code: 'not_found', message: 'No theme "nowhere" is published or built in\u001b[2J' },
          });
        }
        if (body.theme_id) defaults = { ...defaults, theme: body.theme_id, theme_set_at: 'now' };
        if (body.appearance) defaults = { ...defaults, appearance: body.appearance, appearance_set_at: 'now' };
        return send(200, { data: state() });
      }
      send(404, { error: { code: 'not_found', message: 'no' } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const dataDir = await tempDir('theme-data-');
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
  await writeFile(path.join(dataDir, 'daemon.lock'), `${process.pid}\n`);
  return { calls, dataDir, close: () => new Promise((resolve) => server.close(resolve)) };
}

const daemons: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close();
});
async function started() {
  const daemon = await fakeDaemon();
  daemons.push(daemon);
  return daemon;
}

describe('ops-console theme', () => {
  it('shows the Environment theme and the Published themes', async () => {
    const daemon = await started();
    const shown = await cli(daemon.dataDir, ['theme', 'show']);
    expect(shown.code).toBe(0);
    expect(shown.stdout).toContain('environment theme  not set');
    expect(shown.stdout).toContain('published          harbour');
  });

  it('sets a theme by id with a mode, and says why an unknown one was refused', async () => {
    const daemon = await started();
    const set = await cli(daemon.dataDir, ['theme', 'set', 'harbour', '--appearance', 'dark']);
    expect(set.code).toBe(0);
    expect(set.stdout).toContain('environment theme  harbour');
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'PUT', body: { theme_id: 'harbour', appearance: 'dark' } });

    const refused = await cli(daemon.dataDir, ['theme', 'set', 'nowhere']);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain('No theme "nowhere" is published or built in\\u001b[2J');
    expect((await cli(daemon.dataDir, ['theme', 'set', '--appearance', 'dim'])).code).toBe(2);
  });

  it('publishes a theme file under its name, or --id, and sets it', async () => {
    const daemon = await started();
    const file = path.join(daemon.dataDir, 'Sea Glass.json');
    await writeFile(
      file,
      JSON.stringify({ name: 'Sea Glass', appearance: 'light', canvas: '#f4fbfa', accent: '#118877' }),
    );
    const set = await cli(daemon.dataDir, ['theme', 'set', file]);
    expect(set.code).toBe(0);
    expect(set.stdout).toContain('as "sea-glass"');
    expect(daemon.calls.at(-1)?.body).toMatchObject({ theme_id: 'sea-glass', theme: { name: 'Sea Glass' } });

    await cli(daemon.dataDir, ['theme', 'set', file, '--id', 'glass']);
    expect(daemon.calls.at(-1)?.body).toMatchObject({ theme_id: 'glass' });

    await writeFile(file, '{"name": 3}');
    expect((await cli(daemon.dataDir, ['theme', 'set', file])).stderr).toContain('is not a theme file');
  });

  it('clears the theme', async () => {
    const daemon = await started();
    const cleared = await cli(daemon.dataDir, ['theme', 'clear']);
    expect(cleared.code).toBe(0);
    expect(daemon.calls.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/themes/defaults' });
  });
});
