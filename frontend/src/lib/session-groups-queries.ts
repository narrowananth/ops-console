import {
  type CreateSessionGroup,
  type JoinGroup,
  type PatchSessionGroup,
  type Session,
  type SessionGroup,
  sessionGroupSchema,
  sessionSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

/** Read again on `session_group.changed` and on every `session.updated` (a Session that joined or left). */
export const SESSION_GROUPS = queryKeys.sessionGroups;

const listBody = z.object({
  data: z.array(sessionGroupSchema),
  meta: z.object({ enabled: z.boolean() }).passthrough(),
});

/** The Session groups in their order, and whether groups are on for this console. */
export function useSessionGroups() {
  return useQuery({
    queryKey: SESSION_GROUPS,
    queryFn: () =>
      apiGet('/session-groups', listBody).then((body) => ({ groups: body.data, enabled: body.meta.enabled })),
  });
}

/** Settings › Sessions: Session groups on or off for this console. */
export function useSetSessionGroupsEnabled() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => apiSend('PATCH', '/settings', { session_groups: { enabled } }, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: SESSION_GROUPS }),
  });
}

const groupBody = z.object({ data: sessionGroupSchema });
const sessionBody = z.object({ data: sessionSchema });

/** Every change to groups: the inbox and the groups are read again after. */
export function useSessionGroupActions() {
  const client = useQueryClient();
  const settled = () => {
    void client.invalidateQueries({ queryKey: SESSION_GROUPS });
    void client.invalidateQueries({ queryKey: queryKeys.sessions });
  };
  return {
    create: useMutation({
      mutationFn: (input: CreateSessionGroup): Promise<SessionGroup> =>
        apiSend('POST', '/session-groups', input, groupBody).then((body) => body.data),
      onSettled: settled,
    }),
    /** Add to group, Move to group, or a place in it. */
    join: useMutation({
      mutationFn: ({ sessionId, to }: { sessionId: string; to: JoinGroup }): Promise<Session> =>
        apiSend('PUT', `/sessions/${sessionId}/group`, to, sessionBody).then((body) => body.data),
      onSettled: settled,
    }),
    /** Remove from group. */
    leave: useMutation({
      mutationFn: (sessionId: string): Promise<Session> =>
        apiSend('DELETE', `/sessions/${sessionId}/group`, undefined, sessionBody).then((body) => body.data),
      onSettled: settled,
    }),
    /** Edit group, or move it among groups. */
    update: useMutation({
      mutationFn: ({ id, change }: { id: string; change: PatchSessionGroup }): Promise<SessionGroup> =>
        apiSend('PATCH', `/session-groups/${id}`, change, groupBody).then((body) => body.data),
      onSettled: settled,
    }),
    ungroup: useMutation({
      mutationFn: (id: string) => apiSend('DELETE', `/session-groups/${id}`, undefined, z.undefined()),
      onSettled: settled,
    }),
  };
}
