import { z } from 'zod';
import { Agent } from './agents';
import { UpdateMode } from './managed-policy';
import { channelOfVersion, compareVersions, ReleaseChannel } from './release-channels';

/** Where the installed console stands against the newest release of its track. */
export enum UpdateStatus {
  /** `pnpm dev`: no release to compare with, nothing to install. */
  Dev = 'dev',
  /** The Managed policy turned updates off: nothing checks or installs. */
  Disabled = 'disabled',
  /** Not checked yet since the daemon started. */
  Unknown = 'unknown',
  UpToDate = 'up_to_date',
  Available = 'available',
  /** An update waits for the agent runs going to finish. */
  Waiting = 'waiting',
  /** Installing; the console restarts on the new version when it is done. */
  Updating = 'updating',
  /** The last install failed, or the new version did not start and the console went back; `error` says why. */
  Failed = 'failed',
}

const releaseSchema = z.object({
  version: z.string(),
  published_at: z.string().nullable(),
  /** The release page on GitHub, or the mirror's folder. */
  url: z.string(),
  /** The release notes, Markdown. */
  notes: z.string().nullable(),
});
export type Release = z.infer<typeof releaseSchema>;

/** What the Managed policy lets updates do on this machine (`limits.updates`). */
export const updatePolicyViewSchema = z.object({
  /** True when a policy file sets `limits.updates`, or cannot be used. */
  managed: z.boolean(),
  mode: z.enum(UpdateMode),
  allow_nightly: z.boolean(),
  /** The mirror updates come from instead of GitHub. */
  feed_url: z.string().nullable(),
  /** Shown in place of update actions; null when unmanaged. */
  message: z.string().nullable(),
  /** Who manages this machine, from the policy file, even when it leaves updates alone. */
  organization: z.string().nullable(),
  /** Where Get help goes. */
  support_url: z.string().nullable(),
});
export type UpdatePolicyView = z.infer<typeof updatePolicyViewSchema>;

export const updateStateSchema = z.object({
  current: z.string(),
  /** The track the running version is on. */
  channel: z.enum(ReleaseChannel),
  /** The newest release of `channel`. */
  latest: releaseSchema.nullable(),
  /** The newest release of each track, as the last checks found them; Update track reads the other one. */
  tracks: z.object({ stable: releaseSchema.nullable(), nightly: releaseSchema.nullable() }),
  status: z.enum(UpdateStatus),
  checked_at: z.string().nullable(),
  /** Why the last check or install failed. */
  error: z.string().nullable(),
  auto_update: z.boolean(),
  /** Agent runs going now; an automatic update waits for them. */
  runs_going: z.number().int(),
  /** Settings › General › Carry on runs after a restart: runs an update cuts off carry on after it. */
  continue_after_restart: z.boolean(),
  /** Set when this start is the first on a new version. */
  updated: z.object({ from: z.string(), at: z.string(), automatic: z.boolean() }).nullable(),
  /** Set when the last update did not start and the console went back to this version, its database restored. */
  rolled_back: z.object({ from: z.string(), to: z.string(), at: z.string(), reason: z.string() }).nullable(),
  policy: updatePolicyViewSchema,
});
export type UpdateState = z.infer<typeof updateStateSchema>;

export const updatesSettingSchema = z.object({ auto_update: z.boolean() });
export type UpdatesSetting = z.infer<typeof updatesSettingSchema>;

export enum UpdateWhen {
  /** Install at once, stopping the agent runs going; they carry on after the restart. */
  Now = 'now',
  /** Install once no agent run is going. */
  Idle = 'idle',
}

/** An exact version: `2.2.0` or `2.2.1-nightly.20261221.4`. */
export const exactVersionSchema = z.string().regex(/^\d+\.\d+\.\d+(?:-nightly\.\d{8}\.\d+)?$/, 'not an exact version');

export const installUpdateSchema = z.strictObject({
  when: z.enum(UpdateWhen),
  /** The track to install from; the running version's own by default. */
  channel: z.enum(ReleaseChannel).optional(),
  /** An exact version instead of the track's newest. */
  version: exactVersionSchema.optional(),
  /** Lets an older version replace this one, as moving from Nightly back to Stable needs. */
  allow_downgrade: z.boolean().optional(),
});
export type InstallUpdate = z.infer<typeof installUpdateSchema>;

export const checkUpdatesSchema = z.strictObject({
  /** Also reads this track's newest release, for Update track. */
  channel: z.enum(ReleaseChannel).optional(),
});

/** Why a stop was planned, recorded for the next start (`planned_restart`): an Update, `ops-console stop`, a signal. */
export enum PlannedRestartReason {
  Update = 'update',
  Stop = 'stop',
  Signal = 'signal',
}

export const plannedRestartSchema = z.object({ at: z.string(), reason: z.enum(PlannedRestartReason) });

/** How an agent's CLI was installed, which says how Update installs a newer one. */
export enum AgentCliInstall {
  Homebrew = 'homebrew',
  Npm = 'npm',
  Pnpm = 'pnpm',
  Bun = 'bun',
  Yarn = 'yarn',
  Volta = 'volta',
  /** The CLI's own updater: `claude update`, `cursor-agent update`. */
  Own = 'own',
  /** mise, Nix, MacPorts, Chocolatey, WinGet or a copy the console cannot place: updated by hand. */
  Manual = 'manual',
}

export enum AgentCliStatus {
  Missing = 'missing',
  UpToDate = 'up_to_date',
  Behind = 'behind',
  /** Installed, but no newer version could be read. */
  Unknown = 'unknown',
}

export enum AgentCliId {
  Claude = 'claude',
  Cursor = 'cursor-agent',
}

export const agentCliSchema = z.object({
  id: z.enum(AgentCliId),
  name: z.string(),
  agent: z.enum(Agent),
  /** The program found on the login PATH, after links; null when not installed. */
  path: z.string().nullable(),
  version: z.string().nullable(),
  latest: z.string().nullable(),
  status: z.enum(AgentCliStatus),
  install: z.enum(AgentCliInstall).nullable(),
  /** What Update runs, shown as it runs; null for a manual install. */
  command: z.string().nullable(),
  /** For a manual install: how to update it by hand. */
  manual: z.string().nullable(),
  /** What Remove runs, by how it was installed; null when the console cannot remove it (its own installer, manual). */
  remove_command: z.string().nullable(),
  updating: z.boolean(),
  /** The last Update's outcome. */
  last: z.object({ ok: z.boolean(), message: z.string(), at: z.string(), output: z.string() }).nullable(),
  /** Runs going on this agent: Update refuses while there are any. */
  runs_going: z.number().int(),
});
export type AgentCli = z.infer<typeof agentCliSchema>;

export const agentClisSchema = z.object({
  clis: z.array(agentCliSchema),
  /** Settings › About › Update agent CLIs automatically. */
  auto_update: z.boolean(),
  /** Check for newer agent CLIs: off, the console looks only when the operator asks. */
  update_checks: z.boolean(),
  checked_at: z.string().nullable(),
});
export type AgentClis = z.infer<typeof agentClisSchema>;

/** The Update agent CLIs automatically setting's key. Off by default, as t3code's. */
export const AGENT_CLI_AUTO_UPDATE = 'agent_cli_auto_update';
/** The Check for newer agent CLIs setting's key. On by default. */
export const AGENT_CLI_UPDATE_CHECKS = 'agent_cli_update_checks';

/** In the data folder: the copy of the database an update keeps until the new version answers, one at a time. */
export const DB_BACKUP_DIR = 'db-backup';
/** Beside a copy while its update is under way. */
export const RESTORE_PENDING = '.restore-pending';
/** In the data folder: what the rollback watcher did, for the old version to say on its next start. */
export const UPDATE_ROLLBACK_FILE = 'update-rollback.json';
/** How long the new version has to answer before the console goes back to the old one and the copy. */
export const UPDATE_GUARD_MS = 10 * 60_000;

/** The disk a full copy of the database needs, as t3code's: the file and its log, 5% more, and 256 MiB to spare. */
export function backupBytesNeeded(databaseBytes: number): number {
  return Math.ceil(databaseBytes * 1.05) + 256 * 1024 * 1024;
}

const gigabytes = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);

export function lowDiskMessage(needed: number, free: number): string {
  return `Not enough free disk space to back up the database before updating: ${gigabytes(needed)} GB needed, ${gigabytes(free)} GB free. Free up disk space and try again.`;
}

export function downgradeRefused(target: string, installed: string): string {
  return `ops-console ${target} is older than the installed ${installed}. Pass --allow-downgrade to install it anyway.`;
}

export function schemaRefused(target: string): string {
  return `This database has changes ops-console ${target} does not support yet; it stays on this release.`;
}

export function rolledBackMessage(rollback: { from: string; to: string; reason: string }): string {
  return `ops-console ${rollback.to} did not start (${rollback.reason}), so the console went back to ${rollback.from} and restored its database from before the update.`;
}

export const RELEASE_CHANNEL_LABEL: Record<ReleaseChannel, string> = {
  [ReleaseChannel.Stable]: 'Stable',
  [ReleaseChannel.Nightly]: 'Nightly',
};

/** What switching the Update track to `target` would move, and why it cannot when it cannot. */
export type TrackSwitchPlan = {
  /** The daemon installs `found` from `target`. */
  daemon: boolean;
  /** The Desktop app saves `target` and updates from it. */
  desktop: boolean;
  /** Still reading `target`'s newest build: confirm waits. */
  looking: boolean;
  /** Why confirming would do nothing or the wrong thing; null when it may go ahead. */
  blocked: string | null;
  /** Something the operator should know before confirming. */
  note: string | null;
};

/**
 * The plan for Settings › About's track switch. The daemon moves when it may update and runs another track; the build
 * it would install must be on `target` and, toward Nightly, newer than the running one. The Desktop app moves when it
 * keeps another track. With neither moving there is nothing to do.
 */
export function trackSwitchPlan(input: {
  target: ReleaseChannel;
  current: string;
  /** The track the daemon's version is on. */
  channel: ReleaseChannel;
  /** False for a development build or with updates off. */
  daemonUpdates: boolean;
  /** `target`'s newest build: undefined while it is read, null when there is none. */
  found: Release | null | undefined;
  /** The Desktop app's saved track; null in a browser. */
  desktopChannel: ReleaseChannel | null;
}): TrackSwitchPlan {
  const label = RELEASE_CHANNEL_LABEL[input.target];
  const daemon = input.daemonUpdates && input.channel !== input.target;
  const desktop = input.desktopChannel !== null && input.desktopChannel !== input.target;
  const plan: TrackSwitchPlan = { daemon, desktop, looking: false, blocked: null, note: null };
  if (!daemon && !desktop) return { ...plan, blocked: `Ops Console is already on ${label}.` };
  if (!daemon && input.channel !== input.target) {
    plan.note = `Only this app moves. The daemon does not update itself here and stays on ${input.current}.`;
  }
  if (!daemon) return plan;
  if (input.found === undefined) return { ...plan, looking: true };
  if (input.found === null) return { ...plan, blocked: `No ${label} build was found. Try again in a few minutes.` };
  if (channelOfVersion(input.found.version) !== input.target) {
    return { ...plan, blocked: `${input.found.version} is not a ${label} build. Try again in a few minutes.` };
  }
  if (input.target === ReleaseChannel.Nightly && compareVersions(input.found.version, input.current) <= 0) {
    return {
      ...plan,
      blocked: `The newest ${label} build, ${input.found.version}, is not newer than ${input.current}. Try again after the next one comes out.`,
    };
  }
  return plan;
}
