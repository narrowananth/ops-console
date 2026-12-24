import { chmod, mkdir, readdir, readFile, utimes, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OPEN_PAGES_DIR } from '@ops-console/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pageOpener, removePageLater, takesOpenPage, writeOpenPage } from '../src/open-page';
import { tempDir } from './helpers';

const running = { pid: 1, port: 4545, version: '1.0.0', started_at: '2026-01-01T00:00:00.000Z', token: 'dummy-token' };
const FAKES = path.join(import.meta.dirname, 'fakes');

const servers: Server[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) server.close();
});

describe('the page that signs a browser in', () => {
  it('sends the browser to the home page with the token and the page to show, and holds nothing else', async () => {
    const page = await readFile(await writeOpenPage(await tempDir(), running, '/sessions/abc?tab=diff'), 'utf8');
    const address = /location\.replace\("(.+)"\)/.exec(page)?.[1] ?? '';
    const { origin, pathname, hash } = new URL(address);
    expect(origin + pathname).toBe('http://127.0.0.1:4545/');
    expect(Object.fromEntries(new URLSearchParams(hash.slice(1)))).toEqual({
      token: 'dummy-token',
      page: '/sessions/abc?tab=diff',
    });
    expect(page).toContain('<meta name="referrer" content="no-referrer">');
    expect(page).not.toContain('<body');
  });

  it('goes away on its own, and an old one goes at the next open', async () => {
    const dataDir = await tempDir();
    const folder = path.join(dataDir, OPEN_PAGES_DIR);
    const left = await writeOpenPage(dataDir, running, '/');
    const twoMinutesAgo = Date.now() / 1000 - 120;
    await utimes(left, twoMinutesAgo, twoMinutesAgo);

    const file = await writeOpenPage(dataDir, running, '/');
    expect(await readdir(folder)).toEqual([path.basename(file)]);

    removePageLater(file, 1);
    await vi.waitFor(async () => expect(await readdir(folder)).toEqual([]), { timeout: 10_000 });
  });
});

describe('a daemon from before pages', () => {
  const answering = async (status: number) => {
    const server = createServer((_request, response) => response.writeHead(status).end());
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return (server.address() as AddressInfo).port;
  };

  it('is told from one that lets a file open its home page', async () => {
    expect(await takesOpenPage(await answering(403))).toBe(false);
    expect(await takesOpenPage(await answering(200))).toBe(true);
  });
});

// The programs and desktop entries are scripts and folders of a POSIX machine.
describe.skipIf(process.platform === 'win32')('the browser that opens the page', () => {
  const file = '/home/someone/.local/share/ops-console/open-pages/a.html';
  const page = pathToFileURL(file).href;
  let bin: string;
  let entries: string;

  const program = async (name: string, script: string) => {
    await writeFile(path.join(bin, name), script);
    await chmod(path.join(bin, name), 0o755);
  };
  const entry = (name: string, command: string) =>
    writeFile(path.join(entries, name), `[Desktop Entry]\nName=Browser\nExec=${command}\n`);

  beforeEach(async () => {
    bin = await tempDir('bin-');
    const data = await tempDir('share-');
    entries = path.join(data, 'applications');
    await mkdir(entries);
    vi.stubEnv('PATH', [bin, FAKES, '/usr/bin', '/bin'].join(':'));
    vi.stubEnv('XDG_DATA_HOME', data);
    vi.stubEnv('XDG_DATA_DIRS', data);
    await program('chrome', '#!/bin/sh\nexec /opt/chrome/chrome "$@"\n');
    await program('firefox', '#!/bin/sh\nexec /snap/bin/firefox "$@"\n');
  });

  it('is the default one, when the same app opens links and HTML files', async () => {
    await entry('browser.desktop', '/usr/bin/env chrome %U');
    expect(pageOpener(null, file, 'linux')).toEqual(['xdg-open', page]);

    vi.stubEnv('FAKE_HTML_APP', 'editor.desktop');
    expect(pageOpener(null, file, 'linux')).toBeNull();
  });

  it('is none when the default one is a snap or a Flatpak, or can’t be told', async () => {
    for (const command of [
      'env BAMF_DESKTOP_FILE_HINT=/var/lib/snapd/desktop/applications/firefox.desktop /snap/bin/firefox %u',
      '/usr/bin/flatpak run --branch=stable --command=firefox --file-forwarding org.example.browser @@u %u @@',
      'firefox %u',
    ]) {
      await entry('browser.desktop', command);
      expect(pageOpener(null, file, 'linux')).toBeNull();
    }
    vi.stubEnv('FAKE_BROWSER_APP', 'missing.desktop');
    expect(pageOpener(null, file, 'linux')).toBeNull();
    vi.stubEnv('FAKE_BROWSER_APP', '');
    expect(pageOpener(null, file, 'linux')).toBeNull();
  });

  it('is the one named, unless that is a snap or the script of a Session’s terminal', () => {
    expect(pageOpener('chrome', file, 'linux')).toEqual(['chrome', page]);
    expect(pageOpener('firefox', file, 'linux')).toBeNull();
    expect(pageOpener(path.join(bin, 'ops-console-browser'), file, 'linux')).toBeNull();
  });

  it('is on Windows the program the registry names for links, and none when it names none', async () => {
    const registry = (command: string) =>
      program(
        'reg',
        `#!/bin/sh
case "$*" in
  *UrlAssociations*UserChoice*ProgId) printf '\\r\\n    ProgId    REG_SZ    FirefoxURL-1\\r\\n' ;;
  *FirefoxURL-1*) printf '%s\\r\\n' '    (Default)    ${command}' ;;
esac
`,
      );
    const firefox = 'C:\\Program Files\\Mozilla Firefox\\firefox.exe';
    await registry(`REG_SZ    "${firefox}" -osint -url "%1"`);
    expect(pageOpener(null, file, 'win32')).toEqual([firefox, page]);

    await registry('REG_SZ    (value not set)');
    expect(pageOpener(null, file, 'win32')).toBeNull();
    await program('reg', '#!/bin/sh\nexit 1\n');
    expect(pageOpener(null, file, 'win32')).toBeNull();
    expect(pageOpener('chrome', file, 'win32')).toEqual(['chrome', page]);
  });
});
