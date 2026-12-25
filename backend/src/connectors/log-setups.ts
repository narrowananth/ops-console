import { ErrorCode, HealthStatus, type LogSetup } from '@ops-console/shared';
import { ApiError, validationFailed } from '../common/errors';
import type { LokiLogsConfig } from '../monitor/log-source-config';
import {
  type GrafanaApi,
  type LokiApi,
  type LokiWho,
  lokiAddress,
  NO_LOKI_SOURCE,
  tokenRefused,
} from '../monitor/loki-http';
import { maskedStart } from '../secrets/secret-values';
import {
  HostedAuthError,
  HostedFailed,
  HostedRateLimited,
  HostedUnreachable,
  HostedUnreadable,
  readFailure,
} from './hosted-mcp';
import type { HostedServers } from './hosted-servers';

/** What a health check of a Connector or of one of its setups finds. */
export type Reading = {
  status: HealthStatus;
  detail: string | null;
  accountLabel: string | null;
  login: string | null;
};

export const LOKI_SIGN_IN_DETAIL = 'Sign in again to use Grafana Cloud.';
export const LOKI_PICK_DETAIL = 'Choose a Loki data source to finish connecting.';
export const LOKI_SELF_HOSTED_DETAIL = 'Loki on Grafana Cloud only: the self-hosted URL is no longer read.';

/** The fields a setup holds: the Connector's own are the active setup's, and `parked` holds the other's. */
export const OTEL_SETUP_FIELDS = ['folder'];
export const LOKI_SETUP_FIELDS = ['route', 'datasource_uid', 'url', 'org_id'];

/** The fields that say how a Loki is reached, of the active setup or the parked one. */
export type LokiFields = Pick<LokiLogsConfig, 'route' | 'datasource_uid' | 'url' | 'org_id'>;

const setupName = (setup: LogSetup): string => (setup === 'local' ? 'Local' : 'Prod');

/** The Loki fields of `setup`: the Connector's own when it is the active one, else the parked ones. */
export function lokiFieldsOf(config: LokiLogsConfig, setup: LogSetup): LokiFields {
  const from = setup === config.active_setup ? config : config.parked;
  return { route: from.route, datasource_uid: from.datasource_uid, url: from.url, org_id: from.org_id };
}

/** A setup with nothing in it: no address on a route that needs one, no data source on Grafana Cloud's. */
export const lokiSetupEmpty = (fields: LokiFields): boolean =>
  fields.route === 'grafana_cloud' ? fields.datasource_uid === '' : fields.url === '';

/** What the parked setup stores of a reading. A reading still under way is stored as not read. */
export function parkedStatusOf(reading: Reading, at: string | null) {
  const status = reading.status === HealthStatus.Checking ? HealthStatus.Off : reading.status;
  return { status, status_detail: reading.detail, checked_at: at };
}

export const notSetUp = (setup: LogSetup): Reading => ({
  status: HealthStatus.Off,
  detail: `The ${setupName(setup)} setup is not set up yet. Connect to set it up.`,
  accountLabel: null,
  login: null,
});

/** The Loki address as it is read; 400 `validation_failed` naming why it is refused. */
export function assertLokiAddress(url: string): string {
  try {
    return lokiAddress(url);
  } catch (error) {
    throw validationFailed(error instanceof Error ? error.message : 'invalid Loki address');
  }
}

const invalidConfig = (message: string) => new ApiError(422, ErrorCode.ValidationFailed, message);

/** A hosted server's failure as the health check reads it. */
export function hostedReading(error: unknown, who: string): Reading {
  const fail = (status: HealthStatus, detail: string): Reading => ({ status, detail, accountLabel: null, login: null });
  if (error instanceof HostedAuthError)
    return fail(HealthStatus.Auth, `${who} needs signing in again: ${error.message}`);
  if (error instanceof HostedUnreachable) return fail(HealthStatus.Fail, `Could not reach ${who}: ${error.reason}`);
  if (error instanceof HostedRateLimited) return fail(HealthStatus.Fail, `${who} rate limit reached`);
  if (error instanceof HostedFailed || error instanceof HostedUnreadable) {
    return fail(HealthStatus.Fail, maskedStart(error.message, 300));
  }
  throw error;
}

/** A failed read of a Loki at an address, or of a Grafana in front of one, as a health check reads it. */
export function addressReading(error: unknown, who: LokiWho, host: string): Reading {
  if (error instanceof HostedAuthError) {
    return {
      status: HealthStatus.Auth,
      detail: `${tokenRefused(who)}. Connect with a token it accepts.`,
      accountLabel: null,
      login: null,
    };
  }
  return hostedReading(error, `${who} at ${host}`);
}

/** A failed read of a Loki or Grafana at an address as the Connect answers it. */
export function lokiConnectFailure(error: unknown, who: LokiWho, host: string): ApiError {
  if (error instanceof HostedAuthError) return invalidConfig(tokenRefused(who));
  if (error instanceof HostedUnreadable) return invalidConfig(error.message);
  if (error instanceof HostedUnreachable) {
    return new ApiError(502, ErrorCode.UpstreamFailed, `Could not reach ${who} at ${host}: ${error.reason}`);
  }
  return readFailure(error, who);
}

/**
 * A self-hosted Grafana's Loki data source for `setup`: the one asked for, the only one, or the stored one still there.
 * Null when the operator must choose. Reads the Loki through the proxy so the token, the data source and the Loki behind
 * it are all proved. Throws the hosted errors.
 */
export async function probeGrafana(
  hosted: HostedServers,
  grafana: GrafanaApi,
  fields: Pick<LokiFields, 'url' | 'org_id'>,
  setup: LogSetup,
  token: string,
  choice: { asked: string | undefined; stored: string },
): Promise<{ uid: string; name: string } | null> {
  const sources = await grafana.lokiSources();
  if (sources.length === 0) throw new HostedUnreadable(NO_LOKI_SOURCE);
  const chosen = choice.asked
    ? sources.find((source) => source.uid === choice.asked)
    : sources.length === 1
      ? sources[0]
      : sources.find((source) => source.uid === choice.stored);
  if (choice.asked && !chosen) throw new HostedUnreadable(`${choice.asked} is not a Loki data source of that Grafana`);
  if (!chosen) return null;
  const api = await hosted.lokiApi({ ...fields, route: 'grafana_url', datasource_uid: chosen.uid }, setup, token);
  await api.check();
  return chosen;
}

/** The health of a setup that reads a Loki at an address: its own (`direct`) or through a self-hosted Grafana. */
export async function addressSetupReading(
  hosted: HostedServers,
  fields: LokiFields & { route: 'direct' | 'grafana_url' },
  setup: LogSetup,
): Promise<Reading> {
  const down = (detail: string): Reading => ({ status: HealthStatus.Fail, detail, accountLabel: null, login: null });
  if (fields.route === 'direct') {
    let api: LokiApi;
    try {
      api = await hosted.lokiApi(fields, setup);
    } catch (error) {
      return down(error instanceof Error ? error.message : 'the Loki address is not valid');
    }
    try {
      await api.check();
      return { status: HealthStatus.Ok, detail: null, accountLabel: api.host, login: null };
    } catch (error) {
      return addressReading(error, api.who, api.host);
    }
  }
  const token = await hosted.lokiToken(setup);
  if (token === null) {
    return {
      status: HealthStatus.Auth,
      detail: 'Grafana needs a service account token. Connect to add one.',
      accountLabel: null,
      login: null,
    };
  }
  let grafana: GrafanaApi;
  try {
    grafana = hosted.grafanaApi(fields.url, token);
  } catch (error) {
    return down(error instanceof Error ? error.message : 'the Grafana address is not valid');
  }
  try {
    const sources = await grafana.lokiSources();
    if (sources.length === 0) return down(NO_LOKI_SOURCE);
    if (fields.datasource_uid === '') {
      return { status: HealthStatus.Auth, detail: LOKI_PICK_DETAIL, accountLabel: null, login: null };
    }
    const source = sources.find((found) => found.uid === fields.datasource_uid);
    if (!source) return down('The Loki data source is not in this Grafana any more. Reconnect to choose another.');
    await (await hosted.lokiApi(fields, setup, token)).check();
    return { status: HealthStatus.Ok, detail: null, accountLabel: source.name, login: null };
  } catch (error) {
    return addressReading(error, 'Grafana', new URL(fields.url).host);
  }
}
