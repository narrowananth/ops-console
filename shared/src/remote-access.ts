import { z } from 'zod';

/** Who other than this machine can reach the console (ADR 0003). */
export enum RemoteAccessMode {
  Off = 'off',
  Lan = 'lan',
  Tailscale = 'tailscale',
}

/** What a Paired device may do. A Loopback client holds every Scope. */
export enum Scope {
  Read = 'read',
  Sessions = 'sessions',
  Connections = 'connections',
  Terminal = 'terminal',
  Settings = 'settings',
}

export enum PairedDeviceState {
  /** Paired while approval is required, and not yet approved on the console's machine. */
  Pending = 'pending',
  Active = 'active',
  Expired = 'expired',
  Revoked = 'revoked',
}

/** How a Paired device reached the Remote port when it paired. */
export enum PairedDeviceRoute {
  Lan = 'lan',
  Tailscale = 'tailscale',
}

/** Where Tailscale Serve answers: `https://<MagicDNS name>`, with the port when it is not 443. */
export function tailscaleUrl(dnsName: string, httpsPort: number): string {
  return httpsPort === TAILSCALE_HTTPS_PORT_DEFAULT ? `https://${dnsName}` : `https://${dnsName}:${httpsPort}`;
}

/** A Pairing code lives this long. */
export const PAIRING_CODE_TTL_MS = 10 * 60_000;
/** A Device token unused this long expires. */
export const DEVICE_IDLE_EXPIRY_MS = 30 * 24 * 60 * 60_000;
/** A device waiting for approval waits this long, then its pairing is void. */
export const APPROVAL_WAIT_MS = 10 * 60_000;
/** A Socket ticket lives this long. */
export const SOCKET_TICKET_TTL_MS = 30_000;

export const pairedDeviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.enum(Scope)),
  route: z.enum(PairedDeviceRoute),
  state: z.enum(PairedDeviceState),
  created_at: z.string(),
  last_seen_at: z.string(),
  last_address: z.string().nullable(),
  /** Shown on the device and on the console's machine; the operator approves only when both show it. */
  verification_code: z.string(),
  /** When a pending device's wait ends; null once approved. */
  approval_expires_at: z.string().nullable(),
  /** When it was let in: on pairing, or on approval when the console requires it. Null while it waits. */
  approved_at: z.string().nullable(),
  /** True for the device asking. */
  current: z.boolean(),
});
export type PairedDevice = z.infer<typeof pairedDeviceSchema>;

/** The HTTPS port Tailscale Serve answers on unless the operator picks another. */
export const TAILSCALE_HTTPS_PORT_DEFAULT = 443;

export const remoteAccessSchema = z.object({
  mode: z.enum(RemoteAccessMode),
  port: z.number().int(),
  /** The HTTPS port Tailscale Serve publishes the Remote port on, in `tailscale` mode. */
  tailscale_port: z.number().int(),
  addresses: z.array(z.string()),
  /** Why the last change or start check failed, else null. */
  error: z.string().nullable(),
  /** Tailscale on the console's machine while Remote access is on and Tailscale runs; null otherwise. */
  tailnet: z
    .object({
      /** The exit node this machine routes through: LAN addresses may not reach it. Name null when unknown. */
      exit_node: z.object({ name: z.string().nullable(), online: z.boolean() }).nullable(),
      /** Tailscale SSH is on: the tailnet policy, not the console, decides who gets a shell here. */
      ssh: z.boolean(),
    })
    .nullable(),
  /** Null for a Paired device. */
  active_devices: z.number().int().nullable(),
  /** Devices waiting for approval; null for a Paired device. */
  pending_devices: z.number().int().nullable(),
  /** A device that pairs waits until it is approved on the console's machine. */
  require_approval: z.boolean(),
  /** The console's machine, as other devices name it. */
  machine: z.string(),
  /** The Paired device asking; null for a Loopback client. */
  device: pairedDeviceSchema.nullable(),
});
export type RemoteAccess = z.infer<typeof remoteAccessSchema>;

/** Where Tailscale stands on the console's machine, for the setup card on the Remote access tab. */
export enum TailscaleState {
  /** No `tailscale` CLI on the login PATH, nor in the app or Tailscale's usual folders. */
  Missing = 'missing',
  /** Installed, but its service or app is not running, or the CLI could not reach it. */
  Stopped = 'stopped',
  /** Running, but signed out, or waiting for the tailnet's admin to approve this machine. */
  SignedOut = 'signed_out',
  Running = 'running',
}

export const tailscaleCheckSchema = z.object({
  state: z.enum(TailscaleState),
  /** Why the CLI failed, when it gave no clearer state; null otherwise. */
  detail: z.string().nullable(),
  /** The console machine's OS, which decides how to start Tailscale and sign in. */
  platform: z.enum(['darwin', 'linux', 'win32']),
  /** This machine's MagicDNS name while Tailscale runs, for the address Tailscale HTTPS will have; null otherwise. */
  dns_name: z.string().nullable(),
});
export type TailscaleCheck = z.infer<typeof tailscaleCheckSchema>;

export const putRemoteAccessSchema = z.object({
  mode: z.enum(RemoteAccessMode),
  port: z.number().int().min(1).max(65535).optional(),
  /** The HTTPS port for Tailscale Serve; kept for the next time when another mode is set. */
  tailscale_port: z.number().int().min(1).max(65535).optional(),
});
export type PutRemoteAccess = z.infer<typeof putRemoteAccessSchema>;

export const patchRemoteAccessSchema = z.object({ require_approval: z.boolean() });
export type PatchRemoteAccess = z.infer<typeof patchRemoteAccessSchema>;

export const createPairingCodeSchema = z.object({
  scopes: z.array(z.enum(Scope)),
  label: z.string().trim().min(1).max(100).optional(),
});
export type CreatePairingCode = z.infer<typeof createPairingCodeSchema>;

export const pairingCodeSchema = z.object({
  code: z.string(),
  link: z.string(),
  expires_at: z.string(),
  scopes: z.array(z.enum(Scope)),
});
export type PairingCode = z.infer<typeof pairingCodeSchema>;

export const createPairingSchema = z.object({
  code: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(100),
});
export type CreatePairing = z.infer<typeof createPairingSchema>;

export const pairingSchema = z.object({ token: z.string(), device: pairedDeviceSchema });
export type Pairing = z.infer<typeof pairingSchema>;

export const socketTicketSchema = z.object({ ticket: z.string(), expires_at: z.string() });
export type SocketTicket = z.infer<typeof socketTicketSchema>;

export const renamePairedDeviceSchema = z.object({ name: z.string().trim().min(1).max(100) });
export type RenamePairedDevice = z.infer<typeof renamePairedDeviceSchema>;

/** What happened to a Paired device, for `paired_device.changed`. */
export enum PairedDeviceChange {
  Paired = 'paired',
  Requested = 'requested',
  Approved = 'approved',
  Denied = 'denied',
  Renamed = 'renamed',
  Revoked = 'revoked',
  Removed = 'removed',
}

/** A verification code as the operator may type it: any case, with or without the dash. */
export function normalizeVerificationCode(code: string): string {
  return code.toUpperCase().replace(/[^0-9A-Z]/g, '');
}

/** The devices an id or a verification code names. Two devices can show one code; a caller acts only on one match. */
export function devicesNamed(devices: readonly PairedDevice[], codeOrId: string): PairedDevice[] {
  const wanted = normalizeVerificationCode(codeOrId);
  return devices.filter(
    (device) =>
      device.id === codeOrId || (wanted !== '' && normalizeVerificationCode(device.verification_code) === wanted),
  );
}

/** Whether a browser's hostname names the machine it runs on. */
export function isLoopbackHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return bare === 'localhost' || bare === '::1' || /^127\.\d+\.\d+\.\d+$/.test(bare);
}

/**
 * The console's machine as a browser on another device names it: from the address it reached, so nothing reveals the
 * machine's own hostname. `devbox.example-tailnet.ts.net` gives `devbox`; an IP address stays as it is.
 */
export function machineFromHost(host: string): string {
  const bare = host.startsWith('[') ? host.slice(1, host.indexOf(']')) : host.replace(/:\d+$/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(bare) || bare.includes(':')) return bare;
  return bare.split('.')[0] || bare;
}
