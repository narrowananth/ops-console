import {
  type CreateGitHostAccount,
  type EditPullRequest,
  gitHostAccountListSchema,
  gitHostAccountSchema,
  hostSignInSchema,
  openedRevertSchema,
  type PrListFilters,
  type PrMergeMethod,
  type PrReaction,
  type PullRequestDetail,
  prArtifactSchema,
  prCheckSchema,
  prCommentSchema,
  prCommitDiffSchema,
  prOptionsSchema,
  pullRequestDetailSchema,
  pullRequestPreviewSchema,
  pullRequestViewSchema,
  type Repo,
  repoSchema,
  type Session,
  type StartPrFix,
  sessionSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { addSession, queryKeys } from './queries';

/** The pull request actions beyond reading, commenting, reviewing and merging, and Settings › Git hosts. */

const detailResponse = z.object({ data: pullRequestDetailSchema });
const pullPath = (repoId: string, number: number) => `/repos/${repoId}/pull-requests/${number}`;

export const prHostKeys = {
  options: (repoId: string) => ['pull-requests', 'options', repoId] as const,
  checks: (repoId: string, number: number) => ['pull-requests', 'checks', repoId, number] as const,
  artifacts: (repoId: string, number: number) => ['pull-requests', 'artifacts', repoId, number] as const,
  views: ['pull-request-views'] as const,
  accounts: ['git-host-accounts'] as const,
  star: (repoId: string) => ['repos', repoId, 'star'] as const,
  preview: (url: string) => ['pull-requests', 'preview', url] as const,
};

/**
 * A write that answers the pull request as it now stands: the page shows the answer at once, and the lists read again.
 */
function useDetailWrite<I>(repoId: string, number: number, write: (input: I) => Promise<PullRequestDetail>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: write,
    onSuccess: (detail) => {
      client.setQueryData(queryKeys.pullRequest(repoId, number), detail);
      void client.invalidateQueries({ queryKey: queryKeys.pullRequestLists });
      void client.invalidateQueries({ queryKey: queryKeys.pullRequestRepoLists });
      void client.invalidateQueries({ queryKey: prHostKeys.checks(repoId, number) });
    },
  });
}

/** Title, description, draft or ready, closed or open. */
export function useEditPullRequest(repoId: string, number: number) {
  return useDetailWrite(repoId, number, (edit: EditPullRequest) =>
    apiSend('PATCH', pullPath(repoId, number), edit, detailResponse).then((body) => body.data),
  );
}

export function useSetReviewers(repoId: string, number: number) {
  return useDetailWrite(repoId, number, (reviewers: string[]) =>
    apiSend('PUT', `${pullPath(repoId, number)}/reviewers`, { reviewers }, detailResponse).then((body) => body.data),
  );
}

export function useSetLabels(repoId: string, number: number) {
  return useDetailWrite(repoId, number, (labels: string[]) =>
    apiSend('PUT', `${pullPath(repoId, number)}/labels`, { labels }, detailResponse).then((body) => body.data),
  );
}

/** The labels, people and merge methods the Repo's pickers offer; read when a picker opens. */
export function usePrOptions(repoId: string, enabled: boolean) {
  return useQuery({
    queryKey: prHostKeys.options(repoId),
    queryFn: () =>
      apiGet(`/repos/${repoId}/pull-request-options`, z.object({ data: prOptionsSchema })).then((body) => body.data),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useDeleteBranch(repoId: string, number: number) {
  return useDetailWrite(repoId, number, () =>
    apiSend('DELETE', `${pullPath(repoId, number)}/branch`, undefined, detailResponse).then((body) => body.data),
  );
}

/** Brings the base's new commits into the head branch on the host, from the head the operator read. */
export function useUpdateBranch(repoId: string, number: number) {
  return useDetailWrite(repoId, number, (expectedHeadSha: string) =>
    apiSend(
      'POST',
      `${pullPath(repoId, number)}/update-branch`,
      { expected_head_sha: expectedHeadSha },
      detailResponse,
    ).then((body) => body.data),
  );
}

/** Auto-merge on by a method, from the head the operator read; `null` turns it off. */
export function useAutoMerge(repoId: string, number: number) {
  return useDetailWrite(repoId, number, (input: { method: PrMergeMethod; expected_head_sha: string } | null) =>
    (input === null
      ? apiSend('DELETE', `${pullPath(repoId, number)}/auto-merge`, undefined, detailResponse)
      : apiSend('PUT', `${pullPath(repoId, number)}/auto-merge`, input, detailResponse)
    ).then((body) => body.data),
  );
}

/** Opens a pull request that reverts this merged one; answers the new one. */
export function useRevertPullRequest(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiSend('POST', `${pullPath(repoId, number)}/revert`, {}, z.object({ data: openedRevertSchema })).then(
        (body) => body.data,
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.pulls }),
  });
}

export function useEditComment(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { comment_id: string; body: string }) =>
      apiSend(
        'PUT',
        `${pullPath(repoId, number)}/comments/${input.comment_id}/body`,
        { body: input.body },
        z.object({ data: prCommentSchema }),
      ).then((body) => body.data),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.pullRequest(repoId, number) }),
  });
}

/** The operator's own reaction under a comment, on or off. */
export function useReact(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { comment_id: string; reaction: PrReaction; on: boolean }) =>
      apiSend(
        'POST',
        `${pullPath(repoId, number)}/comments/${input.comment_id}/reactions`,
        { reaction: input.reaction, on: input.on },
        z.object({ data: prCommentSchema }),
      ).then((body) => body.data),
    onSuccess: (comment) =>
      client.setQueryData<PullRequestDetail>(queryKeys.pullRequest(repoId, number), (old) =>
        old ? { ...old, comments: old.comments.map((one) => (one.id === comment.id ? comment : one)) } : old,
      ),
  });
}

/** Ticks a file Viewed or not. The tick shows at once; the answer, the whole set, settles it. */
export function useSetViewed(repoId: string, number: number) {
  const client = useQueryClient();
  const key = queryKeys.pullRequest(repoId, number);
  return useMutation({
    mutationFn: (input: { path: string; viewed: boolean }) =>
      apiSend('PUT', `${pullPath(repoId, number)}/viewed`, input, z.object({ data: z.array(z.string()) })).then(
        (body) => body.data,
      ),
    onMutate: ({ path, viewed }) => {
      const previous = client.getQueryData<PullRequestDetail>(key);
      if (previous) {
        const rest = previous.viewed_files.filter((one) => one !== path);
        client.setQueryData<PullRequestDetail>(key, {
          ...previous,
          viewed_files: viewed ? [...rest, path] : rest,
        });
      }
      return { previous };
    },
    onError: (_error, _input, context) => {
      if (context?.previous) client.setQueryData(key, context.previous);
    },
    onSuccess: (files) =>
      client.setQueryData<PullRequestDetail>(key, (old) => (old ? { ...old, viewed_files: files } : old)),
  });
}

/** Each check on the head commit, with its link and whether the base requires it. */
export function usePrChecks(repoId: string, number: number, headSha: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: [...prHostKeys.checks(repoId, number), headSha],
    queryFn: () =>
      apiGet(`${pullPath(repoId, number)}/checks`, z.object({ data: z.array(prCheckSchema) })).then(
        (body) => body.data,
      ),
  });
}

export function usePrArtifacts(repoId: string, number: number, enabled: boolean) {
  return useQuery({
    queryKey: prHostKeys.artifacts(repoId, number),
    queryFn: () =>
      apiGet(`${pullPath(repoId, number)}/artifacts`, z.object({ data: z.array(prArtifactSchema) })).then(
        (body) => body.data,
      ),
    enabled,
  });
}

/** Lets CI runs from a fork run. */
export function useApproveRuns(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (runIds: string[]) =>
      apiSend('POST', `${pullPath(repoId, number)}/approve-runs`, { run_ids: runIds }, z.undefined()),
    onSuccess: () => void client.invalidateQueries({ queryKey: prHostKeys.checks(repoId, number) }),
  });
}

/** Fix failing checks, Resolve conflicts or Fix this finding: answers the new Repo Session. */
export function useStartPrFix(repoId: string, number: number) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: StartPrFix) =>
      apiSend('POST', `${pullPath(repoId, number)}/fix-sessions`, input, z.object({ data: sessionSchema })).then(
        (body) => body.data,
      ),
    onSuccess: (session) => addSession(client, session),
  });
}

/** Whether the operator starred the Repo on its host. */
export function useRepoStar(repoId: string, enabled: boolean) {
  return useQuery({
    queryKey: prHostKeys.star(repoId),
    queryFn: () =>
      apiGet(`/repos/${repoId}/star`, z.object({ data: z.object({ starred: z.boolean() }) })).then(
        (body) => body.data.starred,
      ),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useSetRepoStar(repoId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (starred: boolean) =>
      apiSend('PUT', `/repos/${repoId}/star`, { starred }, z.object({ data: z.object({ starred: z.boolean() }) })).then(
        (body) => body.data.starred,
      ),
    onSuccess: (starred) => client.setQueryData(prHostKeys.star(repoId), starred),
  });
}

/** The Pull requests list's saved views. */
export function usePullRequestViews() {
  return useQuery({
    queryKey: prHostKeys.views,
    queryFn: () =>
      apiGet('/pull-request-views', z.object({ data: z.array(pullRequestViewSchema) })).then((body) => body.data),
  });
}

export function useSavePullRequestView() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; filters: PrListFilters }) =>
      apiSend('POST', '/pull-request-views', input, z.object({ data: pullRequestViewSchema })).then(
        (body) => body.data,
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: prHostKeys.views }),
  });
}

export function useDeletePullRequestView() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/pull-request-views/${id}`, undefined, z.undefined()),
    onSuccess: () => void client.invalidateQueries({ queryKey: prHostKeys.views }),
  });
}

/** Settings › Git hosts; `git_host_account.changed` reads it again. */
export function useGitHostAccounts() {
  return useQuery({
    queryKey: prHostKeys.accounts,
    queryFn: () => apiGet('/git-host-accounts', gitHostAccountListSchema).then((body) => body.data),
  });
}

/** Adds a token account, checked first, or starts a CLI sign-in; either way the Repos are read again. */
export function useAddGitHostAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateGitHostAccount) =>
      apiSend('POST', '/git-host-accounts', input, z.object({ data: hostSignInSchema })).then((body) => body.data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: prHostKeys.accounts });
      void client.invalidateQueries({ queryKey: queryKeys.repos });
    },
  });
}

export function useCheckGitHostAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiSend('POST', `/git-host-accounts/${id}/check`, {}, z.object({ data: gitHostAccountSchema })).then(
        (body) => body.data,
      ),
    onSettled: () => void client.invalidateQueries({ queryKey: prHostKeys.accounts }),
  });
}

export function useSignInGitHostAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiSend('POST', `/git-host-accounts/${id}/sign-in`, {}, z.object({ data: hostSignInSchema })).then(
        (body) => body.data,
      ),
    onSettled: () => void client.invalidateQueries({ queryKey: prHostKeys.accounts }),
  });
}

export function useReplaceGitHostToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; token: string }) =>
      apiSend(
        'PUT',
        `/git-host-accounts/${input.id}/token`,
        { token: input.token },
        z.object({ data: gitHostAccountSchema }),
      ).then((body) => body.data),
    onSettled: () => void client.invalidateQueries({ queryKey: prHostKeys.accounts }),
  });
}

/** Removes an account; its Repos go back to the host CLI's sign-in. */
export function useRemoveGitHostAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/git-host-accounts/${id}`, undefined, z.undefined()),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: prHostKeys.accounts });
      void client.invalidateQueries({ queryKey: queryKeys.repos });
    },
  });
}

/** The account a Repo's pull requests are read and written with; null for the host CLI's sign-in. */
export function useSetRepoHostAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; account: string | null }) =>
      apiSend('PATCH', `/repos/${input.id}`, { host_account_id: input.account }, z.object({ data: repoSchema })).then(
        (body): Repo => body.data,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.repos });
      void client.invalidateQueries({ queryKey: prHostKeys.accounts });
      void client.invalidateQueries({ queryKey: queryKeys.pulls });
    },
  });
}

/** What one commit of the pull request changed; read when the operator opens it. */
export function useCommitDiff(repoId: string, number: number, sha: string, enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: ['pull-requests', 'commit-diff', repoId, number, sha] as const,
    queryFn: () =>
      apiGet(`${pullPath(repoId, number)}/commits/${sha}/diff`, z.object({ data: prCommitDiffSchema })).then(
        (body) => body.data,
      ),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** Links a pull request of the Session's Repo, by its address, to the Session's pull requests. */
export function useLinkPullRequest(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (url: string) =>
      apiSend('POST', `/sessions/${sessionId}/linked-pull-requests`, { url }, z.object({ data: sessionSchema })).then(
        (body) => body.data,
      ),
    onSuccess: (session: Session) => {
      client.setQueryData<Session[]>(queryKeys.sessions, (list) =>
        list?.map((kept) => (kept.id === session.id ? session : kept)),
      );
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
    },
  });
}

/** What a chat link's hover card shows of the pull request it names; read when the card opens. */
export function usePullRequestPreview(url: string, enabled: boolean) {
  return useQuery({
    queryKey: prHostKeys.preview(url),
    queryFn: () =>
      apiGet(`/pull-request-preview?url=${encodeURIComponent(url)}`, z.object({ data: pullRequestPreviewSchema })).then(
        (body) => body.data,
      ),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}
