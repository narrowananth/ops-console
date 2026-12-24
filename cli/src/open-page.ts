import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { OPEN_PAGES_DIR, type Runtime } from '@ops-console/shared';
import { onPath } from './browser';

/** How long a page stays: long enough for a browser that has to start first. */
const PAGE_LIFE_MS = 60_000;

/**
 * Writes the page that signs a browser in at `page`, and returns its path. Every user of this computer can read a
 * command line, so the session token goes in a file only the operator can read, which sends the browser on.
 */
export async function writeOpenPage(dataDir: string, running: Runtime, page: string): Promise<string> {
  const folder = path.join(dataDir, OPEN_PAGES_DIR);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  for (const name of await readdir(folder)) {
    const left = path.join(folder, name);
    const written = await stat(left).catch(() => null);
    if (written !== null && Date.now() - written.mtimeMs > PAGE_LIFE_MS) await rm(left, { force: true });
  }
  // The daemon takes a step from a file to its home page alone, so the page to show goes along in the fragment.
  const address = `http://127.0.0.1:${running.port}/#${new URLSearchParams({ token: running.token, page })}`;
  const file = path.join(folder, `${randomBytes(16).toString('hex')}.html`);
  await writeFile(
    file,
    `<!doctype html>
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Cache-Control" content="no-store">
<script>location.replace(${JSON.stringify(address)})</script>
`,
    { mode: 0o600, flag: 'wx' },
  );
  return file;
}

/** Removes a page once the browser has read it, in a process of its own: this command ends before that. */
export function removePageLater(file: string, afterMs = PAGE_LIFE_MS): void {
  const script = `setTimeout(() => require('node:fs').rmSync(process.argv[1], { force: true }), ${afterMs})`;
  const child = spawn(process.execPath, ['-e', script, file], { detached: true, stdio: 'ignore', windowsHide: true });
  // Left behind, the page goes at the next open or daemon start.
  child.once('error', () => {});
  child.unref();
}

/** Whether the running daemon takes a step from a file, asked as a browser would. An older version answers 403. */
export function takesOpenPage(port: number): Promise<boolean> {
  const headers = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  return new Promise((resolve) => {
    get({ host: '127.0.0.1', port, path: '/', headers }, (answer) => {
      answer.resume();
      resolve(answer.statusCode !== 403);
    }).once('error', () => resolve(false));
  });
}

/** The default browser's app, when it opens HTML files too: `open` alone gives a file to the app for `.html` files. */
const MAC_BROWSER = `ObjC.import('AppKit');
function run([file]) {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const browser = workspace.URLForApplicationToOpenURL($.NSURL.URLWithString('http://127.0.0.1'));
  const readers = workspace.URLsForApplicationsToOpenURL($.NSURL.fileURLWithPath(file));
  return readers.containsObject(browser) ? browser.path.js : '';
}`;

function macBrowser(file: string): string | null {
  const asked = spawnSync('osascript', ['-l', 'JavaScript', '-e', MAC_BROWSER, file], { encoding: 'utf8' });
  return asked.status === 0 ? asked.stdout.trim() || null : null;
}

/** How a snap or a Flatpak is run. Neither can read a hidden folder of the home folder, where the page is. */
const SANDBOXED = /\/snap\/bin\/|\bflatpak run\b/;

/** Whether a Linux command runs a browser that can read the page. */
function readsPage(command: string): boolean {
  if (SANDBOXED.test(command)) return false;
  return !command.split(/\s+/).some((word) => {
    const program = word.startsWith('/') ? word : onPath(word, 'linux', process.env);
    if (program === null) return false;
    if (SANDBOXED.test(program)) return true;
    // Ubuntu's /usr/bin/firefox is a short script that runs the snap.
    const found = statSync(program, { throwIfNoEntry: false });
    return found?.isFile() === true && found.size < 64_000 && SANDBOXED.test(readFileSync(program, 'utf8'));
  });
}

/** The command of Linux's default browser, when it is the app for HTML files too; `xdg-open` picks by that. */
function linuxBrowser(): string | null {
  const appFor = (type: string) => spawnSync('xdg-mime', ['query', 'default', type], { encoding: 'utf8' }).stdout;
  const entry = appFor('x-scheme-handler/http')?.trim();
  if (!entry || entry !== appFor('text/html')?.trim()) return null;
  const own = process.env.XDG_DATA_HOME || path.join(homedir(), '.local/share');
  const shared = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':');
  const file = [own, ...shared, '/var/lib/snapd/desktop', '/var/lib/flatpak/exports/share']
    .map((folder) => path.join(folder, 'applications', entry))
    .find((candidate) => existsSync(candidate));
  return file === undefined ? null : (/^Exec=(.*)$/m.exec(readFileSync(file, 'utf8'))?.[1] ?? null);
}

/** The value `reg query` prints, or null when it prints none. */
function registryValue(key: string, ...value: string[]): string | null {
  const asked = spawnSync('reg', ['query', key, ...value], { encoding: 'utf8', windowsHide: true });
  return /\bREG_(?:EXPAND_)?SZ\s+(.*\S)/.exec(asked.stdout ?? '')?.[1] ?? null;
}

/** The program of Windows' default browser. Windows itself gives a file to the app for `.html` files. */
function windowsBrowser(): string | null {
  const chosen = 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice';
  const app = registryValue(chosen, '/v', 'ProgId');
  const command = app && registryValue(`HKCR\\${app}\\shell\\open\\command`, '/ve');
  return (command && /^"?(.+?\.exe)\b/i.exec(command)?.[1]) || null;
}

/**
 * The command that opens the page in the browser named, or in the default one. Null when that browser can't read the
 * page, or when it is not known to: an operator who sees the link still gets in.
 */
export function pageOpener(browser: string | null, file: string, platform: NodeJS.Platform): string[] | null {
  const page = pathToFileURL(file).href;
  if (platform === 'darwin') {
    const app = browser ?? macBrowser(file);
    return app === null ? null : ['open', '-a', app, page];
  }
  if (platform === 'win32') {
    const program = browser ?? windowsBrowser();
    return program === null ? null : [program, page];
  }
  // A Session's terminal names the console's own script, which takes web addresses alone.
  if (browser !== null && path.basename(browser) === 'ops-console-browser') return null;
  const command = browser ?? linuxBrowser();
  if (command === null || !readsPage(command)) return null;
  return [browser ?? 'xdg-open', page];
}
