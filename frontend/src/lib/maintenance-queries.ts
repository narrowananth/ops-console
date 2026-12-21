import { KEEP_AWAKE_SETTING, type Maintenance, maintenanceSchema } from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';
import { sessionToken } from './session';

/** The daemon's machine: resource levels, Keep awake and the database. `maintenance.changed` keeps it current. */
export function useMaintenance() {
  return useQuery({
    queryKey: queryKeys.maintenance,
    queryFn: () => apiGet('/maintenance', z.object({ data: maintenanceSchema })).then((body) => body.data),
    enabled: sessionToken() !== null,
  });
}

/** Starts a reclaim; the answer already reads `reclaiming`. */
export function useReclaim() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiSend('POST', '/maintenance/reclaims', undefined, z.object({ data: maintenanceSchema })).then(
        (body) => body.data,
      ),
    onSuccess: (data) => {
      client.setQueryData(queryKeys.maintenance, data);
    },
  });
}

/** Turns Keep awake while agents work on or off. */
export function useSetKeepAwake() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (on: boolean) => apiSend('PATCH', '/settings', { [KEEP_AWAKE_SETTING]: on }, z.unknown()),
    onMutate: (on) => {
      client.setQueryData<Maintenance>(queryKeys.maintenance, (old) =>
        old ? { ...old, keep_awake: { ...old.keep_awake, on } } : old,
      );
    },
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.maintenance }),
  });
}
