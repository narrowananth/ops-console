import { execProgram } from '../common/platform';

/**
 * Windows PowerShell's environment: the daemon's, without `PSModulePath`. A pwsh that started the daemon leaves its own
 * module path there, and Windows PowerShell 5.1 then loads pwsh's modules and fails.
 */
export function powershellEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== 'PSMODULEPATH'));
}

/**
 * What a fixed PowerShell script prints. The script is the console's own text; a value it needs comes in `vars`, as
 * environment variables, and never as part of the script.
 */
export async function powershell(
  script: string,
  timeoutMs = 30_000,
  vars: Record<string, string> = {},
): Promise<string> {
  const { stdout } = await execProgram('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: { ...powershellEnv(), ...vars },
    maxBuffer: 32 * 1024 * 1024,
    timeout: timeoutMs,
    windowsHide: true,
  });
  return stdout;
}

/** `ConvertTo-Json` of an empty pipeline prints nothing; an `@()` of one item still prints an array. */
export const jsonArray = (text: string): unknown => (text.trim() === '' ? [] : JSON.parse(text));
