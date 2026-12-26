import { createHash } from 'node:crypto';
import type { IncomingMessage, Server } from 'node:http';
import { AGENT_PAGE_PATH, ErrorCode, HTML_VIEWER_FORWARDER, isLoopbackHost } from '@ops-console/shared';
import type { NextFunction, Request, Response } from 'express';

/** Keep-alive past the 60 to 90 seconds a client may hold an idle connection, so the daemon never closes one about to be reused. */
export const KEEP_ALIVE_MS = 95_000;

/** Headers every response carries: another site may not frame the console, and nothing is sniffed into another type. */
const SECURITY_HEADERS: Record<string, string> = {
  // The Inspector dock frames DevTools served by the daemon itself, so `self`, not `none`.
  'Content-Security-Policy': "frame-ancestors 'self'",
  'X-Frame-Options': 'SAMEORIGIN',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const scriptHash = (script: string): string => `'sha256-${createHash('sha256').update(script).digest('base64')}'`;

/**
 * The policy of the console page, `html` as built: script comes from the daemon's own files, and inline script only by
 * hash, so markup that slips into the page runs nothing. A `blob:` frame is held to it too, so it admits the forwarder of
 * the Viewer's HTML frame. `wasm-unsafe-eval` lets Graphviz draw. Styles, images, frames and requests are left open:
 * a theme's CSS, a message's pictures and the Inspector dock need them.
 */
export function pagePolicy(html: string): string {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, script = '']) =>
    // A browser hashes the script with its line ends read as `\n`.
    scriptHash(script.replace(/\r\n?/g, '\n')),
  );
  return [
    `script-src 'self' 'wasm-unsafe-eval' ${[...inline, scriptHash(HTML_VIEWER_FORWARDER)].join(' ')}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

/**
 * The policy of the page that frames an agent's HTML: any script, in a sandbox with an opaque origin, so the page never
 * reaches the console even when it is not framed. The HTML brings a `<meta>` policy that says where it may load from.
 */
export const AGENT_PAGE_POLICY = "sandbox allow-scripts allow-forms; frame-ancestors 'self'";

/** Why a request is refused before any route sees it, or null to let it through. */
export type Refusal = { status: number; code: ErrorCode; message: string };

const hostname = (host: string): string => {
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1);
  return host.replace(/:\d+$/, '');
};

/**
 * A tab opening `/`. The page `ops-console open` hands the browser is a file, so the browser calls its step to the
 * console cross-site. The home page is the same for everyone and holds no data.
 */
const opensHomePage = ({ method, url, headers }: IncomingMessage): boolean =>
  method === 'GET' &&
  url === '/' &&
  headers['sec-fetch-mode'] === 'navigate' &&
  headers['sec-fetch-dest'] === 'document';

/**
 * An agent's page loading its own frame again, with `location.reload()`: its sandbox gives it an opaque origin, so the
 * browser calls that cross-site too. The page is the same for everyone and holds no data, and its policy keeps every
 * other site from framing it.
 */
const reloadsAgentPage = ({ method, url, headers }: IncomingMessage): boolean =>
  method === 'GET' &&
  url === AGENT_PAGE_PATH &&
  headers['sec-fetch-mode'] === 'navigate' &&
  headers['sec-fetch-dest'] === 'iframe';

/**
 * The DNS-rebinding and cross-site checks. The `Host` must name this machine, since a page whose domain now resolves to
 * 127.0.0.1 sends its own domain; a browser request another site started is refused, all but opening the home page and
 * an agent's page loading itself again.
 * Clients that send no `Origin` or `Sec-Fetch-Site` (the CLI, the desktop app's main process, agents) are held to the
 * token alone.
 */
export function refusal(request: IncomingMessage): Refusal | null {
  const host = request.headers.host ?? '';
  if (!isLoopbackHost(hostname(host))) {
    return {
      status: 403,
      code: ErrorCode.HostNotAllowed,
      message: 'The console answers only to addresses that name this machine.',
    };
  }
  if (request.headers['sec-fetch-site'] === 'cross-site' && !opensHomePage(request) && !reloadsAgentPage(request)) {
    return { status: 403, code: ErrorCode.CrossSite, message: 'Another site may not call the console.' };
  }
  const origin = request.headers.origin;
  if (origin !== undefined && origin !== 'null') {
    let originHost: string;
    try {
      originHost = new URL(origin).host;
    } catch {
      return { status: 403, code: ErrorCode.CrossSite, message: 'Another site may not call the console.' };
    }
    if (!isLoopbackHost(hostname(originHost))) {
      return { status: 403, code: ErrorCode.CrossSite, message: 'Another site may not call the console.' };
    }
  }
  return null;
}

/** Security headers on every response, then the checks in `refusal`. */
export function httpGuard() {
  return (request: Request, response: Response, next: NextFunction): void => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
    const refused = refusal(request);
    if (refused === null) {
      next();
      return;
    }
    response.locals.errorCode = refused.code;
    response.status(refused.status).json({ error: { code: refused.code, message: refused.message } });
  };
}

/** Keep-alive and timeouts for the listener: idle connections outlive the client's, and a slow upload is not cut off. */
export function tuneListener(server: Server): void {
  server.keepAliveTimeout = KEEP_ALIVE_MS;
  // Above keep-alive, as Node requires, so a reused connection's next request has time to send its headers.
  server.headersTimeout = KEEP_ALIVE_MS + 5_000;
  // A large attachment upload may take minutes; the default 5 minute cap would cut it off.
  server.requestTimeout = 0;
}
