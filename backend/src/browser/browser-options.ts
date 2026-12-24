import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { chromeCandidates } from '@ops-console/shared';
import { findOnPath, openExternal } from '../common/platform';
import { commandLines } from '../processes/process-tree';
import type { CookieImportOptions } from './cookie-import';

export const BROWSER_OPTIONS = Symbol('BROWSER_OPTIONS');

export type BrowserOptions = {
  /** The Chrome executable; default `OPS_CONSOLE_CHROME_PATH`, else Google Chrome where the OS keeps it. */
  chromePath?: string;
  /** Opens an address in the operator's own browser. */
  openExternal?: (url: string) => Promise<void>;
  /** A Session's Chrome exits after this long with no viewer and no agent call. */
  idleMs?: number;
  /** The command lines of the processes running on this machine; default `ps`, or CIM on Windows. */
  processes?: () => Promise<string[]>;
  /** Where cookie import looks for the operator's browsers, and how it reads their keys; tests point it at fixtures. */
  cookieImport?: CookieImportOptions;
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
  return (await commandLines()).map((entry) => entry.command);
}

/** A launch macOS's dyld stopped because a library of the version on disk is not there yet; never elsewhere. */
export const missingLibrary = (message: string, platform: string = process.platform): boolean =>
  platform === 'darwin' && /Library not loaded|Library missing/.test(message);

/** Chrome runs in its own sandbox, except as root on Linux, where it refuses to start with it. */
export const chromeSandbox = (
  platform: string = process.platform,
  uid: number | undefined = process.getuid?.(),
): boolean => platform !== 'linux' || uid !== 0;

/** What a failed launch tells the operator. Playwright's own words for a sandbox failure advise turning it off. */
export const startFailure = (error: unknown): string => {
  const message = error instanceof Error ? error.message : String(error);
  const reason = message.includes('Chromium sandboxing failed!')
    ? 'its sandbox does not work on this machine.'
    : message.split('\n')[0];
  return `Chrome did not start: ${reason}`;
};

export const DEFAULT_IDLE_MS = 10 * 60_000;

/**
 * The Chrome to run, or null when none is installed: `OPS_CONSOLE_CHROME_PATH`, else Google Chrome where the OS keeps
 * it, or Chromium on Linux. Checked per call, so installing Chrome needs no restart.
 */
export function findChrome(
  configured?: string,
  platform: string = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const chosen = configured ?? env.OPS_CONSOLE_CHROME_PATH;
  if (chosen !== undefined) return existsSync(chosen) ? chosen : null;
  const { paths, onPath } = chromeCandidates(platform, env, path.join);
  for (const name of onPath) {
    const found = findOnPath(name, platform, env);
    if (found !== null) return found;
  }
  return paths.find((candidate) => existsSync(candidate)) ?? null;
}

export async function openInDefaultBrowser(url: string): Promise<void> {
  await openExternal(url);
}
