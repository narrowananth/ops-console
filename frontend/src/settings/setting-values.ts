import {
  isLockedSetting,
  pickField,
  type RepoSettingId,
  type RepoSettingOverride,
  type ResolvedRepoSetting,
  repoSettingOverrideSchema,
  resolveRepoSetting,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { type DisplaySize, type ThemeChoice, useUi } from '../app/ui-store';
import { apiGet, apiSend } from '../lib/api';
import { queryKeys, usePolicy } from '../lib/queries';
import { dropStored, storedKeys, subscribeStored } from '../lib/remember';
import { resettable, type SettingEntry } from './registry';

const settingsBody = z.object({ data: z.record(z.string(), z.unknown()) });

/** Under `settings`, so `settings.updated` reads them again. */
const DAEMON_SETTINGS = [...queryKeys.settings, 'all'] as const;
const DEFAULTS = [...queryKeys.settings, 'defaults'] as const;
export const REPO_OVERRIDES = ['repo-overrides'] as const;

const THEME_DEFAULT: ThemeChoice = 'system';
const DISPLAY_SIZE_DEFAULT: DisplaySize = 'medium';

/** Every daemon setting as `GET /settings` sends it, whatever its owner. */
export function useDaemonSettings() {
  return useQuery({ queryKey: DAEMON_SETTINGS, queryFn: () => apiGet('/settings', settingsBody).then((b) => b.data) });
}

/** Each daemon setting's default, where every inheritance chain ends. */
export function useSettingDefaults() {
  return useQuery({
    queryKey: DEFAULTS,
    queryFn: () => apiGet('/settings/defaults', settingsBody).then((b) => b.data),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Every Repo's overrides; `repo_settings.updated` reads them again. */
export function useRepoOverrides() {
  return useQuery({
    queryKey: REPO_OVERRIDES,
    queryFn: () =>
      apiGet('/settings/repo-overrides', z.object({ data: z.array(repoSettingOverrideSchema) })).then((b) => b.data),
  });
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The browser keys holding a value, redrawn on each write. */
function useStoredKeys(): Set<string> {
  const joined = useSyncExternalStore(subscribeStored, () => storedKeys().sort().join('\n'));
  return new Set(joined.split('\n'));
}

/** Whether each setting differs from its default, for Reset and Restore defaults. */
export function useChangedSettings(): (entry: SettingEntry) => boolean {
  const daemon = useDaemonSettings().data;
  const defaults = useSettingDefaults().data;
  const stored = useStoredKeys();
  const theme = useUi((state) => state.themeChoice);
  const size = useUi((state) => state.displaySize);
  return (entry) => {
    const { store } = entry;
    switch (store.kind) {
      case 'browser':
        return stored.has(store.key);
      case 'theme':
        return theme !== THEME_DEFAULT;
      case 'display-size':
        return size !== DISPLAY_SIZE_DEFAULT;
      case 'daemon':
        if (!daemon || !defaults) return false;
        return !same(
          pickField(daemon[store.setting], store.field ?? null),
          pickField(defaults[store.setting], store.field ?? null),
        );
      case 'none':
        return false;
    }
  };
}

/**
 * Puts settings back to their defaults: the daemon's in one `PATCH /settings`, a whole setting or the one field an
 * entry names with the rest kept, and this browser's by dropping their stored values.
 */
export function useRestoreSettings() {
  const client = useQueryClient();
  const daemon = useDaemonSettings();
  const defaults = useSettingDefaults();
  const ui = useUi();
  return useMutation({
    mutationFn: async (entries: SettingEntry[]) => {
      const patch: Record<string, unknown> = {};
      for (const entry of entries.filter(resettable)) {
        const { store } = entry;
        if (store.kind === 'browser') dropStored(store.key);
        else if (store.kind === 'theme') ui.setThemeChoice(THEME_DEFAULT);
        else if (store.kind === 'display-size') ui.setDisplaySize(DISPLAY_SIZE_DEFAULT);
        else if (store.kind === 'daemon') {
          const all = defaults.data ?? (await defaults.refetch()).data ?? {};
          const now = daemon.data ?? {};
          const fallback = all[store.setting];
          if (store.field === undefined) patch[store.setting] = fallback;
          else {
            const base = (patch[store.setting] ?? now[store.setting] ?? fallback) as Record<string, unknown>;
            patch[store.setting] = { ...base, [store.field]: pickField(fallback, store.field) };
          }
        }
      }
      if (Object.keys(patch).length > 0) await apiSend('PATCH', '/settings', patch, z.unknown());
    },
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.settings }),
  });
}

/**
 * One Repo setting as it applies in a Repo, with a way to set the Repo's own value and to reset it. The Repo's value of
 * a setting the Managed policy locks does not count.
 */
export function useRepoSetting(repoId: string, id: RepoSettingId) {
  const client = useQueryClient();
  const daemon = useDaemonSettings().data;
  const defaults = useSettingDefaults().data;
  const overrides = useRepoOverrides();
  const locked = isLockedSetting(usePolicy().data?.locked_settings ?? [], id);
  const own = locked ? undefined : overrides.data?.find((one) => one.repo_id === repoId && one.setting_id === id);
  const resolved: ResolvedRepoSetting | null =
    daemon && defaults && overrides.data ? resolveRepoSetting(id, daemon, defaults, own?.value) : null;
  const done = () => {
    void client.invalidateQueries({ queryKey: REPO_OVERRIDES });
    void client.invalidateQueries({ queryKey: queryKeys.repos });
  };
  const set = useMutation({
    mutationFn: (value: unknown) =>
      apiSend('PUT', `/repos/${repoId}/settings/${id}`, { value }, z.object({ data: repoSettingOverrideSchema })),
    onMutate: (value) => {
      client.setQueryData<RepoSettingOverride[]>(REPO_OVERRIDES, (now) => [
        ...(now ?? []).filter((one) => !(one.repo_id === repoId && one.setting_id === id)),
        { repo_id: repoId, setting_id: id, value, updated_at: new Date().toISOString() },
      ]);
    },
    onSettled: done,
  });
  const reset = useMutation({
    mutationFn: () => apiSend('DELETE', `/repos/${repoId}/settings/${id}`, undefined, z.unknown()),
    onMutate: () => {
      client.setQueryData<RepoSettingOverride[]>(REPO_OVERRIDES, (now) =>
        (now ?? []).filter((one) => !(one.repo_id === repoId && one.setting_id === id)),
      );
    },
    onSettled: done,
  });
  return {
    resolved,
    set: (value: unknown) => set.mutate(value),
    reset: () => reset.mutate(),
    error: set.error ?? reset.error,
  };
}

/** Clears Repo overrides: every Repo's own value of each setting named, so they all inherit it again. */
export function useResetRepoOverrides() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (ids: RepoSettingId[]) => {
      for (const id of ids) await apiSend('DELETE', `/settings/repo-overrides/${id}`, undefined, z.unknown());
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: REPO_OVERRIDES });
      void client.invalidateQueries({ queryKey: queryKeys.repos });
    },
  });
}

/** Makes one Repo inherit again: the settings named, or every setting with none named. */
export function useResetRepo() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async ({ repoId, ids }: { repoId: string; ids?: RepoSettingId[] }) => {
      if (ids === undefined) await apiSend('DELETE', `/repos/${repoId}/settings`, undefined, z.unknown());
      else for (const id of ids) await apiSend('DELETE', `/repos/${repoId}/settings/${id}`, undefined, z.unknown());
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: REPO_OVERRIDES });
      void client.invalidateQueries({ queryKey: queryKeys.repos });
    },
  });
}
