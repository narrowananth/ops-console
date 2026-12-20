import {
  type ConnectionTestResult,
  type ConnectionType,
  type ConnectionTypeState,
  type CreateConnection,
  connectionCheckSchema,
  connectionSchema,
  connectionTestResultSchema,
  connectionTypeListSchema,
  connectionTypeStateSchema,
  type UpdateConnection,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from '../lib/api';
import { queryKeys } from '../lib/queries';

/** Each Connection type's Server install state; `connection_type.install` over `/ws` patches it. */
export function useConnectionTypes() {
  return useQuery({
    queryKey: queryKeys.connectionTypes,
    queryFn: async () => (await apiGet('/connection-types', connectionTypeListSchema)).data,
  });
}

/** Puts one type's new install state in the list, as `connection_type.install` brings it. */
export function patchConnectionType(client: ReturnType<typeof useQueryClient>, state: ConnectionTypeState): void {
  client.setQueryData<ConnectionTypeState[]>(queryKeys.connectionTypes, (list) =>
    list?.map((one) => (one.id === state.id ? state : one)),
  );
}

/** Install: the daemon installs the type's server in the background and answers `installing` at once. */
export function useInstallServer() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (type: ConnectionType) =>
      apiSend('POST', `/connection-types/${type}/install`, undefined, z.object({ data: connectionTypeStateSchema })),
    onSuccess: (answer) => patchConnectionType(client, answer.data),
  });
}

function useConnectionMutation<V, R = unknown>(send: (variables: V) => Promise<R>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.connections }),
  });
}

export function useCreateConnection() {
  return useConnectionMutation((body: CreateConnection) =>
    apiSend('POST', '/connections', body, z.object({ data: connectionSchema })),
  );
}

export function useUpdateConnection() {
  return useConnectionMutation(({ id, body }: { id: string; body: UpdateConnection }) =>
    apiSend('PATCH', `/connections/${id}`, body, z.object({ data: connectionSchema })),
  );
}

export function useDeleteConnection() {
  return useConnectionMutation((id: string) => apiSend('DELETE', `/connections/${id}`, undefined, z.undefined()));
}

export function useCheckConnection() {
  return useConnectionMutation((id: string) =>
    apiSend('POST', `/connections/${id}/checks`, undefined, z.object({ data: connectionCheckSchema })),
  );
}

/** Tests an unsaved Connection; nothing is stored. */
export function useTestConnection() {
  return useMutation({
    mutationFn: (body: { type: ConnectionType; config: Record<string, unknown>; secret?: string }) =>
      apiSend('POST', '/connections/tests', body, z.object({ data: connectionTestResultSchema })).then(
        (response): ConnectionTestResult => response.data,
      ),
  });
}
