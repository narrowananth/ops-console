import { z } from 'zod';
import { AccessMode } from './agents';
import { Scope } from './remote-access';

/** What kind of machine a console runs on, for the icon beside its Environment label. */
export enum MachineKind {
  Laptop = 'laptop',
  Desktop = 'desktop',
  Server = 'server',
  VirtualMachine = 'virtual_machine',
  Cloud = 'cloud',
  Wsl = 'wsl',
  Container = 'container',
}

/** What a console can do for another that links to it. */
export enum EnvironmentCapability {
  /** Starts a Delegated task in one of its Repos. */
  Delegation = 'delegation',
  /** Takes a Session moved here by a Machine handoff. */
  Handoff = 'handoff',
  /** Answers the Environment tools another console's agent forwards. */
  EnvironmentTools = 'environment_tools',
  /** Reaches consoles over SSH (any OS with an `ssh` client). */
  Ssh = 'ssh',
  /** Starts consoles inside WSL (Windows only). */
  Wsl = 'wsl',
}

/** This console, as another console or a client tells it apart from others. */
export const environmentSchema = z.object({
  /** Made once per data folder; the same across restarts and updates. */
  id: z.string(),
  /** The Environment label: the operator's name for it, or the machine's own computer name. */
  label: z.string(),
  /** The label the machine gives itself, used while the operator set none. */
  detected_label: z.string(),
  /** True when the operator named it. */
  label_set: z.boolean(),
  version: z.string(),
  platform: z.enum(['darwin', 'linux', 'win32']),
  machine_kind: z.enum(MachineKind),
  capabilities: z.array(z.enum(EnvironmentCapability)),
});
export type Environment = z.infer<typeof environmentSchema>;

export const patchEnvironmentSchema = z.object({
  /** Null goes back to the machine's own name. */
  label: z.string().trim().min(1).max(80).nullable(),
});
export type PatchEnvironment = z.infer<typeof patchEnvironmentSchema>;

/** How this console reaches a Linked environment. */
export enum LinkKind {
  /** Another console paired over Remote access, with a Link token. */
  Console = 'console',
  /** A console this one starts on another machine and reaches through an SSH tunnel. */
  Ssh = 'ssh',
  /** A console this one starts inside a WSL distribution on this Windows machine. */
  Wsl = 'wsl',
}

export enum LinkState {
  Connecting = 'connecting',
  Connected = 'connected',
  /** The other console let the link in only after approval there; it waits with its Verification code. */
  WaitingForApproval = 'waiting_for_approval',
  /** SSH asked for a password or passphrase: the operator answers it in the console. */
  NeedsPassword = 'needs_password',
  /** It answered before and does not now; the console tries again, backing off to a minute. */
  Disconnected = 'disconnected',
  /** The last try failed in a way trying again cannot fix, such as Ops Console missing there; the error says why. */
  Failed = 'failed',
}

export const consoleTargetSchema = z.object({
  kind: z.literal(LinkKind.Console),
  /** The other console's Remote access address, such as `https://devbox.example-tailnet.ts.net`. */
  url: z.url(),
});

/** An SSH host as `ssh` names it: an alias from `~/.ssh/config`, or a host name. */
export const sshHostSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[A-Za-z0-9._:%[\]-]+$/, 'a host name or ~/.ssh/config alias, without spaces or options');

export const sshLinkTargetSchema = z.object({
  kind: z.literal(LinkKind.Ssh),
  host: sshHostSchema,
  user: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]+$/)
    .max(64)
    .nullable()
    .default(null),
  port: z.number().int().min(1).max(65535).nullable().default(null),
  /** Install Ops Console there, at this console's version, when it is missing. */
  install: z.boolean().default(true),
});

export const wslTargetSchema = z.object({
  kind: z.literal(LinkKind.Wsl),
  distro: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9._-]+$/, 'a WSL distribution name'),
  install: z.boolean().default(true),
});

export const linkTargetSchema = z.discriminatedUnion('kind', [
  consoleTargetSchema,
  sshLinkTargetSchema,
  wslTargetSchema,
]);
export type EnvironmentLinkTarget = z.infer<typeof linkTargetSchema>;

export const linkedEnvironmentSchema = z.object({
  id: z.string(),
  kind: z.enum(LinkKind),
  /** The other console's Environment label, or the operator's own name for the link. */
  label: z.string(),
  target: linkTargetSchema,
  state: z.enum(LinkState),
  /** Why the last try failed; null while connected. */
  error: z.string().nullable(),
  /** The other console's Environment id; null before it first answered. */
  remote_id: z.string().nullable(),
  remote_version: z.string().nullable(),
  machine_kind: z.enum(MachineKind).nullable(),
  platform: z.enum(['darwin', 'linux', 'win32']).nullable(),
  capabilities: z.array(z.enum(EnvironmentCapability)),
  /** The other console runs another version than this one: the switcher offers to update it. */
  outdated: z.boolean(),
  /** What the link may do there: every Scope for SSH and WSL, the Pairing code's for a Console link. */
  scopes: z.array(z.enum(Scope)),
  /** The Verification code the other console shows while the link waits for approval there. */
  verification_code: z.string().nullable(),
  /** The prompt SSH showed, while it waits for a password or passphrase. */
  password_prompt: z.string().nullable(),
  /** Addresses a console link's host name resolved to, read in the background; empty for SSH and WSL. */
  addresses: z.array(z.string()),
  created_at: z.string(),
  last_connected_at: z.string().nullable(),
});
export type LinkedEnvironment = z.infer<typeof linkedEnvironmentSchema>;

/** `POST /environments`: link another console by its pairing link, or start one over SSH or in WSL. */
export const createLinkSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal(LinkKind.Console),
    /** The pairing link the other console made, `<address>/pair#code=<secret>`, or its address with `code`. */
    link: z.string().trim().min(1).max(2000),
    code: z.string().trim().min(1).max(200).optional(),
    label: z.string().trim().min(1).max(80).optional(),
  }),
  sshLinkTargetSchema.extend({ label: z.string().trim().min(1).max(80).optional() }),
  wslTargetSchema.extend({ label: z.string().trim().min(1).max(80).optional() }),
]);
export type CreateLink = z.infer<typeof createLinkSchema>;

export const renameLinkSchema = z.object({ label: z.string().trim().min(1).max(80) });

export const linkPasswordSchema = z.object({ password: z.string().min(1).max(4096) });

/** A host `~/.ssh/config` names, offered in the Add environment dialog. */
export const sshConfigHostSchema = z.object({
  alias: z.string(),
  hostname: z.string().nullable(),
  user: z.string().nullable(),
  port: z.number().int().nullable(),
});
export type SshConfigHost = z.infer<typeof sshConfigHostSchema>;

export const wslDistroSchema = z.object({ name: z.string(), default: z.boolean() });
export type WslDistro = z.infer<typeof wslDistroSchema>;

/** What can be added from this machine: SSH hosts from its config, WSL distributions on Windows. */
export const linkOptionsSchema = z.object({
  ssh: z.object({ available: z.boolean(), hosts: z.array(sshConfigHostSchema) }),
  wsl: z.object({ available: z.boolean(), distros: z.array(wslDistroSchema) }),
});
export type LinkOptions = z.infer<typeof linkOptionsSchema>;

/** The header a forwarded call carries: the calling Session's Access mode, which the other console does not exceed. */
export const ACCESS_LIMIT_HEADER = 'ops-console-access-limit';

const ACCESS_ORDER = [AccessMode.Supervised, AccessMode.AcceptEdits, AccessMode.Auto, AccessMode.Full];

/** The lower of two Access modes. */
export function lowerAccess(a: AccessMode, b: AccessMode): AccessMode {
  return ACCESS_ORDER.indexOf(a) <= ACCESS_ORDER.indexOf(b) ? a : b;
}

export function accessAbove(mode: AccessMode, limit: AccessMode): boolean {
  return ACCESS_ORDER.indexOf(mode) > ACCESS_ORDER.indexOf(limit);
}

/** `POST /delegations` on the console a task is delegated to. */
export const createDelegationSchema = z.object({
  /** The Repo there: its name, path or Git URL. */
  repo: z.string().trim().min(1).max(500),
  task: z.string().trim().min(1).max(100_000),
  /** Who asked, for the note the new Session opens with. */
  from: z.object({ environment: z.string().max(200), session: z.string().max(400) }),
});
export type CreateDelegation = z.infer<typeof createDelegationSchema>;

export const delegationSchema = z.object({
  session_id: z.string(),
  repo: z.string(),
  access_mode: z.enum(AccessMode),
});
export type Delegation = z.infer<typeof delegationSchema>;

export enum DelegatedTaskState {
  Working = 'working',
  /** Its Session there waits on a question or an Approval. */
  Waiting = 'waiting',
  Done = 'done',
  Failed = 'failed',
  /** Its environment was unlinked, or its Session there deleted. */
  Lost = 'lost',
}

export const delegatedTaskSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  environment_id: z.string(),
  environment_label: z.string(),
  remote_session_id: z.string(),
  repo: z.string(),
  task: z.string(),
  state: z.enum(DelegatedTaskState),
  /** The newest reply of its Session there. */
  last_reply: z.string().nullable(),
  /** What its Session there asks, while it waits. */
  question: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type DelegatedTask = z.infer<typeof delegatedTaskSchema>;

export enum LinkRequestState {
  Asked = 'asked',
  Linked = 'linked',
  Declined = 'declined',
}

/** A Link request: the agent asked the operator to link a machine; its card shows in the Session. */
export const linkRequestSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  reason: z.string(),
  kind: z.enum(LinkKind).nullable(),
  host: z.string().nullable(),
  state: z.enum(LinkRequestState),
  environment_id: z.string().nullable(),
  created_at: z.string(),
});
export type LinkRequest = z.infer<typeof linkRequestSchema>;

export const answerLinkRequestSchema = z.object({
  /** The environment linked for it; null declines. */
  environment_id: z.string().nullable(),
});

/** The Environment tools another console's agent may call here. */
export enum EnvironmentTool {
  ReadEnvironment = 'read_environment',
  ListRepos = 'list_repos',
  ListSessions = 'list_sessions',
  ReadSession = 'read_session',
  SendMessage = 'send_message',
  StopSession = 'stop_session',
}

/** The tools that change something there: a Link below every Scope reaches only the Sessions it delegated. */
export const WRITE_ENVIRONMENT_TOOLS: readonly EnvironmentTool[] = [
  EnvironmentTool.SendMessage,
  EnvironmentTool.StopSession,
];

export const environmentToolCallSchema = z.object({
  session_id: z.string().optional(),
  text: z.string().trim().min(1).max(100_000).optional(),
  /** `read_session`: the newest this many replies. */
  limit: z.number().int().min(1).max(50).optional(),
});
export type EnvironmentToolCall = z.infer<typeof environmentToolCallSchema>;

/** A Session as the Environment tools show it to another console's agent. */
export const environmentSessionSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** `working`, `waiting_input`, `waiting_approval`, `idle` or `failed`, as the Session's own state. */
  state: z.string(),
  repo: z.string().nullable(),
  access_mode: z.enum(AccessMode),
  /** Set when the Session's run ended done at least once since the call that started it. */
  replied: z.boolean(),
  /** Its newest agent replies, oldest first, cut to 4,000 characters each. */
  replies: z.array(z.string()),
  /** What it asks while it waits on the operator; null otherwise. */
  question: z.string().nullable(),
  last_active_at: z.string(),
});
export type EnvironmentSession = z.infer<typeof environmentSessionSchema>;

export const environmentRepoSchema = z.object({ name: z.string(), path: z.string(), remote: z.string().nullable() });

/** A Linked environment's forwarded calls running at once, per Link: the rest wait for a `rate_limited` retry. */
export const ENVIRONMENT_TOOL_CONCURRENCY = 4;

/** `POST /sessions/:id/machine-handoff`: move the Session to a Linked environment. */
export const machineHandoffSchema = z.object({ environment_id: z.string().min(1) });

export const machineHandoffResultSchema = z.object({
  environment_id: z.string(),
  remote_session_id: z.string(),
});
export type MachineHandoffResult = z.infer<typeof machineHandoffResultSchema>;

/** What a Machine handoff carries besides its git bundle, in the `ops-console-handoff` header as base64 JSON. */
export const handoffManifestSchema = z.object({
  /** The Repo's origin URL, by which the receiving console finds its own checkout. */
  origin: z.string().min(1),
  repo_name: z.string(),
  branch: z.string().min(1),
  /** The branch's commit in the bundle. */
  head: z.string().regex(/^[0-9a-f]{40,64}$/),
  /** A commit holding the uncommitted tree on top of `head`; null when the worktree was clean. */
  snapshot: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .nullable(),
  title: z.string(),
  /** The conversation so far, as a handoff the new Session opens with. */
  handoff: z.string(),
  from: z.string(),
  access_mode: z.enum(AccessMode),
});
export type HandoffManifest = z.infer<typeof handoffManifestSchema>;
export const HANDOFF_HEADER = 'ops-console-handoff';
/** The most a Machine handoff's bundle may weigh. */
export const HANDOFF_MAX_BYTES = 200 * 1024 * 1024;

/** A Guest link lives this long. */
export const GUEST_LINK_TTL_MS = 24 * 60 * 60_000;

export const guestShareSchema = z.object({
  id: z.string(),
  session_id: z.string(),
  /** The link to send: on the Remote port, with the Guest token in its fragment. Only in the answer that made it. */
  link: z.string().nullable(),
  created_at: z.string(),
  expires_at: z.string(),
  revoked: z.boolean(),
  pending_proposals: z.number().int(),
});
export type GuestShare = z.infer<typeof guestShareSchema>;

/** What a guest sees: the Session's title, state and turns, secrets masked. */
export const guestViewSchema = z.object({
  title: z.string(),
  working: z.boolean(),
  expires_at: z.string(),
  messages: z.array(
    z.object({
      id: z.string(),
      role: z.enum(['operator', 'agent']),
      at: z.string(),
      text: z.string(),
    }),
  ),
});
export type GuestView = z.infer<typeof guestViewSchema>;

/** Images a guest may attach to a proposal: checked by their first bytes, never by name. */
export const GUEST_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const GUEST_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
export const GUEST_ATTACHMENTS_MAX = 3;
/** Proposals waiting on one Guest link at most; a guest past it waits for the operator. */
export const GUEST_PENDING_MAX = 20;

export const createGuestProposalSchema = z.object({
  name: z.string().trim().min(1).max(60),
  text: z.string().trim().min(1).max(20_000),
  attachments: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(200),
        /** Base64 of the file's bytes. */
        data: z.string().max(Math.ceil((GUEST_ATTACHMENT_MAX_BYTES * 4) / 3) + 8),
      }),
    )
    .max(GUEST_ATTACHMENTS_MAX)
    .default([]),
});
export type CreateGuestProposal = z.infer<typeof createGuestProposalSchema>;

export enum GuestProposalState {
  Pending = 'pending',
  Sent = 'sent',
  Dismissed = 'dismissed',
}

export const guestProposalSchema = z.object({
  id: z.string(),
  share_id: z.string(),
  session_id: z.string(),
  name: z.string(),
  text: z.string(),
  attachments: z.array(z.object({ name: z.string(), type: z.string(), size: z.number().int() })),
  state: z.enum(GuestProposalState),
  created_at: z.string(),
});
export type GuestProposal = z.infer<typeof guestProposalSchema>;

/** The machine's editor links to a folder on a Linked environment: VS Code and its kin open it over SSH or WSL. */
export type RemoteOpenTarget = { editor: (typeof REMOTE_OPEN_EDITORS)[number]['editor']; label: string; url: string };

/** The editors remoteOpenTargets builds links for, in the order it lists them. */
export const REMOTE_OPEN_EDITORS = [
  { editor: 'vscode', label: 'VS Code', scheme: 'vscode' },
  { editor: 'cursor', label: 'Cursor', scheme: 'cursor' },
  { editor: 'windsurf', label: 'Windsurf', scheme: 'windsurf' },
] as const;

/**
 * Links that open `folder` on another machine in an editor on this one: Remote-SSH for an SSH host or a console reached
 * by host name, Remote-WSL for a WSL distribution. Empty when the folder is not absolute.
 */
export function remoteOpenTargets(
  where: { kind: 'ssh'; host: string; user?: string | null } | { kind: 'wsl'; distro: string },
  folder: string,
): RemoteOpenTarget[] {
  if (!folder.startsWith('/')) return [];
  const authority =
    where.kind === 'ssh'
      ? `ssh-remote+${encodeURIComponent(where.user ? `${where.user}@${where.host}` : where.host)}`
      : `wsl+${encodeURIComponent(where.distro)}`;
  const path = folder
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return REMOTE_OPEN_EDITORS.map(({ editor, label, scheme }) => ({
    editor,
    label,
    url: `${scheme}://vscode-remote/${authority}${path}`,
  }));
}

/** The line `ops-console __ssh-helper launch` ends with, over SSH or in WSL: its JSON follows the marker. */
export const LAUNCH_MARKER = 'OPS_CONSOLE_LAUNCH ';

/** Where an environment's API and sockets are reached through this console. */
export const environmentApiPrefix = (id: string): string => `/environments/${encodeURIComponent(id)}/proxy`;
export const environmentSocketPrefix = (id: string): string => `/environments/${encodeURIComponent(id)}/socket`;
