import {
  type Issue,
  type IssueChange,
  type IssueComment,
  type IssueDetail,
  type IssueTemplate,
  type IssueTrackerAccount,
  type IssueTrackerKind,
  issueCommentSchema,
  issueDetailSchema,
  issueListSchema,
  issueLookupSchema,
  issueSchema,
  issueTemplateSchema,
  issueTrackerAccountSchema,
  type NewIssue,
  type SaveIssueTrackerAccount,
  type Session,
  type SessionIssue,
  sessionIssueSchema,
  sessionSchema,
  type WorkspaceMode,
} from '@ops-console/shared';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

/** What the Issues list shows: the state tab, the search, a label and whether only the operator's. */
export type IssueFilters = { state: 'open' | 'closed' | 'all'; q: string; label: string | null; mine: boolean };

const issueKeys = {
  all: ['issues'] as const,
  repo: (repoId: string) => ['issues', repoId] as const,
  list: (repoId: string, filters: IssueFilters) => ['issues', repoId, 'list', filters] as const,
  detail: (repoId: string, key: string) => ['issues', repoId, 'detail', key] as const,
  labels: (repoId: string) => ['issues', repoId, 'labels'] as const,
  templates: (repoId: string) => ['issues', repoId, 'templates'] as const,
  session: (sessionId: string) => ['session-issues', sessionId] as const,
  accounts: ['issue-tracker-accounts'] as const,
};

const path = (repoId: string, rest = '') => `/repos/${encodeURIComponent(repoId)}${rest}`;
const issuePath = (repoId: string, key: string, rest = '') => path(repoId, `/issues/${encodeURIComponent(key)}${rest}`);

type IssueListPage = z.infer<typeof issueListSchema>;

/** A Repo's issues on its tracker, a page at a time; the next page loads on asking. */
export function useIssues(repoId: string | null, filters: IssueFilters) {
  return useInfiniteQuery({
    queryKey: issueKeys.list(repoId ?? '', filters),
    enabled: repoId !== null,
    retry: false,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    initialPageParam: null as string | null,
    getNextPageParam: (page: IssueListPage) => page.meta.next_cursor,
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ state: filters.state });
      if (filters.q.trim() !== '') params.set('q', filters.q.trim());
      if (filters.label !== null) params.set('label', filters.label);
      if (filters.mine) params.set('mine', 'true');
      if (pageParam !== null) params.set('cursor', pageParam);
      return apiGet(path(repoId ?? '', `/issues?${params}`), issueListSchema).then((page): IssueListPage => page);
    },
  });
}

export function useIssue(repoId: string | null, key: string | null) {
  return useQuery({
    queryKey: issueKeys.detail(repoId ?? '', key ?? ''),
    enabled: repoId !== null && key !== null,
    retry: false,
    queryFn: () =>
      apiGet(issuePath(repoId ?? '', key ?? ''), z.object({ data: issueDetailSchema })).then(
        (body): IssueDetail => body.data,
      ),
  });
}

/** The Repo whose Jira, Linear or Shortcut tracker holds `ref` (`ENG-7`, `sc-12`), and the issue. */
export function lookupIssue(ref: string) {
  return apiGet(`/issues/lookup?${new URLSearchParams({ ref })}`, z.object({ data: issueLookupSchema })).then(
    (body) => body.data,
  );
}

/** The labels the Repo's tracker offers, for the filter and the label picker. */
export function useIssueLabels(repoId: string | null) {
  return useQuery({
    queryKey: issueKeys.labels(repoId ?? ''),
    enabled: repoId !== null,
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: () =>
      apiGet(path(repoId ?? '', '/issue-labels'), z.object({ data: z.array(z.string()) })).then((body) => body.data),
  });
}

/** The issue templates in the Repo's folder. */
export function useIssueTemplates(repoId: string | null) {
  return useQuery({
    queryKey: issueKeys.templates(repoId ?? ''),
    enabled: repoId !== null,
    staleTime: 60_000,
    queryFn: () =>
      apiGet(path(repoId ?? '', '/issue-templates'), z.object({ data: z.array(issueTemplateSchema) })).then(
        (body): IssueTemplate[] => body.data,
      ),
  });
}

export function useCreateIssue(repoId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: NewIssue) =>
      apiSend('POST', path(repoId, '/issues'), input, z.object({ data: issueSchema })).then((body): Issue => body.data),
    onSuccess: () => void client.invalidateQueries({ queryKey: issueKeys.repo(repoId) }),
  });
}

export function useUpdateIssue(repoId: string, key: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (change: IssueChange) =>
      apiSend('PATCH', issuePath(repoId, key), change, z.object({ data: issueSchema })).then(
        (body): Issue => body.data,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: issueKeys.repo(repoId) });
      void client.invalidateQueries({ queryKey: ['session-issues'] });
    },
  });
}

export function useCommentOnIssue(repoId: string, key: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: string) =>
      apiSend('POST', issuePath(repoId, key, '/comments'), { body }, z.object({ data: issueCommentSchema })).then(
        (answer): IssueComment => answer.data,
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: issueKeys.detail(repoId, key) }),
  });
}

/** A Session on a new branch that starts work on the issue, linked to it. */
export function useStartIssueSession(repoId: string, key: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { workspace_mode?: WorkspaceMode; prompt?: string }) =>
      apiSend('POST', issuePath(repoId, key, '/sessions'), input, z.object({ data: sessionSchema })).then(
        (body): Session => body.data,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
      void client.invalidateQueries({ queryKey: issueKeys.detail(repoId, key) });
    },
  });
}

/** The issues linked to a Session. */
export function useSessionIssues(sessionId: string, enabled = true) {
  return useQuery({
    queryKey: issueKeys.session(sessionId),
    enabled,
    queryFn: () =>
      apiGet(`/sessions/${sessionId}/issues`, z.object({ data: z.array(sessionIssueSchema) })).then(
        (body): SessionIssue[] => body.data,
      ),
  });
}

export function useLinkSessionIssue(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { repo_id: string; key: string }) =>
      apiSend('POST', `/sessions/${sessionId}/issues`, input, z.object({ data: z.array(sessionIssueSchema) })).then(
        (body): SessionIssue[] => body.data,
      ),
    onSuccess: (issues) => {
      client.setQueryData(issueKeys.session(sessionId), issues);
      void client.invalidateQueries({ queryKey: issueKeys.all });
    },
  });
}

export function useUnlinkSessionIssue(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { repo_id: string; key: string }) =>
      apiSend(
        'DELETE',
        `/sessions/${sessionId}/issues/${encodeURIComponent(input.repo_id)}/${encodeURIComponent(input.key)}`,
        undefined,
        z.unknown(),
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: issueKeys.session(sessionId) });
      void client.invalidateQueries({ queryKey: issueKeys.all });
    },
  });
}

/** The tracker sign-ins the console keeps a token for. */
export function useIssueTrackerAccounts() {
  return useQuery({
    queryKey: issueKeys.accounts,
    queryFn: () =>
      apiGet('/issue-tracker-accounts', z.object({ data: z.array(issueTrackerAccountSchema) })).then(
        (body): IssueTrackerAccount[] => body.data,
      ),
  });
}

export function useSaveIssueTrackerAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: SaveIssueTrackerAccount) =>
      apiSend('PUT', '/issue-tracker-accounts', input, z.object({ data: issueTrackerAccountSchema })).then(
        (body): IssueTrackerAccount => body.data,
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: issueKeys.accounts });
      void client.invalidateQueries({ queryKey: issueKeys.all });
    },
  });
}

export function useDeleteIssueTrackerAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { kind: IssueTrackerKind; account: string }) =>
      apiSend(
        'DELETE',
        `/issue-tracker-accounts/${input.kind}/${encodeURIComponent(input.account)}`,
        undefined,
        z.unknown(),
      ),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: issueKeys.accounts });
      void client.invalidateQueries({ queryKey: issueKeys.all });
    },
  });
}
