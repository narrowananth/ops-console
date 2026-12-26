import { createHmac, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { type Runtime, runtimeSchema } from '@ops-console/shared';

/** The question a refused request may carry, and the answer to it. Node gives header names in lower case. */
export const CHALLENGE_HEADER = 'x-ops-console-challenge';
export const PROOF_HEADER = 'x-ops-console-proof';

/** What only the daemon that issued `token` can answer to `challenge`. It says nothing about the token. */
export const daemonProof = (token: string, challenge: string): string =>
  createHmac('sha256', token).update(`ops-console daemon ${challenge}`).digest('base64url');

/**
 * The daemon a bridge may send the session token to: the one that listens on the port `runtimeFile` names and proves
 * that it issued the token in it. A crash leaves the file behind and its port free for any program. The OS is not asked
 * who holds `daemon.lock`, as the CLI does: on Windows that starts PowerShell, seen to take 18 seconds and more in a
 * bridge. Null when no daemon proves itself.
 */
export async function provenRuntime(runtimeFile: string): Promise<Runtime | null> {
  try {
    const runtime = runtimeSchema.parse(JSON.parse(await readFile(runtimeFile, 'utf8')));
    const challenge = randomBytes(32).toString('base64url');
    const answer = await fetch(`http://127.0.0.1:${runtime.port}/api/health`, {
      headers: { [CHALLENGE_HEADER]: challenge },
      signal: AbortSignal.timeout(30_000),
    });
    await answer.body?.cancel();
    return answer.headers.get(PROOF_HEADER) === daemonProof(runtime.token, challenge) ? runtime : null;
  } catch {
    return null;
  }
}
