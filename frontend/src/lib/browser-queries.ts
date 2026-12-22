import { type FindBody, findResultSchema, outputFileSchema } from '@ops-console/shared';
import { useMutation } from '@tanstack/react-query';
import { z } from 'zod';
import { apiBlob, apiSend, apiUpload } from './api';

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
