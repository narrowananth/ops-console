import {
  type CreatePairingCode,
  type PutRemoteAccess,
  pairedDeviceSchema,
  pairingCodeSchema,
  pairingSchema,
  remoteAccessSchema,
  Scope,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';
import { forgetDevice, keepDevice, remoteOrigin, sessionToken } from './session';

/** Remote access as this client sees it: the mode, the addresses, and on a Paired device the device itself. */
export function useRemoteAccess() {
  return useQuery({
    queryKey: queryKeys.remoteAccess,
    queryFn: () => apiGet('/remote-access', z.object({ data: remoteAccessSchema })).then((body) => body.data),
    enabled: sessionToken() !== null,
  });
}

/** Every Paired device, newest first. Loopback clients only. */
export function usePairedDevices(enabled = true) {
  return useQuery({
    queryKey: queryKeys.pairedDevices,
    queryFn: () => apiGet('/paired-devices', z.object({ data: z.array(pairedDeviceSchema) })).then((body) => body.data),
    enabled: enabled && !remoteOrigin(),
  });
}

/** Turns Remote access off, on for this network, or on through Tailscale. */
export function useSetRemoteAccess() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: PutRemoteAccess) =>
      apiSend('PUT', '/remote-access', input, z.object({ data: remoteAccessSchema })).then((body) => body.data),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.remoteAccess }),
  });
}

/** Makes a Pairing code; shown once, never listed again. */
export function useMakePairingCode() {
  return useMutation({
    mutationFn: (input: CreatePairingCode) =>
      apiSend('POST', '/pairing-codes', input, z.object({ data: pairingCodeSchema })).then((body) => body.data),
  });
}

/** Renames, revokes or removes a Paired device. */
export function usePairedDeviceAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: { kind: 'rename'; id: string; name: string } | { kind: 'end'; id: string }) =>
      action.kind === 'rename'
        ? apiSend('PATCH', `/paired-devices/${action.id}`, { name: action.name }, z.unknown())
        : apiSend('DELETE', `/paired-devices/${action.id}`, undefined, z.unknown()),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.pairedDevices });
      void client.invalidateQueries({ queryKey: queryKeys.remoteAccess });
    },
  });
}

/** Forget this console: a Paired device revokes its own Device token, then shows the Pair page. */
export function useForgetThisConsole() {
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/paired-devices/${id}`, undefined, z.unknown()),
    onSettled: () => {
      forgetDevice();
      window.location.assign('/pair');
    },
  });
}

/** Swaps a Pairing code for a Device token, kept in this browser. Needs no credential. */
export async function pair(code: string, name: string): Promise<void> {
  const body = await apiSend('POST', '/pairings', { code, name }, z.object({ data: pairingSchema }));
  keepDevice(body.data.token);
}

const EVERY_SCOPE = Object.values(Scope);

/**
 * What this client may do. A Loopback client holds every Scope; a Paired device holds the ones it paired with. Hiding
 * a control is a convenience: the daemon's 403 is the rule.
 */
export function useScopes(): { remote: boolean; holds: (scope: Scope) => boolean; machine: string | null } {
  const remote = remoteOrigin();
  const access = useRemoteAccess().data;
  const held = remote ? (access?.device?.scopes ?? [Scope.Read]) : EVERY_SCOPE;
  return { remote, holds: (scope) => held.includes(scope), machine: access?.machine ?? null };
}
