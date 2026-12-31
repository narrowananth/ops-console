import { z } from 'zod';
import { CheckTarget, HealthStatus } from './mcp';

/** What checks itself: Connections, Integrations (Connectors and MCP servers), and Servers. */
export enum HealthArea {
  Connections = 'connections',
  Integrations = 'integrations',
  Servers = 'servers',
}

/** How often an area checks itself. */
export enum HealthInterval {
  HalfHour = '30m',
  Hour = '1h',
  TwoHours = '2h',
  SixHours = '6h',
  TwelveHours = '12h',
  Day = '24h',
  Off = 'off',
}

const MINUTE_MS = 60_000;
/** How long each interval is; null for never. */
export const HEALTH_INTERVAL_MS: Record<HealthInterval, number | null> = {
  [HealthInterval.HalfHour]: 30 * MINUTE_MS,
  [HealthInterval.Hour]: 60 * MINUTE_MS,
  [HealthInterval.TwoHours]: 120 * MINUTE_MS,
  [HealthInterval.SixHours]: 360 * MINUTE_MS,
  [HealthInterval.TwelveHours]: 720 * MINUTE_MS,
  [HealthInterval.Day]: 1440 * MINUTE_MS,
  [HealthInterval.Off]: null,
};

/** An interval kept before the list was 30 minutes and up reads as the shortest one now offered. */
const interval = z.preprocess(
  (value) => (value === '5m' || value === '15m' ? HealthInterval.HalfHour : value),
  z.enum(HealthInterval),
);

/** The `health_checks` setting: one interval per area. */
export const healthChecksSettingSchema = z.object({
  connections: interval,
  integrations: interval,
  /** Settings saved before there were Servers hold no interval for them. */
  servers: interval.default(HealthInterval.HalfHour),
});

export type HealthChecksSetting = z.infer<typeof healthChecksSettingSchema>;

export const HEALTH_CHECKS_DEFAULT: HealthChecksSetting = {
  connections: HealthInterval.TwoHours,
  integrations: HealthInterval.Hour,
  servers: HealthInterval.HalfHour,
};

/** One check as the history stripe keeps it. `ok` is healthy; `fail` and `auth` count as failing. */
const healthPointSchema = z.object({ status: z.enum(HealthStatus), at: z.string() });

const healthItemSchema = z.object({
  area: z.enum(HealthArea),
  target: z.enum(CheckTarget),
  id: z.string(),
  name: z.string(),
  /** A Connection's type, a Connector's tool, `mcp` for an MCP server, or `server`. */
  kind: z.string(),
  status: z.enum(HealthStatus),
  detail: z.string().nullable(),
  latency_ms: z.number().nullable(),
  last_checked_at: z.string().nullable(),
  /** When the run of failing checks it is in began; null while it is not failing. */
  failing_since: z.string().nullable(),
  /** When it answered again after failing, kept for an hour; null otherwise. */
  recovered_at: z.string().nullable(),
  /** The last 24 checks, oldest first. */
  history: z.array(healthPointSchema),
});

export type HealthItem = z.infer<typeof healthItemSchema>;

const healthAreaStateSchema = z.object({
  interval: z.enum(HealthInterval),
  last_checked_at: z.string().nullable(),
  /** Null when the interval is `off`. */
  next_check_at: z.string().nullable(),
  /** Set while a run goes: the items done and the items it will read. */
  checking: z.object({ done: z.number().int(), total: z.number().int() }).nullable(),
});

export type HealthAreaState = z.infer<typeof healthAreaStateSchema>;

/** `GET /health-watch` */
export const healthOverviewSchema = z.object({
  areas: z.object({
    connections: healthAreaStateSchema,
    integrations: healthAreaStateSchema,
    servers: healthAreaStateSchema,
  }),
  items: z.array(healthItemSchema),
});

export type HealthOverview = z.infer<typeof healthOverviewSchema>;

/** Whether a status counts as something to fix. */
export const isFailing = (status: HealthStatus): boolean =>
  status === HealthStatus.Fail || status === HealthStatus.Auth;
