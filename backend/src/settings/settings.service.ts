import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { ErrorCode, isLockedSetting, ManagedPolicyError, type Settings } from '@ops-console/shared';
import type { z } from 'zod';
import { ApiError, validationFailed } from '../common/errors';
import { nowIso, settings } from '../db/schema';
import { STORE, type Store, type Tx } from '../db/store';
import { ManagedPolicy } from '../policy/managed-policy';
import { SettingsRegistry } from './settings.registry';

/** A managed setting's path split into its registry key and the path inside that key's value. */
function splitPath(path: string): { key: string; inner: string[] } {
  const [key = '', ...inner] = path.split('.');
  return { key, inner };
}

function valueAt(value: unknown, inner: readonly string[]): unknown {
  let node = value;
  for (const segment of inner) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  return node;
}

/** `value` with `replacement` at `inner`; the path's objects are copied, never changed in place. */
function withValueAt(value: unknown, inner: readonly string[], replacement: unknown): unknown {
  const [head, ...rest] = inner;
  if (head === undefined) return replacement;
  const base = typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
  return { ...base, [head]: withValueAt((base as Record<string, unknown>)[head], rest, replacement) };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

@Injectable()
export class SettingsService implements OnApplicationBootstrap {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsRegistry) private readonly registry: SettingsRegistry,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
  ) {}

  /**
   * Every managed setting names a registered key and gives a value its schema takes; otherwise the policy cannot be
   * enforced and the daemon does not start.
   */
  onApplicationBootstrap(): void {
    this.checkManaged(this.policy.settings(), this.policy.loaded?.source ?? '');
    this.cached = null;
  }

  /** Throws `ManagedPolicyError` for the first managed setting no key takes, or whose value its schema refuses. */
  checkManaged(managed: Record<string, { value: unknown }>, source: string): void {
    for (const [path, entry] of Object.entries(managed)) {
      const { key, inner } = splitPath(path);
      const definition = this.registry.get(key);
      if (!definition) throw new ManagedPolicyError(source, `settings.${path} is not an Ops Console setting`);
      const parsed = definition.schema.safeParse(withValueAt(definition.default, inner, entry.value));
      if (!parsed.success || (inner.length > 0 && !same(valueAt(parsed.data, inner), entry.value))) {
        throw new ManagedPolicyError(source, `settings.${path} is not a value that setting takes`);
      }
    }
  }

  /** Every key a policy may manage, with its default, sorted, for `ops-console policy settings`. */
  manageable(): { key: string; default: unknown }[] {
    return this.registry
      .all()
      .map((definition) => ({ key: definition.key, default: definition.default }))
      .sort((a, b) => a.key.localeCompare(b.key));
  }

  /** The parsed values, kept until a write or a newly registered key. */
  private cached: { values: Settings; keys: number } | null = null;

  private values(): Settings {
    if (this.cached === null || this.cached.keys !== this.registry.size) {
      this.cached = { values: this.load(), keys: this.registry.size };
    }
    return this.cached.values;
  }

  read(): Settings {
    return structuredClone(this.values());
  }

  private load(): Settings {
    const stored = new Map(
      this.store.db
        .select()
        .from(settings)
        .all()
        .map((row) => [row.key, row.value]),
    );
    const result: Settings = {};
    for (const definition of this.registry.all()) {
      const value = stored.get(definition.key);
      result[definition.key] = value === undefined ? definition.default : definition.schema.parse(JSON.parse(value));
    }
    // A locked setting always reads as the policy says; an unlocked one replaces the default the operator kept.
    for (const [path, entry] of Object.entries(this.policy.settings())) {
      const { key, inner } = splitPath(path);
      if (!(key in result) || (!entry.locked && stored.has(key))) continue;
      result[key] = withValueAt(result[key], inner, entry.value);
    }
    return result;
  }

  /** Validates every key before writing any, so a bad key leaves all values unchanged. */
  update(patch: Record<string, unknown>): Settings {
    const values: { key: string; value: string }[] = [];
    for (const [key, raw] of Object.entries(patch)) {
      const definition = this.registry.get(key);
      if (!definition) throw validationFailed(`unknown setting: ${key}`);
      const parsed = definition.schema.safeParse(raw);
      if (!parsed.success) {
        const why = parsed.error.issues.map((issue) => `${issue.path.join('.') || key} ${issue.message}`).join('; ');
        throw validationFailed(`invalid value for setting: ${key} (${why})`);
      }
      this.refuseLocked(key, parsed.data);
      values.push({ key, value: JSON.stringify(parsed.data) });
    }
    this.cached = null;
    this.store.write((tx, emit) => {
      for (const { key, value } of values) writeSetting(tx, key, value);
      emit('settings.updated', { keys: values.map((value) => value.key) });
    });
    this.cached = null;
    for (const { key } of values) this.registry.get(key)?.onChange?.();
    return this.read();
  }

  /** A change to a setting the Managed policy locks, from the operator or an agent, answers 409. */
  private refuseLocked(key: string, value: unknown): void {
    for (const [path, entry] of Object.entries(this.policy.settings())) {
      if (!entry.locked) continue;
      const split = splitPath(path);
      if (split.key !== key || same(valueAt(value, split.inner), entry.value)) continue;
      throw this.managed(path);
    }
  }

  /** Whether the Managed policy locks the setting at `path`, itself or as part of a whole one. */
  locked(path: string): boolean {
    const locks = Object.entries(this.policy.settings()).flatMap(([one, entry]) => (entry.locked ? [one] : []));
    return isLockedSetting(locks, path);
  }

  /** A Repo's own value for a setting the Managed policy locks answers 409. */
  refuseRepoValue(path: string): void {
    if (this.locked(path)) throw this.managed(path);
  }

  private managed(path: string): ApiError {
    return new ApiError(
      409,
      ErrorCode.SettingLocked,
      `${this.policy.organization} manages ${path}: it cannot be changed here.`,
    );
  }

  /** One key's value, stored or default, typed by the schema its owner registered. */
  get<T>(key: string, schema: z.ZodType<T>): T {
    return schema.parse(this.values()[key]);
  }

  /** Writes one key inside a caller's transaction; the caller emits `settings.updated`. */
  set(tx: Tx, key: string, value: unknown): void {
    const definition = this.registry.get(key);
    if (!definition) throw new Error(`setting ${key} is not registered`);
    writeSetting(tx, key, JSON.stringify(definition.schema.parse(value)));
    this.cached = null;
  }
}

function writeSetting(tx: Tx, key: string, value: string): void {
  tx.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: nowIso } })
    .run();
}
