import { z } from 'zod';

/** A simulator's or emulator's platform. */
export enum DevicePlatform {
  Ios = 'ios',
  Android = 'android',
}

/** Whether a device is running. */
export enum DeviceState {
  Booted = 'booted',
  Shutdown = 'shutdown',
  /** Starting or stopping, or a state the tool names that the console does not know. */
  Other = 'other',
}

/** Where devices come from: this machine, a Mac over SSH, Expo Simulators, or a Simlock pool. */
export enum DeviceSourceKind {
  Local = 'local',
  Ssh = 'ssh',
  Eas = 'eas',
  Simlock = 'simlock',
}

/** The id of this machine's devices, in a device's `source`. */
export const LOCAL_DEVICE_SOURCE = 'local';

export const deviceSchema = z.object({
  /** The simulator's UDID, the emulator's serial, or an AVD's name while it is off. */
  id: z.string(),
  name: z.string(),
  platform: z.enum(DevicePlatform),
  /** The OS it runs, such as `iOS 18.2`; null when the tool does not say. */
  runtime: z.string().nullable(),
  state: z.enum(DeviceState),
  /** `local`, or the id of the Device source it is on. */
  source: z.string(),
});
export type Device = z.infer<typeof deviceSchema>;

/** Settings › Devices: the Device hub lists and runs simulators; Agent device access gives agents the device tools. */
export const devicesSettingSchema = z.object({
  enabled: z.boolean(),
  agent_access: z.boolean(),
});
export type DevicesSetting = z.infer<typeof devicesSettingSchema>;
export const DEVICES_SETTING = 'devices';
export const DEVICES_DEFAULT: DevicesSetting = { enabled: false, agent_access: false };

const label = z.string().trim().min(1).max(80);

/** An SSH target: `host` or `user@host`, never starting with `-`, so it is never read as an option. */
export const sshTargetSchema = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .regex(/^[^\s-][^\s]*$/, 'An SSH target is a host or user@host, with no spaces, not starting with -');

export const sshDeviceSourceSchema = z.object({
  kind: z.literal(DeviceSourceKind.Ssh),
  label,
  target: sshTargetSchema,
  port: z.number().int().min(1).max(65_535).nullable().default(null),
  identity_file: z.string().trim().min(1).max(1024).nullable().default(null),
});

export const easDeviceSourceSchema = z
  .object({
    kind: z.literal(DeviceSourceKind.Eas),
    label,
    /** The Expo project sessions run under; null for the project the app config names. */
    app_id: z.string().trim().min(1).max(120).nullable().default(null),
    /** Expo Simulators allows sessions of at most 115 minutes, and bills until each one stops. */
    max_session_minutes: z.number().int().min(1).max(115).default(30),
    idle_minutes: z.number().int().min(1).max(60).default(10),
    max_sessions: z.number().int().min(1).max(20).default(2),
  })
  .refine((one) => one.idle_minutes < one.max_session_minutes, {
    message: 'Idle minutes must be fewer than session minutes',
    path: ['idle_minutes'],
  });

export const simlockDeviceSourceSchema = z.object({
  kind: z.literal(DeviceSourceKind.Simlock),
  label,
  /** The gateway's origin, such as `https://gateway.example.com:4700`. */
  gateway_url: z
    .string()
    .trim()
    .regex(/^https?:\/\/[^\s/]+\/?$/, 'The gateway is an http(s) origin, such as https://gateway.example.com:4700'),
  max_leases: z.number().int().min(1).max(20).default(2),
  max_lease_minutes: z.number().int().min(5).max(240).default(60),
});

/** A Device source's settings, as the operator saves them; its token is in the Keychain (ADR 0004). */
export const deviceSourceConfigSchema = z.discriminatedUnion('kind', [
  sshDeviceSourceSchema,
  easDeviceSourceSchema,
  simlockDeviceSourceSchema,
]);
export type DeviceSourceConfig = z.infer<typeof deviceSourceConfigSchema>;

/** `POST /devices/sources` and `PUT /devices/sources/:id`: `token` is Expo's access token or Simlock's agent token. */
export const deviceSourceInputSchema = z.object({
  source: deviceSourceConfigSchema,
  /** A new token; left out keeps the one saved, `''` removes it. */
  token: z.string().trim().max(4096).optional(),
});
export type DeviceSourceInput = z.infer<typeof deviceSourceInputSchema>;

/** The last check of a source: whether it answered, and what it said. */
export const deviceSourceCheckSchema = z.object({
  ok: z.boolean(),
  /** What the source said: `3 devices`, `Signed in as ada`, or why it failed. */
  detail: z.string(),
  at: z.string(),
});
export type DeviceSourceCheck = z.infer<typeof deviceSourceCheckSchema>;

/** A saved Device source with its id, whether it has a token, and its last check. */
export const deviceSourceSchema = z.object({
  id: z.string(),
  config: deviceSourceConfigSchema,
  has_token: z.boolean(),
  check: deviceSourceCheckSchema.nullable(),
});
export type DeviceSource = z.infer<typeof deviceSourceSchema>;

/** A device tool on this machine: its version, or null when it is not installed. */
export const deviceToolSchema = z.object({
  id: z.enum(['simctl', 'adb', 'emulator']),
  name: z.string(),
  version: z.string().nullable(),
});
export type DeviceTool = z.infer<typeof deviceToolSchema>;

/** `GET /devices`: the switches, this machine's tools and devices, and the saved sources. */
export const devicesViewSchema = z.object({
  setting: devicesSettingSchema,
  tools: z.array(deviceToolSchema),
  local: z.object({
    /** Null while the Device hub is off. */
    devices: z.array(deviceSchema).nullable(),
    platforms: z.array(z.enum(DevicePlatform)),
    /** Why a list could not be read, such as a tool that failed. */
    error: z.string().nullable(),
  }),
  sources: z.array(deviceSourceSchema),
});
export type DevicesView = z.infer<typeof devicesViewSchema>;

export const deviceActionSchema = z.object({ action: z.enum(['boot', 'shutdown']) });
export type DeviceAction = z.infer<typeof deviceActionSchema>;
