import { type WebSocket, WebSocketServer } from 'ws';

/** How often each socket is pinged: under the idle limit of the proxies in front of the Remote port. */
export const HEARTBEAT_MS = 20_000;

/**
 * A WebSocket server for upgrades the daemon hands it, whose sockets are pinged every 20 seconds. A socket that has not
 * answered the last ping by the next one is a dead peer (a laptop that slept, a phone that left the network) and is
 * closed, so its updates stop queueing. Messages over 1 KiB go compressed when the browser offers it.
 */
export function socketServer(
  handleProtocols: (protocols: Set<string>) => string | false,
  options: { compress?: boolean; everyMs?: number } = {},
): WebSocketServer {
  const server = new WebSocketServer({
    noServer: true,
    handleProtocols,
    // Off for streams of JPEG frames, which deflate cannot shrink.
    perMessageDeflate: options.compress === false ? false : { threshold: 1024 },
  });
  const watched = new WeakSet<WebSocket>();
  const answered = new WeakSet<WebSocket>();
  const timer = setInterval(() => {
    for (const client of server.clients) {
      if (!watched.has(client)) {
        watched.add(client);
        client.on('pong', () => answered.add(client));
      } else if (!answered.has(client)) {
        client.terminate();
        continue;
      }
      answered.delete(client);
      client.ping();
    }
  }, options.everyMs ?? HEARTBEAT_MS);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return server;
}
