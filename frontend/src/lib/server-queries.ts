import {
  type ConnectServerDatabase,
  type ContainerAction,
  type CreateServer,
  type CreateServerTerminal,
  connectionSchema,
  type EditConnection,
  type Server,
  type ServerRange,
  ServerTerminalKind,
  serverAdminSchema,
  serverDatabaseListSchema,
  serverHistorySchema,
  serverListSchema,
  serverSchema,
  serverTerminalListSchema,
  serverTerminalSchema,
  serverUpdateRunSchema,
  serverUpdatesSchema,
  serverWorkloadsSchema,
  type UpdateAction,
  UpdateRunState,
  type UpdateServer,
  type WorkloadAction,
} from '@ops-console/shared';
import { keepPreviousData, type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

const serverBody = z.object({ data: serverSchema });
const terminalBody = z.object({ data: serverTerminalSchema });
const connectionBody = z.object({ data: connectionSchema });
const workloadsBody = z.object({ data: serverWorkloadsSchema });
const adminBody = z.object({ data: serverAdminSchema });
const updatesBody = z.object({ data: serverUpdatesSchema });
const updateRunBody = z.object({ data: serverUpdateRunSchema.nullable() });

/** An open Server reads itself again this often. */
const CHECK_MS = 30_000;
/** The daemon keeps one reading of a Server's load a minute. */
const HISTORY_MS = 60_000;
/** How often a page reads an install that is under way, and looks for one the agent started. */
const RUN_MS = 3_000;
const RUN_IDLE_MS = 30_000;

const at = (id: string) => `/servers/${encodeURIComponent(id)}`;

/** Puts what the daemon answered about one Server into the list, which every page reads it from. */
function keep(client: QueryClient, server: Server): Server {
  client.setQueryData<Server[]>(queryKeys.servers, (list) =>
    list?.some((one) => one.id === server.id)
      ? list.map((one) => (one.id === server.id ? server : one))
      : [...(list ?? []), server],
  );
  return server;
}

export function useServers() {
  return useQuery({
    queryKey: queryKeys.servers,
    queryFn: () => apiGet('/servers', serverListSchema).then((body) => body.data),
  });
}

/** One check of the Server now, and one every 30 seconds while the page is on show. */
export function useServerChecks(id: string) {
  const client = useQueryClient();
  return useQuery({
    // Not under `servers`: a check refetches the list, and would then run itself again.
    queryKey: ['server-check', id],
    queryFn: async () => keep(client, (await apiSend('POST', `${at(id)}/checks`, undefined, serverBody)).data).id,
    refetchInterval: CHECK_MS,
    staleTime: 0,
    retry: false,
  });
}

/** A change to one Server whose answer is the Server as it is now. */
function useServerChange<T>(send: (input: T) => Promise<{ data: Server }>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (input: T) => keep(client, (await send(input)).data),
    // A refused action can still have moved the Server, such as one that turned out to be offline.
    onError: () => void client.invalidateQueries({ queryKey: queryKeys.servers }),
  });
}

export const useCreateServer = () =>
  useServerChange((body: CreateServer) => apiSend('POST', '/servers', body, serverBody));

export const useUpdateServer = (id: string) =>
  useServerChange((body: UpdateServer) => apiSend('PATCH', at(id), body, serverBody));

export const useTrustServer = () =>
  useServerChange(({ id, fingerprint }: { id: string; fingerprint: string }) =>
    apiSend('POST', `${at(id)}/trust`, { fingerprint }, serverBody),
  );

/** Restarts the machine itself. */
export const useRestartServer = (id: string) =>
  useServerChange<undefined>(() => apiSend('POST', `${at(id)}/restart`, undefined, serverBody));

/** Tries what takes an administrator, which `sudo` writes to the Server's log, so only a press of a button does. */
export function useServerAdmin(id: string) {
  return useMutation({
    mutationFn: () => apiGet(`${at(id)}/admin`, adminBody).then((body) => body.data),
  });
}

export const useContainerAction = (id: string) =>
  useServerChange(({ container, action }: { container: string; action: ContainerAction }) =>
    apiSend('POST', `${at(id)}/containers/${encodeURIComponent(container)}/actions`, { action }, serverBody),
  );

export function useDeleteServer(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('DELETE', at(id), undefined, z.unknown()),
    onSuccess: () =>
      client.setQueryData<Server[]>(queryKeys.servers, (list) => list?.filter((server) => server.id !== id)),
  });
}

/** Reading them asks the Server for each container's settings, so only the tab that shows them does. */
export function useServerDatabases(id: string) {
  return useQuery({
    queryKey: ['server-databases', id],
    queryFn: () => apiGet(`${at(id)}/databases`, serverDatabaseListSchema).then((body) => body.data),
    retry: false,
  });
}

export function useConnectDatabase(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: ConnectServerDatabase) =>
      apiSend('POST', `${at(id)}/connections`, body, connectionBody).then((answer) => answer.data),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.connections });
      void client.invalidateQueries({ queryKey: ['server-databases', id] });
    },
  });
}

/** Saves a change to a Connection once one read with it works, or as it is when `check` is off. */
export function useEditConnection(connectionId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: EditConnection) =>
      apiSend('PATCH', `/connections/${encodeURIComponent(connectionId)}`, body, connectionBody),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.connections });
      // The rows name the Connection that reaches each database.
      void client.invalidateQueries({ queryKey: ['server-databases'] });
    },
  });
}

/** Connects again and checks; the Connection's new status is the answer. */
export function useReconnect() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (connectionId: string) =>
      apiSend('POST', `/connections/${encodeURIComponent(connectionId)}/checks`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.connections }),
  });
}

export function useServerTerminals(id: string) {
  return useQuery({
    queryKey: queryKeys.serverTerminals(id),
    queryFn: () => apiGet(`${at(id)}/terminals`, serverTerminalListSchema).then((body) => body.data),
  });
}

export const openServerTerminal = (id: string, body: CreateServerTerminal) =>
  apiSend('POST', `${at(id)}/terminals`, body, terminalBody).then((answer) => answer.data);

export const closeServerTerminal = (terminalId: string) =>
  apiSend('DELETE', `/server-terminals/${encodeURIComponent(terminalId)}`, undefined, z.unknown());

/** What a Server's log viewer follows: a container, a service or a pod. */
export type LogTarget = Extract<CreateServerTerminal, { kind: typeof ServerTerminalKind.Logs }>['target'];

/** The terminal that follows a workload's log, open for as long as the caller is on show. */
export function useServerLogs(serverId: string, target: LogTarget) {
  const [terminal, setTerminal] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const open = useRef(async () => {});
  const key = JSON.stringify(target);
  useEffect(() => {
    let gone = false;
    let opened: string | null = null;
    // The Server reads for as long as the terminal is open, so one that opens after the caller left is closed at once.
    const close = (id: string) => void closeServerTerminal(id).catch(() => undefined);
    open.current = async () => {
      const logs = { kind: ServerTerminalKind.Logs, target: JSON.parse(key) as LogTarget } as const;
      const { id } = await openServerTerminal(serverId, logs);
      if (gone) return close(id);
      opened = id;
      setTerminal(id);
    };
    open.current().catch((error: Error) => !gone && setFailure(error.message));
    return () => {
      gone = true;
      if (opened !== null) close(opened);
    };
  }, [serverId, key]);
  // A log ends with its last viewer, so one whose socket was lost is opened anew.
  return { terminal, failure, reopen: () => open.current() };
}

/** The Server's load over a range. A new range keeps the old curves on show until its own arrive. */
export function useServerHistory(id: string, range: ServerRange) {
  return useQuery({
    queryKey: ['server-history', id, range],
    queryFn: () => apiGet(`${at(id)}/history?range=${range}`, serverHistorySchema).then((body) => body.data),
    placeholderData: keepPreviousData,
    refetchInterval: HISTORY_MS,
  });
}

const workloadsKey = (id: string) => ['server-workloads', id];

/** What the Server runs beside its containers. Reading it runs a script there, so only an open page does. */
export function useServerWorkloads(id: string, enabled: boolean) {
  return useQuery({
    queryKey: workloadsKey(id),
    queryFn: () => apiGet(`${at(id)}/workloads`, workloadsBody).then((body) => body.data),
    refetchInterval: HISTORY_MS,
    retry: false,
    enabled,
  });
}

export function useWorkloadAction(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: WorkloadAction) => apiSend('POST', `${at(id)}/workloads/actions`, action, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: workloadsKey(id) }),
  });
}

const updatesKey = (id: string) => ['server-updates', id];
const updateRunKey = (id: string) => ['server-update-run', id];

/**
 * What waits to be installed. Listing it can take a minute on macOS, so only the tab that shows it does: when it opens,
 * and when the Server is back.
 */
export function useServerUpdates(id: string, enabled: boolean) {
  return useQuery({
    queryKey: updatesKey(id),
    queryFn: () => apiGet(`${at(id)}/updates`, updatesBody).then((body) => body.data),
    staleTime: 0,
    retry: false,
    enabled,
  });
}

/** The last refresh or install, read again and again while it runs; what waits is listed anew when it ends. */
export function useServerUpdateRun(id: string, enabled: boolean) {
  const client = useQueryClient();
  const read = useQuery({
    queryKey: updateRunKey(id),
    queryFn: () => apiGet(`${at(id)}/updates/run`, updateRunBody).then((body) => body.data),
    refetchInterval: ({ state }) => (state.data?.state === UpdateRunState.Running ? RUN_MS : RUN_IDLE_MS),
    staleTime: 0,
    retry: false,
    enabled,
  });
  const running = read.data?.state === UpdateRunState.Running;
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current && !running) void client.invalidateQueries({ queryKey: updatesKey(id) });
    ran.current = running;
  }, [client, id, running]);
  return read;
}

export function useStartUpdate(id: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: UpdateAction) =>
      apiSend('POST', `${at(id)}/updates`, { action }, updateRunBody).then((body) => body.data),
    onSuccess: (run) => {
      client.setQueryData(updateRunKey(id), run);
      // A short one has ended already.
      if (run?.state !== UpdateRunState.Running) void client.invalidateQueries({ queryKey: updatesKey(id) });
    },
  });
}
