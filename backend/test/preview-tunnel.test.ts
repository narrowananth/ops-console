import { once } from 'node:events';
import { type AddressInfo, createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { dialLoopback, pipeTunnel, tunnelRefusal } from '../src/browser/preview-tunnel';

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function echoServer(): Promise<{ server: Server; port: number }> {
  const server = createServer((socket) => socket.pipe(socket));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  closers.push(() => server.close());
  return { server, port: (server.address() as AddressInfo).port };
}

describe('the Preview tunnel', () => {
  it('refuses when turned off, and the console’s own ports', () => {
    expect(tunnelRefusal(5173, 4545, false)?.status).toBe(403);
    expect(tunnelRefusal(4545, 4545, true)?.status).toBe(403);
    expect(tunnelRefusal(9100, 9100, true)?.reason).toMatch(/console's own/);
    expect(tunnelRefusal(4556, 9100, true)?.status).toBe(403);
    expect(tunnelRefusal(70_000, 4545, true)?.status).toBe(404);
    expect(tunnelRefusal(5173, 4545, true)).toBeNull();
  });

  it('dials a loopback port, and fails on one nothing listens on', async () => {
    const { port } = await echoServer();
    const socket = await dialLoopback(port);
    socket.destroy();
    const free = createServer();
    free.listen(0, '127.0.0.1');
    await once(free, 'listening');
    const unused = (free.address() as AddressInfo).port;
    free.close();
    await expect(dialLoopback(unused, 500)).rejects.toBeTruthy();
  });

  it('carries raw bytes both ways, and closes the socket when the server side closes', async () => {
    const { port } = await echoServer();
    const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await once(wss, 'listening');
    closers.push(() => wss.close());
    wss.on('connection', (client) => void dialLoopback(port).then((tcp) => pipeTunnel(client, tcp)));
    const client = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
    await once(client, 'open');
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252]);
    const echoed = once(client, 'message');
    client.send(bytes);
    const [data] = (await echoed) as [Buffer];
    expect(Buffer.compare(data, bytes)).toBe(0);
    const closed = once(client, 'close');
    for (const socket of wss.clients) socket.terminate();
    await closed;
  });
});
