import {
  type CleanTranscript,
  type CreateTextGenerator,
  cleanedTranscriptSchema,
  type ListTextGeneratorModels,
  type PutRepoTextGeneration,
  type RegeneratedTitle,
  regeneratedTitleSchema,
  type TextGenerationSetting,
  textGenerationSchema,
  textGeneratorModelsSchema,
  textGeneratorSchema,
  type UpdateTextGenerator,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

const TEXT_GENERATION = ['text-generation'] as const;

/** The text generators, the one chosen and the writing style. */
export function useTextGeneration() {
  return useQuery({
    queryKey: TEXT_GENERATION,
    queryFn: () => apiGet('/text-generation', z.object({ data: textGenerationSchema })).then((body) => body.data),
  });
}

/** Chooses a generator, or Default, and sets the writing style. */
export function usePatchTextGeneration() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (setting: TextGenerationSetting) =>
      apiSend('PATCH', '/settings', { text_generation: setting }, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: TEXT_GENERATION }),
  });
}

/** Adds, changes or removes a generator; the list is read again after each. */
export function useTextGeneratorAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (
      action:
        | { kind: 'create'; input: CreateTextGenerator }
        | { kind: 'update'; id: string; input: UpdateTextGenerator }
        | { kind: 'remove'; id: string },
    ) =>
      action.kind === 'create'
        ? apiSend('POST', '/text-generation/generators', action.input, z.object({ data: textGeneratorSchema }))
        : action.kind === 'update'
          ? apiSend(
              'PATCH',
              `/text-generation/generators/${action.id}`,
              action.input,
              z.object({ data: textGeneratorSchema }),
            )
          : apiSend('DELETE', `/text-generation/generators/${action.id}`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: TEXT_GENERATION }),
  });
}

/** Replaces a Repo's own text generation settings; a null field inherits the console's. `null` resets them all. */
export function usePutRepoTextGeneration() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ repoId, input }: { repoId: string; input: PutRepoTextGeneration | null }) =>
      input === null
        ? apiSend('DELETE', `/text-generation/repos/${repoId}`, undefined, z.unknown())
        : apiSend('PUT', `/text-generation/repos/${repoId}`, input, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: TEXT_GENERATION }),
  });
}

/**
 * Regenerate title: the text generator writes the Session's title again from its whole conversation. The Session list
 * follows from the `session.updated` the daemon sends.
 */
export function useRegenerateTitle() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) =>
      apiSend('POST', `/sessions/${sessionId}/title/regenerate`, {}, z.object({ data: regeneratedTitleSchema })).then(
        (body): RegeneratedTitle => body.data,
      ),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}

/** Show models, Refresh and Test: the API's models, and with `test` the model that answered. */
export function useTextGeneratorModels() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: ListTextGeneratorModels) =>
      apiSend('POST', '/text-generation/models', input, z.object({ data: textGeneratorModelsSchema })).then(
        (body) => body.data,
      ),
    // A passed test clears the generator's last error.
    onSettled: () => void client.invalidateQueries({ queryKey: TEXT_GENERATION }),
  });
}

/** Tidies dictated text with the generator that writes titles; the cleaned text comes back. */
export function useCleanTranscript() {
  return useMutation({
    mutationFn: (input: CleanTranscript) =>
      apiSend('POST', '/text-generation/transcript-cleanup', input, z.object({ data: cleanedTranscriptSchema })).then(
        (body) => body.data.text,
      ),
  });
}
