import {
  type IssueTracker,
  issueTrackerSchema,
  type MessageSearch,
  messageSearchSchema,
  type ProjectSearch,
  projectSearchSchema,
  type Repo,
  repoSchema,
  type Session,
  sessionSchema,
} from '@ops-console/shared';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

/** Search the Repo's files: the lines of the Session's folder that hold `q`. */
export function useProjectSearch(sessionId: string | null, q: string) {
  const query = q.trim();
  return useQuery({
    queryKey: ['project-search', sessionId, query],
    enabled: sessionId !== null && query.length >= 2,
    staleTime: 5_000,
    placeholderData: keepPreviousData,
    queryFn: () =>
      apiGet(
        `/project-search?${new URLSearchParams({ session_id: sessionId ?? '', q: query })}`,
        z.object({ data: projectSearchSchema }),
      ).then((body): ProjectSearch => body.data),
  });
}

/** The palette's "In messages": Sessions whose messages hold `q`, once it has three characters. */
export function useMessageSearch(q: string) {
  const query = q.trim();
  return useQuery({
    queryKey: ['message-search', query],
    enabled: query.length >= 3,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
    queryFn: () =>
      apiGet(`/message-search?${new URLSearchParams({ q: query })}`, z.object({ data: messageSearchSchema })).then(
        (body): MessageSearch => body.data,
      ),
  });
}

/** Where Open issues goes for a Repo; null when the Repo names no tracker. */
export function useIssueTracker(repoId: string | null) {
  return useQuery({
    queryKey: ['issue-tracker', repoId],
    enabled: repoId !== null,
    staleTime: 60_000,
    queryFn: () =>
      apiGet(`/repos/${repoId}/issue-tracker`, z.object({ data: issueTrackerSchema.nullable() })).then(
        (body): IssueTracker | null => body.data,
      ),
  });
}

/** Sets a Repo's Issue tracker address; null works it out from the folder's `origin` again. */
export function useSetIssueTracker() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, url }: { id: string; url: string | null }) =>
      apiSend('PATCH', `/repos/${id}`, { issue_tracker_url: url }, z.object({ data: repoSchema })).then(
        (body): Repo => body.data,
      ),
    onSuccess: (repo) => {
      void client.invalidateQueries({ queryKey: queryKeys.repos });
      void client.invalidateQueries({ queryKey: ['issue-tracker', repo.id] });
    },
  });
}

/** Sets a new Session's model, as a prompt link asked; a model the daemon refuses leaves the default. */
export function useSetSessionModel() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, model }: { id: string; model: string }) =>
      apiSend('PATCH', `/sessions/${id}`, { model }, z.object({ data: sessionSchema })).then(
        (body): Session => body.data,
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}
