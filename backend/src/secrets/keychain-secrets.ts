import type { Keychain } from '../keychain/keychain';
import { headerSecrets } from './header-secrets';
import { rememberSecret } from './secret-values';

/** `mcp-argv:<name>` holds the command the console registered for a server, not a secret. */
const holdsSecret = (key: string) => !key.startsWith('mcp-argv:');

/**
 * An MCP Server's setting, such as `MDB_MCP_TELEMETRY=disabled`: a word of the server's own, never a credential, and
 * masking it would hide the same word in every text the operator reads.
 */
const SETTING =
  /^(?:true|false|yes|no|on|off|enabled|disabled|none|null|debug|info|warn|warning|error|trace|verbose|production|development|staging|readonly|read-only|stdio|http|https|sse)$/i;

/** Masks the value of a Keychain item: each env var of an MCP Server (`mcp:<name>`), the whole value of the rest. */
export function rememberKeychainValue(key: string, value: string): void {
  if (!holdsSecret(key)) return;
  if (!key.startsWith('mcp:')) {
    rememberSecret(value);
    return;
  }
  try {
    const env: unknown = JSON.parse(value);
    if (env === null || typeof env !== 'object') return;
    for (const inner of Object.values(env)) {
      if (typeof inner !== 'string' || SETTING.test(inner.trim())) continue;
      rememberSecret(inner);
      // A credential value's token, alone or encoded, is the secret a server may print.
      for (const part of headerSecrets(inner)) rememberSecret(part);
    }
  } catch {
    // Not an env object: the launcher reads it as no env vars either.
  }
}

/**
 * Masks every value the daemon reads from or writes to the Keychain. Once the handover is done, the items the
 * manifest lists are read in the background, one at a time, so a value nothing has used yet is masked too; a read that
 * fails or times out is skipped. Returns what stops the reads.
 */
export function maskKeychainValues(keychain: Keychain, handover: { idle(): Promise<void> }): () => void {
  keychain.watchValues?.(rememberKeychainValue);
  let stopped = false;
  void handover.idle().then(async () => {
    for (const key of keychain.manifest?.() ?? []) {
      if (stopped) return;
      if (holdsSecret(key)) await keychain.get(key).catch(() => null);
    }
  });
  return () => {
    stopped = true;
  };
}
