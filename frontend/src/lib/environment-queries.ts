import {
  type CreateLink,
  delegatedTaskSchema,
  environmentSchema,
  guestProposalSchema,
  guestShareSchema,
  type LinkedEnvironment,
  LinkState,
  linkedEnvironmentSchema,
  linkOptionsSchema,
  linkRequestSchema,
  machineHandoffResultSchema,
  updateStateSchema,
} from '@ops-console/shared';
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { localGet, localSend } from './api';
import { activeEnvironment } from './environment-target';
import { useLiveEvent } from './live';
import { remoteOrigin, sessionToken } from './session';

export const environmentKeys = {
  own: ['environment'] as const,
  links: ['environments'] as const,
  options: ['environments', 'options'] as const,
  delegated: (sessionId: string) => ['delegated-tasks', sessionId] as const,
  linkRequests: (sessionId: string) => ['link-requests', sessionId] as const,
  guestShares: (sessionId: string) => ['guest-shares', sessionId] as const,
  guestProposals: (sessionId: string) => ['guest-proposals', sessionId] as const,
};

/** Environments are a Loopback client's: a Paired device reaches one console and links nothing. */
const loopback = () => sessionToken() !== null && !remoteOrigin();

/**
 * While the tab shows a Linked environment its socket is that console's, so this console's link events do not reach
 * it: the list is read every few seconds instead.
 */
const SWITCHED_POLL_MS = 5000;
/** A link that is still coming up is read this often, for its state, code or password prompt. */
const SETTLING_POLL_MS = 2000;

const SETTLING: LinkState[] = [LinkState.Connecting, LinkState.WaitingForApproval, LinkState.NeedsPassword];

/** This console's Environment: its id, label, machine and version. */
export function useOwnEnvironment() {
  return useQuery({
    queryKey: environmentKeys.own,
    queryFn: () => localGet('/environment', z.object({ data: environmentSchema })).then((body) => body.data),
    enabled: loopback(),
  });
}

/** Every Linked environment, oldest first. */
export function useLinkedEnvironments() {
  return useQuery({
    queryKey: environmentKeys.links,
    queryFn: () =>
      localGet('/environments', z.object({ data: z.array(linkedEnvironmentSchema) })).then((body) => body.data),
    enabled: loopback(),
    refetchInterval: (query) =>
      activeEnvironment() !== null
        ? SWITCHED_POLL_MS
        : (query.state.data ?? []).some((link) => SETTLING.includes(link.state))
          ? SETTLING_POLL_MS
          : false,
  });
}

/** SSH hosts from `~/.ssh/config` and WSL distributions, for the Add environment dialog. */
export function useLinkOptions(enabled: boolean) {
  return useQuery({
    queryKey: environmentKeys.options,
    queryFn: () => localGet('/environments/options', z.object({ data: linkOptionsSchema })).then((body) => body.data),
    enabled: enabled && loopback(),
  });
}

const linkBody = z.object({ data: linkedEnvironmentSchema });

function putLink(client: QueryClient, link: LinkedEnvironment) {
  client.setQueryData<LinkedEnvironment[]>(environmentKeys.links, (list) =>
    list === undefined
      ? [link]
      : list.some((one) => one.id === link.id)
        ? list.map((one) => (one.id === link.id ? link : one))
        : [...list, link],
  );
}

/** Links another console by its pairing link, or starts one over SSH or in WSL. */
export function useCreateLink() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateLink) => localSend('POST', '/environments', input, linkBody).then((body) => body.data),
    onSuccess: (link) => putLink(client, link),
    onSettled: () => void client.invalidateQueries({ queryKey: environmentKeys.links }),
  });
}

export type LinkAction =
  | { id: string; action: 'reconnect' }
  | { id: string; action: 'unlink' }
  | { id: string; action: 'rename'; label: string }
  | { id: string; action: 'password'; password: string | null }
  | { id: string; action: 'update' };

/** Reconnects, renames, unlinks or updates a Linked environment, or answers the password SSH asks for. */
export function useLinkAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: LinkAction): Promise<unknown> => {
      const at = `/environments/${encodeURIComponent(input.id)}`;
      switch (input.action) {
        case 'reconnect':
          return localSend('POST', `${at}/reconnect`, undefined, linkBody);
        case 'unlink':
          return localSend('DELETE', at, undefined, z.unknown());
        case 'rename':
          return localSend('PATCH', at, { label: input.label }, linkBody);
        case 'password':
          return input.password === null
            ? localSend('DELETE', `${at}/password`, undefined, z.unknown())
            : localSend('POST', `${at}/password`, { password: input.password }, z.unknown());
        case 'update':
          return localSend('POST', `${at}/update`, undefined, z.object({ data: updateStateSchema }));
      }
    },
    onSettled: () => void client.invalidateQueries({ queryKey: environmentKeys.links }),
  });
}

/** Names this console, or gives it back the machine's own name with null. */
export function useRenameOwnEnvironment() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (label: string | null) =>
      localSend('PATCH', '/environment', { label }, z.object({ data: environmentSchema })).then((body) => body.data),
    onSuccess: (own) => client.setQueryData(environmentKeys.own, own),
  });
}

/** Keeps the environment lists and a Session's environment cards fresh from this console's socket. */
export function useEnvironmentEvents(): void {
  const client = useQueryClient();
  useLiveEvent((event) => {
    if (event.event === 'environment.changed') void client.invalidateQueries({ queryKey: environmentKeys.links });
    if (event.event === 'environment.renamed') void client.invalidateQueries({ queryKey: environmentKeys.own });
    if (event.event === 'link_request.changed') {
      void client.invalidateQueries({ queryKey: environmentKeys.linkRequests(event.data.session_id) });
    }
    if (event.event === 'delegated_task.changed') {
      void client.invalidateQueries({ queryKey: environmentKeys.delegated(event.data.session_id) });
    }
    if (event.event === 'guest_proposal.changed') {
      void client.invalidateQueries({ queryKey: environmentKeys.guestProposals(event.data.session_id) });
      void client.invalidateQueries({ queryKey: environmentKeys.guestShares(event.data.session_id) });
    }
  });
}

/** Whether a Session's environment cards apply: on this console, to a Loopback client. */
export const sessionEnvironmentsOn = () => loopback() && activeEnvironment() === null;

export function useDelegatedTasks(sessionId: string) {
  return useQuery({
    queryKey: environmentKeys.delegated(sessionId),
    queryFn: () =>
      localGet(
        `/sessions/${encodeURIComponent(sessionId)}/delegated-tasks`,
        z.object({ data: z.array(delegatedTaskSchema) }),
      ).then((body) => body.data),
    enabled: sessionEnvironmentsOn(),
  });
}

/** Replies to a Delegated task's question, or cancels it. */
export function useDelegatedTaskAction(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; reply: string } | { id: string; cancel: true }) =>
      'reply' in input
        ? localSend(
            'POST',
            `/delegated-tasks/${encodeURIComponent(input.id)}/reply`,
            { text: input.reply },
            z.unknown(),
          )
        : localSend('POST', `/delegated-tasks/${encodeURIComponent(input.id)}/cancel`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: environmentKeys.delegated(sessionId) }),
  });
}

export function useLinkRequests(sessionId: string) {
  return useQuery({
    queryKey: environmentKeys.linkRequests(sessionId),
    queryFn: () =>
      localGet(
        `/sessions/${encodeURIComponent(sessionId)}/link-requests`,
        z.object({ data: z.array(linkRequestSchema) }),
      ).then((body) => body.data),
    enabled: sessionEnvironmentsOn(),
  });
}

/** Answers a Link request with the environment linked for it, or declines it with null. */
export function useAnswerLinkRequest(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; environment_id: string | null }) =>
      localSend(
        'POST',
        `/link-requests/${encodeURIComponent(input.id)}`,
        { environment_id: input.environment_id },
        z.unknown(),
      ),
    onSettled: () => void client.invalidateQueries({ queryKey: environmentKeys.linkRequests(sessionId) }),
  });
}

/** Moves the Session, its branch and its uncommitted work to a Linked environment. */
export function useMachineHandoff(sessionId: string) {
  return useMutation({
    mutationFn: (environmentId: string) =>
      localSend(
        'POST',
        `/sessions/${encodeURIComponent(sessionId)}/machine-handoff`,
        { environment_id: environmentId },
        z.object({ data: machineHandoffResultSchema }),
      ).then((body) => body.data),
  });
}

export function useGuestShares(sessionId: string, enabled = true) {
  return useQuery({
    queryKey: environmentKeys.guestShares(sessionId),
    queryFn: () =>
      localGet(
        `/sessions/${encodeURIComponent(sessionId)}/guest-shares`,
        z.object({ data: z.array(guestShareSchema) }),
      ).then((body) => body.data),
    enabled: enabled && sessionEnvironmentsOn(),
  });
}

/** Makes a Guest link, or ends one. The link to send is only in the answer that made it. */
export function useGuestShareAction(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { create: true } | { revoke: string }) =>
      'create' in input
        ? localSend(
            'POST',
            `/sessions/${encodeURIComponent(sessionId)}/guest-shares`,
            undefined,
            z.object({ data: guestShareSchema }),
          ).then((body) => body.data)
        : localSend(
            'DELETE',
            `/guest-shares/${encodeURIComponent(input.revoke)}`,
            undefined,
            z.object({ data: guestShareSchema }),
          ).then((body) => body.data),
    onSettled: () => void client.invalidateQueries({ queryKey: environmentKeys.guestShares(sessionId) }),
  });
}

export function useGuestProposals(sessionId: string) {
  return useQuery({
    queryKey: environmentKeys.guestProposals(sessionId),
    queryFn: () =>
      localGet(
        `/sessions/${encodeURIComponent(sessionId)}/guest-proposals`,
        z.object({ data: z.array(guestProposalSchema) }),
      ).then((body) => body.data),
    enabled: sessionEnvironmentsOn(),
  });
}

/** Sends a guest's proposed message into the Session, or dismisses it. */
export function useGuestProposalAction(sessionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { id: string; action: 'send' | 'dismiss' }) =>
      localSend('POST', `/guest-proposals/${encodeURIComponent(input.id)}/${input.action}`, undefined, z.unknown()),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: environmentKeys.guestProposals(sessionId) });
      void client.invalidateQueries({ queryKey: environmentKeys.guestShares(sessionId) });
    },
  });
}
