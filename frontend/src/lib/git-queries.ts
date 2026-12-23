import {
  type CloneProgress,
  type GitActionRequest,
  gitActionResultSchema,
  pushHooksSchema,
  type Repo,
  type RepoPatch,
  repoSchema,
  sessionPullRequestSchema,
  sessionSchema,
  type WorkspaceMode,
  type WorktreeSetup,
  worktreeSetupSchema,
} from '@ops-console/shared';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { useLiveEvent } from './live';
import { queryKeys } from './queries';

/** The Git section's reads, per checkout: the Session's own (`null`) or an Opened Repo's. */
export const gitKeys = {
  status: (sessionId: string, repoId: string | null) => [...queryKeys.sessionPullRequest(sessionId), repoId] as const,
  pushHooks: (sessionId: string, repoId: string | null) => ['push-hooks', sessionId, repoId] as const,
  worktreeSetup: (sessionId: string) => ['worktree-setup', sessionId] as const,
};

const repoQuery = (repoId: string | null) => (repoId === null ? '' : `?repo_id=${encodeURIComponent(repoId)}`);

/** What a Git action changes: the counts, the diff, the branch and the pull requests. */
function afterGit(client: QueryClient, sessionId: string): void {
  void client.invalidateQueries({ queryKey: queryKeys.sessionPullRequest(sessionId) });
  void client.invalidateQueries({ queryKey: queryKeys.sessionDiff(sessionId) });
  void client.invalidateQueries({ queryKey: queryKeys.sessions });
  void client.invalidateQueries({ queryKey: queryKeys.pulls });
}

/** The checkout's branch, counts and pull request; `session.git_changed` reads it again. */
export function useCheckoutStatus(sessionId: string, repoId: string | null, enabled = true) {
  return useQuery({
    queryKey: gitKeys.status(sessionId, repoId),
    queryFn: () =>
      apiGet(
        `/sessions/${sessionId}/pull-request${repoQuery(repoId)}`,
        z.object({ data: sessionPullRequestSchema }),
      ).then((body) => body.data),
    enabled,
  });
}

/** Runs a Git action; its steps stream as `git_action.progressed`. */
export function useGitAction(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: GitActionRequest) =>
      apiSend('POST', `/sessions/${sessionId}/git-actions`, input, z.object({ data: gitActionResultSchema })).then(
        (body) => body.data,
      ),
    onSettled: () => afterGit(client, sessionId),
  });
}

/** The `pre-push` hook a push from the checkout would run, read when the approval dialog opens. */
export function usePushHooks(sessionId: string, repoId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: gitKeys.pushHooks(sessionId, repoId),
    queryFn: () =>
      apiGet(
        `/sessions/${sessionId}/push-hooks${repoQuery(repoId)}`,
        z.object({ data: pushHooksSchema.nullable() }),
      ).then((body) => body.data),
    enabled,
    staleTime: 0,
  });
}

export function useApprovePushHooks() {
  return useMutation({
    mutationFn: ({ repoId, digest }: { repoId: string; digest: string }) =>
      apiSend('POST', `/repos/${repoId}/push-hook-approvals`, { digest }, z.undefined()),
  });
}

/** Moves the Session between its worktree and the Repo folder. */
export function useMoveWorkspace(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (mode: WorkspaceMode) =>
      apiSend('POST', `/sessions/${sessionId}/workspace`, { mode }, z.object({ data: sessionSchema })).then(
        (body) => body.data,
      ),
    onSettled: () => afterGit(client, sessionId),
  });
}

/** The Setup card; `worktree_setup.changed` puts each change in the cache. */
export function useWorktreeSetup(sessionId: string, enabled: boolean) {
  const client = useQueryClient();
  useLiveEvent((event) => {
    if (event.event === 'worktree_setup.changed' && event.data.session_id === sessionId) {
      client.setQueryData(gitKeys.worktreeSetup(sessionId), event.data);
    }
  });
  return useQuery({
    queryKey: gitKeys.worktreeSetup(sessionId),
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/worktree-setup`, z.object({ data: worktreeSetupSchema.nullable() })).then(
        (body): WorktreeSetup | null => body.data,
      ),
    enabled,
  });
}

export function useCancelWorktreeSetup(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiSend(
        'POST',
        `/sessions/${sessionId}/worktree-setup/cancel`,
        undefined,
        z.object({ data: worktreeSetupSchema.nullable() }),
      ).then((body) => body.data),
    onSuccess: (card) => client.setQueryData(gitKeys.worktreeSetup(sessionId), card),
  });
}

/** A Repo's look, pin, hide, group, Auto-pull and New Session defaults; the list shows the change at once. */
export function useUpdateRepo() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: RepoPatch }) =>
      apiSend('PATCH', `/repos/${id}`, patch, z.object({ data: repoSchema })).then((body): Repo => body.data),
    onSuccess: (repo) => {
      client.setQueryData(queryKeys.repos, (list: { data: Repo[]; meta: unknown } | undefined) =>
        list ? { ...list, data: list.data.map((one) => (one.id === repo.id ? repo : one)) } : list,
      );
      void client.invalidateQueries({ queryKey: queryKeys.repos });
    },
  });
}

/** Publishes a Repo with no origin as a private GitHub repository. */
export function usePublishRepo() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) =>
      apiSend('POST', `/repos/${id}/publish`, { name }, z.object({ data: repoSchema })).then((body) => body.data),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.repos }),
  });
}

export function useCancelClone() {
  return useMutation({
    mutationFn: (cloneId: string) =>
      apiSend('DELETE', `/repos/clones/${encodeURIComponent(cloneId)}`, undefined, z.undefined()),
  });
}

/** git's progress of the clone with `cloneId`, as `repo.clone_progressed` brings it; null until the first line. */
export function useCloneProgress(cloneId: string | null, onProgress: (progress: CloneProgress) => void): void {
  useLiveEvent((event) => {
    if (cloneId !== null && event.event === 'repo.clone_progressed' && event.data.clone_id === cloneId) {
      onProgress(event.data);
    }
  });
}
