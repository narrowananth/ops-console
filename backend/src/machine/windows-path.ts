import { execProgram } from '../common/platform';

/** Where Windows keeps the PATH a new process gets: the machine's, then the user's. */
const MACHINE_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment';
const USER_KEY = 'HKCU\\Environment';

/** The `Path` value from `reg query <key> /v Path`; null when the key has none. */
export function parseRegPath(text: string): string | null {
  return /^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*?)\s*$/im.exec(text)?.[1] ?? null;
}

/** `%NAME%` replaced by the variable, whatever case Windows gave its name; an unknown one is left as it is. */
export function expandWindowsVars(value: string, env: NodeJS.ProcessEnv): string {
  const byName = new Map(Object.entries(env).map(([key, entry]) => [key.toUpperCase(), entry]));
  return value.replace(/%([^%;]+)%/g, (whole, name: string) => byName.get(name.toUpperCase()) ?? whole);
}

/** Reads a registry key's Path; empty when it has none or `reg` fails. */
export type RegQuery = (key: string) => Promise<string>;

const regQuery: RegQuery = async (key) =>
  (await execProgram('reg', ['query', key, '/v', 'Path'], { timeout: 10_000, windowsHide: true })).stdout;

/**
 * The PATH a process started now would get: the machine's Path, then the user's, from the registry, variables expanded.
 * The daemon's own PATH is the one it started with, so a program winget installed since reads as missing without this.
 */
export async function registryPath(env: NodeJS.ProcessEnv = process.env, read: RegQuery = regQuery): Promise<string> {
  const values = await Promise.all(
    [MACHINE_KEY, USER_KEY].map((key) =>
      read(key).then(
        (text) => parseRegPath(text) ?? '',
        () => '',
      ),
    ),
  );
  return values
    .filter(Boolean)
    .map((value) => expandWindowsVars(value, env))
    .join(';');
}
