import { ErrorCode, isSecretReference, type SecretCheckResult, type SecretReferenceUse } from '@ops-console/shared';
import { ApiError } from '../common/errors';
import type { Keychain } from '../keychain/keychain';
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
    const found = new Set<string>();
    const walk = (inner: unknown): void => {
      if (typeof inner === 'string') {
        if (isSecretReference(inner)) found.add(inner.trim());
      } else if (inner !== null && typeof inner === 'object') {
        for (const each of Object.values(inner)) walk(each);
      }
    };
    walk(JSON.parse(value));
    return [...found];
  } catch {
    return [];
  }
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

  /** Whether `reference` resolves, read afresh. Says how long the secret is, never what it is. */
  async check(reference: string): Promise<SecretCheckResult> {
    this.kept.delete(reference);
    try {
      const value = (await this.read([reference])).get(reference);
      if (value === undefined) return { ok: false, message: `No Secret provider reads ${reference}.` };
      if (value === '') return { ok: false, message: 'It resolved to an empty value.' };
      return { ok: true, message: `It resolved to a secret of ${value.length} characters.` };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }

  /** Reads afresh from now on: the account changed. */
  forget(): void {
    this.kept.clear();
  }
}

/**
 * The Keychain with Secret references read through: an item may hold `op://…` (or JSON with such strings) and every
 * reader gets the secret, while the item keeps the reference. Writes and deletes go straight through. Knows which
 * items hold references, from each value the Keychain reads or writes.
 */
export class ResolvingKeychain implements Keychain {
  private readonly holding = new Map<string, string[]>();

  constructor(
    private readonly inner: Keychain,
    private readonly resolver: SecretResolver,
  ) {
    inner.watchValues?.((key, value) => this.note(key, value));
  }

  private note(key: string, value: string | null): void {
    const references = value === null ? [] : referencesIn(value);
    if (references.length > 0) this.holding.set(key, references);
    else this.holding.delete(key);
  }

  async set(key: string, value: string): Promise<void> {
    await this.inner.set(key, value);
    this.note(key, value);
  }

  async get(key: string): Promise<string | null> {
    const value = await this.inner.get(key);
    if (value === null) return null;
    this.note(key, value);
    return this.resolver.resolve(value);
  }

  async delete(key: string): Promise<void> {
    await this.inner.delete(key);
    this.note(key, null);
  }

  manifest(): string[] | null {
    return this.inner.manifest?.() ?? null;
  }

  watchValues(listener: (key: string, value: string) => void): void {
    this.inner.watchValues?.(listener);
  }

  /** The items that hold Secret references, by key. */
  uses(): SecretReferenceUse[] {
    return [...this.holding]
      .map(([key, references]) => ({ key, references }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }
}
