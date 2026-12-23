import {
  BACKGROUND_ACTIVITY_DEFAULT,
  BACKGROUND_ACTIVITY_SETTING,
  type BackgroundActivity,
  type BackgroundActivitySetting,
  backgroundActivitySchema,
  backgroundActivitySettingSchema,
  STORAGE_CLEANUP_DEFAULT,
  STORAGE_CLEANUP_SETTING,
  type StorageCleanupSetting,
  storageCleanupSettingSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';
import { sessionToken } from './session';

/** Under `settings`, so `settings.updated` reads it again. */
const CLEANUP_SETTINGS = [...queryKeys.settings, 'storage'] as const;
const BACKGROUND_ACTIVITY = queryKeys.backgroundActivity;

export type CleanupSettings = {
  storage_cleanup: StorageCleanupSetting;
  background_activity: BackgroundActivitySetting;
};

const cleanupSettingsSchema = z.object({
  data: z
    .object({
      [STORAGE_CLEANUP_SETTING]: storageCleanupSettingSchema.optional(),
      [BACKGROUND_ACTIVITY_SETTING]: backgroundActivitySettingSchema.optional(),
    })
    .loose(),
});

/** Log and browser data retention and Background activity; the defaults where the daemon sends none. */
export function useCleanupSettings() {
  return useQuery({
    queryKey: CLEANUP_SETTINGS,
    queryFn: () =>
      apiGet('/settings', cleanupSettingsSchema).then(
        (body): CleanupSettings => ({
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
