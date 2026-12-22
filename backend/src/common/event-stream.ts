import type { ServerResponse } from 'node:http';

/** A comment line every 20 seconds keeps a quiet stream open through proxies that drop idle connections. */
export const EVENT_STREAM_PING_MS = 20_000;

const HEADERS = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache, no-transform',
  // nginx and similar proxies pass each event on as it comes rather than holding it back in a buffer.
  'x-accel-buffering': 'no',
};

/**
 * Starts a Server-Sent Events answer. With `ping`, a `: ping` comment goes out every 20 seconds until the response
 * ends; only for a writer that writes whole events, since a comment inside an event would break it.
 */
export function openEventStream(response: ServerResponse, ping: boolean, everyMs = EVENT_STREAM_PING_MS): void {
  response.writeHead(200, HEADERS);
  if (!ping) return;
  const timer = setInterval(() => response.write(': ping\n\n'), everyMs);
  timer.unref();
  response.once('close', () => clearInterval(timer));
}
