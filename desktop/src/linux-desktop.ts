import { type ChildProcess, execFileSync, spawn } from 'node:child_process';

/**
 * The Linux desktop's own settings Chromium inside Electron does not read: the portal's dark mode, GNOME's 12- or
 * 24-hour clock and whether a middle click pastes the primary selection.
 */

/** Runs a program at once and answers its standard output, or null when it is missing, fails or takes over a second. */
export type RunSync = (file: string, args: string[]) => string | null;

export const runSync: RunSync = (file, args) => {
  try {
    return execFileSync(file, args, { timeout: 1_000, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
  } catch {
    return null;
  }
};

/** Whether the session is GNOME's: XDG_CURRENT_DESKTOP lists desktops split by colons, such as `ubuntu:GNOME`. */
export function isGnome(env: NodeJS.ProcessEnv): boolean {
  return (env.XDG_CURRENT_DESKTOP ?? '')
    .toUpperCase()
    .split(':')
    .some((one) => one === 'GNOME');
}

export type HourCycle = 'h12' | 'h23';

/** GNOME keeps the 12h/24h choice apart from LC_TIME; elsewhere the region decides. */
export function gnomeHourCycle(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, run: RunSync): HourCycle | null {
  if (platform !== 'linux' || !isGnome(env)) return null;
  const out = run('gsettings', ['get', 'org.gnome.desktop.interface', 'clock-format'])?.trim();
  return out === "'12h'" ? 'h12' : out === "'24h'" ? 'h23' : null;
}

/** The regional locale with the clock GNOME asks for, so the page's times follow it (`en-US-u-hc-h23`). */
export function withHourCycle(locale: string, cycle: HourCycle | null): string {
  if (cycle === null) return locale;
  try {
    return new Intl.Locale(locale, { hourCycle: cycle }).toString();
  } catch {
    return locale;
  }
}

/**
 * Whether a middle click pastes the primary selection. Chrome reads GNOME's gtk-enable-primary-paste, Electron does not.
 * In GNOME the key's effective value counts (its default is off since gsettings-desktop-schemas 50); elsewhere only a
 * value the operator set, which `dconf read` prints and an unset key leaves empty. A read that fails leaves it on.
 */
export function primaryPasteEnabled(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, run: RunSync): boolean {
  if (platform !== 'linux') return true;
  const gsettings = () => run('gsettings', ['get', 'org.gnome.desktop.interface', 'gtk-enable-primary-paste']);
  const out = isGnome(env)
    ? gsettings()
    : (run('dconf', ['read', '/org/gnome/desktop/interface/gtk-enable-primary-paste']) ?? gsettings());
  return out?.trim() !== 'false';
}

/** The portal's color scheme: 1 is prefer dark, 2 prefer light, 0 no preference, which leaves Chromium to choose. */
export type ColorScheme = 'dark' | 'light' | null;

const schemeOf = (value: string | undefined): ColorScheme => (value === '1' ? 'dark' : value === '2' ? 'light' : null);

/** A `gdbus call` reply to the Settings portal's ReadOne, `(<uint32 1>,)`, or Read, `(<<uint32 1>>,)`. */
export function readColorScheme(output: string): ColorScheme {
  return schemeOf(/uint32 (\d+)/.exec(output)?.[1]);
}

/** A `gdbus monitor` line; undefined unless it is the appearance color-scheme's SettingChanged. */
export function colorSchemeChange(line: string): ColorScheme | undefined {
  if (!line.includes('SettingChanged') || !/'org\.freedesktop\.appearance',\s*'color-scheme'/.test(line))
    return undefined;
  return schemeOf(/uint32 (\d+)/.exec(line)?.[1]);
}

const PORTAL = [
  '--session',
  '--dest',
  'org.freedesktop.portal.Desktop',
  '--object-path',
  '/org/freedesktop/portal/desktop',
];
const READ = (method: string) => [
  'call',
  ...PORTAL,
  '--method',
  `org.freedesktop.portal.Settings.${method}`,
  'org.freedesktop.appearance',
  'color-scheme',
];

export type SchemeWatch = {
  run: RunSync;
  /** Starts `gdbus monitor` and hands each line of its output on; answers the way to stop it. */
  monitor: (onLine: (line: string) => void) => () => void;
  apply: (scheme: ColorScheme) => void;
};

export const monitorPortal = (onLine: (line: string) => void): (() => void) => {
  let child: ChildProcess;
  try {
    child = spawn('gdbus', ['monitor', ...PORTAL], { stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return () => undefined;
  }
  child.on('error', () => undefined);
  let rest = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) onLine(line);
  });
  return () => child.kill();
};

/**
 * Follows the desktop's dark mode through the freedesktop Settings portal, as GNOME and KDE set it: the window's bar and
 * the page's System theme go dark with it. Without gdbus or a portal nothing changes and Chromium's own reading stays.
 * ReadOne needs the portal's version 2; an older portal answers Read.
 */
export function watchColorScheme(watch: SchemeWatch): () => void {
  let changed = false;
  const stop = watch.monitor((line) => {
    const scheme = colorSchemeChange(line);
    if (scheme === undefined) return;
    changed = true;
    watch.apply(scheme);
  });
  const reply = watch.run('gdbus', READ('ReadOne')) ?? watch.run('gdbus', READ('Read'));
  // A change the monitor saw first is newer than the read.
  if (reply !== null && !changed) watch.apply(readColorScheme(reply));
  return stop;
}
