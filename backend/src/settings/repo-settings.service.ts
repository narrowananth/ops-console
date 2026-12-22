import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  isRepoSettingId,
  REPO_SETTINGS,
  type RepoSettingId,
  type RepoSettingOverride,
  type ResolvedRepoSetting,
  resolveRepoSetting,
  type Settings,
} from '@ops-console/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { ApiError, validationFailed } from '../common/errors';
import { repoSettingOverrides, repos } from '../db/schema';
import { STORE, type Store, type Tx } from '../db/store';
import { SettingsRegistry } from './settings.registry';
import { SettingsService } from './settings.service';

type Row = typeof repoSettingOverrides.$inferSelect;

/** Checks a value the schema passed against what lives outside it, such as a text generator's id. */
type Check = (value: unknown) => void;

/**
 * Repo overrides (docs/specs/settings-scopes.md): the daemon settings a Repo sets for itself. A value resolves as the
 * Repo's override, else the daemon's stored value, else the default, as t3code's project settings do.
 */
@Injectable()
export class RepoSettingsService {
  private readonly checks = new Map<RepoSettingId, Check>();
  private readonly listeners: ((ids: RepoSettingId[]) => void)[] = [];

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) private readonly registry: SettingsRegistry,
  ) {}

  /** Adds a check the owner of a setting runs before an override of it is stored. */
  check(id: RepoSettingId, check: Check): void {
    this.checks.set(id, check);
  }

  /** Hears every set and reset, with the settings it touched. */
  onChange(listener: (ids: RepoSettingId[]) => void): void {
    this.listeners.push(listener);
  }

  /** Every override of every Repo still listed. */
  list(): RepoSettingOverride[] {
    return this.store.db
      .select({ row: repoSettingOverrides })
      .from(repoSettingOverrides)
      .innerJoin(repos, eq(repos.id, repoSettingOverrides.repoId))
      .where(isNull(repos.removedAt))
      .all()
      .flatMap(({ row }) => view(row));
  }

  /** A Repo's own value of `id`; undefined while it inherits. A stored value that no longer parses inherits. */
  override<T = unknown>(repoId: string | null, id: RepoSettingId): T | undefined {
    if (repoId === null) return undefined;
    const row = this.store.db
      .select()
      .from(repoSettingOverrides)
      .where(and(eq(repoSettingOverrides.repoId, repoId), eq(repoSettingOverrides.settingId, id)))
      .get();
    return row ? (view(row)[0]?.value as T | undefined) : undefined;
  }

  /** Every override a Repo has, by setting. */
  overrides(repoId: string | null): Partial<Record<RepoSettingId, unknown>> {
    if (repoId === null) return {};
    const rows = this.store.db.select().from(repoSettingOverrides).where(eq(repoSettingOverrides.repoId, repoId)).all();
    return Object.fromEntries(rows.flatMap(view).map((one) => [one.setting_id, one.value]));
  }

  /** `id` as it applies in the Repo, with each level of its chain. */
  resolve(repoId: string | null, id: RepoSettingId): ResolvedRepoSetting {
    return resolveRepoSetting(id, this.settings.read(), this.defaults(), this.override(repoId, id));
  }

  /** Every registered setting's default. */
  defaults(): Settings {
    return Object.fromEntries(this.registry.all().map((definition) => [definition.key, definition.default]));
  }

  set(repoId: string, id: string, raw: unknown): RepoSettingOverride {
    const settingId = this.known(id);
    this.repoOrThrow(repoId);
    const parsed = REPO_SETTINGS[settingId].schema.safeParse(raw);
    if (!parsed.success) {
      const why = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'value'} ${issue.message}`).join('; ');
      throw validationFailed(`invalid value for ${settingId} (${why})`);
    }
    this.checks.get(settingId)?.(parsed.data);
    const value = JSON.stringify(parsed.data);
    const row = this.store.write((tx, emit) => {
      const written = writeOverride(tx, repoId, settingId, value);
      emit('repo_settings.updated', { repo_ids: [repoId], setting_ids: [settingId] });
      return written;
    });
    this.changed([settingId]);
    return view(row)[0] as RepoSettingOverride;
  }

  /** Writes several of one Repo's overrides at once, in the caller's transaction: undefined resets one. */
  write(tx: Tx, repoId: string, values: Partial<Record<RepoSettingId, unknown>>): void {
    for (const [id, value] of Object.entries(values) as [RepoSettingId, unknown][]) {
      if (value === undefined) deleteOverrides(tx, [repoId], id);
      else writeOverride(tx, repoId, id, JSON.stringify(REPO_SETTINGS[id].schema.parse(value)));
    }
  }

  /** Runs `change` and tells every listener and browser which of the Repo's overrides it touched. */
  update(repoId: string, ids: RepoSettingId[], change: (tx: Tx) => void): void {
    this.store.write((tx, emit) => {
      change(tx);
      emit('repo_settings.updated', { repo_ids: [repoId], setting_ids: ids });
    });
    this.changed(ids);
  }

  /** Reset: the Repo inherits `id` again. */
  reset(repoId: string, id: string): void {
    const settingId = this.known(id);
    this.repoOrThrow(repoId);
    this.update(repoId, [settingId], (tx) => deleteOverrides(tx, [repoId], settingId));
  }

  /** Reset all of one Repo: it inherits every setting again. */
  resetRepo(repoId: string): void {
    this.repoOrThrow(repoId);
    const ids = Object.keys(this.overrides(repoId)) as RepoSettingId[];
    this.update(repoId, ids, (tx) => {
      tx.delete(repoSettingOverrides).where(eq(repoSettingOverrides.repoId, repoId)).run();
    });
  }

  /** Reset all of one setting: every Repo named, or every Repo when none is, inherits it again. */
  resetSetting(id: string, repoIds?: string[]): void {
    const settingId = this.known(id);
    const named =
      repoIds ??
      this.store.db
        .select({ id: repoSettingOverrides.repoId })
        .from(repoSettingOverrides)
        .where(eq(repoSettingOverrides.settingId, settingId))
        .all()
        .map((row) => row.id);
    this.store.write((tx, emit) => {
      deleteOverrides(tx, named, settingId);
      emit('repo_settings.updated', { repo_ids: named, setting_ids: [settingId] });
    });
    this.changed([settingId]);
  }

  /** Resets every Repo's override of `id` whose value `matches`, such as one naming a removed text generator. */
  resetWhere(tx: Tx, id: RepoSettingId, matches: (value: unknown) => boolean): void {
    const rows = this.store.db.select().from(repoSettingOverrides).where(eq(repoSettingOverrides.settingId, id)).all();
    const named = rows.filter((row) => view(row).some((one) => matches(one.value))).map((row) => row.repoId);
    deleteOverrides(tx, named, id);
  }

  private changed(ids: RepoSettingId[]): void {
    for (const listener of this.listeners) listener(ids);
  }

  private known(id: string): RepoSettingId {
    if (!isRepoSettingId(id)) throw new ApiError(404, ErrorCode.NotFound, `no Repo setting ${id}`);
    return id;
  }

  private repoOrThrow(repoId: string): void {
    const found = this.store.db
      .select({ id: repos.id })
      .from(repos)
      .where(and(eq(repos.id, repoId), isNull(repos.removedAt)))
      .get();
    if (!found) throw new ApiError(404, ErrorCode.NotFound, 'no such Repo');
  }
}

function writeOverride(tx: Tx, repoId: string, settingId: RepoSettingId, value: string): Row {
  return tx
    .insert(repoSettingOverrides)
    .values({ repoId, settingId, value })
    .onConflictDoUpdate({
      target: [repoSettingOverrides.repoId, repoSettingOverrides.settingId],
      set: { value, updatedAt: new Date().toISOString() },
    })
    .returning()
    .get();
}

function deleteOverrides(tx: Tx, repoIds: string[], settingId: RepoSettingId): void {
  if (repoIds.length === 0) return;
  tx.delete(repoSettingOverrides)
    .where(and(inArray(repoSettingOverrides.repoId, repoIds), eq(repoSettingOverrides.settingId, settingId)))
    .run();
}

/** The row as the API shows it; none when its setting is unknown or its value no longer parses. */
function view(row: Row): RepoSettingOverride[] {
  if (!isRepoSettingId(row.settingId)) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(row.value);
  } catch {
    return [];
  }
  const parsed = REPO_SETTINGS[row.settingId].schema.safeParse(raw);
  return parsed.success
    ? [{ repo_id: row.repoId, setting_id: row.settingId, value: parsed.data, updated_at: row.updatedAt }]
    : [];
}
