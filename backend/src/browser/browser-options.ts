import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Logger } from '@nestjs/common';
import { chromeCandidates } from '@ops-console/shared';
import { execProgram, findOnPath, openExternal } from '../common/platform';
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

/** The version a Chrome app names, and whether its framework is on disk; `null` for an executable outside such an app. */
async function namedVersion(executable: string): Promise<{ version: string; onDisk: boolean } | null> {
  const versions = await frameworkVersions(executable);
  if (versions === null) return null;
  const plist = await readFile(path.join(versions, '../../../Info.plist'), 'utf8').catch(() => '');
  const version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1];
  return version === undefined ? null : { version, onDisk: existsSync(path.join(versions, version)) };
}

/**
 * Whether the Chrome app names a version whose framework is not on disk, as a half-applied update leaves it: a Chrome
 * started then is killed at launch for a missing library, and macOS shows its crash dialog each time.
 */
export async function chromeFrameworkMissing(executable: string): Promise<boolean> {
  return (await namedVersion(executable))?.onDisk === false;
}

const chromeCopies = (dataDir: string): string => path.join(dataDir, 'chrome');

/** The copies being made, by where they go. */
const copying = new Map<string, { made: Promise<void>; stop: AbortController }>();

/** Where the console's copy of the Chrome app of `executable` goes; `null` for an executable it starts as it is. */
async function copyPlace(executable: string, dataDir: string) {
  if (process.platform !== 'darwin' || executable === process.env.OPS_CONSOLE_CHROME_PATH) return null;
  const named = await namedVersion(executable);
  if (!named?.onDisk) return null;
  const app = executable.slice(0, executable.indexOf('.app/') + '.app'.length);
  const folder = path.join(chromeCopies(dataDir), named.version);
  return { app, folder, inFolder: path.relative(path.dirname(app), executable) };
}

/**
 * Makes the console's copy of the Chrome app, which shares its disk space with the original, and answers with its
 * executable. macOS scans a new app for up to a minute at its first start, so that start happens here, and the copy
 * gets its place only after it.
 */
export async function copyChrome(executable: string, dataDir: string): Promise<string> {
  const place = await copyPlace(executable, dataDir);
  if (place === null) return executable;
  const { app, folder, inFolder } = place;
  if (!existsSync(folder)) {
    let copy = copying.get(folder);
    if (copy === undefined) {
      const partial = `${folder}.partial`;
      const stop = new AbortController();
      const { signal } = stop;
      const made = rm(partial, { recursive: true, force: true })
        .then(() => mkdir(partial, { recursive: true }))
        .then(() => execProgram('/bin/cp', ['-cRp', app, partial], { signal }))
        .then(() => execProgram(path.join(partial, inFolder), ['--version'], { timeout: 120_000, signal }))
        .then(() => rename(partial, folder))
        .finally(() => copying.delete(folder));
      copy = { made, stop };
      copying.set(folder, copy);
    }
    await copy.made;
  }
  return path.join(folder, inFolder);
}

/**
 * The executable the console starts for `executable`: on macOS the one in its own copy of the app, once that is ready,
 * and until then the original. Any Google Chrome there makes a temporary copy of its app, hard-linked to the original's
 * executable, and deletes it on exit; macOS can take the original for that copy, and then kills the Chrome being started
 * for a missing framework and shows its crash dialog. Nothing links to the console's copy.
 */
export async function ownChrome(executable: string, dataDir: string): Promise<string> {
  const place = await copyPlace(executable, dataDir);
  if (place === null) return executable;
  if (existsSync(place.folder)) return path.join(place.folder, place.inFolder);
  copyChrome(executable, dataDir).catch((error: unknown) =>
    new Logger('browser').warn(`could not copy Chrome, so the original runs: ${String(error)}`),
  );
  return executable;
}

/**
 * Ends the copies being made in this data folder, and the Chrome each may have started: the next daemon deletes an
 * unfinished copy, and a Chrome still starting from it would lose its framework.
 */
export async function stopCopies(dataDir: string): Promise<void> {
  const mine = [...copying].filter(([folder]) => path.dirname(folder) === chromeCopies(dataDir));
  for (const [, { stop }] of mine) stop.abort();
  await Promise.allSettled(mine.map(([, { made }]) => made));
}

/** Deletes the copies of the versions Chrome has since replaced. Only for when no Chrome of the console runs. */
export async function dropOldChromes(executable: string | null, dataDir: string): Promise<void> {
  const current = executable === null ? undefined : (await namedVersion(executable))?.version;
  const copies = chromeCopies(dataDir);
  for (const version of await readdir(copies).catch(() => [])) {
    // A page preview may have begun the current version's copy already.
    if (version !== current && version !== `${current}.partial`)
      await rm(path.join(copies, version), { recursive: true, force: true });
  }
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

/**
 * The switch for the features every Chrome the console starts runs without, `more` added. Chrome obeys only the last
 * `--disable-features`, so this one replaces Playwright's. `MacAppCodeSignClone` is the temporary copy `ownChrome` tells
 * of: with it on, the console's Chromes would link to their own app and stop each other.
 */
export const disableFeatures = (...more: string[]): string =>
  `--disable-features=${['Translate', 'MediaRouter', 'OptimizationHints', 'MacAppCodeSignClone', ...more].join(',')}`;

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
