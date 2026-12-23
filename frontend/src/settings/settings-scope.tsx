import { type Repo, type RepoSettingId, type SettingLayer, SettingSource } from '@ops-console/shared';
import { useState } from 'react';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { useRepos } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { ascending } from '../lib/sort';
import { settingEntry } from './registry';
import {
  useChangedSettings,
  useRepoOverrides,
  useRepoSetting,
  useResetRepo,
  useResetRepoOverrides,
  useRestoreSettings,
} from './setting-values';

const EVERY_REPO = 'console';

/**
 * The Repo Settings shows (docs/specs/settings-and-appearance.md): null for the console's own values, which every Repo inherits.
 * Kept in the address as `repo`, so it holds from tab to tab; a Repo since removed reads as the console.
 */
export function useSettingsRepo(): Repo | null {
  const [{ repo }] = useAddress('repo');
  const repos = useRepos().data?.data ?? [];
  return repo === null ? null : (repos.find((one) => one.id === repo) ?? null);
}

/** The page's Repo picker: Every Repo, or one Repo whose own settings the scoped rows then show and change. */
export function RepoScopePicker() {
  const [, setAddress] = useAddress('repo');
  const repo = useSettingsRepo();
  const repos = ascending(useRepos().data?.data ?? [], (one) => one.name);
  const overrides = useRepoOverrides().data ?? [];
  if (repos.length === 0) return null;
  const count = (id: string) => overrides.filter((one) => one.repo_id === id).length;
  return (
    <Dropdown
      label="Settings for"
      className="min-w-44"
      value={repo?.id ?? EVERY_REPO}
      options={[
        { value: EVERY_REPO, label: 'Every Repo', description: "The console's settings, which each Repo inherits" },
        ...repos.map((one) => {
          const own = count(one.id);
          return {
            value: one.id,
            label: one.name,
            description: own === 0 ? 'Inherits every setting' : `Sets ${own} of its own`,
          };
        }),
      ]}
      onChange={(value) => setAddress({ repo: value === EVERY_REPO ? null : value })}
    />
  );
}

/** Above a tab shown for one Repo: which Repo, what a change does, and Reset all for it. */
export function RepoScopeNote({ repo }: { repo: Repo }) {
  const overrides = (useRepoOverrides().data ?? []).filter((one) => one.repo_id === repo.id);
  const reset = useResetRepo();
  return (
    <div
      role="note"
      aria-label="Repo settings"
      className="mb-6 flex flex-wrap items-center gap-3 rounded-lg border border-accent-200 bg-accent-100 px-4 py-2.5 text-xs text-accent-900"
    >
      <span className="min-w-0 flex-1">
        These are <strong>{repo.name}</strong>'s settings. A change here applies to its Sessions only; a row marked
        Inherited follows the console's value. Settings a Repo cannot set are on Every Repo.
      </span>
      <button
        type="button"
        disabled={overrides.length === 0 || reset.isPending}
        onClick={() => reset.mutate({ repoId: repo.id })}
        className="cursor-pointer rounded-md border border-accent-300 bg-card px-2.5 py-1 text-xs text-text disabled:cursor-not-allowed disabled:opacity-50"
      >
        Reset all for {repo.name}
      </button>
    </div>
  );
}

/**
 * A scoped row's value and its save: the console's own on Every Repo; the picked Repo's (its own, else inherited) with
 * a Repo picked, and a change then saves the Repo's own value.
 */
export function useScopedValue<T>(
  id: RepoSettingId,
  consoleValue: T,
  saveConsole: (value: T) => void,
): [T, (value: T) => void] {
  const repo = useSettingsRepo();
  const scoped = useRepoSetting(repo?.id ?? '', id);
  if (repo === null) return [consoleValue, saveConsole];
  return [(scoped.resolved?.value ?? consoleValue) as T, (value) => scoped.set(value)];
}

const MARK = 'rounded-full px-1.5 py-px text-[11px] font-normal whitespace-nowrap';

/**
 * Beside a row's title: with a Repo picked, whether the Repo sets the row itself (Overridden, with Reset) or inherits
 * it; on Every Repo, a row some Repos set themselves says how many, with a way to clear theirs; and a row changed from
 * its default has Reset.
 */
export function SettingTools({ setting }: { setting: string }) {
  const entry = settingEntry(setting);
  const repo = useSettingsRepo();
  const changed = useChangedSettings();
  const restore = useRestoreSettings();
  if (!entry) return null;
  if (repo !== null && entry.repo) return <RepoMark ids={entry.repo} repo={repo} label={entry.label} />;
  return (
    <span className="flex items-center gap-2">
      {entry.repo && <ReposThatDiffer ids={entry.repo} label={entry.label} />}
      {changed(entry) && (
        <button
          type="button"
          aria-label={`Reset ${entry.label} to default`}
          title={`Reset ${entry.label} to default`}
          disabled={restore.isPending}
          onClick={() => restore.mutate([entry])}
          className="cursor-pointer border-0 bg-transparent p-0 text-xs font-normal text-accent-700 hover:underline"
        >
          Reset
        </button>
      )}
    </span>
  );
}

/** A value as a layer line shows it: short, and words for empty, on and off. */
function layerValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return 'None';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 40 ? `${text.slice(0, 39)}…` : text;
}

/**
 * Where a Repo's value of a row comes from, nearest first, as t3code's inheritance layers: the Repo's own, the
 * console's, then the default; a level that inherits says so. A row holding more than one Repo setting reads its first.
 */
export function layersText(repo: Repo, layers: SettingLayer[]): string {
  const name = {
    [SettingSource.Repo]: repo.name,
    [SettingSource.Daemon]: 'Console',
    [SettingSource.Default]: 'Default',
  };
  return layers.map((one) => `${name[one.source]}: ${one.set ? layerValue(one.value) : 'Inherits'}`).join(' · ');
}

function RepoMark({ ids, repo, label }: { ids: RepoSettingId[]; repo: Repo; label: string }) {
  const overrides = useRepoOverrides().data ?? [];
  const own = overrides.some((one) => one.repo_id === repo.id && ids.includes(one.setting_id));
  const reset = useResetRepo();
  const first = ids[0] as RepoSettingId;
  const layers = useRepoSetting(repo.id, first).resolved?.layers;
  const from = layers ? `\n${layersText(repo, layers)}` : '';
  return own ? (
    <span className="flex items-center gap-2">
      <span className={`${MARK} bg-accent-200 text-accent-900`} title={`${repo.name} sets its own ${label}${from}`}>
        Overridden
      </span>
      <button
        type="button"
        aria-label={`Reset ${label} for ${repo.name}`}
        title={`${repo.name} inherits ${label} again`}
        disabled={reset.isPending}
        onClick={() => reset.mutate({ repoId: repo.id, ids })}
        className="cursor-pointer border-0 bg-transparent p-0 text-xs font-normal text-accent-700 hover:underline"
      >
        Reset
      </button>
    </span>
  ) : (
    <span
      className={`${MARK} bg-neutral-200 text-neutral-700`}
      title={`${repo.name} follows the console's ${label}${from}`}
    >
      Inherited
    </span>
  );
}

/** On Every Repo: the Repos with their own value of a row, and a way to make them all inherit it again. */
function ReposThatDiffer({ ids, label }: { ids: RepoSettingId[]; label: string }) {
  const overrides = useRepoOverrides().data ?? [];
  const repos = useRepos().data?.data ?? [];
  const reset = useResetRepoOverrides();
  const [asking, setAsking] = useState(false);
  const names = [
    ...new Set(
      overrides
        .filter((one) => ids.includes(one.setting_id))
        .map((one) => repos.find((repo) => repo.id === one.repo_id)?.name ?? one.repo_id),
    ),
  ].sort((a, b) => a.localeCompare(b));
  if (names.length === 0) return null;
  const many = names.length === 1 ? '1 Repo sets its own' : `${names.length} Repos set their own`;
  return (
    <>
      <button
        type="button"
        title={`${names.join(', ')}. Click to have them inherit it again.`}
        onClick={() => setAsking(true)}
        className={`${MARK} cursor-pointer border-0 bg-neutral-200 text-neutral-800 hover:bg-neutral-300`}
      >
        {many}
      </button>
      {asking && (
        <ConfirmDialog
          title={`Reset ${label} in every Repo?`}
          action="Reset Repos"
          pending={reset.isPending}
          error={reset.error?.message ?? null}
          onCancel={() => setAsking(false)}
          onConfirm={() => reset.mutate(ids, { onSuccess: () => setAsking(false) })}
        >
          {names.join(', ')} {names.length === 1 ? 'sets' : 'set'} its own {label}. They will follow the console's value
          again.
        </ConfirmDialog>
      )}
    </>
  );
}
