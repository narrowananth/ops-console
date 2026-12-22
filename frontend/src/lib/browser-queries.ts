import { type FindBody, findResultSchema } from '@ops-console/shared';
import { useMutation } from '@tanstack/react-query';
import { z } from 'zod';
import { apiSend } from './api';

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
