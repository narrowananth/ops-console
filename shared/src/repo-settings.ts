import { z } from 'zod';
import { AccessMode, Effort, modelIdSchema } from './agents';
import { WorktreeSubmodules } from './project-file';
import { MAX_AUTO_SETTLE_DAYS, MIN_AUTO_SETTLE_DAYS } from './session-lifecycle';
import { repoWorktreeCleanupSchema } from './storage-cleanup';
import { WritingStyle } from './text-generation';

/**
 * Repo overrides (docs/specs/settings-scopes.md): the daemon settings a Repo can set for itself, as t3code's
 * project-scoped server settings. A Repo setting names a daemon setting and, for an object setting, one of its fields;
 * a Repo with no override for it inherits the daemon's value, and a daemon with no stored value has the default.
 */

/** Where a resolved value comes from, nearest first. */
export enum SettingSource {
  Repo = 'repo',
  Daemon = 'daemon',
  Default = 'default',
}

const instructions = z.string().max(20_000);
const generator = z.string().trim().min(1);
const worktreeCleanupOverride = repoWorktreeCleanupSchema.unwrap();

/** Each Repo setting: the daemon setting it overrides, the field inside it (null for the whole value), and its value. */
export const REPO_SETTINGS = {
  worktree_cleanup: { setting: 'worktree_cleanup', field: null, schema: worktreeCleanupOverride },
  worktree_submodules: { setting: 'worktree_submodules', field: null, schema: z.enum(WorktreeSubmodules) },
  'session_defaults.model': { setting: 'session_defaults', field: 'model', schema: modelIdSchema },
  'session_defaults.effort': { setting: 'session_defaults', field: 'effort', schema: z.enum(Effort) },
  'session_defaults.access_mode': { setting: 'session_defaults', field: 'access_mode', schema: z.enum(AccessMode) },
  'text_generation.generator_id': { setting: 'text_generation', field: 'generator_id', schema: generator },
  'text_generation.source_control_generator_id': {
    setting: 'text_generation',
    field: 'source_control_generator_id',
    schema: generator,
  },
  'text_generation.style': { setting: 'text_generation', field: 'style', schema: z.enum(WritingStyle) },
  'text_generation.custom_instructions': {
    setting: 'text_generation',
    field: 'custom_instructions',
    schema: instructions,
  },
  'text_generation.title_instructions': {
    setting: 'text_generation',
    field: 'title_instructions',
    schema: instructions,
  },
  'session_lifecycle.auto_settle_after_days': {
    setting: 'session_lifecycle',
    field: 'auto_settle_after_days',
    schema: z.number().int().min(MIN_AUTO_SETTLE_DAYS).max(MAX_AUTO_SETTLE_DAYS).nullable(),
  },
  'session_lifecycle.auto_settle_on_merge': {
    setting: 'session_lifecycle',
    field: 'auto_settle_on_merge',
    schema: z.boolean(),
  },
  'session_lifecycle.auto_settle_keep_pull_requests': {
    setting: 'session_lifecycle',
    field: 'auto_settle_keep_pull_requests',
    schema: z.boolean(),
  },
  continue_after_restart: { setting: 'continue_after_restart', field: null, schema: z.boolean() },
  'browser.agent_access': { setting: 'browser', field: 'agent_access', schema: z.boolean() },
} as const satisfies Record<string, { setting: string; field: string | null; schema: z.ZodType }>;

export type RepoSettingId = keyof typeof REPO_SETTINGS;
export const REPO_SETTING_IDS = Object.keys(REPO_SETTINGS) as RepoSettingId[];
export const repoSettingIdSchema = z.enum(REPO_SETTING_IDS as [RepoSettingId, ...RepoSettingId[]]);

export const isRepoSettingId = (id: string): id is RepoSettingId => Object.hasOwn(REPO_SETTINGS, id);

/** The Repo settings that override fields of `setting`, or the whole of it. */
export const repoSettingsOf = (setting: string): RepoSettingId[] =>
  REPO_SETTING_IDS.filter((id) => REPO_SETTINGS[id].setting === setting);

/** One Repo's override of one setting. */
export const repoSettingOverrideSchema = z.object({
  repo_id: z.string(),
  setting_id: repoSettingIdSchema,
  value: z.unknown(),
  updated_at: z.string(),
});
export type RepoSettingOverride = z.infer<typeof repoSettingOverrideSchema>;

/** `PUT /repos/:id/settings/:setting_id`. */
export const putRepoSettingSchema = z.strictObject({ value: z.unknown() });

/** A setting's value or one field of it. */
export function pickField(value: unknown, field: string | null): unknown {
  if (field === null) return value;
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[field] : undefined;
}

/** One level of a setting's inheritance chain, nearest first; `set` is false where the level inherits. */
export type SettingLayer = { source: SettingSource; set: boolean; value: unknown };

/** A Repo setting resolved for a Repo: the value in force, where it comes from, and every level. */
export type ResolvedRepoSetting = { value: unknown; source: SettingSource; layers: SettingLayer[] };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Resolves `id` as t3code's `resolveProjectSettings` does: the Repo's override, else the daemon's stored value, else
 * the default. `daemon` and `defaults` are whole settings; `override` is undefined while the Repo inherits.
 */
export function resolveRepoSetting(
  id: RepoSettingId,
  daemon: Record<string, unknown>,
  defaults: Record<string, unknown>,
  override: unknown,
): ResolvedRepoSetting {
  const { setting, field } = REPO_SETTINGS[id];
  const daemonValue = pickField(daemon[setting], field);
  const defaultValue = pickField(defaults[setting], field);
  const daemonSet = !same(daemonValue, defaultValue);
  const repoSet = override !== undefined;
  return {
    value: repoSet ? override : daemonValue,
    source: repoSet ? SettingSource.Repo : daemonSet ? SettingSource.Daemon : SettingSource.Default,
    layers: [
      { source: SettingSource.Repo, set: repoSet, value: repoSet ? override : null },
      { source: SettingSource.Daemon, set: daemonSet, value: daemonValue },
      { source: SettingSource.Default, set: true, value: defaultValue },
    ],
  };
}

/** A whole daemon setting with a Repo's field overrides laid over it; a whole-value override replaces it. */
export function applyRepoOverrides<T>(
  setting: string,
  value: T,
  overrides: Partial<Record<RepoSettingId, unknown>>,
): T {
  let result: unknown = value;
  for (const id of repoSettingsOf(setting)) {
    if (!Object.hasOwn(overrides, id)) continue;
    const field = REPO_SETTINGS[id].field;
    result = field === null ? overrides[id] : { ...(result as Record<string, unknown>), [field]: overrides[id] };
  }
  return result as T;
}
