import {
  type OpenVsxSort,
  openVsxThemeExtensionSchema,
  type PublishedThemeFile,
  type ThemeDefaultsInput,
  themeFileSchema,
  themesStateSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend, apiUpload } from './api';
import { useLiveEvent } from './live';

export const themeKeys = {
  state: ['themes'] as const,
  openVsx: (query: string, sort: OpenVsxSort) => ['themes', 'open-vsx', query, sort] as const,
};

const stateBody = z.object({ data: themesStateSchema });

/** The machine's Published themes and its Environment theme; `themes.changed` reads them again. */
export function useThemesState() {
  const client = useQueryClient();
  useLiveEvent((event) => {
    if (event.event === 'themes.changed') void client.invalidateQueries({ queryKey: themeKeys.state });
  });
  return useQuery({
    queryKey: themeKeys.state,
    queryFn: async () => (await apiGet('/themes', stateBody)).data,
  });
}

/** Every theme call answers with the new state, which goes straight into the cache. */
function useThemesMutation<Input>(send: (input: Input) => Promise<z.infer<typeof stateBody>>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: ({ data }) => client.setQueryData(themeKeys.state, data),
  });
}

export function usePublishTheme() {
  return useThemesMutation(({ id, file }: { id: string; file: PublishedThemeFile }) =>
    apiSend('PUT', `/themes/${encodeURIComponent(id)}`, file, stateBody),
  );
}

export function useUnpublishTheme() {
  return useThemesMutation((id: string) =>
    apiSend('DELETE', `/themes/${encodeURIComponent(id)}`, undefined, stateBody),
  );
}

export function useSetEnvironmentTheme() {
  return useThemesMutation((input: ThemeDefaultsInput) => apiSend('PUT', '/themes/defaults', input, stateBody));
}

export function useClearEnvironmentTheme() {
  return useThemesMutation((_: undefined) => apiSend('DELETE', '/themes/defaults', undefined, stateBody));
}

export function useSetThemeBackground() {
  return useThemesMutation(({ id, image }: { id: string; image: Blob }) =>
    apiUpload(`/themes/${encodeURIComponent(id)}/background`, image, stateBody, { method: 'PUT' }),
  );
}

export function useRemoveThemeBackground() {
  return useThemesMutation((id: string) =>
    apiSend('DELETE', `/themes/${encodeURIComponent(id)}/background`, undefined, stateBody),
  );
}

/** Open VSX's colour theme extensions with a licence the console can convert; an empty query is the most downloaded. */
export function useOpenVsxSearch(query: string, sort: OpenVsxSort, enabled: boolean) {
  return useQuery({
    queryKey: themeKeys.openVsx(query, sort),
    queryFn: async () =>
      (
        await apiGet(
          `/themes/open-vsx?query=${encodeURIComponent(query)}&sort=${sort}`,
          z.object({ data: z.array(openVsxThemeExtensionSchema) }),
        )
      ).data,
    enabled,
    staleTime: 5 * 60_000,
  });
}

/** Downloads an extension and converts its themes; the browser keeps the ones it imports. */
export function useImportOpenVsx() {
  return useMutation({
    mutationFn: async (id: string) =>
      (await apiSend('POST', '/themes/open-vsx/imports', { id }, z.object({ data: z.array(themeFileSchema) }))).data,
  });
}
