import { ErrorCode, isSecretReference } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import type { Keychain } from '../keychain/keychain';
import { OnePassword } from './onepassword';
import { rememberSecret } from './secret-values';

/** A Secret provider: reads the secrets its references name, in order. */
export interface SecretSource {
  readonly prefix: string;
  read(references: readonly string[]): Promise<string[]>;
}

/** A read secret is kept this long, so a Connection's checks do not ask 1Password each minute. */
const KEEP_MS = 5 * 60_000;

/**
 * The Secret references in a stored value: the whole value when it is one, else each string in it when it is JSON (an
 * MCP Server's env vars, a Connection's fields). None for any other value.
 */
export function referencesIn(value: string): string[] {
  if (isSecretReference(value)) return [value.trim()];
  if (!/^\s*[{[]/.test(value) || !value.includes('op://')) return [];
  try {
    const references = stringsIn(JSON.parse(value)).filter(isSecretReference);
    return [...new Set(references.map((reference) => reference.trim()))];
  } catch {
    return [];
  }
}

function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return value !== null && typeof value === 'object' ? Object.values(value).flatMap(stringsIn) : [];
}

/** Whether a string in `answer` names a Secret reference, on its own or inside longer text. */
export function holdsReference(answer: unknown): boolean {
  return stringsIn(answer).some((text) => /\bop:\/\/[^/\s]+\/[^/\s]+\/[^/\s]/.test(text));
}

function substitute(value: string, secrets: ReadonlyMap<string, string>): string {
  if (isSecretReference(value)) return secrets.get(value.trim()) ?? value;
  const swap = (inner: unknown): unknown => {
    if (typeof inner === 'string') return isSecretReference(inner) ? (secrets.get(inner.trim()) ?? inner) : inner;
    if (Array.isArray(inner)) return inner.map(swap);
    if (inner !== null && typeof inner === 'object') {
      return Object.fromEntries(Object.entries(inner).map(([key, each]) => [key, swap(each)]));
    }
    return inner;
  };
  return JSON.stringify(swap(JSON.parse(value)));
}

/**
 * Reads the secrets Secret references name, through the provider each one's prefix picks. A read secret is masked from
 * then on (ADR 0004) and kept in memory for five minutes; nothing writes it to disk.
 */
export class SecretResolver {
  private readonly kept = new Map<string, { value: string; until: number }>();

  constructor(
    private readonly sources: readonly SecretSource[],
    private readonly now: () => number = Date.now,
  ) {}

  /** `value` with each Secret reference in it replaced by its secret; `value` itself when it holds none. */
  async resolve(value: string): Promise<string> {
    const references = referencesIn(value);
    if (references.length === 0) return value;
    return substitute(value, await this.read(references));
  }

  private async read(references: readonly string[]): Promise<Map<string, string>> {
    const now = this.now();
    const secrets = new Map<string, string>();
    const missing: string[] = [];
    for (const reference of references) {
      const kept = this.kept.get(reference);
      if (kept && kept.until > now) secrets.set(reference, kept.value);
      else missing.push(reference);
    }
    for (const source of this.sources) {
      const mine = missing.filter((reference) => reference.startsWith(source.prefix));
      if (mine.length === 0) continue;
      let values: string[];
      try {
        values = await source.read(mine);
      } catch (error) {
        throw new ApiError(502, ErrorCode.UpstreamFailed, error instanceof Error ? error.message : String(error));
      }
      mine.forEach((reference, at) => {
        const value = values[at] ?? '';
        rememberSecret(value);
        this.kept.set(reference, { value, until: now + KEEP_MS });
        secrets.set(reference, value);
      });
    }
    return secrets;
  }
}

/**
 * The Keychain with Secret references read through: an item may hold `op://…` (or JSON with such strings) and every
 * reader gets the secret, while the item keeps the reference. Writes and deletes go straight through.
 */
export class ResolvingKeychain implements Keychain {
  constructor(
    private readonly inner: Keychain,
    private readonly resolver: SecretResolver,
  ) {}

  set(key: string, value: string): Promise<void> {
    return this.inner.set(key, value);
  }

  async get(key: string): Promise<string | null> {
    const value = await this.inner.get(key);
    if (value === null) return null;
    return this.resolver.resolve(value);
  }

  getStored(key: string): Promise<string | null> {
    return storedText(this.inner, key);
  }

  resolve(value: string): Promise<string> {
    return this.resolver.resolve(value);
  }

  delete(key: string): Promise<void> {
    return this.inner.delete(key);
  }

  manifest(): string[] | null {
    return this.inner.manifest?.() ?? null;
  }

  watchValues(listener: (key: string, value: string) => void): void {
    this.inner.watchValues?.(listener);
  }
}

/** An item as stored, for a value that is changed and saved again: it keeps its Secret references. */
export function storedText(keychain: Keychain, key: string): Promise<string | null> {
  return keychain.getStored ? keychain.getStored(key) : keychain.get(key);
}

/** A value not stored yet, as a reader of the Keychain would get it: each Secret reference in it read. */
export async function resolvedText(keychain: Keychain, value: string): Promise<string> {
  return keychain.resolve ? keychain.resolve(value) : value;
}

/** Wraps `keychain` so Secret references in its items resolve through 1Password's `op`, found by `findOp`. */
export function resolvingKeychain(keychain: Keychain, findOp: () => Promise<string | null>): ResolvingKeychain {
  return new ResolvingKeychain(keychain, new SecretResolver([new OnePassword(findOp)]));
}
