import { type SecretCheckResult, secretCheckResultSchema, secretsOverviewSchema } from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';

const OVERVIEW = ['secrets'] as const;

/** Settings › Secrets: the Secret providers on the daemon's machine and the Keychain items that hold references. */
export function useSecrets() {
  return useQuery({
    queryKey: OVERVIEW,
    queryFn: () => apiGet('/secrets', z.object({ data: secretsOverviewSchema })).then((body) => body.data),
  });
}

/** Saves the 1Password account `op` reads from; empty for 1Password's default. */
export function useSaveOnePasswordAccount() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (account: string) => apiSend('PUT', '/secrets/onepassword-account', { account }, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: OVERVIEW }),
  });
}

/** A Secret check: whether a reference resolves, never the secret. */
export function useCheckSecret() {
  return useMutation({
    mutationFn: (reference: string): Promise<SecretCheckResult> =>
      apiSend('POST', '/secrets/checks', { reference }, z.object({ data: secretCheckResultSchema })).then(
        (body) => body.data,
      ),
  });
}
