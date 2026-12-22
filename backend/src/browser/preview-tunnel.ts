import type { IncomingMessage } from 'node:http';
import { connect, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { BROWSER_SETTING, PREVIEW_TUNNEL_PATH, Scope, WS_PROTOCOL } from '@ops-console/shared';
import type { WebSocket } from 'ws';
import { socketServer } from '../common/socket-heartbeat';
import { WsHub } from '../common/ws-hub';
import { isConsolePort } from './addresses';
import { BrowserProfiles } from './browser-profiles';

const CONNECT_TIMEOUT_MS = 5000;
/** Bytes the tunnel lets queue toward the slower side before it stops reading the other. */
const HIGH_WATER_BYTES = 1024 * 1024;

/** Why a tunnel was refused, as the HTTP answer to its upgrade. */
export type TunnelRefusal = { status: 403 | 404 | 502; reason: string };

/**
 * Dials a loopback port: IPv4 first, then IPv6, as a dev server may listen on either. Rejects when neither answers
 * within the timeout.
 */
export function dialLoopback(port: number, timeout = CONNECT_TIMEOUT_MS): Promise<Socket> {
  const once = (host: string) =>
    new Promise<Socket>((resolve, reject) => {
      const socket = connect({ host, port });
      const timer = setTimeout(() => socket.destroy(new Error('timed out')), timeout);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  return once('127.0.0.1').catch(() => once('::1'));
}

/**
 * The refusal for a tunnel to `port`, or null to dial it. The console's own ports are never a target: a page there
 * would get a loopback client of the daemon with no token.
 */
export function tunnelRefusal(port: number, servedPort: number | undefined, enabled: boolean): TunnelRefusal | null {
  if (!enabled) return { status: 403, reason: 'The preview tunnel is turned off in Settings › Browser.' };
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return { status: 404, reason: 'No such port.' };
  if (port === servedPort || isConsolePort(port)) return { status: 403, reason: `Port ${port} is the console's own.` };
  return null;
}

/**
 * Pipes one WebSocket to one TCP connection, raw bytes both ways, so a page keeps its own origin, its HMR socket and
 * its TLS. Each side stops reading while the other has a megabyte queued. Either side closing closes both.
 */
export function pipeTunnel(client: WebSocket, tcp: Socket): void {
  let closed = false;
  const end = () => {
    if (closed) return;
    closed = true;
    tcp.destroy();
    client.close();
  };
  tcp.on('data', (chunk: Buffer) => {
    client.send(chunk, { binary: true });
    if (client.bufferedAmount > HIGH_WATER_BYTES) {
      tcp.pause();
      const wait = setInterval(() => {
        if (closed || client.bufferedAmount <= HIGH_WATER_BYTES) {
          clearInterval(wait);
          tcp.resume();
        }
      }, 20);
    }
  });
  client.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
    const chunk = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    if (!tcp.write(chunk)) {
      client.pause();
      tcp.once('drain', () => client.resume());
    }
  });
  tcp.on('close', end);
  tcp.on('error', end);
  client.on('close', end);
  client.on('error', end);
}

/**
 * `/preview-tunnel/:port`: a Paired device's Desktop app carries its preview traffic to this machine's loopback ports,
 * one TCP connection per WebSocket, so a page there loads directly instead of as the Browser panel's stream. It needs
 * the `terminal` Scope, and Settings › Browser can turn it off, which closes the tunnels open now.
 */
@Injectable()
export class PreviewTunnel implements OnModuleInit, OnModuleDestroy {
  private readonly server = socketServer((protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false), {
    compress: false,
  });

  constructor(
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(BrowserProfiles) private readonly profiles: BrowserProfiles,
  ) {}

  private enabled(): boolean {
    try {
      return this.profiles.setting().preview_tunnel;
    } catch {
      // An unreadable setting fails closed: the tunnel is raw TCP into this machine.
      return false;
    }
  }

  onModuleInit(): void {
    this.hub.route(
      new RegExp(`^${PREVIEW_TUNNEL_PATH}/(\\d+)$`),
      Scope.Terminal,
      (match, request, socket, head) => void this.open(Number(match[1]), request, socket, head),
    );
    this.hub.tap((event) => {
      if (event.event === 'settings.updated' && event.data.keys.includes(BROWSER_SETTING) && !this.enabled())
        for (const client of this.server.clients) client.close(1008, 'tunnel_off');
    });
  }

  private async open(port: number, request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const refused = tunnelRefusal(port, request.socket.localPort, this.enabled());
    if (refused) return refuse(socket, refused);
    let tcp: Socket;
    try {
      tcp = await dialLoopback(port);
    } catch {
      return refuse(socket, { status: 502, reason: `Nothing accepted a connection on port ${port}.` });
    }
    if (socket.destroyed) {
      tcp.destroy();
      return;
    }
    this.server.handleUpgrade(request, socket, head, (client) => pipeTunnel(client, tcp));
  }

  onModuleDestroy(): void {
    for (const client of this.server.clients) client.terminate();
    this.server.close();
  }
}

const STATUS_TEXT = { 403: 'Forbidden', 404: 'Not Found', 502: 'Bad Gateway' } as const;

function refuse(socket: Duplex, { status, reason }: TunnelRefusal): void {
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${reason}`,
  );
}
