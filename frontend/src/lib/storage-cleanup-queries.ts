import {
  BACKGROUND_ACTIVITY_DEFAULT,
  BACKGROUND_ACTIVITY_SETTING,
  type BackgroundActivity,
  type BackgroundActivitySetting,
  backgroundActivitySchema,
  backgroundActivitySettingSchema,
  type CleanupReport,
  cleanupReportSchema,
  type Repo,
  type RepoWorktreeCleanupPatch,
  repoSchema,
  STORAGE_CLEANUP_DEFAULT,
  STORAGE_CLEANUP_SETTING,
  type StorageCleanupSetting,
  type StorageCleanupState,
  storageCleanupSettingSchema,
  storageCleanupStateSchema,
  WORKTREE_CLEANUP_DEFAULT,
  WORKTREE_CLEANUP_SETTING,
  type WorktreeCleanupRules,
  worktreeCleanupRulesSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';
import { sessionToken } from './session';

/** Under `settings`, so `settings.updated` reads it again. */
const CLEANUP_SETTINGS = [...queryKeys.settings, 'storage'] as const;
const STORAGE_CLEANUP = queryKeys.storageCleanup;
const BACKGROUND_ACTIVITY = queryKeys.backgroundActivity;

export type CleanupSettings = {
  worktree_cleanup: WorktreeCleanupRules;
  storage_cleanup: StorageCleanupSetting;
  background_activity: BackgroundActivitySetting;
};

const cleanupSettingsSchema = z.object({
  data: z
    .object({
      [WORKTREE_CLEANUP_SETTING]: worktreeCleanupRulesSchema.optional(),
      [STORAGE_CLEANUP_SETTING]: storageCleanupSettingSchema.optional(),
      [BACKGROUND_ACTIVITY_SETTING]: backgroundActivitySettingSchema.optional(),
    })
    .loose(),
});

/** The Worktree cleanup rules, log retention and Background activity; the defaults where the daemon sends none. */
export function useCleanupSettings() {
  return useQuery({
    queryKey: CLEANUP_SETTINGS,
    queryFn: () =>
      apiGet('/settings', cleanupSettingsSchema).then(
        (body): CleanupSettings => ({
          worktree_cleanup: body.data.worktree_cleanup ?? WORKTREE_CLEANUP_DEFAULT,
          storage_cleanup: body.data.storage_cleanup ?? STORAGE_CLEANUP_DEFAULT,
          background_activity: body.data.background_activity ?? BACKGROUND_ACTIVITY_DEFAULT,
        }),
      ),
    enabled: sessionToken() !== null,
  });
}

/** Saves one whole setting; the page shows it at once, and the answer settles it. One save at a time, in order. */
export function usePatchCleanupSettings() {
  const client = useQueryClient();
  return useMutation({
    scope: { id: 'patch-cleanup-settings' },
    mutationFn: (patch: Partial<CleanupSettings>) => apiSend('PATCH', '/settings', patch, z.unknown()),
    onMutate: async (patch) => {
      await client.cancelQueries({ queryKey: CLEANUP_SETTINGS });
      const previous = client.getQueryData<CleanupSettings>(CLEANUP_SETTINGS);
      if (previous) client.setQueryData<CleanupSettings>(CLEANUP_SETTINGS, { ...previous, ...patch });
      return { previous };
    },
    onError: (_error, _patch, context) => {
      if (context?.previous) client.setQueryData(CLEANUP_SETTINGS, context.previous);
    },
    onSettled: (_data, _error, patch) => {
      void client.invalidateQueries({ queryKey: CLEANUP_SETTINGS });
      if (patch.background_activity) void client.invalidateQueries({ queryKey: BACKGROUND_ACTIVITY });
    },
  });
}

/** The last report of each trigger and whether a sweep runs; `storage_cleanup.finished` reads it again. */
export function useStorageCleanup() {
  return useQuery({
    queryKey: STORAGE_CLEANUP,
    queryFn: () => apiGet('/storage-cleanup', z.object({ data: storageCleanupStateSchema })).then((body) => body.data),
    enabled: sessionToken() !== null,
  });
}

/** Delete now: runs a sweep and answers its report once it ends. */
export function useRunCleanup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiSend('POST', '/storage-cleanup/runs', {}, z.object({ data: cleanupReportSchema })).then((body) => body.data),
    onSuccess: (report: CleanupReport) => {
      client.setQueryData<StorageCleanupState>(STORAGE_CLEANUP, (old) => ({
        automatic: old?.automatic ?? null,
        manual: report,
        running: false,
      }));
    },
  });
}

/** The machine's lock and power state, the knobs in force and the Repos fetched; `background_activity.changed` keeps it. */
export function useBackgroundActivity() {
  return useQuery({
    queryKey: BACKGROUND_ACTIVITY,
    queryFn: () =>
      apiGet('/background-activity', z.object({ data: backgroundActivitySchema })).then(
        (body): BackgroundActivity => body.data,
      ),
    enabled: sessionToken() !== null,
  });
}

/** Sets a Repo's own Worktree cleanup: Inherit, Off, or Custom with its rules. */
export function usePatchRepoCleanup() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, worktree_cleanup }: { id: string; worktree_cleanup: RepoWorktreeCleanupPatch }) =>
      apiSend('PATCH', `/repos/${id}`, { worktree_cleanup }, z.object({ data: repoSchema })).then(
        (body): Repo => body.data,
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.repos }),
  });
}
