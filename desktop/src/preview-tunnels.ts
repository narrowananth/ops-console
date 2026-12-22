import { type AddressInfo, createServer, type Server, type Socket } from 'node:net';
import { PREVIEW_TUNNEL_PATH, WS_PROTOCOL } from '@ops-console/shared';

/** The tunnel's socket address on the console at `origin`, for loopback `port` there. */
export function tunnelSocketUrl(origin: string, port: number): string {
  const url = new URL(origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `${PREVIEW_TUNNEL_PATH}/${port}`;
  return url.toString();
}

/** A fresh credential for one socket (a Paired device's Socket ticket), from the console's page; null for none. */
export type TicketSource = () => Promise<string | null>;

type Listener = { server: Server; localPort: number; tickets: TicketSource };

/**
 * The Preview tunnels of the consoles on other machines: per console and remote port, a listener on this machine's
 * loopback. Each connection to it opens one WebSocket to the console's `/preview-tunnel/:port` and carries the bytes
 * as they are, so a page there loads here directly. The listener takes the same port number when it is free, so the
 * page keeps its origin, and any free port when not.
 */
export class PreviewTunnels {
  private readonly listeners = new Map<string, Listener>();

  /** Opens (or reuses) the tunnel to `port` on the console at `origin`; answers the local port. */
  async open(origin: string, port: number, tickets: TicketSource): Promise<number> {
    const key = `${origin}|${port}`;
    const known = this.listeners.get(key);
    if (known) {
      known.tickets = tickets;
      return known.localPort;
    }
    const target = tunnelSocketUrl(origin, port);
    const entry: Listener = { server: createServer(), localPort: 0, tickets };
    entry.server.on('connection', (socket) => void this.carry(socket, target, () => entry.tickets()));
    entry.localPort = await listenNear(entry.server, port);
    this.listeners.set(key, entry);
    return entry.localPort;
  }

  /** Closes every tunnel to the console at `origin`, as when its window closes. */
  closeOrigin(origin: string): void {
    for (const [key, { server }] of this.listeners) {
      if (!key.startsWith(`${origin}|`)) continue;
      server.close();
      this.listeners.delete(key);
    }
  }

  closeAll(): void {
    for (const { server } of this.listeners.values()) server.close();
    this.listeners.clear();
  }

  private async carry(socket: Socket, target: string, tickets: TicketSource): Promise<void> {
    socket.pause();
    const ticket = await tickets().catch(() => null);
    if (ticket === null || socket.destroyed) {
      socket.destroy();
      return;
    }
    const ws = new WebSocket(target, [WS_PROTOCOL, ticket]);
    ws.binaryType = 'arraybuffer';
    const end = () => {
      socket.destroy();
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
    };
    ws.addEventListener('open', () => {
      socket.on('data', (chunk: Buffer) => ws.send(new Uint8Array(chunk)));
      socket.resume();
    });
    ws.addEventListener('message', (event) => {
      if (event.data instanceof ArrayBuffer) socket.write(Buffer.from(event.data));
    });
    ws.addEventListener('close', end);
    ws.addEventListener('error', end);
    socket.on('close', end);
    socket.on('error', end);
  }
}

/** Listens on loopback at `port` when it is free, else on any free port; answers the port taken. */
async function listenNear(server: Server, port: number): Promise<number> {
  const listen = (at: number) =>
    new Promise<number>((resolve, reject) => {
      const fail = (error: Error) => reject(error);
      server.once('error', fail);
      server.listen(at, '127.0.0.1', () => {
        server.off('error', fail);
        resolve((server.address() as AddressInfo).port);
      });
    });
  return listen(port).catch(() => listen(0));
}
