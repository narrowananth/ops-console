import { z } from 'zod';

/**
 * Background activity (docs/specs/service-health-and-doctor.md): how often the daemon fetches Git and checks agent
 * providers, and when it pauses that work for the machine's sake.
 */
export enum BackgroundProfile {
  Performance = 'performance',
  Balanced = 'balanced',
  BatterySaver = 'battery_saver',
}

/** The knobs a profile sets; Advanced overrides any of them. */
export const backgroundKnobsSchema = z.object({
  pause_when_locked: z.boolean(),
  pause_on_low_power: z.boolean(),
  pause_on_battery: z.boolean(),
  /** Leases from a browser that says it is low on battery do not count, so its tabs fetch nothing. */
  pause_on_client_low_power: z.boolean(),
  /** Seconds between background fetches of a Repo open in a visible tab; 0 turns them off. */
  git_fetch_interval_seconds: z.number().int().min(0).max(3600),
  /** Minutes between checks of the agents' sign-ins and usage; 0 turns the timed checks off. */
  provider_check_minutes: z.number().int().min(0).max(120),
  /** Seconds between readings of the machine's lock, power and battery while it is in use. */
  power_active_seconds: z.number().int().min(10).max(3600),
  /** Seconds between those readings while the machine is locked. */
  power_idle_seconds: z.number().int().min(30).max(7200),
});
export type BackgroundKnobs = z.infer<typeof backgroundKnobsSchema>;

export const BACKGROUND_PROFILES: Record<BackgroundProfile, BackgroundKnobs> = {
  [BackgroundProfile.Performance]: {
    pause_when_locked: true,
    pause_on_low_power: false,
    pause_on_battery: false,
    pause_on_client_low_power: false,
    git_fetch_interval_seconds: 15,
    provider_check_minutes: 1,
    power_active_seconds: 30,
    power_idle_seconds: 120,
  },
  [BackgroundProfile.Balanced]: {
    pause_when_locked: true,
    pause_on_low_power: true,
    pause_on_battery: false,
    pause_on_client_low_power: true,
    git_fetch_interval_seconds: 30,
    provider_check_minutes: 5,
    power_active_seconds: 30,
    power_idle_seconds: 300,
  },
  [BackgroundProfile.BatterySaver]: {
    pause_when_locked: true,
    pause_on_low_power: true,
    pause_on_battery: true,
    pause_on_client_low_power: true,
    git_fetch_interval_seconds: 0,
    provider_check_minutes: 15,
    power_active_seconds: 60,
    power_idle_seconds: 600,
  },
};

/** `PATCH /settings` key `background_activity`. A profile with no overrides is that preset; overrides make it Custom. */
export const BACKGROUND_ACTIVITY_SETTING = 'background_activity';

export const backgroundActivitySettingSchema = z.object({
  profile: z.enum(BackgroundProfile),
  overrides: backgroundKnobsSchema.partial(),
});
export type BackgroundActivitySetting = z.infer<typeof backgroundActivitySettingSchema>;

export const BACKGROUND_ACTIVITY_DEFAULT: BackgroundActivitySetting = {
  profile: BackgroundProfile.Balanced,
  overrides: {},
};

const KNOBS = Object.keys(backgroundKnobsSchema.shape) as (keyof BackgroundKnobs)[];

/** The knobs in force: the profile's, with each override that differs from it. */
export function resolveBackground(setting: BackgroundActivitySetting): BackgroundKnobs {
  return { ...BACKGROUND_PROFILES[setting.profile], ...setting.overrides };
}

/** Drops overrides equal to the profile's own value, so a setting that matches a preset reads as that preset. */
export function normalizeBackground(setting: BackgroundActivitySetting): BackgroundActivitySetting {
  const preset = BACKGROUND_PROFILES[setting.profile];
  const overrides: Partial<BackgroundKnobs> = {};
  for (const knob of KNOBS) {
    const value = setting.overrides[knob];
    if (value !== undefined && value !== preset[knob]) Object.assign(overrides, { [knob]: value });
  }
  return { profile: setting.profile, overrides };
}

/** Custom when any override remains. */
export const isCustomBackground = (setting: BackgroundActivitySetting) =>
  Object.keys(normalizeBackground(setting).overrides).length > 0;

/** The machine as the daemon last read it; null where this OS, or this reading, could not tell. */
export const hostPowerSchema = z.object({
  locked: z.boolean().nullable(),
  low_power: z.boolean().nullable(),
  on_battery: z.boolean().nullable(),
  read_at: z.string().nullable(),
});
export type HostPower = z.infer<typeof hostPowerSchema>;

export enum PauseReason {
  Locked = 'locked',
  LowPower = 'low_power',
  OnBattery = 'on_battery',
}

/** Why background work is paused now; empty when it runs. A reading this OS cannot make never pauses it. */
export function pauseReasons(knobs: BackgroundKnobs, power: HostPower): PauseReason[] {
  const reasons: PauseReason[] = [];
  if (knobs.pause_when_locked && power.locked === true) reasons.push(PauseReason.Locked);
  if (knobs.pause_on_low_power && power.low_power === true) reasons.push(PauseReason.LowPower);
  if (knobs.pause_on_battery && power.on_battery === true) reasons.push(PauseReason.OnBattery);
  return reasons;
}

/** `GET /background-activity`, and the `background_activity.changed` payload. */
export const backgroundActivitySchema = z.object({
  setting: backgroundActivitySettingSchema,
  /** The knobs in force. */
  knobs: backgroundKnobsSchema,
  custom: z.boolean(),
  power: hostPowerSchema,
  /** What this OS lets the daemon read. */
  detects: z.object({ locked: z.boolean(), low_power: z.boolean(), on_battery: z.boolean() }),
  paused: z.array(z.enum(PauseReason)),
  /** Repos fetched in the background now: open in a visible tab of some browser. */
  fetching_repo_ids: z.array(z.string()),
});
export type BackgroundActivity = z.infer<typeof backgroundActivitySchema>;

/** A browser tab's claim that it shows these Repos; it lapses unless renewed. */
export const LEASE_DEFAULT_TTL_MS = 45_000;
export const LEASE_MAX_TTL_MS = 120_000;
export const LEASE_MAX_SCOPES = 16;
/** How often a visible tab renews its lease, and the time to live it asks for. */
export const LEASE_RENEW_MS = 75_000;
export const LEASE_TTL_MS = 120_000;

/** `PUT /background-activity/leases/:client_id`. An empty `repo_ids` releases the lease. */
export const backgroundLeaseSchema = z.object({
  repo_ids: z.array(z.string().min(1)).max(LEASE_MAX_SCOPES),
  /** The tab is visible and was focused or used in the last minute. */
  foreground: z.boolean(),
  /** The browser runs on battery at 20% or less, as its Battery API tells. */
  low_power: z.boolean().optional(),
  ttl_ms: z.number().int().min(1000).max(LEASE_MAX_TTL_MS).optional(),
});
export type BackgroundLease = z.infer<typeof backgroundLeaseSchema>;

const FETCH_FAILURE_BASE_MS = 30_000;
const FETCH_FAILURE_MAX_MS = 15 * 60_000;
/** A Repo whose fetches find nothing new waits longer, up to this. */
export const FETCH_IDLE_MAX_MS = 5 * 60_000;

/** The wait before the next fetch after `failures` failures in a row: at least the interval, doubling from 30 s to 15 min. */
export function fetchFailureDelay(intervalMs: number, failures: number): number {
  return Math.max(intervalMs, Math.min(FETCH_FAILURE_BASE_MS * 2 ** (failures - 1), FETCH_FAILURE_MAX_MS));
}

/** The wait after `quiet` fetches in a row that changed nothing: the interval, doubling, up to 5 minutes. */
export function fetchIdleDelay(intervalMs: number, quiet: number): number {
  return Math.max(intervalMs, Math.min(intervalMs * 2 ** Math.min(quiet, 30), FETCH_IDLE_MAX_MS));
}
