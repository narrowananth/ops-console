/**
 * The loopback page OpenAI's browser sign-in comes back to. It takes one callback and closes (ADR 0003).
 * Ported from CLIProxyAPI (MIT, router-for-me/CLIProxyAPI at be4991ff), Copyright (c) 2025 Luis Pater;
 * 2025.9-present Router-For.ME.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { PortBusyError as AnyPortBusy } from './provider-sign-in';

export class PortBusyError extends AnyPortBusy {
  constructor(port: number) {
    super(`Port ${port} is busy; close the other ChatGPT sign-in or use a code instead`);
    this.name = 'PortBusyError';
  }
}

export type Callback = {
  /** The authorization code of the one callback with the expected state. */
  code: Promise<string>;
  /** Stops listening and drops open connections, so the port is free once it resolves. */
  close(): Promise<void>;
};

// The browser may resolve `localhost` to either address.
const HOSTS = ['127.0.0.1', '::1'] as const;

/** Listens on `port` on both loopback addresses. Throws PortBusyError when either is taken. */
export async function listenForCallback(port: number, state: string): Promise<Callback> {
  let resolveCode: (code: string) => void = () => {};
  let rejectCode: (error: Error) => void = () => {};
  const code = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  let answered = false;

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const url = URL.parse(req.url ?? '/', 'http://localhost');
    if (url === null || req.method !== 'GET' || url.pathname !== '/auth/callback') {
      page(res, 404, 'Not found', 'This page is not part of the ChatGPT sign-in.');
      return;
    }
    // A request without the state this sign-in sent is not OpenAI's answer to it; keep waiting for that one.
    if (url.searchParams.get('state') !== state) {
      page(res, 400, 'Sign-in not recognised', 'This link is not the sign-in the console is waiting for.');
      return;
    }
    if (answered) {
      page(res, 410, 'Already used', 'This sign-in already finished. Go back to the console.');
      return;
    }
    answered = true;
    const received = url.searchParams.get('code');
    if (!received) {
      // OpenAI's `error` is a short code such as access_denied; anything else is dropped before it reaches a message.
      const reason = (url.searchParams.get('error') ?? 'no code').replace(/[^\w ]/g, '').slice(0, 60);
      page(res, 400, 'Sign-in failed', 'OpenAI did not sign you in. Go back to the console and try again.');
      rejectCode(new Error(`OpenAI did not sign you in (${reason})`));
      return;
    }
    page(res, 200, 'Signed in', 'You can close this tab and go back to the console.');
    resolveCode(received);
  };

  const servers: Server[] = [];
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closing ??= Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
    ).then(() => undefined);
    return closing;
  };

  for (const host of HOSTS) {
    const server = createServer(handle);
    try {
      await listen(server, port, host);
      servers.push(server);
    } catch (error) {
      const errno = error instanceof Error && 'code' in error ? error.code : undefined;
      // A Mac with IPv6 off has no ::1; 127.0.0.1 alone still serves the browser.
      if (host === '::1' && (errno === 'EADDRNOTAVAIL' || errno === 'EAFNOSUPPORT')) continue;
      await close();
      throw errno === 'EADDRINUSE' ? new PortBusyError(port) : error;
    }
  }
  return { code, close };
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host, exclusive: true }, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function page(res: ServerResponse, status: number, title: string, text: string): void {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', Connection: 'close' });
  res.end(
    `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
      `<body style="font-family:system-ui,sans-serif;margin:4rem auto;max-width:32rem">` +
      `<h1>${title}</h1><p>${text}</p></body>`,
  );
}
