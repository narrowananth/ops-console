import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { Scope, WS_PATH, WS_PROTOCOL, type WsEvent } from '@ops-console/shared';
import { WebSocket } from 'ws';
import { holds, markRemote, type Principal } from '../remote/principal';
import { maskJsonText } from '../secrets/secret-values';
import { refusal } from './http-guard';
import type { Session } from './session';
import { socketServer } from './socket-heartbeat';

/**
 * An extra socket path with its own protocol, behind the same credential check as `/ws`, and the Scope a Paired device
 * needs to open it.
 */
type UpgradeRoute = {
  pattern: RegExp;
  scope: Scope;
  handle(match: RegExpExecArray, request: IncomingMessage, socket: Duplex, head: Buffer, principal: Principal): void;
};

/** Who an event goes to: every client, Loopback clients only, or Paired devices only. */
export type Audience = 'all' | 'loopback' | 'remote';

/** A client with more than this queued to send is slow: it gets the newest `session.output` of each part, not each one. */
const SLOW_CLIENT_BYTES = 1024 * 1024;
const SLOW_CHECK_MS = 250;

/** Events that carry a whole part: a newer one for the same part replaces an older one that has not gone out. */
function replaceKey(event: WsEvent): string | null {
  return event.event === 'session.output'
    ? `${event.data.session_id}:${event.data.message_id}:${event.data.part_index}`
    : null;
}

export class WsHub {
  /** Per slow client, the newest event per key that waits for its queue to drain, in the order first held. */
  private readonly held = new Map<WebSocket, Map<string, string>>();
  private heldTimer: NodeJS.Timeout | null = null;
  private readonly routes: UpgradeRoute[] = [];
  private readonly listeners: ((event: WsEvent) => void)[] = [];
  /** The `/ws` clients that are Paired devices. */
  private readonly devices = new Set<WebSocket>();
  /** Every socket opened on the Remote port, any path, with its device: Revoke and turning Remote access off close them. */
  private readonly remoteSockets = new Map<Duplex, string>();
  /** Sockets on the daemon's own port opened with a Sign-in's ticket: signing it out closes them. */
  private readonly signInSockets = new Map<Duplex, string>();
  private redeemTicket: (ticket: string, remote: boolean) => Principal | null = () => null;

  private readonly protocol = (protocols: Set<string>) => (protocols.has(WS_PROTOCOL) ? WS_PROTOCOL : false);
  /**
   * Browsers on this machine get each event as it is published; compressing it would only delay it behind the deflate
   * queue. Paired devices, on slower links, get it compressed.
   */
  private readonly localServer = socketServer(this.protocol, { compress: false });
  private readonly remoteServer = socketServer(this.protocol);

  private clients(): WebSocket[] {
    return [...this.localServer.clients, ...this.remoteServer.clients];
  }

  constructor(private readonly session: Session) {}

  /**
   * Answers upgrades on a listener. On the daemon's own port a socket needs the session token or a Sign-in's Socket
   * ticket; on the Remote port a Paired device's Socket ticket, never the session token (ADR 0003). Either rides as the
   * second subprotocol, out of URLs.
   */
  attach(http: Server, remote = false): void {
    http.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
      const routed = this.routes.map((route) => ({ route, match: route.pattern.exec(pathname) })).find((r) => r.match);
      if (pathname !== WS_PATH && !routed) {
        socket.destroy();
        return;
      }
      if (refusal(request, remote) !== null) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      const protocols = (request.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim());
      const credential = protocols[0] === WS_PROTOCOL ? protocols[1] : undefined;
      let principal: Principal;
      if (remote) {
        markRemote(request);
        const held = credential === undefined ? null : this.redeemTicket(credential, true);
        if (held === null || held.kind !== 'device') {
          socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          return;
        }
        principal = held;
        if (!holds(principal, routed?.route.scope ?? Scope.Read)) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          return;
        }
        const id = held.device.id;
        this.remoteSockets.set(socket, id);
        socket.once('close', () => this.remoteSockets.delete(socket));
      } else if (this.session.accepts(credential)) {
        principal = { kind: 'loopback', signInId: null };
      } else {
        const held = credential === undefined ? null : this.redeemTicket(credential, false);
        if (held === null || held.kind !== 'loopback' || held.signInId === null) {
          socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
          return;
        }
        principal = held;
        const id = held.signInId;
        this.signInSockets.set(socket, id);
        socket.once('close', () => this.signInSockets.delete(socket));
      }
      if (routed?.match) {
        routed.route.handle(routed.match, request, socket, head, principal);
        return;
      }
      const server = principal.kind === 'device' ? this.remoteServer : this.localServer;
      server.handleUpgrade(request, socket, head, (client) => {
        if (principal.kind === 'device') {
          this.devices.add(client);
          client.once('close', () => this.devices.delete(client));
        }
        server.emit('connection', client, request);
      });
    });
  }

  /** How a Socket ticket turns into the client it was issued to, while it still holds; null refuses the socket. */
  useTickets(redeem: (ticket: string, remote: boolean) => Principal | null): void {
    this.redeemTicket = redeem;
  }

  /** Closes the sockets a Sign-in opened. */
  closeSignIn(signInId: string): void {
    for (const [socket, id] of this.signInSockets) if (id === signInId) socket.destroy();
  }

  /** Closes the sockets of one Paired device, or of every one. */
  closeRemote(deviceId?: string): void {
    for (const [socket, id] of this.remoteSockets) {
      if (deviceId === undefined || id === deviceId) socket.destroy();
    }
  }

  /** Hands upgrades for matching paths, once the credential and `scope` check out, to `handle`. */
  route(pattern: RegExp, scope: Scope, handle: UpgradeRoute['handle']): void {
    this.routes.push({ pattern, scope, handle });
  }

  /** Called with every event as it goes out, for code that keeps what happened. */
  tap(listener: (event: WsEvent) => void): void {
    this.listeners.push(listener);
  }

  publish(event: WsEvent, audience: Audience = 'all'): void {
    if (audience === 'all') for (const listener of this.listeners) listener(event);
    // Listeners keep the event as it happened; browsers, local or paired, get it with the secret values masked.
    const message = maskJsonText(JSON.stringify(event));
    const key = replaceKey(event);
    for (const client of this.clients()) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (audience !== 'all' && this.devices.has(client) !== (audience === 'remote')) continue;
      if (key !== null && client.bufferedAmount > SLOW_CLIENT_BYTES) {
        this.hold(client, key, message);
        continue;
      }
      // What a slow client was held back goes first, so every client sees events in the order they happened.
      this.release(client);
      client.send(message);
    }
  }

  private hold(client: WebSocket, key: string, message: string): void {
    const events = this.held.get(client) ?? new Map<string, string>();
    events.set(key, message);
    this.held.set(client, events);
    this.heldTimer ??= setInterval(() => this.retryHeld(), SLOW_CHECK_MS);
    this.heldTimer.unref();
  }

  private release(client: WebSocket): void {
    const events = this.held.get(client);
    if (!events) return;
    this.held.delete(client);
    for (const message of events.values()) client.send(message);
  }

  /** Sends what a client was held back once its queue has drained; forgets a client that left. */
  private retryHeld(): void {
    for (const client of [...this.held.keys()]) {
      if (client.readyState !== WebSocket.OPEN) this.held.delete(client);
      else if (client.bufferedAmount <= SLOW_CLIENT_BYTES) this.release(client);
    }
    if (this.held.size === 0 && this.heldTimer) {
      clearInterval(this.heldTimer);
      this.heldTimer = null;
    }
  }

  close(): void {
    if (this.heldTimer) clearInterval(this.heldTimer);
    this.held.clear();
    for (const client of this.clients()) client.terminate();
    this.localServer.close();
    this.remoteServer.close();
  }
}
