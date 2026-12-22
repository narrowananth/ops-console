import {
  type ConversationImport,
  pastWorkSchema,
  type WelcomeImport,
  welcomeImportResultSchema,
  welcomeStateSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';
import { sessionToken } from './session';

const WELCOME = ['welcome'] as const;
const PAST_WORK = ['welcome', 'past-work'] as const;

/** Whether Welcome is done, and whether the console holds nothing yet. */
export function useWelcomeState() {
  return useQuery({
    queryKey: WELCOME,
    queryFn: () => apiGet('/welcome', z.object({ data: welcomeStateSchema })).then((body) => body.data),
    enabled: sessionToken() !== null,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
}

/** The folders Claude Code and Codex worked in on this machine, with their past conversations. */
export function usePastWork() {
  return useQuery({
    queryKey: PAST_WORK,
    queryFn: () => apiGet('/welcome/past-work', z.object({ data: pastWorkSchema })).then((body) => body.data),
  });
}

export function useWelcomeImport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: WelcomeImport) =>
      apiSend('POST', '/welcome/import', input, z.object({ data: welcomeImportResultSchema })).then(
        (body) => body.data,
      ),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: PAST_WORK });
      void client.invalidateQueries({ queryKey: queryKeys.repos });
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
    },
  });
}

/** Marks Welcome done: a fresh console stops opening on it. */
export function useCompleteWelcome() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiSend('POST', '/welcome/complete', undefined, z.object({ data: welcomeStateSchema })).then((body) => body.data),
    onSuccess: (state) => client.setQueryData(WELCOME, state),
  });
}

/** Imports past conversations picked one by one, each as a Session in its folder's Repo. */
export function useConversationImport() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: ConversationImport) =>
      apiSend('POST', '/welcome/import-conversations', input, z.object({ data: welcomeImportResultSchema })).then(
        (body) => body.data,
      ),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: PAST_WORK });
      void client.invalidateQueries({ queryKey: queryKeys.repos });
      void client.invalidateQueries({ queryKey: queryKeys.sessions });
    },
  });
}
