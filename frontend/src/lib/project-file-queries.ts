import { projectActionSchema, sessionProcessSchema } from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiBlob, apiGet, apiSend } from './api';
import { imageAddress } from './image-address';
import { queryKeys } from './queries';
import { sessionToken } from './session';

/**
 * The Repo's icon as an address for an `<img>`: the file's `iconPath`, then the usual places. Null when it has none. Read again when
 * the file names another.
 */
export function useRepoIcon(repoId: string, iconPath: string | null) {
  return useQuery({
    queryKey: ['repo', repoId, 'icon', iconPath],
    queryFn: async () => {
      try {
        return await imageAddress(await apiBlob(`/repos/${repoId}/icon`));
      } catch {
        return null;
      }
    },
    staleTime: 5 * 60_000,
    enabled: sessionToken() !== null,
  });
}

const actionsResponse = z.object({
  data: z.array(projectActionSchema),
  meta: z.object({ error: z.string().nullable() }),
});

/** The Session Repo's Actions, read from its worktree's `ops-console.json`, and why the file was left out if it was. */
export function useSessionActions(sessionId: string, enabled = true) {
  return useQuery({
    queryKey: ['session-actions', sessionId],
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/actions`, actionsResponse).then((body) => ({
        actions: body.data,
        error: body.meta.error,
      })),
    enabled,
  });
}

/** Runs an Action as a Session process; it arrives with `process.changed`. */
export function useRunAction(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (actionId: string) =>
      apiSend(
        'POST',
        `/sessions/${sessionId}/actions/${actionId}/runs`,
        {},
        z.object({ data: sessionProcessSchema }),
      ).then((body) => body.data),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.processes(sessionId) }),
  });
}
