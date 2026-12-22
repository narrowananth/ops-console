import { z } from 'zod';
import { AccessMode, AGENT_NAME, Agent } from './agents';
import type { ConsolePlatform } from './platform-paths';
import { RemoteAccessMode, Scope } from './remote-access';

/**
 * The Managed policy an administrator deploys for every user of a machine (docs/specs/mcp-policy.md): a policy file, a
 * macOS configuration profile or Windows Group Policy. Read once when the daemon starts; a policy it cannot fully
 * enforce stops it.
 */
export function managedPolicyPath(platform: ConsolePlatform): string {
  switch (platform) {
    case 'darwin':
      return '/Library/Application Support/OpsConsole/policy.json';
    case 'win32':
      // Not ProgramData, where a user can create the folder first and own it.
      return 'C:\\Program Files\\OpsConsole\\policy.json';
    default:
      return '/etc/ops-console/policy.json';
  }
}

/** The preference domain a macOS configuration profile sets: the desktop app's id. */
export const POLICY_PROFILE_DOMAIN = 'dev.ops-console.desktop';
/** Where macOS puts an installed configuration profile's managed preferences. */
export const MACOS_MANAGED_PREFERENCES_PATH = `/Library/Managed Preferences/${POLICY_PROFILE_DOMAIN}.plist`;
/** The registry key Group Policy and Intune write the policy to. */
export const WINDOWS_POLICY_SUBKEY = 'SOFTWARE\\Policies\\OpsConsole';
export const WINDOWS_POLICY_KEY = `HKLM\\${WINDOWS_POLICY_SUBKEY}`;

export enum UpdateMode {
  /** The console, its CLI and the Desktop app update as the operator sets them. */
  Auto = 'auto',
  /** Updates are managed outside the console: nothing checks, downloads or installs. */
  Off = 'off',
}

const updatesLimitSchema = z.strictObject({
  mode: z.enum(UpdateMode),
  /** A mirror with GitHub's release layout: `latest*.yml` and the desktop installers at its root, each release's
   * archives and `checksums.txt` under `v<version>/`. HTTPS only. */
  feedUrl: z
    .url({ protocol: /^https$/ })
    .refine((url) => !/[?#]/.test(url), 'a feed URL takes no query or fragment')
    .optional(),
  /** `false` keeps every install on Stable. */
  allowNightly: z.boolean().optional(),
});

/** A variable name an agent's processes take, as Account settings allow. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * What an administrator pins on every account of one agent. `locked: true` replaces the account's own value and keeps
 * the operator from changing it; `locked: false` fills only what the operator left empty.
 */
const agentPinSchema = z.strictObject({
  locked: z.boolean(),
  program: z
    .string()
    .trim()
    .min(1)
    .refine((value) => value.startsWith('/') || /^[A-Za-z]:\\/.test(value), 'a Program is an absolute path')
    .optional(),
  launchArgs: z.string().trim().min(1).max(4000).optional(),
  environment: z
    .array(z.strictObject({ name: z.string().regex(VARIABLE_NAME, 'a variable name'), value: z.string() }))
    .optional(),
});
export type AgentPin = z.infer<typeof agentPinSchema>;

/** One setting an administrator manages, by its key or dot path in Settings. */
const managedSettingSchema = z.strictObject({ value: z.unknown(), locked: z.boolean() });

const limitsSchema = z.strictObject({
  /** The Access ceiling: the most any Session's Access mode may allow. */
  maxAccessMode: z.enum(AccessMode).optional(),
  agents: z
    .strictObject({
      /** Only these agents run; the others show as unavailable. */
      allowed: z.array(z.enum(Agent)).min(1).optional(),
      /** Program, Launch arguments and Environment pinned on every account of an agent. */
      accounts: z.partialRecord(z.enum(Agent), agentPinSchema).optional(),
    })
    .optional(),
  remoteAccess: z
    .strictObject({
      /** The Remote access modes allowed; empty keeps the console on this machine only. */
      modes: z.array(z.enum([RemoteAccessMode.Lan, RemoteAccessMode.Tailscale])).optional(),
      /** Every new device waits for approval, whatever the Remote access tab says. */
      requireApproval: z.literal(true).optional(),
      /** The most Scopes a Pairing code may grant; Read is always granted. */
      scopes: z.array(z.enum(Scope)).min(1).optional(),
    })
    .optional(),
  /** `false` closes `/mcp` to outside MCP clients and ends their sign-ins. */
  mcpClients: z.boolean().optional(),
  /** `false` turns OTLP export off, whatever the settings or environment say. */
  otlpExport: z.boolean().optional(),
  /** `false` keeps every Repo's `worktreeLayout` commands from running, approved or not. */
  worktreeLayoutCommands: z.boolean().optional(),
  updates: updatesLimitSchema.optional(),
});

/**
 * The policy document. Unknown keys are refused: a key this build does not know may be a restriction it cannot
 * enforce, and starting anyway would look managed without being managed.
 */
export const policyDocumentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  /** Shown as "Managed by <organization>". */
  organization: z.string().trim().min(1),
  supportUrl: z.url({ protocol: /^(https?|mailto)$/ }).optional(),
  settings: z.record(z.string().min(1), managedSettingSchema).optional(),
  limits: limitsSchema.optional(),
});
export type PolicyDocument = z.infer<typeof policyDocumentSchema>;

/** A policy as read: where it came from and what it says. */
export type LoadedPolicy = { source: string; document: PolicyDocument };

/** The policy at `path` cannot be enforced. The daemon does not start until an administrator fixes it. */
export class ManagedPolicyError extends Error {
  constructor(
    readonly path: string,
    readonly reason: string,
  ) {
    super(
      `Ops Console cannot use the managed policy at ${path}: ${reason}. It will not start until an administrator fixes this.`,
    );
    this.name = 'ManagedPolicyError';
  }
}

/** The policy from a parsed value; a value that does not match names the first problem and where it is. */
export function parsePolicyDocument(raw: unknown, path: string): PolicyDocument {
  const parsed = policyDocumentSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue && issue.path.length > 0 ? ` at ${issue.path.join('.')}` : '';
  const what =
    issue?.code === 'unrecognized_keys' ? `unknown key ${issue.keys.join(', ')}` : (issue?.message ?? 'invalid');
  throw new ManagedPolicyError(path, `it does not match the policy schema (${what}${where})`);
}

export function parsePolicyText(text: string, path: string): PolicyDocument {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ManagedPolicyError(path, 'it is not valid JSON');
  }
  return parsePolicyDocument(raw, path);
}

/**
 * A configuration profile's preferences as `plutil -convert json` prints them. Installed preferences hold the keys
 * directly; MCX-style profiles keep them under `Forced[0].mcx_preference_settings`. macOS adds `Payload*` and `_*`
 * keys beside the policy's own; no policy key starts with either.
 */
export function policyFromProfile(json: string, path: string): PolicyDocument {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new ManagedPolicyError(path, 'the profile cannot be read');
  }
  const own = withoutProfileKeys(raw);
  const forced = z
    .strictObject({ Forced: z.tuple([z.object({ mcx_preference_settings: z.unknown() })]) })
    .safeParse(own);
  return parsePolicyDocument(
    forced.success ? withoutProfileKeys(forced.data.Forced[0].mcx_preference_settings) : own,
    path,
  );
}

function withoutProfileKeys(value: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !key.startsWith('Payload') && !key.startsWith('_')),
  );
}

/** Each value the Group Policy template writes, and where it lands in the document. */
export const WINDOWS_POLICY_VALUES = {
  Organization: { type: 'string', path: ['organization'] },
  SupportUrl: { type: 'string', path: ['supportUrl'] },
  Settings: { type: 'json', path: ['settings'] },
  MaxAccessMode: { type: 'string', path: ['limits', 'maxAccessMode'] },
  AgentAccounts: { type: 'json', path: ['limits', 'agents', 'accounts'] },
  RequireApproval: { type: 'true', path: ['limits', 'remoteAccess', 'requireApproval'] },
  McpClients: { type: 'boolean', path: ['limits', 'mcpClients'] },
  OtlpExport: { type: 'boolean', path: ['limits', 'otlpExport'] },
  WorktreeLayoutCommands: { type: 'boolean', path: ['limits', 'worktreeLayoutCommands'] },
  UpdatesMode: { type: 'string', path: ['limits', 'updates', 'mode'] },
  UpdatesFeedUrl: { type: 'string', path: ['limits', 'updates', 'feedUrl'] },
  AllowNightly: { type: 'boolean', path: ['limits', 'updates', 'allowNightly'] },
} as const satisfies Record<string, { type: 'string' | 'json' | 'boolean' | 'true'; path: readonly string[] }>;

/** Subkeys of check boxes: each value set to 1 is one entry of the list at `path`. */
export const WINDOWS_POLICY_LISTS = {
  AllowedAgents: { path: ['limits', 'agents', 'allowed'], names: Object.values(Agent) as string[] },
  RemoteAccessModes: {
    path: ['limits', 'remoteAccess', 'modes'],
    names: [RemoteAccessMode.Lan, RemoteAccessMode.Tailscale] as string[],
  },
  PairingScopes: { path: ['limits', 'remoteAccess', 'scopes'], names: Object.values(Scope) as string[] },
} as const;

/** One registry value as `reg query` prints it. `key` is the list subkey it sits in, or "" for the policy key. */
export type RegistryValue = { key: string; name: string; type: string; data: string };

/**
 * The values `reg query <key> /s` prints, by subkey. Lines are `    <name>    <type>    <data>`; a key's own line
 * starts at the margin.
 */
export function parseRegQuery(stdout: string, root: string): RegistryValue[] {
  const values: RegistryValue[] = [];
  let key = '';
  const prefix = root.toUpperCase();
  for (const line of stdout.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    if (!line.startsWith(' ')) {
      const header = line.trim().replace(/^HKEY_LOCAL_MACHINE/i, 'HKLM');
      key = header.toUpperCase().startsWith(prefix) ? header.slice(prefix.length).replace(/^\\/, '') : '';
      continue;
    }
    const match = /^ {4}(.+?) {4}(REG_[A-Z_]+)(?: {4}(.*))?$/.exec(line);
    if (match) values.push({ key, name: match[1] ?? '', type: match[2] ?? '', data: match[3] ?? '' });
  }
  return values;
}

function setPath(target: Record<string, unknown>, path: readonly string[], value: unknown): void {
  let node = target;
  for (const segment of path.slice(0, -1)) {
    const next = node[segment];
    if (typeof next === 'object' && next !== null) node = next as Record<string, unknown>;
    else {
      const made: Record<string, unknown> = {};
      node[segment] = made;
      node = made;
    }
  }
  const last = path[path.length - 1];
  if (last !== undefined) node[last] = value;
}

function dword(value: RegistryValue): boolean | undefined {
  if (value.type !== 'REG_DWORD') return undefined;
  const number = Number.parseInt(value.data, value.data.startsWith('0x') ? 16 : 10);
  return number === 0 ? false : number === 1 ? true : undefined;
}

/**
 * The policy Group Policy wrote: a `Policy` string holding the whole document as JSON, or one value per template
 * control. Null when the key holds nothing that restricts.
 */
export function policyFromRegistry(values: readonly RegistryValue[], path: string): PolicyDocument | null {
  const refuse = (reason: string): never => {
    throw new ManagedPolicyError(path, reason);
  };
  const own = values.filter((value) => value.key === '');
  const json = own.find((value) => value.name.toLowerCase() === 'policy');
  if (json !== undefined) {
    if (values.length > 1) refuse('it holds both a Policy value and Group Policy settings; deploy the policy one way');
    if (json.type !== 'REG_SZ') refuse('its Policy value is not a string (REG_SZ)');
    return parsePolicyText(json.data, path);
  }
  const document: Record<string, unknown> = { schemaVersion: 1 };
  const canonical = new Map(Object.keys(WINDOWS_POLICY_VALUES).map((name) => [name.toLowerCase(), name]));
  for (const value of own) {
    const name = canonical.get(value.name.toLowerCase()) as keyof typeof WINDOWS_POLICY_VALUES | undefined;
    if (name === undefined) return refuse(`${value.name} is not an Ops Console policy value`);
    const field = WINDOWS_POLICY_VALUES[name];
    if (field.type === 'boolean' || field.type === 'true') {
      const flag = dword(value);
      if (flag === undefined) return refuse(`${name} must be a DWORD of 0 or 1`);
      if (field.type === 'true' && !flag) continue;
      setPath(document, field.path, flag);
      continue;
    }
    if (value.type !== 'REG_SZ') return refuse(`${name} must be a string (REG_SZ)`);
    // Group Policy writes an empty string for a box left blank.
    if (value.data === '') continue;
    if (field.type === 'string') {
      setPath(document, field.path, value.data);
      continue;
    }
    try {
      setPath(document, field.path, JSON.parse(value.data));
    } catch {
      return refuse(`${name} is not valid JSON`);
    }
  }
  const lists = new Map(Object.keys(WINDOWS_POLICY_LISTS).map((name) => [name.toLowerCase(), name]));
  const listed = new Map<string, string[]>();
  for (const value of values) {
    if (value.key === '') continue;
    const list = lists.get(value.key.toLowerCase()) as keyof typeof WINDOWS_POLICY_LISTS | undefined;
    if (list === undefined) return refuse(`${value.key} is not an Ops Console policy key`);
    const checked = dword(value);
    if (checked === undefined) return refuse(`${value.key}\\${value.name} must be a DWORD of 0 or 1`);
    const entries = listed.get(list) ?? [];
    listed.set(list, entries);
    const { names } = WINDOWS_POLICY_LISTS[list];
    if (checked) entries.push(names.find((one) => one.toLowerCase() === value.name.toLowerCase()) ?? value.name);
  }
  for (const [list, entries] of listed)
    setPath(document, WINDOWS_POLICY_LISTS[list as keyof typeof WINDOWS_POLICY_LISTS].path, entries);
  if (Object.keys(document).length === 1) return null;
  if (document.organization === undefined) {
    return refuse('set the Organization policy whenever another Ops Console policy is set');
  }
  return parsePolicyDocument(document, path);
}

/** What reading the policy needs from the machine; each consumer passes its own, so this file stays browser-safe. */
export type PolicyIo = {
  platform: ConsolePlatform;
  /** `OPS_CONSOLE_POLICY_FILE`: another policy file, and no profile or registry, for tests. */
  overrideFile: string | null;
  /** A file's text, null when it does not exist; throws when it exists and cannot be read. */
  readText(path: string): string | null;
  /** Runs a program by absolute path or name without a shell; null when it could not start or timed out. */
  run(command: string, args: string[]): { code: number; stdout: string; stderr: string } | null;
};

/**
 * The machine's policy from wherever an administrator put it: a configuration profile on macOS, the Policies registry
 * key on Windows, or the policy file. Two sources are refused, not merged, so what applies is never a mix nobody wrote.
 * Null when there is none; throws `ManagedPolicyError` when one cannot be used.
 */
export function readManagedPolicy(io: PolicyIo): LoadedPolicy | null {
  if (io.overrideFile !== null) return readPolicyFile(io, io.overrideFile);
  const file = readPolicyFile(io, managedPolicyPath(io.platform));
  const platform = readPlatformPolicy(io);
  if (file !== null && platform !== null) {
    throw new ManagedPolicyError(
      platform.source,
      `a policy file is also deployed at ${file.source}; deploy the policy one way`,
    );
  }
  return file ?? platform;
}

function readPolicyFile(io: PolicyIo, path: string): LoadedPolicy | null {
  let text: string | null;
  try {
    text = io.readText(path);
  } catch {
    throw new ManagedPolicyError(path, 'the file cannot be read');
  }
  return text === null ? null : { source: path, document: parsePolicyText(text, path) };
}

function readPlatformPolicy(io: PolicyIo): LoadedPolicy | null {
  if (io.platform === 'darwin') {
    const path = MACOS_MANAGED_PREFERENCES_PATH;
    let exists: boolean;
    try {
      exists = io.readText(path) !== null;
    } catch {
      throw new ManagedPolicyError(path, 'the profile cannot be read');
    }
    if (!exists) return null;
    // An absolute path: an earlier PATH entry could otherwise answer that there is no policy.
    const converted = io.run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path]);
    if (converted === null || converted.code !== 0) throw new ManagedPolicyError(path, 'the profile cannot be read');
    return { source: path, document: policyFromProfile(converted.stdout, path) };
  }
  if (io.platform === 'win32') {
    const answer = io.run('reg', ['query', WINDOWS_POLICY_KEY, '/s']);
    if (answer === null) throw new ManagedPolicyError(WINDOWS_POLICY_KEY, 'the registry cannot be read');
    if (answer.code !== 0) {
      if (/unable to find/i.test(answer.stderr + answer.stdout)) return null;
      throw new ManagedPolicyError(WINDOWS_POLICY_KEY, 'the registry cannot be read');
    }
    const document = policyFromRegistry(parseRegQuery(answer.stdout, WINDOWS_POLICY_KEY), WINDOWS_POLICY_KEY);
    return document === null ? null : { source: WINDOWS_POLICY_KEY, document };
  }
  return null;
}

/** What the Managed policy lets the updaters do. */
export type UpdatePolicy = {
  mode: UpdateMode;
  feedUrl: string | null;
  allowNightly: boolean;
  /** Who manages this machine; null when unmanaged or the policy cannot be read. */
  organization: string | null;
  /** The policy's `supportUrl`, for Get help. */
  supportUrl: string | null;
  /** Why updates are restricted, shown in place of update actions; null when unmanaged. */
  message: string | null;
};

export const UNMANAGED_UPDATE_POLICY: UpdatePolicy = {
  mode: UpdateMode.Auto,
  feedUrl: null,
  allowNightly: true,
  organization: null,
  supportUrl: null,
  message: null,
};

export function managedUpdatesMessage(organization: string): string {
  return `${organization} manages Ops Console updates.`;
}

export function managedNightlyDeniedMessage(organization: string): string {
  return `${managedUpdatesMessage(organization)} Only stable releases can be installed.`;
}

/** The Update policy a loaded policy sets; null (no policy) is unmanaged. */
export function updatePolicyOf(policy: LoadedPolicy | null): UpdatePolicy {
  if (policy === null) return UNMANAGED_UPDATE_POLICY;
  const updates = policy.document.limits?.updates;
  const who = { organization: policy.document.organization, supportUrl: policy.document.supportUrl ?? null };
  if (updates === undefined) return { ...UNMANAGED_UPDATE_POLICY, ...who };
  return {
    mode: updates.mode,
    feedUrl: updates.feedUrl ?? null,
    allowNightly: updates.allowNightly ?? true,
    ...who,
    message: managedUpdatesMessage(policy.document.organization),
  };
}

/**
 * The Update policy the CLI and the Desktop app apply, which go on running with a policy the daemon refuses: one that
 * cannot be used turns updates off and says why.
 */
export function updatePolicyFrom(io: PolicyIo): UpdatePolicy {
  try {
    return updatePolicyOf(readManagedPolicy(io));
  } catch (error) {
    if (error instanceof ManagedPolicyError) return unusablePolicy(error.path, error.reason);
    throw error;
  }
}

/** Updates off because the policy exists and cannot be used. */
export function unusablePolicy(path: string, reason: string): UpdatePolicy {
  return {
    mode: UpdateMode.Off,
    feedUrl: null,
    allowNightly: false,
    organization: null,
    supportUrl: null,
    message: `Updates are off because Ops Console cannot use the managed policy at ${path} (${reason}). Contact your administrator.`,
  };
}

/** Access modes from the one that asks most to the one that asks least (t3code `RUNTIME_MODE_RANK`). */
export const ACCESS_MODE_RANK: readonly AccessMode[] = [
  AccessMode.Supervised,
  AccessMode.AcceptEdits,
  AccessMode.Auto,
  AccessMode.Full,
];

/** What the pickers call each Access mode. */
export const ACCESS_MODE_LABEL: Record<AccessMode, string> = {
  [AccessMode.Supervised]: 'Supervised',
  [AccessMode.AcceptEdits]: 'Accept edits',
  [AccessMode.Auto]: 'Auto',
  [AccessMode.Full]: 'Full access',
};

/** Whether `mode` asks less than `ceiling` allows. */
export const aboveCeiling = (mode: AccessMode, ceiling: AccessMode): boolean =>
  ACCESS_MODE_RANK.indexOf(mode) > ACCESS_MODE_RANK.indexOf(ceiling);

/**
 * The Access ceiling: the Managed policy's `limits.maxAccessMode`, the most a Session's Access mode may allow. `null`
 * when there is none.
 */
export type AccessCeiling = { max: AccessMode; message: string } | null;

export function accessCeilingMessage(organization: string, max: AccessMode): string {
  return `${organization} limits Sessions to ${ACCESS_MODE_LABEL[max]}.`;
}

export function accessCeilingOf(policy: LoadedPolicy | null): AccessCeiling {
  const max = policy?.document.limits?.maxAccessMode;
  return policy === null || max === undefined
    ? null
    : { max, message: accessCeilingMessage(policy.document.organization, max) };
}

/** `GET /access-ceiling`: the Access ceiling the pickers grey out above; both null when there is none. */
export const accessCeilingViewSchema = z.object({
  max_access_mode: z.enum(AccessMode).nullable(),
  message: z.string().nullable(),
});

export type AccessCeilingView = z.infer<typeof accessCeilingViewSchema>;

/** The one shape a refusal takes: "Example Corp's policy does not allow outside MCP clients." */
export function policyDeniedMessage(organization: string, capability: string): string {
  return `${organization}'s policy does not allow ${capability}.`;
}

/** "Managed by Example Corp": a locked control's note. */
export function managedByMessage(organization: string): string {
  return `Managed by ${organization}`;
}

/** Whether `path` is locked itself, sits inside a locked setting, or holds one. */
export function isLockedSetting(locked: readonly string[], path: string): boolean {
  return locked.some((one) => one === path || one.startsWith(`${path}.`) || path.startsWith(`${one}.`));
}

/**
 * `GET /policy`: what clients learn about the Managed policy, enough to explain a locked control. No values: a feed
 * URL or an agent's environment stay on the server.
 */
export const policySummarySchema = z.object({
  managed: z.boolean(),
  organization: z.string().nullable(),
  support_url: z.string().nullable(),
  /** The file, profile or registry key the policy came from; null when unmanaged. */
  source: z.string().nullable(),
  /** The first 12 hex digits of the loaded document's SHA-256, to tell whether the daemon runs the installed policy. */
  fingerprint: z.string().nullable(),
  /** Keys and dot paths in Settings the operator and agents cannot change. */
  locked_settings: z.array(z.string()),
  limits: z.object({
    max_access_mode: z.enum(AccessMode).nullable(),
    /** Null: every agent. */
    allowed_agents: z.array(z.enum(Agent)).nullable(),
    /** Per agent, the Account settings fields the operator cannot change: `program`, `launch_args`, `variables.<NAME>`. */
    locked_account_fields: z.partialRecord(z.enum(Agent), z.array(z.string())),
    /** Null: every mode. */
    remote_access_modes: z.array(z.enum(RemoteAccessMode)).nullable(),
    require_approval: z.boolean(),
    /** Null: any Scope. */
    pairing_scopes: z.array(z.enum(Scope)).nullable(),
    mcp_clients: z.boolean(),
    otlp_export: z.boolean(),
    worktree_layout_commands: z.boolean(),
    updates: z.object({ mode: z.enum(UpdateMode), allow_nightly: z.boolean() }).nullable(),
  }),
});
export type PolicySummary = z.infer<typeof policySummarySchema>;

export const UNMANAGED_POLICY_SUMMARY: PolicySummary = {
  managed: false,
  organization: null,
  support_url: null,
  source: null,
  fingerprint: null,
  locked_settings: [],
  limits: {
    max_access_mode: null,
    allowed_agents: null,
    locked_account_fields: {},
    remote_access_modes: null,
    require_approval: false,
    pairing_scopes: null,
    mcp_clients: true,
    otlp_export: true,
    worktree_layout_commands: true,
    updates: null,
  },
};

/** The fields an agent's pin keeps the operator from changing. An unlocked pin only fills empty fields. */
export function lockedAccountFields(pin: AgentPin): string[] {
  if (!pin.locked) return [];
  return [
    ...(pin.program === undefined ? [] : ['program']),
    ...(pin.launchArgs === undefined ? [] : ['launch_args']),
    ...(pin.environment ?? []).map((variable) => `variables.${variable.name}`),
  ];
}

/** The summary of a loaded policy; `fingerprint` comes from the caller, which has a hash function. */
export function policySummaryOf(policy: LoadedPolicy | null, fingerprint: string | null): PolicySummary {
  if (policy === null) return UNMANAGED_POLICY_SUMMARY;
  const { document } = policy;
  const limits = document.limits ?? {};
  const locked: Partial<Record<Agent, string[]>> = {};
  for (const [agent, pin] of Object.entries(limits.agents?.accounts ?? {}) as [Agent, AgentPin][]) {
    const fields = lockedAccountFields(pin);
    if (fields.length > 0) locked[agent] = fields;
  }
  return {
    managed: true,
    organization: document.organization,
    support_url: document.supportUrl ?? null,
    source: policy.source,
    fingerprint,
    locked_settings: Object.entries(document.settings ?? {})
      .filter(([, entry]) => entry.locked)
      .map(([path]) => path),
    limits: {
      max_access_mode: limits.maxAccessMode ?? null,
      allowed_agents: limits.agents?.allowed ?? null,
      locked_account_fields: locked,
      remote_access_modes:
        limits.remoteAccess?.modes === undefined ? null : [RemoteAccessMode.Off, ...limits.remoteAccess.modes],
      require_approval: limits.remoteAccess?.requireApproval === true,
      pairing_scopes: limits.remoteAccess?.scopes ?? null,
      mcp_clients: limits.mcpClients !== false,
      otlp_export: limits.otlpExport !== false,
      worktree_layout_commands: limits.worktreeLayoutCommands !== false,
      updates:
        limits.updates === undefined
          ? null
          : { mode: limits.updates.mode, allow_nightly: limits.updates.allowNightly ?? true },
    },
  };
}

/** Why the policy keeps `agent` from running, as a picker greys it out; null when it may run. */
export function agentDeniedBy(summary: PolicySummary | undefined, agent: Agent): string | null {
  const allowed = summary?.limits.allowed_agents;
  if (!summary?.organization || allowed == null || allowed.includes(agent)) return null;
  return policyDeniedMessage(summary.organization, AGENT_NAME[agent]);
}

/** `POST /policy/check`: a draft policy's text, checked as the daemon would at start, managed settings included. */
export const policyCheckRequestSchema = z.object({ text: z.string().max(1_000_000) });
export const policyCheckResultSchema = z.object({
  ok: z.boolean(),
  /** Why the daemon would not start with it; null when it would. */
  reason: z.string().nullable(),
});
export type PolicyCheckResult = z.infer<typeof policyCheckResultSchema>;

/** `GET /policy/settings`: every Settings key a policy may manage, with its default. */
export const manageableSettingSchema = z.object({ key: z.string(), default: z.unknown() });
export type ManageableSetting = z.infer<typeof manageableSettingSchema>;

/**
 * `GET /sessions/:id/access-limits`: an Access mode the Session's agent's own settings turn off, as Claude's
 * `disableBypassPermissionsMode` turns off Full access, and why. The picker greys it out and a change to it is refused.
 */
export const accessModeLimitSchema = z.object({ mode: z.enum(AccessMode), reason: z.string() });
export type AccessModeLimit = z.infer<typeof accessModeLimitSchema>;
