import { randomBytes } from 'node:crypto';
import type { DesktopFrontendState } from '@ops-console/shared';
import {
  BAD_FOLDER,
  BAD_URL,
  buildFolder,
  CHALLENGE_HEADER,
  type FrontendChoice,
  fingerprint,
  folderResponse,
  identify,
  isDaemonPath,
  isLoopback,
  PROOF_HEADER,
  proofText,
  proves,
  rewriteViteClient,
  serverOrigin,
  unavailablePage,
  watchFolder,
} from './custom-frontend';
import type { DesktopSettings, SavedFrontend } from './settings';

/** A response larger than this from a development server is refused, as t3code's 64 MiB. */
const BODY_LIMIT = 64 * 1024 * 1024;
/** How often a development server that went away is asked whether it is back. */
const RETRY_MS = 1_000;

type Active = { kind: 'bundled' } | { kind: 'folder'; path: string } | { kind: 'server'; url: string; key: string };

/** What the operator is asked before a server's frontend runs with their access. */
export type TrustQuestion = { url: string; fingerprint: string; changed: boolean; plainHttp: boolean };

export type FrontendHostDeps = {
  settings: Pick<DesktopSettings, 'customFrontend' | 'update'>;
  fetch: typeof fetch;
  /** The source changed or came back: reload the main window and the menu. */
  changed: () => void;
  log: (line: string) => void;
};

/**
 * Where the main window's UI comes from, and the requests that serve it. The window keeps the daemon's address, so its
 * sign-in, API and sockets stay the daemon's; only the UI's own files come from the Custom frontend.
 */
export class FrontendHost {
  private active: Active = { kind: 'bundled' };
  private unwatch: (() => void) | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  /** Switches run one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: FrontendHostDeps) {}

  state(): DesktopFrontendState {
    const saved = this.deps.settings.customFrontend;
    const active =
      this.active.kind === 'bundled'
        ? { kind: 'bundled' as const }
        : this.active.kind === 'folder'
          ? { kind: 'folder' as const, path: this.active.path }
          : { kind: 'server' as const, url: this.active.url };
    return {
      active,
      saved: saved === null ? null : saved.kind === 'folder' ? saved : { kind: 'server', url: saved.url },
    };
  }

  /** Whether the saved source is shown; false while it is missing and the window shows the bundled UI. */
  savedAvailable(): boolean {
    return this.deps.settings.customFrontend === null || this.active.kind !== 'bundled';
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** At launch: the saved source when it is there and still the same, else the bundled UI with the choice kept. */
  start(): Promise<void> {
    return this.serial(async () => {
      const saved = this.deps.settings.customFrontend;
      if (saved === null) return;
      if (saved.kind === 'folder') {
        const root = await buildFolder(saved.path);
        if (root === null || root !== saved.path) return;
        this.activate({ kind: 'folder', path: root });
        return;
      }
      const checked = await identify(saved.url, saved.public_key, this.deps.fetch);
      if (checked.ok) this.activate({ kind: 'server', url: saved.url, key: checked.publicKey });
    });
  }

  /**
   * Validates what the operator typed and switches to it. A server must prove the identity the Ops Console Vite plugin
   * keeps; one not on this machine, or whose identity changed, needs `trust` to say yes: any program here can take a
   * port a development server left. Throws the line to show.
   */
  use(choice: FrontendChoice, trust: (question: TrustQuestion) => Promise<boolean>): Promise<boolean> {
    return this.serial(async () => {
      if (choice.kind === 'folder') {
        const root = await buildFolder(choice.path);
        if (root === null) throw new Error(BAD_FOLDER);
        this.save({ kind: 'folder', path: root });
        this.activate({ kind: 'folder', path: root });
        return true;
      }
      const origin = serverOrigin(choice.url);
      if (origin === null) throw new Error(BAD_URL);
      const checked = await identify(origin, null, this.deps.fetch);
      if (!checked.ok) throw new Error(checked.reason);
      const host = new URL(origin).hostname;
      // Another picker may have saved a server meanwhile: read the setting again before deciding.
      const saved = this.deps.settings.customFrontend;
      const known = saved?.kind === 'server' && saved.url === origin;
      const sameKey = known && saved.public_key === checked.publicKey;
      const local = isLoopback(host);
      if (!sameKey && (known || !local)) {
        const plainHttp = origin.startsWith('http:') && !local && !host.endsWith('.ts.net') && !/^100\./.test(host);
        const yes = await trust({
          url: origin,
          fingerprint: fingerprint(checked.publicKey),
          changed: known,
          plainHttp,
        });
        if (!yes) return false;
      }
      this.save({ kind: 'server', url: origin, public_key: checked.publicKey });
      this.activate({ kind: 'server', url: origin, key: checked.publicKey });
      return true;
    });
  }

  /** Back to the daemon's UI, and the saved choice cleared; works even when the setting cannot be written. */
  restore(): Promise<string | null> {
    return this.serial(async () => {
      this.activate({ kind: 'bundled' });
      try {
        this.deps.settings.update({ custom_frontend: null });
        return null;
      } catch {
        return 'Could not save the frontend preference';
      }
    });
  }

  private save(source: SavedFrontend): void {
    try {
      this.deps.settings.update({ custom_frontend: source });
    } catch {
      throw new Error('Could not save the frontend preference');
    }
  }

  private activate(next: Active): void {
    this.unwatch?.();
    this.unwatch = null;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.active = next;
    if (next.kind === 'folder') this.unwatch = watchFolder(next.path, () => this.deps.changed());
    this.deps.changed();
  }

  /**
   * Answers a request the main window's session makes to the daemon's address: the UI's files from the Custom frontend,
   * or null to send it to the daemon (its API and sockets, and every request while the bundled UI shows).
   */
  async handle(request: Request): Promise<Response | null> {
    if (this.active.kind === 'bundled') return null;
    const url = new URL(request.url);
    if (isDaemonPath(url.pathname)) return null;
    const document = request.headers.get('accept')?.includes('text/html') ?? false;
    if (this.active.kind === 'folder') {
      const response = await folderResponse(this.active.path, request.method, url.pathname);
      if (response.status === 404 && document) return this.unavailable({ kind: 'folder', path: this.active.path });
      return response;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    return this.fromServer(this.active.url, this.active.key, `${url.pathname}${url.search}`, document);
  }

  private unavailable(choice: FrontendChoice): Response {
    return new Response(unavailablePage(choice), {
      status: 503,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  }

  /** A file from the development server, checked against the identity it proved: each answer is signed. */
  private async fromServer(origin: string, key: string, pathAndQuery: string, document: boolean): Promise<Response> {
    const challenge = randomBytes(16).toString('hex');
    let response: Response;
    try {
      response = await this.deps.fetch(`${origin}${pathAndQuery}`, {
        headers: { [CHALLENGE_HEADER]: challenge },
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      this.watchForReturn(origin, key);
      return document ? this.unavailable({ kind: 'server', url: origin }) : new Response(null, { status: 502 });
    }
    const body = new Uint8Array(await response.arrayBuffer());
    if (body.byteLength > BODY_LIMIT) return new Response(null, { status: 502 });
    const type = response.headers.get('content-type') ?? '';
    const proof = response.headers.get(PROOF_HEADER) ?? '';
    if (!proves(key, proofText(challenge, pathAndQuery, response.status, type, body), proof)) {
      this.deps.log(`custom frontend: ${pathAndQuery} came without a valid signature`);
      return new Response(null, { status: 503 });
    }
    const out = pathAndQuery.startsWith('/@vite/client')
      ? rewriteViteClient(new TextDecoder().decode(body), origin)
      : body;
    return new Response(out, { status: response.status, headers: type ? { 'content-type': type } : {} });
  }

  /** The development server went away: the window keeps its page, and reloads once the same server answers again. */
  private watchForReturn(origin: string, key: string): void {
    if (this.retry) return;
    const again = async () => {
      this.retry = null;
      if (this.active.kind !== 'server' || this.active.url !== origin) return;
      const checked = await identify(origin, key, this.deps.fetch);
      if (checked.ok) this.deps.changed();
      else this.retry = setTimeout(() => void again(), RETRY_MS);
    };
    this.retry = setTimeout(() => void again(), RETRY_MS);
  }
}
