import {
  type CreatedClientToken,
  createdClientTokenSchema,
  mcpApprovalAnswerSchema,
  mcpApprovalRequestSchema,
  mcpClientListSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';
import { remoteOrigin } from './session';

/** Settings › MCP clients: the signed-in clients and Client tokens, the MCP URL, and whether the policy allows them. */
export function useMcpClients() {
  return useQuery({
    queryKey: queryKeys.mcpClients,
    queryFn: () => apiGet('/mcp-clients', mcpClientListSchema),
  });
}

/** Makes a Client token; the token is in this answer and nowhere else. */
export function useCreateClientToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (name: string): Promise<CreatedClientToken> =>
      apiSend('POST', '/mcp-clients/tokens', { name }, z.object({ data: createdClientTokenSchema })).then(
        (body) => body.data,
      ),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.mcpClients }),
  });
}

/** Revoke: the client's tokens stop working at once. */
export function useRevokeMcpClient() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/mcp-clients/${id}`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.mcpClients }),
  });
}

/** The sign-in the approval page shows. Loopback clients only: a Paired device is told to approve on the machine. */
export function useMcpApprovalRequest(id: string) {
  return useQuery({
    queryKey: queryKeys.mcpApprovalRequest(id),
    queryFn: () =>
      apiGet(`/mcp-clients/requests/${encodeURIComponent(id)}`, z.object({ data: mcpApprovalRequestSchema })).then(
        (body) => body.data,
      ),
    enabled: !remoteOrigin(),
    retry: false,
  });
}

/** Allow or Deny; answers where the page sends the browser back. */
export function useAnswerMcpApproval(id: string) {
  return useMutation({
    mutationFn: (answer: 'approve' | 'deny') =>
      apiSend(
        'POST',
        `/mcp-clients/requests/${encodeURIComponent(id)}/${answer}`,
        undefined,
        z.object({ data: mcpApprovalAnswerSchema }),
      ).then((body) => body.data.redirect_url),
  });
}
