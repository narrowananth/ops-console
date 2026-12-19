/**
 * The environment for a PowerShell this CLI starts. Windows PowerShell 5.1 started from pwsh inherits pwsh's
 * PSModulePath and then loads none of its own script modules, Get-FileHash among them; with none set it uses its own.
 */
export function powershellEnv(extra: Record<string, string> = {}, base: NodeJS.ProcessEnv = process.env) {
  const env: NodeJS.ProcessEnv = { ...base, ...extra };
  for (const name of Object.keys(env)) if (name.toLowerCase() === 'psmodulepath') delete env[name];
  return env;
}
