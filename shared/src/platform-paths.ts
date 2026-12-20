/** The OSes the console installs on. */
export type ConsolePlatform = 'darwin' | 'linux' | 'win32';

/** Where an installed console keeps its versions, data and logs on one OS. */
export type ConsolePaths = {
  /** Holds `versions/<version>`, `current` and `compile-cache`. */
  install: string;
  /** The daemon's data folder; `OPS_CONSOLE_DATA_DIR` wins. */
  data: string;
  logs: string;
  /** Where other apps keep their per-user settings: `~/Library/Application Support`, `$XDG_CONFIG_HOME`, `%APPDATA%`. */
  appSupport: string;
};

type Env = Record<string, string | undefined>;

/** The console's OS, or `null` for one it does not run on. */
export function consolePlatform(platform: string): ConsolePlatform | null {
  return platform === 'darwin' || platform === 'linux' || platform === 'win32' ? platform : null;
}

/** Joins with the OS's separator. Kept free of `node:path` so the frontend can import this package. */
function join(platform: ConsolePlatform, ...parts: string[]): string {
  const sep = platform === 'win32' ? '\\' : '/';
  return parts.map((part, index) => (index === 0 ? part.replace(/[\\/]+$/, '') : part)).join(sep);
}

/** The folders of ADR 0004 and the linux-and-windows spec: each OS's own place, never the Mac's on Linux. */
export function consolePaths(platform: ConsolePlatform, home: string, env: Env): ConsolePaths {
  const pick = (name: string, fallback: string) => (env[name]?.trim() ? (env[name] as string) : fallback);
  let paths: ConsolePaths;
  if (platform === 'darwin') {
    const support = join(platform, home, 'Library', 'Application Support');
    paths = {
      install: join(platform, home, '.ops-console'),
      data: join(platform, support, 'ops-console'),
      logs: join(platform, home, 'Library', 'Logs', 'ops-console'),
      appSupport: support,
    };
  } else if (platform === 'linux') {
    paths = {
      install: join(platform, home, '.ops-console'),
      data: join(platform, pick('XDG_DATA_HOME', join(platform, home, '.local', 'share')), 'ops-console'),
      logs: join(platform, pick('XDG_STATE_HOME', join(platform, home, '.local', 'state')), 'ops-console'),
      appSupport: pick('XDG_CONFIG_HOME', join(platform, home, '.config')),
    };
  } else {
    const local = pick('LOCALAPPDATA', join(platform, home, 'AppData', 'Local'));
    const install = join(platform, local, 'ops-console');
    paths = {
      install,
      data: join(platform, install, 'data'),
      logs: join(platform, install, 'logs'),
      appSupport: pick('APPDATA', join(platform, home, 'AppData', 'Roaming')),
    };
  }
  if (env.OPS_CONSOLE_DATA_DIR?.trim()) paths.data = env.OPS_CONSOLE_DATA_DIR;
  return paths;
}
