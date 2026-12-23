import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { consolePlatform, type PolicyIo } from '@ops-console/shared';

/** How long `plutil` or `reg` may take: a hung query must not hang a start. */
const QUERY_TIMEOUT_MS = 10_000;

/** The Managed policy's sources on this machine. `OPS_CONSOLE_POLICY_FILE` names another file, for tests. */
export function policyIo(env: NodeJS.ProcessEnv = process.env): PolicyIo {
  return {
    platform: consolePlatform(process.platform) ?? 'linux',
    overrideFile: env.OPS_CONSOLE_POLICY_FILE?.trim() || null,
    readText(path) {
      try {
        return readFileSync(path, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    run(command, args) {
      try {
        const stdout = execFileSync(command, args, {
          encoding: 'utf8',
          timeout: QUERY_TIMEOUT_MS,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        return { code: 0, stdout, stderr: '' };
      } catch (error) {
        const failed = error as { status?: number | null; stdout?: string; stderr?: string };
        if (typeof failed.status !== 'number') return null;
        return { code: failed.status, stdout: failed.stdout ?? '', stderr: failed.stderr ?? '' };
      }
    },
  };
}
