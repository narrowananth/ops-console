import {
  type LayoutCommandKind,
  PROJECT_FILE_NAME,
  projectActionSchema,
  type Repo,
  type RepoActionInput,
  repoSchema,
  sessionProcessSchema,
  WORKTREE_SUBMODULES_SETTING,
  type WorktreeSubmodules,
  worktreeSubmodulesSettingSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiBlob, apiGet, apiSend } from './api';
import { queryKeys } from './queries';
import { sessionToken } from './session';

/** Under `settings`, so `settings.updated` reads it again. */
const SUBMODULES_SETTING = [...queryKeys.settings, WORKTREE_SUBMODULES_SETTING] as const;

const repoResponse = z.object({ data: repoSchema });

/** This machine's Submodules choice for new worktrees; null inherits each Repo's `ops-console.json`. */
export function useWorktreeSubmodulesSetting() {
  return useQuery({
    queryKey: SUBMODULES_SETTING,
    queryFn: () =>
      apiGet(
        '/settings',
        z.object({
          data: z.object({ [WORKTREE_SUBMODULES_SETTING]: worktreeSubmodulesSettingSchema.optional() }).loose(),
        }),
      ).then((body) => body.data[WORKTREE_SUBMODULES_SETTING] ?? null),
    enabled: sessionToken() !== null,
  });
}

export function usePatchWorktreeSubmodules() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (value: WorktreeSubmodules | null) =>
      apiSend('PATCH', '/settings', { [WORKTREE_SUBMODULES_SETTING]: value }, z.unknown()),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: SUBMODULES_SETTING });
      void client.invalidateQueries({ queryKey: queryKeys.repos });
    },
  });
}

/** A Repo's own Submodules choice, or `inherit`. */
export function usePatchRepoSubmodules() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, value }: { id: string; value: WorktreeSubmodules | 'inherit' }) =>
      apiSend('PATCH', `/repos/${id}`, { worktree_submodules: value }, repoResponse).then((body): Repo => body.data),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.repos }),
  });
}

/** Replaces a Repo's own Actions. */
export function useSetRepoActions() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, actions }: { id: string; actions: RepoActionInput[] }) =>
      apiSend('PUT', `/repos/${id}/actions`, { actions }, repoResponse).then((body): Repo => body.data),
    onSuccess: (_repo, { id }) => {
      void client.invalidateQueries({ queryKey: queryKeys.repos });
      void client.invalidateQueries({ queryKey: ['session-actions'] });
      void client.invalidateQueries({ queryKey: ['session-scripts'] });
      void client.invalidateQueries({ queryKey: ['repo', id] });
    },
  });
}

/** Approves the exact text of a Worktree layout command, or takes the approval back. */
export function useLayoutApproval() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({
      repoId,
      kind,
      command,
      approve,
    }: {
      repoId: string;
      kind: LayoutCommandKind;
      command: string;
      approve: boolean;
    }) =>
      approve
        ? apiSend('POST', `/repos/${repoId}/layout-approvals`, { kind, command }, z.undefined())
        : apiSend('DELETE', `/repos/${repoId}/layout-approvals/${kind}`, undefined, z.undefined()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.repos }),
  });
}

/** The Repo's `ops-console.json` as text, for the Viewer; read when asked. */
export function useProjectFileText(repoId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['repo', repoId, PROJECT_FILE_NAME],
    queryFn: () =>
      apiGet(
        `/repos/${repoId}/project-file`,
        z.object({ data: z.object({ name: z.string(), text: z.string() }) }),
      ).then((body) => body.data),
    enabled,
  });
}

/**
 * The Repo's icon as an object URL: the file's `iconPath`, then the usual places. Null when it has none. Read again when
 * the file names another.
 */
export function useRepoIcon(repoId: string, iconPath: string | null) {
  return useQuery({
    queryKey: ['repo', repoId, 'icon', iconPath],
    queryFn: async () => {
      try {
        return URL.createObjectURL(await apiBlob(`/repos/${repoId}/icon`));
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
