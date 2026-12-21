import { z } from 'zod';

/**
 * The Managed policy file an administrator deploys for every user of a machine, as t3code's. Only its `limits.updates`
 * keys are read here (Update policy); the rest of the document belongs to the managed-policy feature and is let through.
 */
export function managedPolicyPath(platform: 'darwin' | 'linux' | 'win32'): string {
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

const policyDocumentSchema = z.looseObject({
  schemaVersion: z.literal(1),
  organization: z.string().trim().min(1),
  supportUrl: z.string().trim().min(1).optional(),
  limits: z.looseObject({ updates: updatesLimitSchema.optional() }).optional(),
});

/** What the Managed policy lets the updaters do. */
export type UpdatePolicy = {
  mode: UpdateMode;
  feedUrl: string | null;
  allowNightly: boolean;
  /** Who manages this machine; null when unmanaged or the policy cannot be read. */
  organization: string | null;
  /** Why updates are restricted, shown in place of update actions; null when unmanaged. */
  message: string | null;
};

export const UNMANAGED_UPDATE_POLICY: UpdatePolicy = {
  mode: UpdateMode.Auto,
  feedUrl: null,
  allowNightly: true,
  organization: null,
  message: null,
};

export function managedUpdatesMessage(organization: string): string {
  return `${organization} manages Ops Console updates.`;
}

export function managedNightlyDeniedMessage(organization: string): string {
  return `${managedUpdatesMessage(organization)} Only stable releases can be installed.`;
}

/**
 * The Update policy from the policy file's text: `null` text (no file) is unmanaged. A file that cannot be read or
 * parsed fails closed, as t3code's does: updates turn off and say why.
 */
export function updatePolicyFrom(text: string | null, path: string): UpdatePolicy {
  if (text === null) return UNMANAGED_UPDATE_POLICY;
  let parsed: z.infer<typeof policyDocumentSchema>;
  try {
    parsed = policyDocumentSchema.parse(JSON.parse(text));
  } catch (error) {
    const reason = error instanceof z.ZodError ? (error.issues[0]?.message ?? 'invalid') : 'not JSON';
    return unusablePolicy(path, reason);
  }
  const updates = parsed.limits?.updates;
  if (updates === undefined) return UNMANAGED_UPDATE_POLICY;
  return {
    mode: updates.mode,
    feedUrl: updates.feedUrl ?? null,
    allowNightly: updates.allowNightly ?? true,
    organization: parsed.organization,
    message: managedUpdatesMessage(parsed.organization),
  };
}

/** Updates off because the policy file exists and cannot be used. */
export function unusablePolicy(path: string, reason: string): UpdatePolicy {
  return {
    mode: UpdateMode.Off,
    feedUrl: null,
    allowNightly: false,
    organization: null,
    message: `Updates are off because Ops Console cannot use the managed policy at ${path} (${reason}). Contact your administrator.`,
  };
}
