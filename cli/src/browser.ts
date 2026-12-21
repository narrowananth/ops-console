import { existsSync, readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

/** `browser.json` in the data folder: the browser `ops-console open` uses, which `ops-console browser` sets. */
export const BROWSER_FILE = 'browser.json';
const fileSchema = z.object({ browser: z.string().min(1) });

export function rememberedBrowser(dataDir: string): string | null {
  try {
    return fileSchema.parse(JSON.parse(readFileSync(path.join(dataDir, BROWSER_FILE), 'utf8'))).browser;
  } catch {
    return null;
  }
}

export async function rememberBrowser(dataDir: string, browser: string | null): Promise<void> {
  const file = path.join(dataDir, BROWSER_FILE);
  if (browser === null) {
    await rm(file, { force: true });
    return;
  }
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, `${JSON.stringify({ browser }, null, 2)}\n`);
}

/** Where `ops-console open` shows the console. */
export type OpenTarget =
  | { kind: 'desktop'; app: string }
  | { kind: 'browser'; browser: string | null; why: 'named' | 'env' | 'remembered' | 'linux-env' | 'default' };

/**
 * Picks where `open` shows the console. A browser named on the command line wins, then `--browser` (the default
 * browser), then OPS_CONSOLE_BROWSER, then the browser `ops-console browser` remembered. With none of those, the Desktop
 * app when it is installed; else Linux's $BROWSER, else the OS's default browser.
 */
export function openTarget(options: {
  named: string | null;
  forceBrowser: boolean;
  env: NodeJS.ProcessEnv;
  remembered: string | null;
  desktop: string | null;
  platform: NodeJS.Platform;
}): OpenTarget {
  if (options.named) return { kind: 'browser', browser: options.named, why: 'named' };
  if (!options.forceBrowser) {
    const fromEnv = options.env.OPS_CONSOLE_BROWSER?.trim();
    if (fromEnv) return { kind: 'browser', browser: fromEnv, why: 'env' };
    if (options.remembered) return { kind: 'browser', browser: options.remembered, why: 'remembered' };
    if (options.desktop) return { kind: 'desktop', app: options.desktop };
  }
  if (options.platform === 'linux') {
    // $BROWSER may list several, separated by colons, as xdg-utils reads it.
    const first = options.env.BROWSER?.split(':')
      .find((one) => one.trim() !== '')
      ?.trim();
    if (first) return { kind: 'browser', browser: first, why: 'linux-env' };
  }
  return { kind: 'browser', browser: null, why: 'default' };
}

/** Where each installer leaves the Desktop app, by OS. */
export function desktopCandidates(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'darwin') {
    return ['/Applications/Ops Console.app', path.join(home, 'Applications', 'Ops Console.app')];
  }
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ?? path.win32.join(home, 'AppData', 'Local');
    const scoop = env.SCOOP ?? path.win32.join(home, 'scoop');
    return [
      path.win32.join(local, 'Programs', 'Ops Console', 'ops-console-desktop.exe'),
      path.win32.join(scoop, 'apps', 'ops-console-desktop', 'current', 'ops-console-desktop.exe'),
    ];
  }
  return [path.join(home, 'Applications', 'Ops-Console.AppImage'), '/opt/Ops Console/ops-console-desktop'];
}

/** The installed Desktop app, or null. OPS_CONSOLE_DESKTOP_APP names it instead; set empty, there is none. */
export function installedDesktop(
  platform: NodeJS.Platform,
  home: string,
  env: NodeJS.ProcessEnv,
  exists: (file: string) => boolean = existsSync,
): string | null {
  const named = env.OPS_CONSOLE_DESKTOP_APP;
  if (named !== undefined) return named.trim() !== '' && exists(named) ? named : null;
  return desktopCandidates(platform, home, env).find((candidate) => exists(candidate)) ?? null;
}
