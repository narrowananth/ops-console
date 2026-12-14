import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

export const BROWSER_OPTIONS = Symbol('BROWSER_OPTIONS');

export type BrowserOptions = {
  /** The Chrome executable; default `OPS_CONSOLE_CHROME_PATH`, else Google Chrome in /Applications. */
  chromePath?: string;
  /** Opens an address in the operator's own browser. */
  openExternal?: (url: string) => Promise<void>;
  /** A Session's Chrome exits after this long with no viewer and no agent call. */
  idleMs?: number;
  /** The command lines of the processes running on this Mac; default `ps`. */
  processes?: () => Promise<string[]>;
};

/**
 * The folder of a Chrome app's framework versions: `<name> Framework.framework/Versions`, as Google Chrome, Chromium
 * and Chrome for Testing name it. `null` for an executable outside an app, or an app with no such framework.
 */
async function frameworkVersions(executable: string): Promise<string | null> {
  const bundle = /^(.*?\.app)\/Contents\/MacOS\//.exec(executable)?.[1];
  if (bundle === undefined) return null;
  const frameworks = path.join(bundle, 'Contents/Frameworks');
  const found = (await readdir(frameworks).catch(() => [])).find((name) => name.endsWith(' Framework.framework'));
  return found === undefined ? null : path.join(frameworks, found, 'Versions');
}

/**
 * Whether the Chrome app names a version whose framework is not on disk, as a half-applied update leaves it: a Chrome
 * started then is killed at launch for a missing library, and macOS shows its crash dialog each time.
 */
export async function chromeFrameworkMissing(executable: string): Promise<boolean> {
  const versions = await frameworkVersions(executable);
  if (versions === null) return false;
  const plist = await readFile(path.join(versions, '../../../Info.plist'), 'utf8').catch(() => '');
  const next = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  return next !== undefined && !existsSync(path.join(versions, next));
}

/**
 * The versions the running Chromes of this app load, read from their helpers' paths (`…/Versions/<v>/Helpers/…`),
 * sorted: they change when the operator relaunches Chrome, and not when a tab opens. Command lines `ours` names, the
 * console's own headless Chromes, are left out.
 */
export async function runningChromeVersions(
  executable: string,
  processes: string[],
  ours: (command: string) => boolean,
): Promise<string> {
  const versions = await frameworkVersions(executable);
  if (versions === null) return '';
  const prefix = `${versions}/`;
  const found = new Set<string>();
  for (const command of processes) {
    if (!command.startsWith(prefix) || ours(command)) continue;
    const [version, helpers] = command.slice(prefix.length).split('/');
    if (version && helpers === 'Helpers') found.add(version);
  }
  return [...found].sort().join(' ');
}

/** The command lines of the running processes. */
export async function runningProcesses(): Promise<string[]> {
  const { stdout } = await run('ps', ['-axo', 'command='], { maxBuffer: 16 * 1024 * 1024 });
  return stdout.split('\n');
}

/** A launch dyld stopped because a library of the version on disk is not there yet. */
export const missingLibrary = (message: string): boolean => /Library not loaded|Library missing/.test(message);

const DEFAULT_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const DEFAULT_IDLE_MS = 10 * 60_000;

/** The Chrome to run, or null when none is installed. Checked per call, so installing Chrome needs no restart. */
export function findChrome(configured?: string): string | null {
  const path = configured ?? process.env.OPS_CONSOLE_CHROME_PATH ?? DEFAULT_CHROME;
  return existsSync(path) ? path : null;
}

const run = promisify(execFile);

export async function openInDefaultBrowser(url: string): Promise<void> {
  await run('open', [url]);
}
