import { Agent, createServer, get as httpGet, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Controller, Get, Module } from '@nestjs/common';
import { AGENT_PAGE_PATH } from '@ops-console/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { KEEP_ALIVE_MS } from '../src/common/http-guard';
import { configureOutboundHttp } from '../src/common/outbound-http';
import { parseRange } from '../src/common/serve-file';
import { socketServer } from '../src/common/socket-heartbeat';
import { startTestDaemon, type TestDaemon } from './helpers';

@Controller('big')
class BigController {
  @Get()
  big() {
    return { data: 'console '.repeat(2000) };
  }
}

@Module({ controllers: [BigController] })
class BigFixtureModule {}

const running: TestDaemon[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  for (const server of servers.splice(0)) server.close();
  configureOutboundHttp({});
});

async function start() {
  const daemon = await startTestDaemon({ modules: [{ module: BigFixtureModule }] });
  running.push(daemon);
  return daemon;
}

const local = (daemon: TestDaemon) => ({ Authorization: `Bearer ${daemon.token}` });

describe('http transport', () => {
  it('sends anti-framing and no-sniff headers on every response, refused ones too', async () => {
    const daemon = await start();
    for (const response of [
      await request(daemon.url).get('/api/health').set(local(daemon)),
      await request(daemon.url).get('/api/health'),
    ]) {
      expect(response.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(response.headers['content-security-policy']).toBe("frame-ancestors 'self'");
      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['referrer-policy']).toBe('no-referrer');
    }
  });

  it('refuses a Host that does not name this machine, as a rebound domain sends', async () => {
    const daemon = await start();
    const rebound = await request(daemon.url).get('/api/health').set(local(daemon)).set('Host', 'evil.example.com');
    expect(rebound.status).toBe(403);
    expect(rebound.body.error.code).toBe('host_not_allowed');
    for (const host of [`127.0.0.1:${daemon.port}`, `localhost:${daemon.port}`]) {
      expect((await request(daemon.url).get('/api/health').set(local(daemon)).set('Host', host)).status).toBe(200);
    }
  });

  it('refuses a request another site started, and lets the console’s own page through', async () => {
    const daemon = await start();
    const crossSite = await request(daemon.url)
      .get('/api/health')
      .set(local(daemon))
      .set('Sec-Fetch-Site', 'cross-site');
    expect(crossSite.status).toBe(403);
    expect(crossSite.body.error.code).toBe('cross_site');
    const foreign = await request(daemon.url)
      .get('/api/health')
      .set(local(daemon))
      .set('Origin', 'https://evil.example.com');
    expect(foreign.status).toBe(403);
    const own = await request(daemon.url)
      .get('/api/health')
      .set(local(daemon))
      .set('Origin', `http://127.0.0.1:${daemon.port}`)
      .set('Sec-Fetch-Site', 'same-origin');
    expect(own.status).toBe(200);
  });

  it('lets a tab open the home page from a file, as `ops-console open` does, and no other address', async () => {
    const daemon = await start();
    const from = (method: 'get' | 'post', path: string, dest: string, mode = 'navigate') =>
      request(daemon.url)
        [method](path)
        .set({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': mode, 'Sec-Fetch-Dest': dest });
    expect((await from('get', '/', 'document')).body.error?.code).not.toBe('cross_site');
    for (const refused of [
      await from('get', '/settings', 'document'),
      await from('get', '/api/health', 'document').set(local(daemon)),
      await from('post', '/', 'document'),
      await from('get', '/', 'iframe'),
      await from('get', '/', 'empty', 'no-cors'),
    ]) {
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('cross_site');
    }
  });

  it('lets an agent’s page load its own frame again, which a sandbox makes cross-site, and nothing else', async () => {
    const daemon = await start();
    const from = (path: string, dest: string, mode = 'navigate') =>
      request(daemon.url)
        .get(path)
        .set({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': mode, 'Sec-Fetch-Dest': dest });
    expect((await from(AGENT_PAGE_PATH, 'iframe')).body.error?.code).not.toBe('cross_site');
    for (const refused of [
      await from(AGENT_PAGE_PATH, 'document'),
      await from(AGENT_PAGE_PATH, 'empty', 'cors'),
      await from('/', 'iframe'),
      await from('/api/health', 'iframe').set(local(daemon)),
    ]) {
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('cross_site');
    }
  });

  it('refuses a socket another site opens', async () => {
    const daemon = await start();
    const socket = new WebSocket(`${daemon.url.replace('http', 'ws')}/ws`, ['ops-console', daemon.token], {
      origin: 'https://evil.example.com',
    });
    socket.on('error', () => {});
    const status = await new Promise<number>((resolve) => {
      socket.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
      socket.once('open', () => resolve(101));
    });
    expect(status).toBe(403);
  });

  it('compresses a large answer for a client that takes gzip or brotli', async () => {
    const daemon = await start();
    const gzip = await request(daemon.url).get('/api/big').set(local(daemon)).set('Accept-Encoding', 'gzip');
    expect(gzip.headers['content-encoding']).toBe('gzip');
    expect(gzip.body.data).toContain('console');
    const br = await request(daemon.url).get('/api/big').set(local(daemon)).set('Accept-Encoding', 'br');
    expect(br.headers['content-encoding']).toBe('br');
  });

  it('keeps idle connections open longer than a proxy holds them', async () => {
    const daemon = await start();
    const agent = new Agent({ keepAlive: true });
    const header = await new Promise<string>((resolve, reject) => {
      httpGet(`${daemon.url}/api/health`, { agent, headers: local(daemon) }, (response) => {
        response.resume();
        resolve(String(response.headers['keep-alive']));
      }).on('error', reject);
    });
    agent.destroy();
    expect(header).toBe(`timeout=${KEEP_ALIVE_MS / 1000}`);
  });
});

describe('byte ranges', () => {
  it('reads one range in each form and refuses one past the end', () => {
    expect(parseRange('bytes=0-3', 10)).toEqual({ start: 0, end: 3 });
    expect(parseRange('bytes=4-', 10)).toEqual({ start: 4, end: 9 });
    expect(parseRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 });
    expect(parseRange('bytes=8-50', 10)).toEqual({ start: 8, end: 9 });
    expect(parseRange('bytes=10-', 10)).toBe('unsatisfiable');
    expect(parseRange('bytes=0-1,4-5', 10)).toBeNull();
    expect(parseRange(undefined, 10)).toBeNull();
  });
});

describe('socket heartbeat', () => {
  it('closes a socket that stops answering pings and keeps one that answers', async () => {
    const wss = socketServer(() => 'x', { everyMs: 50 });
    const http = createServer();
    servers.push(http);
    http.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, () => {}));
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const url = `ws://127.0.0.1:${(http.address() as AddressInfo).port}`;
    const answers = new WebSocket(url, ['x']);
    const silent = new WebSocket(url, ['x'], { autoPong: false });
    const silentClosed = new Promise<void>((resolve) => silent.once('close', () => resolve()));
    await silentClosed;
    expect(answers.readyState).toBe(WebSocket.OPEN);
    answers.terminate();
    wss.close();
  });
});

describe('outbound requests', () => {
  it('go through HTTPS_PROXY, except to this machine and the hosts NO_PROXY names', async () => {
    let tunnels = 0;
    const proxy = createServer();
    proxy.on('connect', (_req, socket) => {
      tunnels++;
      socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
    servers.push(proxy);
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const target = createServer((_req, res) => res.end('direct'));
    servers.push(target);
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));

    const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
    expect(configureOutboundHttp({ HTTPS_PROXY: proxyUrl, NO_PROXY: 'skip.example.com' })).toBe(proxyUrl);
    await expect(fetch('http://203.0.113.9:8080/')).rejects.toThrow();
    expect(tunnels).toBe(1);
    const direct = await fetch(`http://127.0.0.1:${(target.address() as AddressInfo).port}/`);
    expect(await direct.text()).toBe('direct');
    expect(tunnels).toBe(1);
  });
});
