import {
  ConnectorId,
  connectorConfigSchemas,
  type LogSetup,
  type LogSource,
  type NewRelicRoute,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { connectors } from '../db/schema';
import type { Store } from '../db/store';
import { parseJson } from './mappers';

type DatadogConfig = z.infer<(typeof connectorConfigSchemas)[ConnectorId.Datadog]>;
export type OtelLogsConfig = z.infer<(typeof connectorConfigSchemas)[ConnectorId.OtelLogs]>;
export type CloudWatchLogsConfig = z.infer<(typeof connectorConfigSchemas)[ConnectorId.CloudWatchLogs]>;
export type LokiLogsConfig = z.infer<(typeof connectorConfigSchemas)[ConnectorId.LokiLogs]>;
export type NewRelicLogsConfig = z.infer<(typeof connectorConfigSchemas)[ConnectorId.NewRelicLogs]>;
export type LokiRoute = LokiLogsConfig['route'];

/** What every log source holds: when and how often to scan, the Severity thresholds, and what to ignore. */
export type LogSourceConfig = Omit<DatadogConfig, 'site'>;

const raw = (db: Store['db'], id: ConnectorId) =>
  parseJson(db.select().from(connectors).where(eq(connectors.id, id)).get()?.config ?? null, {});

/** The Datadog Connector's config, with defaults for what the operator has not set. */
const datadogConfig = (db: Store['db']): DatadogConfig =>
  connectorConfigSchemas[ConnectorId.Datadog].parse(raw(db, ConnectorId.Datadog));

/** The OpenTelemetry logs Connector's config, with defaults for what the operator has not set. */
export const otelLogsConfig = (db: Store['db']): OtelLogsConfig =>
  connectorConfigSchemas[ConnectorId.OtelLogs].parse(raw(db, ConnectorId.OtelLogs));

/** The CloudWatch logs Connector's config, with defaults for what the operator has not set. */
export const cloudWatchLogsConfig = (db: Store['db']): CloudWatchLogsConfig =>
  connectorConfigSchemas[ConnectorId.CloudWatchLogs].parse(raw(db, ConnectorId.CloudWatchLogs));

/** The Loki logs Connector's config, with defaults for what the operator has not set. */
export const lokiLogsConfig = (db: Store['db']): LokiLogsConfig =>
  connectorConfigSchemas[ConnectorId.LokiLogs].parse(raw(db, ConnectorId.LokiLogs));

/** The New Relic logs Connector's config, with defaults for what the operator has not set. */
export const newRelicLogsConfig = (db: Store['db']): NewRelicLogsConfig =>
  connectorConfigSchemas[ConnectorId.NewRelicLogs].parse(raw(db, ConnectorId.NewRelicLogs));

/** The config of one log source's Connector. */
export function logSourceConfig(db: Store['db'], connector: LogSource): LogSourceConfig {
  if (connector === ConnectorId.OtelLogs) return otelLogsConfig(db);
  if (connector === ConnectorId.CloudWatchLogs) return cloudWatchLogsConfig(db);
  if (connector === ConnectorId.LokiLogs) return lokiLogsConfig(db);
  if (connector === ConnectorId.NewRelicLogs) return newRelicLogsConfig(db);
  return datadogConfig(db);
}

/** How the agent reaches a log source: Loki's route (of the active setup), New Relic's, or CloudWatch's profile and region. */
export type LogRoute = NewRelicRoute | LokiRoute | { profile: string; region: string } | null;

/** The route a log source reads by, for the three that have one. */
export function logSourceRoute(db: Store['db'], connector: LogSource): LogRoute {
  if (connector === ConnectorId.LokiLogs) return lokiLogsConfig(db).route;
  if (connector === ConnectorId.NewRelicLogs) return newRelicLogsConfig(db).route;
  if (connector === ConnectorId.CloudWatchLogs) {
    const { profile, region } = cloudWatchLogsConfig(db);
    return { profile, region };
  }
  return null;
}

/** The setup a Scan of `connector` reads: Local or Prod for Loki and OpenTelemetry logs, none for the other sources. */
export function logSetupOf(db: Store['db'], connector: LogSource): LogSetup | null {
  if (connector === ConnectorId.LokiLogs) return lokiLogsConfig(db).active_setup;
  if (connector === ConnectorId.OtelLogs) return otelLogsConfig(db).active_setup;
  return null;
}
