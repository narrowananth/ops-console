import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { type FSWatcher, watch } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * A Custom frontend: the console's web UI from a development server (live edits) or a build folder, shown in place of
 * the UI the daemon serves, as t3code's View › Use Custom Frontend…. The daemon's API and sockets stay the daemon's.
 */
export type FrontendChoice = { kind: 'server'; url: string } | { kind: 'folder'; path: string };

export const BAD_URL =
  'Enter the root URL of a running Ops Console development server on this device, your LAN or your tailnet.';
export const BAD_FOLDER = 'Enter the full path to a build folder containing index.html.';

/** The daemon's own paths: they always go to the daemon, whatever frontend the window shows. */
export const DAEMON_PATHS = [
  '/api',
  '/ws',
  '/terminals',
  '/server-terminals',
  '/browser',
  '/processes',
  '/mcp',
  '/oauth',
  '/.well-known',
];

export function isDaemonPath(pathname: string): boolean {
  return DAEMON_PATHS.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** Reads what the operator typed: a URL starting `http(s)://` is a server, anything else a folder (`~/` expanded). */
export function readChoice(input: string, home = os.homedir()): FrontendChoice {
  const value = input.trim();
  if (/^https?:\/\//i.test(value)) return { kind: 'server', url: value };
  const expanded = /^~[/\\]/.test(value) ? path.join(home, value.slice(2)) : value;
  return { kind: 'folder', path: expanded };
}

const PRIVATE_V4 = [
  /^10\./,
  /^127\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^169\.254\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];

/** Hosts t3code lets a development server sit on: this machine, the LAN and the tailnet. Public hosts are refused. */
export function isPrivateHost(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.local') || name.endsWith('.lan'))
    return true;
  if (name === 'home.arpa' || name.endsWith('.home.arpa') || name.endsWith('.ts.net')) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) return PRIVATE_V4.some((range) => range.test(name));
  if (name.includes(':')) return name === '::1' || /^f[cd]/.test(name) || /^fe[89ab]/.test(name);
  // A single label, as a LAN's own names are.
  return !name.includes('.');
}

export function isLoopback(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase();
  return name === 'localhost' || name === '::1' || /^127\./.test(name) || name.endsWith('.localhost');
}

/**
 * The server's origin when the URL names only one (scheme, private host and port; nothing after the slash, no user
 * name), with `localhost` read as 127.0.0.1; null otherwise.
 */
export function serverOrigin(input: string): string | null {
  if (!/^https?:\/\/[^\s\\/?#@]+\/?$/i.test(input.trim())) return null;
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.port === '0') return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host === '0.0.0.0' || host === '::') return null;
  if (!isPrivateHost(host)) return null;
  if (host.toLowerCase() === 'localhost') url.hostname = '127.0.0.1';
  return url.origin;
}

/** The first 24 hex digits of the key's SHA-256, in fours, to compare with the server's terminal. */
export function fingerprint(publicKey: string): string {
  const hex = createHash('sha256').update(publicKey).digest('hex').slice(0, 24);
  return hex.match(/.{4}/g)?.join(' ') ?? hex;
}

/** The path the Vite plugin answers the identity check on, and its headers. */
export const IDENTITY_PATH = '/@ops-console/desktop-frontend';
export const CHALLENGE_HEADER = 'x-ops-console-desktop-frontend';
export const KEY_HEADER = 'x-ops-console-frontend-key';
export const PROOF_HEADER = 'x-ops-console-frontend-proof';
const IDENTITY_TIMEOUT_MS = 3_000;

/** What a response's signature covers: the challenge, the path, the status, the type and the body's SHA-256. */
export function proofText(challenge: string, pathAndQuery: string, status: number, type: string, body: Uint8Array) {
  return [challenge, pathAndQuery, String(status), type, createHash('sha256').update(body).digest('hex')].join('\n');
}

function keyObject(publicKey: string) {
  return createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' });
}

/** Whether `proof` is the key's signature of `text`. */
export function proves(publicKey: string, text: string, proof: string): boolean {
  try {
    return verify(null, Buffer.from(text), keyObject(publicKey), Buffer.from(proof, 'base64url'));
  } catch {
    return false;
  }
}

/**
 * Asks a development server who it is: it must sign a fresh challenge with the key the Ops Console Vite plugin keeps
 * for its checkout. With `expected`, the key must be the one saved before.
 */
export async function identify(
  origin: string,
  expected: string | null,
  get: typeof fetch = fetch,
): Promise<{ ok: true; publicKey: string } | { ok: false; reason: string }> {
  const challenge = randomBytes(16).toString('hex');
  let response: Response;
  try {
    response = await get(`${origin}${IDENTITY_PATH}`, {
      headers: { [CHALLENGE_HEADER]: challenge },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, reason: 'The development server did not answer.' };
  }
  const key = response.headers.get(KEY_HEADER) ?? '';
  const proof = response.headers.get(PROOF_HEADER) ?? '';
  if (!response.ok || response.redirected || key === '' || key.length > 4096) {
    return { ok: false, reason: 'This server is not an Ops Console development server with the desktop plugin.' };
  }
  if (!proves(key, challenge, proof))
    return { ok: false, reason: 'The development server did not prove its identity.' };
  if (expected !== null && key !== expected) return { ok: false, reason: 'The development server has a new identity.' };
  return { ok: true, publicKey: key };
}

/** A build folder's real path, when `index.html` is a file inside it; null otherwise. */
export async function buildFolder(folder: string): Promise<string | null> {
  if (!path.isAbsolute(folder)) return null;
  try {
    const root = await realpath(folder);
    const index = await realpath(path.join(root, 'index.html'));
    if (path.dirname(index) !== root) return null;
    return (await stat(index)).isFile() ? root : null;
  } catch {
    return null;
  }
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * A file of the build folder for a GET or HEAD: the file when it sits inside the folder, `index.html` for a page route
 * (no extension), 404 for anything that leaves the folder, 405 for other methods.
 */
export async function folderResponse(root: string, method: string, pathname: string): Promise<Response> {
  if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405 });
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (decoded.includes('\0')) return new Response(null, { status: 400 });
  const wanted = path.join(root, path.normalize(decoded));
  let file = path.extname(decoded) === '' ? path.join(root, 'index.html') : wanted;
  try {
    const real = await realpath(file);
    if (real !== root && !real.startsWith(`${root}${path.sep}`)) return new Response(null, { status: 404 });
    if (!(await stat(real)).isFile()) file = path.join(root, 'index.html');
    else file = real;
  } catch {
    return new Response(null, { status: 404 });
  }
  const body = await readFile(file);
  const type = TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  return new Response(method === 'HEAD' ? null : body, { status: 200, headers: { 'content-type': type } });
}

/**
 * Watches a build folder, and its parent (a build that replaces the whole folder), and calls `changed` once
 * `index.html` itself changed (its time and size), 300 ms after the last event. Other files alone never reload: some
 * file systems report reads as changes.
 */
export function watchFolder(root: string, changed: () => void): () => void {
  const index = path.join(root, 'index.html');
  const signature = () =>
    stat(index).then(
      (info) => `${info.mtimeMs}:${info.size}`,
      () => null,
    );
  let last: string | null = null;
  void signature().then((now) => {
    last = now;
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  const poke = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const now = await signature();
      if (now !== null && now !== last) {
        last = now;
        changed();
      }
    }, 300);
  };
  const watchers: FSWatcher[] = [];
  for (const [folder, recursive] of [
    [root, true],
    [path.dirname(root), false],
  ] as const) {
    try {
      watchers.push(watch(folder, { recursive }, poke));
    } catch {
      // A folder gone or unwatchable: the other one still reports.
    }
  }
  return () => {
    if (timer) clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
  };
}

/** The page shown with status 503 when a Custom frontend cannot be loaded, with Try again and Use bundled frontend. */
export function unavailablePage(choice: FrontendChoice): string {
  const escapeHtml = (text: string) =>
    text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);
  const where = choice.kind === 'server' ? choice.url : choice.path;
  const detail =
    choice.kind === 'server'
      ? 'Check the development server, then try again.'
      : 'Build the web app into this folder. The window reloads when index.html appears.';
  return `<!doctype html><html><head><meta charset="utf-8"><title>Custom frontend unavailable</title>
<style>:root{color-scheme:light dark;font:15px/1.5 system-ui,sans-serif}body{margin:0;min-height:100vh;display:grid;place-items:center}
main{max-width:34rem;padding:2rem}code{font-size:12px}button{font:inherit;padding:.35rem .9rem;border-radius:8px;cursor:pointer;margin-right:.5rem}</style>
</head><body><main role="alert"><h1 style="font-size:1.15rem">Custom frontend unavailable</h1><p>${escapeHtml(detail)}</p>
<p><code>${escapeHtml(where)}</code></p>
<button type="button" onclick="location.reload()">Try again</button>
<button type="button" onclick="window.opsConsoleDesktop?.frontend?.restoreBundled()">Use bundled frontend</button>
</main></body></html>`;
}

/** Rewrites Vite's client so its hot-reload socket goes to the development server, not the daemon's address. */
export function rewriteViteClient(source: string, devOrigin: string): string {
  return source.replaceAll('import.meta.url', JSON.stringify(`${devOrigin}/@vite/client`));
}
