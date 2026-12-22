import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { Scope, socketTicketSchema, WS_PROTOCOL } from '@ops-console/shared';
import { type RawData, WebSocket, WebSocketServer } from 'ws';
import { WsHub } from '../common/ws-hub';
import type { Principal } from '../remote/principal';
import { LinkedEnvironments } from './linked-environments';

/** `/environments/<id>/socket/<path>`: a socket of the Linked environment, opened there through the link. */
const SOCKET_PATH = /^\/environments\/([^/]+)\/socket(\/.*)$/;

/**
 * Relays a Loopback client's socket to the same path on a Linked environment: the event stream, terminals, the Browser
 * panel and processes all work through the switcher. A Console link opens each one with a fresh Socket ticket there.
 */
@Injectable()
export class EnvironmentSockets implements OnModuleInit, OnModuleDestroy {
  private readonly server = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false),
  });

  constructor(
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(LinkedEnvironments) private readonly links: LinkedEnvironments,
  ) {}

  onModuleInit(): void {
    this.hub.route(
      SOCKET_PATH,
      Scope.Read,
      (match, request, socket, head, principal) => void this.relay(match, request, socket, head, principal),
    );
  }

  onModuleDestroy(): void {
    for (const client of this.server.clients) client.terminate();
    this.server.close();
  }

  private async relay(
    match: RegExpExecArray,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    principal: Principal,
  ): Promise<void> {
    if (principal.kind !== 'loopback') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    const id = decodeURIComponent(match[1] ?? '');
    const rest = `${match[2] ?? '/'}${new URL(request.url ?? '/', 'http://localhost').search}`;
    let upstream: WebSocket;
    try {
      const connection = await this.links.connection(id);
      const credential = connection.loopback
        ? connection.token
        : (await this.links.call(id, 'POST', '/socket-tickets', socketTicketSchema)).ticket;
      upstream = new WebSocket(`${connection.baseUrl.replace(/^http/, 'ws')}${rest}`, [WS_PROTOCOL, credential]);
      await new Promise<void>((resolve, reject) => {
        upstream.once('open', () => resolve());
        upstream.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
        upstream.once('error', reject);
      });
    } catch {
      socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n');
      return;
    }
    this.server.handleUpgrade(request, socket, head, (client) => {
      const forward = (to: WebSocket) => (data: RawData, binary: boolean) => {
        if (to.readyState === WebSocket.OPEN) to.send(data, { binary });
      };
      upstream.on('message', forward(client));
      client.on('message', forward(upstream));
      const end = () => {
        client.close();
        upstream.close();
      };
      upstream.once('close', end);
      client.once('close', end);
      upstream.on('error', end);
      client.on('error', end);
    });
  }
}
