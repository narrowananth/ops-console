import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PortBusyError } from './provider-sign-in';

const PAGE =
  '<!doctype html><html><head><meta charset="utf-8"><title>Signed in</title></head>' +
  '<body style="font-family:system-ui;margin:4rem;text-align:center"><p>You can close this tab.</p></body></html>';

/** A loopback page waiting for one OAuth redirect. */
export type LoopbackCallback = {
  port: number;
  /** The query of the one GET that hit `path` with the expected `state`. Never rejects. */
  params: Promise<URLSearchParams>;
  close(): void;
};

/**
 * Listens on 127.0.0.1 (and ::1 when it can) at `port`, 0 for a free one. Answers the first GET on `path` whose
 * `state` matches, then closes. Anything else gets a 400 or 404 and the page keeps waiting.
 */
export async function listenForCallback(options: {
  port: number;
  path: string;
  state: string;
}): Promise<LoopbackCallback> {
  const servers: Server[] = [];
  let answered = false;
  let deliver: (params: URLSearchParams) => void = () => {};
  const params = new Promise<URLSearchParams>((resolve) => {
    deliver = resolve;
  });

  const close = () => {
    for (const server of servers) {
      server.close();
      server.closeAllConnections();
    }
  };

  const handler = (server: Server) =>
    server.on('request', (req, res) => {
      const url = URL.parse(req.url ?? '/', 'http://127.0.0.1');
      if (url === null || answered || req.method !== 'GET' || url.pathname !== options.path) {
        res.writeHead(404).end();
        return;
      }
      if (url.searchParams.get('state') !== options.state) {
        res
          .writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
          .end('This sign-in link is not the one the console is waiting for.');
        return;
      }
      answered = true;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
      res.end(PAGE, () => close());
      deliver(url.searchParams);
    });

  const v4 = handler(createServer());
  const port = await listen(v4, options.port, '127.0.0.1').catch((error: unknown) => {
    if (isCode(error, 'EADDRINUSE')) throw new PortBusyError(`Port ${options.port} is in use`);
    throw error;
  });
  servers.push(v4);

  // `localhost` may resolve to ::1; that listener is a convenience, so a Mac without IPv6 still signs in.
  const v6 = handler(createServer());
  await listen(v6, port, '::1').then(
    () => servers.push(v6),
    () => undefined,
  );

  return { port, params, close };
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function isCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}
