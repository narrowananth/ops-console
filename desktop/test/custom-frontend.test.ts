import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { desktopFrontend } from '../../frontend/desktop-frontend-plugin';
import {
  BAD_FOLDER,
  BAD_URL,
  buildFolder,
  CHALLENGE_HEADER,
  fingerprint,
  folderResponse,
  identify,
  isDaemonPath,
  isPrivateHost,
  KEY_HEADER,
  PROOF_HEADER,
  proofText,
  readChoice,
  rewriteViteClient,
  serverOrigin,
} from '../src/custom-frontend';
import { FrontendHost, type TrustQuestion } from '../src/frontend-host';
import { PICKER_ORIGIN, pickerAction, pickerPage } from '../src/frontend-pages';
import type { SavedFrontend } from '../src/settings';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function temp(): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'frontend-')));
  dirs.push(dir);
  return dir;
}

/** A development server with the Ops Console Vite plugin: it proves its key and signs each answer. */
function devServer(options: { tamper?: boolean } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  let up = true;
  const asked: string[] = [];
  const get = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    asked.push(url.pathname);
    if (!up) throw new Error('connection refused');
    const challenge = new Headers(init?.headers).get(CHALLENGE_HEADER) ?? '';
    if (url.pathname === '/@ops-console/desktop-frontend') {
      return new Response(null, {
        headers: {
          [KEY_HEADER]: key,
          [PROOF_HEADER]: sign(null, Buffer.from(challenge), privateKey).toString('base64url'),
        },
      });
    }
    const body = Buffer.from(
      url.pathname === '/@vite/client' ? 'new URL(import.meta.url)' : `<html>${url.pathname}</html>`,
    );
    const type = url.pathname === '/@vite/client' ? 'text/javascript' : 'text/html';
    const text = proofText(
      challenge,
      `${url.pathname}${url.search}`,
      200,
      type,
      options.tamper ? Buffer.from('x') : body,
    );
    return new Response(body, {
      headers: {
        'content-type': type,
        [PROOF_HEADER]: sign(null, Buffer.from(text), privateKey).toString('base64url'),
      },
    });
  }) as typeof fetch;
  return {
    key,
    get,
    asked,
    set up(value: boolean) {
      up = value;
    },
  };
}

function memorySettings(initial: SavedFrontend | null = null) {
  let value = initial;
  let failWrites = false;
  return {
    get customFrontend() {
      return value;
    },
    update(patch: { custom_frontend?: SavedFrontend | null }) {
      if (failWrites) throw new Error('read-only');
      if (patch.custom_frontend !== undefined) value = patch.custom_frontend;
    },
    set failWrites(on: boolean) {
      failWrites = on;
    },
  };
}

const page = (url: string) => new Request(url, { headers: { accept: 'text/html' } });

describe('what the picker takes', () => {
  it('reads a URL as a server and anything else as a folder, with ~/ expanded', () => {
    expect(readChoice(' http://127.0.0.1:4555 ')).toEqual({ kind: 'server', url: 'http://127.0.0.1:4555' });
    expect(readChoice('~/ops/frontend/dist', '/Users/ada')).toEqual({
      kind: 'folder',
      path: '/Users/ada/ops/frontend/dist',
    });
  });

  it('takes only a root URL on this machine, the LAN or a tailnet', () => {
    expect(serverOrigin('http://localhost:4555/')).toBe('http://127.0.0.1:4555');
    expect(serverOrigin('http://192.168.1.20:4555')).toBe('http://192.168.1.20:4555');
    expect(serverOrigin('https://devbox.example.ts.net')).toBe('https://devbox.example.ts.net');
    for (const bad of [
      'http://127.0.0.1:4555/app',
      'http://127.0.0.1:4555/?x=1',
      'http://user@127.0.0.1:4555',
      'http://0.0.0.0:4555',
      'http://127.0.0.1:0',
      'https://example.com',
      'ftp://127.0.0.1',
    ]) {
      expect(serverOrigin(bad)).toBeNull();
    }
    expect(isPrivateHost('devbox')).toBe(true);
    expect(isPrivateHost('100.101.1.2')).toBe(true);
    expect(isPrivateHost('8.8.8.8')).toBe(false);
  });

  it('sends the daemon its own paths whatever the frontend', () => {
    expect(isDaemonPath('/api/health')).toBe(true);
    expect(isDaemonPath('/browser')).toBe(true);
    expect(isDaemonPath('/server-terminals/t1')).toBe(true);
    expect(isDaemonPath('/browser-window/s1/t1')).toBe(false);
    expect(isDaemonPath('/sessions')).toBe(false);
  });

  it('groups a fingerprint in fours, and points Vite’s socket at the development server', () => {
    expect(fingerprint('key')).toMatch(/^([0-9a-f]{4} ){5}[0-9a-f]{4}$/);
    expect(rewriteViteClient('new URL(import.meta.url)', 'http://127.0.0.1:4555')).toBe(
      'new URL("http://127.0.0.1:4555/@vite/client")',
    );
  });

  it('reads the picker’s buttons from its address', () => {
    expect(pickerAction(`${PICKER_ORIGIN}/use?value=%2Ftmp%2Fdist`)).toEqual({ action: 'use', value: '/tmp/dist' });
    expect(pickerAction(`${PICKER_ORIGIN}/browse?value=`)).toEqual({ action: 'browse', value: '' });
    expect(pickerAction('https://example.com/use')).toBeNull();
    expect(pickerPage('<x>', 'bad')).toContain('&lt;x&gt;');
    expect(pickerPage('', null)).toContain('Only use code you trust.');
  });
});

describe('a build folder', () => {
  it('needs index.html as a file inside it, and serves its files, page routes as index.html, nothing outside', async () => {
    const root = await temp();
    expect(await buildFolder(root)).toBeNull();
    expect(await buildFolder('relative/dist')).toBeNull();
    await writeFile(path.join(root, 'index.html'), '<html>app</html>');
    await mkdir(path.join(root, 'assets'));
    await writeFile(path.join(root, 'assets', 'app.js'), 'run()');
    const outside = await temp();
    await writeFile(path.join(outside, 'secret.txt'), 'no');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'assets', 'leak.txt'));
    expect(await buildFolder(root)).toBe(root);

    const js = await folderResponse(root, 'GET', '/assets/app.js');
    expect(js.headers.get('content-type')).toContain('javascript');
    expect(await js.text()).toBe('run()');
    expect(await (await folderResponse(root, 'GET', '/sessions/abc')).text()).toBe('<html>app</html>');
    expect((await folderResponse(root, 'GET', '/assets/leak.txt')).status).toBe(404);
    expect((await folderResponse(root, 'GET', '/assets/missing.js')).status).toBe(404);
    expect((await folderResponse(root, 'POST', '/')).status).toBe(405);
  });
});

describe('a development server', () => {
  it('must prove the key the Vite plugin keeps', async () => {
    const server = devServer();
    expect(await identify('http://127.0.0.1:4555', null, server.get)).toEqual({ ok: true, publicKey: server.key });
    expect(await identify('http://127.0.0.1:4555', 'another', server.get)).toMatchObject({ ok: false });
    const plain = (async () => new Response('<html>')) as typeof fetch;
    expect(await identify('http://127.0.0.1:4555', null, plain)).toMatchObject({ ok: false });
  });
});

describe('the frontend the window shows', () => {
  const host = (settings = memorySettings(), get: typeof fetch = devServer().get) => {
    const changes: string[] = [];
    const frontend = new FrontendHost({
      settings,
      fetch: get,
      changed: () => changes.push('changed'),
      log: () => undefined,
    });
    return { frontend, settings, changes };
  };
  const never = async () => false;

  it('uses a loopback server without asking, saves it per device, and serves signed files', async () => {
    const server = devServer();
    const { frontend, settings } = host(memorySettings(), server.get);
    expect(await frontend.use({ kind: 'server', url: 'http://localhost:4555' }, never)).toBe(true);
    expect(settings.customFrontend).toEqual({ kind: 'server', url: 'http://127.0.0.1:4555', public_key: server.key });
    const answer = await frontend.handle(page('http://127.0.0.1:4545/sessions'));
    expect(await answer?.text()).toBe('<html>/sessions</html>');
    expect(await frontend.handle(page('http://127.0.0.1:4545/api/health'))).toBeNull();
    const client = await frontend.handle(new Request('http://127.0.0.1:4545/@vite/client'));
    expect(await client?.text()).toContain('http://127.0.0.1:4555/@vite/client');
  });

  it('shows a page the Vite plugin signed, whether the server sets its headers or writes them', async () => {
    type Middleware = (request: IncomingMessage, response: ServerResponse, next: () => void) => void;
    let signing: Middleware = () => {};
    const plugin = desktopFrontend() as unknown as {
      configResolved: (config: { root: string }) => void;
      configureServer: (server: { middlewares: { use: (one: Middleware) => void } }) => void;
    };
    plugin.configResolved({ root: await temp() });
    plugin.configureServer({
      middlewares: {
        use: (one) => {
          signing = one;
        },
      },
    });
    const server = createServer((request, response) =>
      signing(request, response, () => {
        if (request.url === '/written') response.writeHead(201, { 'content-type': 'text/html' });
        else response.setHeader('content-type', 'text/html');
        response.end(`<html>${request.url}</html>`);
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { frontend } = host(memorySettings(), fetch);
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      expect(await frontend.use({ kind: 'server', url }, never)).toBe(true);
      const shown = await frontend.handle(page('http://127.0.0.1:4545/sessions'));
      expect([shown?.status, await shown?.text()]).toEqual([200, '<html>/sessions</html>']);
      const written = await frontend.handle(page('http://127.0.0.1:4545/written'));
      expect([written?.status, await written?.text()]).toEqual([201, '<html>/written</html>']);
      await frontend.restore();
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('refuses an answer whose signature does not match', async () => {
    const server = devServer({ tamper: true });
    const { frontend } = host(memorySettings(), server.get);
    await frontend.use({ kind: 'server', url: 'http://127.0.0.1:4555' }, never);
    expect((await frontend.handle(page('http://127.0.0.1:4545/')))?.status).toBe(503);
  });

  it('asks before a server on the LAN, with its fingerprint and a plain-HTTP warning, and again for a new identity', async () => {
    const server = devServer();
    const questions: TrustQuestion[] = [];
    const { frontend, settings } = host(memorySettings(), server.get);
    const answer = (yes: boolean) => async (question: TrustQuestion) => {
      questions.push(question);
      return yes;
    };
    expect(await frontend.use({ kind: 'server', url: 'http://192.168.1.20:4555' }, answer(false))).toBe(false);
    expect(settings.customFrontend).toBeNull();
    expect(await frontend.use({ kind: 'server', url: 'http://192.168.1.20:4555' }, answer(true))).toBe(true);
    expect(questions[0]).toMatchObject({ url: 'http://192.168.1.20:4555', plainHttp: true, changed: false });
    expect(questions[0]?.fingerprint).toBe(fingerprint(server.key));
    // The same identity again: no question.
    await frontend.use({ kind: 'server', url: 'http://192.168.1.20:4555' }, answer(false));
    expect(questions).toHaveLength(2);
    const swapped = devServer();
    const other = host(settings, swapped.get);
    await other.frontend.use({ kind: 'server', url: 'http://192.168.1.20:4555' }, answer(true));
    expect(questions.at(-1)).toMatchObject({ changed: true });
  });

  it('takes a server on this machine unasked, and asks when its saved address answers with another identity', async () => {
    const { frontend, settings } = host(memorySettings(), devServer().get);
    const local = { kind: 'server' as const, url: 'http://127.0.0.1:4555' };
    expect(await frontend.use(local, never)).toBe(true);
    const saved = settings.customFrontend;

    const swapped = devServer();
    const questions: TrustQuestion[] = [];
    const answer = (yes: boolean) => async (question: TrustQuestion) => {
      questions.push(question);
      return yes;
    };
    const other = host(settings, swapped.get);
    expect(await other.frontend.use(local, answer(false))).toBe(false);
    expect(settings.customFrontend).toEqual(saved);
    expect(questions).toEqual([
      { url: local.url, fingerprint: fingerprint(swapped.key), changed: true, plainHttp: false },
    ]);
    expect(await other.frontend.use(local, answer(true))).toBe(true);
    expect(settings.customFrontend).toMatchObject({ public_key: swapped.key });
  });

  it('refuses what is not a server or a build folder with the line to show', async () => {
    const { frontend } = host();
    await expect(frontend.use({ kind: 'server', url: 'https://example.com' }, never)).rejects.toThrow(BAD_URL);
    await expect(frontend.use({ kind: 'folder', path: '/nowhere' }, never)).rejects.toThrow(BAD_FOLDER);
  });

  it('opens on the bundled UI when the saved source is missing, keeping the choice, and Restore clears it', async () => {
    const root = await temp();
    const settings = memorySettings({ kind: 'folder', path: root });
    const { frontend } = host(settings);
    await frontend.start();
    expect(frontend.state()).toEqual({ active: { kind: 'bundled' }, saved: { kind: 'folder', path: root } });
    expect(frontend.savedAvailable()).toBe(false);
    await writeFile(path.join(root, 'index.html'), '<html>built</html>');
    await frontend.start();
    expect(frontend.state().active).toEqual({ kind: 'folder', path: root });
    settings.failWrites = true;
    expect(await frontend.restore()).toBe('Could not save the frontend preference');
    expect(frontend.state().active).toEqual({ kind: 'bundled' });
    settings.failWrites = false;
    expect(await frontend.restore()).toBeNull();
    expect(settings.customFrontend).toBeNull();
  });

  it('shows the unavailable page with Use bundled frontend when the server is gone, and reloads once it is back', async () => {
    const server = devServer();
    const { frontend, changes } = host(memorySettings(), server.get);
    await frontend.use({ kind: 'server', url: 'http://127.0.0.1:4555' }, never);
    server.up = false;
    const down = await frontend.handle(page('http://127.0.0.1:4545/'));
    expect(down?.status).toBe(503);
    expect(await down?.text()).toContain('Use bundled frontend');
    const before = changes.length;
    server.up = true;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(changes.length).toBe(before + 1);
    await frontend.restore();
  });
});
