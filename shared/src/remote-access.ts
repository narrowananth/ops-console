import { z } from 'zod';

/** Who other than this machine can reach the console (ADR 0003). */
export enum RemoteAccessMode {
  Off = 'off',
  Lan = 'lan',
  Tailscale = 'tailscale',
}

/** What a Paired device or a Script token may do. A Loopback client holds every Scope. */
export enum Scope {
  Read = 'read',
  Sessions = 'sessions',
  Terminal = 'terminal',
  Browser = 'browser',
  Connections = 'connections',
  Settings = 'settings',
  Accounts = 'accounts',
  Updates = 'updates',
  Diagnostics = 'diagnostics',
}

/** A named set of Scopes the pairing form and `--bundle` fill in. */
export enum ScopeBundle {
  ReadOnly = 'read_only',
  Standard = 'standard',
  Everything = 'everything',
}

export const SCOPE_BUNDLES: Record<ScopeBundle, readonly Scope[]> = {
  [ScopeBundle.ReadOnly]: [Scope.Read],
  [ScopeBundle.Standard]: [Scope.Read, Scope.Sessions, Scope.Terminal, Scope.Browser],
  [ScopeBundle.Everything]: Object.values(Scope),
};

/** The bundle a set of Scopes is exactly, or null for a hand-picked set. */
export function bundleOf(scopes: readonly Scope[]): ScopeBundle | null {
  const held = new Set([Scope.Read, ...scopes]);
  for (const [bundle, members] of Object.entries(SCOPE_BUNDLES) as [ScopeBundle, readonly Scope[]][]) {
    if (members.length === held.size && members.every((scope) => held.has(scope))) return bundle;
  }
  return null;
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

/** What paired: a browser, or another console making a Link to this one. */
export enum PairedDeviceKind {
  Browser = 'browser',
  Console = 'console',
}

/** A Pairing code lives this long. */
export const PAIRING_CODE_TTL_MS = 10 * 60_000;
/** A Device token unused this long expires. */
export const DEVICE_IDLE_EXPIRY_MS = 30 * 24 * 60 * 60_000;
/** A device waiting for approval waits this long, then its pairing is void. */
export const APPROVAL_WAIT_MS = 10 * 60_000;
/** A Socket ticket lives this long. */
export const SOCKET_TICKET_TTL_MS = 30_000;
/** A Sign-in code lives this long. */
export const SIGN_IN_CODE_TTL_MS = 60_000;
/** A Sign-in unused this long ends. */
export const SIGN_IN_IDLE_EXPIRY_MS = DEVICE_IDLE_EXPIRY_MS;
/** A Media ticket answers GETs of its path this long. */
export const MEDIA_TICKET_TTL_MS = 5 * 60_000;
/** The query parameter a Media ticket rides in. */
export const MEDIA_TICKET_PARAM = 'media_ticket';
/** A Script token lives at most this long. */
export const SCRIPT_TOKEN_MAX_DAYS = 365;
/** Every Script token starts so; a Device token or Sign-in token never does. */
export const SCRIPT_TOKEN_PREFIX = 'opsc_';

export const pairedDeviceSchema = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.enum(Scope)),
  route: z.enum(PairedDeviceRoute),
  kind: z.enum(PairedDeviceKind).default(PairedDeviceKind.Browser),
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
  /** The browser and OS it paired from, as "Safari on iOS"; null when its user agent named neither. */
  client: z.string().nullable(),
  /** Its token is bound to a Device key: a copy of the token alone is refused. */
  bound: z.boolean(),
});
export type PairedDevice = z.infer<typeof pairedDeviceSchema>;

/** The HTTPS port Tailscale Serve answers on unless the operator picks another. */
export const TAILSCALE_HTTPS_PORT_DEFAULT = 443;

export const remoteAccessSchema = z.object({
  mode: z.enum(RemoteAccessMode),
  port: z.number().int(),
  /** The HTTPS port Tailscale Serve publishes the Remote port on, in `tailscale` mode. */
  tailscale_port: z.number().int().default(TAILSCALE_HTTPS_PORT_DEFAULT),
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
    .nullable()
    .default(null),
  /** Null for a Paired device. */
  active_devices: z.number().int().nullable(),
  /** Devices waiting for approval; null for a Paired device. */
  pending_devices: z.number().int().nullable(),
  /** A device that pairs waits until it is approved on the console's machine. */
  require_approval: z.boolean(),
  /** The console's machine, as other devices name it: the Machine name the operator set, else its host name. */
  machine: z.string(),
  /** The Machine name the operator set; null names it by its host name. Null for a Paired device. */
  machine_name: z.string().nullable().default(null),
  /** The Paired device asking; null for a Loopback client. */
  device: pairedDeviceSchema.nullable(),
  /** The address Pairing code links use: the one the operator picked while it is listed, else the first. */
  pairing_address: z.string().nullable().default(null),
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

/** `PATCH /remote-access`: Require approval, the Pairing address, the Machine name (null goes back to the host name). */
export const patchRemoteAccessSchema = z
  .object({
    require_approval: z.boolean().optional(),
    /** One of `addresses`, or null to go back to the first. */
    pairing_address: z.string().max(300).nullable().optional(),
    machine_name: z.string().trim().min(1).max(64).nullable().optional(),
  })
  .refine(
    (body) =>
      body.require_approval !== undefined || body.pairing_address !== undefined || body.machine_name !== undefined,
    { message: 'name require_approval, pairing_address or machine_name' },
  );
export type PatchRemoteAccess = z.infer<typeof patchRemoteAccessSchema>;

export const createPairingCodeSchema = z.object({
  scopes: z.array(z.enum(Scope)),
  label: z.string().trim().min(1).max(100).optional(),
  /** The address its link uses, one of Remote access's addresses; the Pairing address when left out. */
  address: z.string().max(300).optional(),
});
export type CreatePairingCode = z.infer<typeof createPairingCodeSchema>;

/** A Pairing code not yet used, as the list shows it: never the link or the code, which only its maker saw. */
export const unusedPairingCodeSchema = z.object({
  id: z.string(),
  label: z.string().nullable(),
  scopes: z.array(z.enum(Scope)),
  address: z.string(),
  created_at: z.string(),
  expires_at: z.string(),
});
export type UnusedPairingCode = z.infer<typeof unusedPairingCodeSchema>;

export const pairingCodeSchema = unusedPairingCodeSchema.extend({
  code: z.string(),
  link: z.string(),
});
export type PairingCode = z.infer<typeof pairingCodeSchema>;

export const createPairingSchema = z.object({
  code: z.string().trim().min(1).max(200),
  name: z.string().trim().min(1).max(100),
  /** `console` when another console pairs to make a Link. */
  kind: z.enum(PairedDeviceKind).optional(),
});
export type CreatePairing = z.infer<typeof createPairingSchema>;

export const pairingSchema = z.object({ token: z.string(), device: pairedDeviceSchema });
export type Pairing = z.infer<typeof pairingSchema>;

export const socketTicketSchema = z.object({ ticket: z.string(), expires_at: z.string() });
export type SocketTicket = z.infer<typeof socketTicketSchema>;

/** A Sign-in: a browser on the console's machine signed in through `ops-console open`. */
export const signInSchema = z.object({
  id: z.string(),
  /** "Chrome on macOS", or null when the user agent named neither. */
  label: z.string().nullable(),
  created_at: z.string(),
  last_seen_at: z.string(),
  /** The browser asking. */
  current: z.boolean(),
  /** Bound to a Device key. */
  bound: z.boolean(),
});
export type SignIn = z.infer<typeof signInSchema>;

export const signInCodeMadeSchema = z.object({ code: z.string(), expires_at: z.string() });
export type SignInCodeMade = z.infer<typeof signInCodeMadeSchema>;

export const createSignInSchema = z.object({ code: z.string().trim().min(1).max(200) });
export const signInMadeSchema = z.object({ token: z.string(), sign_in: signInSchema });
export type SignInMade = z.infer<typeof signInMadeSchema>;

/** What Sign out all other devices ended. */
export const signOutsSchema = z.object({ devices: z.number().int(), sign_ins: z.number().int() });
export type SignOuts = z.infer<typeof signOutsSchema>;

export const scriptTokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.enum(Scope)),
  created_at: z.string(),
  expires_at: z.string(),
  last_used_at: z.string().nullable(),
  state: z.enum(['active', 'expired', 'revoked']),
});
export type ScriptToken = z.infer<typeof scriptTokenSchema>;

export const createScriptTokenSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(Scope)),
  ttl_days: z.number().int().min(1).max(SCRIPT_TOKEN_MAX_DAYS),
});
export type CreateScriptToken = z.infer<typeof createScriptTokenSchema>;

export const scriptTokenMadeSchema = z.object({ token: z.string(), script_token: scriptTokenSchema });
export type ScriptTokenMade = z.infer<typeof scriptTokenMadeSchema>;

export const createMediaTicketSchema = z.object({
  /** A GET path under `/api`, as `/api/sessions/s_1/outputs/clip.mp4`. */
  path: z
    .string()
    .max(2000)
    .regex(/^\/api\/[^?#]*$/, 'a path under /api, without a query'),
});
export const mediaTicketSchema = z.object({ ticket: z.string(), expires_at: z.string() });
export type MediaTicket = z.infer<typeof mediaTicketSchema>;

/** "Chrome on macOS" from a user agent, or null when it names neither a known browser nor a known OS. */
export function browserLabel(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /OPR\//.test(userAgent)
      ? 'Opera'
      : /Electron\//.test(userAgent)
        ? 'Desktop app'
        : /Firefox\//.test(userAgent)
          ? 'Firefox'
          : /Chrome\/|CriOS\//.test(userAgent)
            ? 'Chrome'
            : /Safari\//.test(userAgent)
              ? 'Safari'
              : null;
  const os = /iPhone|iPad|iPod/.test(userAgent)
    ? 'iOS'
    : /Android/.test(userAgent)
      ? 'Android'
      : /Mac OS X|Macintosh/.test(userAgent)
        ? 'macOS'
        : /Windows/.test(userAgent)
          ? 'Windows'
          : /CrOS/.test(userAgent)
            ? 'ChromeOS'
            : /Linux/.test(userAgent)
              ? 'Linux'
              : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os;
}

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

/** What happened to a Pairing code, for `pairing_code.changed`. */
export enum PairingCodeChange {
  Made = 'made',
  Used = 'used',
  Cancelled = 'cancelled',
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
