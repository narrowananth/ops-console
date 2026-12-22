import {
  type CreatePairingCode,
  type CreateScriptToken,
  type DesktopAppAction,
  desktopAppSchema,
  ErrorCode,
  type PairedDevice,
  PairedDeviceState,
  type PatchRemoteAccess,
  type PutRemoteAccess,
  pairedDeviceSchema,
  pairingCodeSchema,
  pairingSchema,
  type RemoteAccess,
  remoteAccessSchema,
  Scope,
  scriptTokenMadeSchema,
  scriptTokenSchema,
  signInSchema,
  signOutsSchema,
  tailscaleCheckSchema,
  unusedPairingCodeSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { ApiError, apiGet, apiSend } from './api';
import { queryKeys } from './queries';
import { bindingHeaders, forgetDevice, keepDevice, remoteOrigin, sessionToken } from './session';

/** How often a device waiting for approval asks whether it got in: it has no socket until then. */
const WAITING_POLL_MS = 2000;

/**
 * Remote access as this client sees it: the mode, the addresses, and on a Paired device the device itself. A device
 * waiting for approval reads it every 2 s to learn when it got in.
 */
export function useRemoteAccess() {
  return useQuery({
    queryKey: queryKeys.remoteAccess,
    queryFn: () => apiGet('/remote-access', z.object({ data: remoteAccessSchema })).then((body) => body.data),
    enabled: sessionToken() !== null,
    refetchInterval: (query) =>
      query.state.data?.device?.state === PairedDeviceState.Pending ? WAITING_POLL_MS : false,
    retry: (count, error) => !(error instanceof ApiError && error.code === ErrorCode.Unauthorized) && count < 3,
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
    onSuccess: (access: RemoteAccess) => client.setQueryData(queryKeys.remoteAccess, access),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.remoteAccess }),
  });
}

/** Whether Tailscale is installed, running and signed in on this machine; read while the setup card shows. */
export function useTailscaleCheck(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.tailscaleCheck,
    queryFn: () =>
      apiGet('/remote-access/tailscale', z.object({ data: tailscaleCheckSchema })).then((body) => body.data),
    enabled,
  });
}

/** Opens Tailscale's app on the console's Mac, where the operator signs in. */
export function useOpenTailscale() {
  return useMutation({ mutationFn: () => apiSend('POST', '/remote-access/tailscale/open', undefined, z.unknown()) });
}

/** Require approval for new devices, on or off. */
export function useSetRequireApproval() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: PatchRemoteAccess) =>
      apiSend('PATCH', '/remote-access', input, z.object({ data: remoteAccessSchema })).then((body) => body.data),
    onSuccess: (access: RemoteAccess) => client.setQueryData(queryKeys.remoteAccess, access),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.remoteAccess }),
  });
}

/** Makes a Pairing code; its link and code show once, and the Unused codes list shows the rest. */
export function useMakePairingCode() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreatePairingCode) =>
      apiSend('POST', '/pairing-codes', input, z.object({ data: pairingCodeSchema })).then((body) => body.data),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.pairingCodes }),
  });
}

/** Pairing codes not yet used, cancelled or expired. Loopback clients only. */
export function useUnusedPairingCodes() {
  return useQuery({
    queryKey: queryKeys.pairingCodes,
    queryFn: () =>
      apiGet('/pairing-codes', z.object({ data: z.array(unusedPairingCodeSchema) })).then((body) => body.data),
    enabled: !remoteOrigin(),
  });
}

export function useCancelPairingCode() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/pairing-codes/${encodeURIComponent(id)}`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.pairingCodes }),
  });
}

/** Browsers on this machine signed in through `ops-console open`. */
export function useSignIns() {
  return useQuery({
    queryKey: queryKeys.signIns,
    queryFn: () => apiGet('/sign-ins', z.object({ data: z.array(signInSchema) })).then((body) => body.data),
    enabled: !remoteOrigin(),
  });
}

export function useEndSignIn() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/sign-ins/${encodeURIComponent(id)}`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.signIns }),
  });
}

/** Sign out all other devices: every Paired device and every Sign-in but this browser's. */
export function useSignOutOthers() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiSend('POST', '/sign-outs', undefined, z.object({ data: signOutsSchema })).then((b) => b.data),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.signIns });
      void client.invalidateQueries({ queryKey: queryKeys.pairedDevices });
      void client.invalidateQueries({ queryKey: queryKeys.remoteAccess });
    },
  });
}

export function useScriptTokens() {
  return useQuery({
    queryKey: queryKeys.scriptTokens,
    queryFn: () => apiGet('/script-tokens', z.object({ data: z.array(scriptTokenSchema) })).then((body) => body.data),
    enabled: !remoteOrigin(),
  });
}

/** Issues a Script token; the token itself shows once. */
export function useIssueScriptToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateScriptToken) =>
      apiSend('POST', '/script-tokens', input, z.object({ data: scriptTokenMadeSchema })).then((body) => body.data),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.scriptTokens }),
  });
}

export function useRevokeScriptToken() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/script-tokens/${encodeURIComponent(id)}`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.scriptTokens }),
  });
}

/** The Desktop app on the console's machine as it last reported, or null when none reported lately. */
export function useDesktopApp() {
  return useQuery({
    queryKey: queryKeys.desktopApp,
    queryFn: () => apiGet('/desktop-app', z.object({ data: desktopAppSchema.nullable() })).then((body) => body.data),
    enabled: sessionToken() !== null,
  });
}

/** Asks the Desktop app on the console's machine to check, download or restart to update; it acts within 5 s. */
export function useAskDesktopApp() {
  return useMutation({
    mutationFn: (action: DesktopAppAction) => apiSend('POST', '/desktop-app/requests', { action }, z.unknown()),
  });
}

export type PairedDeviceAction =
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'approve'; id: string }
  | { kind: 'end'; id: string };

/** Renames, approves, denies, revokes or removes a Paired device. Denying a waiting one is ending it. */
export function usePairedDeviceAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: PairedDeviceAction) =>
      action.kind === 'rename'
        ? apiSend('PATCH', `/paired-devices/${action.id}`, { name: action.name }, z.unknown())
        : action.kind === 'approve'
          ? apiSend('POST', `/paired-devices/${action.id}/approve`, undefined, z.unknown())
          : apiSend('DELETE', `/paired-devices/${action.id}`, undefined, z.unknown()),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.pairedDevices });
      void client.invalidateQueries({ queryKey: queryKeys.remoteAccess });
    },
  });
}

/**
 * Forget this console, or Cancel while waiting for approval: a Paired device ends its own Device token, then shows the
 * Pair page.
 */
export function useForgetThisConsole() {
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/paired-devices/${id}`, undefined, z.unknown()),
    onSettled: () => {
      forgetDevice();
      window.location.assign('/pair');
    },
  });
}

/**
 * Swaps a Pairing code for a Device token, kept in this browser. Needs no credential. The device it answers is
 * `pending` when the console requires approval for new devices.
 */
export async function pair(code: string, name: string): Promise<PairedDevice> {
  const body = await apiSend('POST', '/pairings', { code, name }, z.object({ data: pairingSchema }), undefined, {
    // Where the page has WebCrypto, the Device token is bound to a new Device key, so a copy of it alone is refused.
    headers: await bindingHeaders('POST', '/api/pairings'),
  });
  keepDevice(body.data.token, body.data.device.bound);
  return body.data.device;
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
