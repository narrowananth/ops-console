import {
  BROWSER_SETTING,
  BROWSER_SETTING_DEFAULT,
  type BrowserSetting,
  browserSettingSchema,
  type FindBody,
  findResultSchema,
  outputFileSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiBlob, apiGet, apiSend, apiUpload } from './api';
import { queryKeys } from './queries';

/** Under `settings`, so a `settings.updated` event reads it again. */
const BROWSER_SETTING_KEY = [...queryKeys.settings, BROWSER_SETTING] as const;

/** Settings › Browser; the defaults until the daemon answers. */
export function useBrowserSetting() {
  return useQuery({
    queryKey: BROWSER_SETTING_KEY,
    queryFn: () =>
      apiGet('/settings', z.object({ data: z.object({ [BROWSER_SETTING]: browserSettingSchema.optional() }) })).then(
        (body) => body.data[BROWSER_SETTING] ?? BROWSER_SETTING_DEFAULT,
      ),
  });
}

/** Saves the whole setting; the page shows the change at once and the answer settles it. */
export function usePatchBrowserSetting() {
  const client = useQueryClient();
  return useMutation({
    scope: { id: 'patch-browser-setting' },
    mutationFn: (setting: BrowserSetting) => apiSend('PATCH', '/settings', { [BROWSER_SETTING]: setting }, z.unknown()),
    onMutate: async (setting) => {
      await client.cancelQueries({ queryKey: BROWSER_SETTING_KEY });
      const previous = client.getQueryData<BrowserSetting>(BROWSER_SETTING_KEY);
      client.setQueryData(BROWSER_SETTING_KEY, setting);
      return { previous };
    },
    onError: (_error, _setting, context) => {
      if (context?.previous) client.setQueryData(BROWSER_SETTING_KEY, context.previous);
    },
    onSettled: () => void client.invalidateQueries({ queryKey: BROWSER_SETTING_KEY }),
  });
}

/** Finds text in the tab's page; the daemon marks every match and scrolls to the current one. */
export function useFindInPage(tabId: string) {
  return useMutation({
    mutationKey: ['browser-find', tabId],
    // One at a time, in order: a step must follow the search it steps through.
    scope: { id: `browser-find-${tabId}` },
    mutationFn: (body: FindBody) =>
      apiSend('POST', `/browser/tabs/${tabId}/find`, body, z.object({ data: findResultSchema })).then((b) => b.data),
  });
}

/** Takes the Find marks off the page. */
export function endFind(tabId: string): Promise<void> {
  return apiSend('DELETE', `/browser/tabs/${tabId}/find`, undefined, z.undefined());
}

/** The tab's page now, as a JPEG, for the operator to mark up. */
export function useTakeScreenshot() {
  return useMutation({ mutationFn: (tabId: string) => apiBlob(`/browser/tabs/${tabId}/screenshot`) });
}

/** Keeps a picture in the Session's Output files: the PNG given, else the page as it is now. */
export function useSaveScreenshot() {
  return useMutation({
    mutationFn: ({ tabId, png }: { tabId: string; png?: Blob }) =>
      (png
        ? apiUpload(`/browser/tabs/${tabId}/screenshots`, png, z.object({ data: outputFileSchema }), 'image/png')
        : apiSend('POST', `/browser/tabs/${tabId}/screenshots`, undefined, z.object({ data: outputFileSchema }))
      ).then((body) => body.data),
  });
}

/** Starts recording the tab, or ends it: the video is kept in the Session's Output files. */
export function useRecordTab() {
  return useMutation({
    mutationFn: ({ tabId, on }: { tabId: string; on: boolean }) =>
      on
        ? apiSend('POST', `/browser/tabs/${tabId}/recording`, undefined, z.undefined()).then(() => null)
        : apiSend('DELETE', `/browser/tabs/${tabId}/recording`, undefined, z.object({ data: outputFileSchema })).then(
            (body) => body.data,
          ),
  });
}
