import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import {
  CONNECTOR_SERVERS,
  ConnectorId,
  DEFAULT_CONNECTOR_CONFIG,
  HealthStatus,
  RunPurpose,
} from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { mcpScope } from '../src/agent/mcp-scope';
import { LOKI_OAUTH_KEY } from '../src/connectors/grafana-auth';
import { logSourceRule } from '../src/monitor/log-source-brief';
import { until } from './agent-fixtures';
import { FakeKeychain } from './fakes/keychain';
import { FakeLoki } from './fakes/loki-http';
import { FakeGrafana } from './fakes/loki-logs';
import { type OtelRecord, otlpLine, writeLogFile } from './fakes/otlp';
import { freePort, tempDir } from './helpers';
import {
  alertLines,
  alertList,
  type Ctx,
  hosted,
  scanSource,
  setConnector,
  startMonitor,
  stopAll,
} from './monitor-no-service-support';

afterEach(stopAll);

const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;
const SHOP = { service_name: 'shop-api', deployment_environment_name: 'prod' };
const failure = (minutes: number, extra: Record<string, unknown> = {}) => ({
  at: minutesAgo(minutes),
  line: {
    status: 500,
    method: 'POST',
    path: '/orders',
    level: 'error',
    message: 'NullPointerException in OrderService',
    ...extra,
  },
});
const ENTRIES = [
  failure(5),
  failure(8),
  failure(9, { status: 503, method: 'GET', path: '/health', message: 'upstream down' }),
  failure(10, { status: 200, level: 'info' }),
];

const connectorOf = async (ctx: Ctx, id: string) =>
  (await ctx.http.get('/connectors')).body.data.find((row: { id: string }) => row.id === id);

/** An address no Loki answers at. */
const closedAddress = async () => `http://127.0.0.1:${await freePort()}`;

/** A Loki Connector stored as it was before the setups: only the fields it had. */
const LEGACY_LOKI = {
  datasource_uid: 'loki-main',
  environments: ['prod'],
  daily_scan_time: '09:00',
  default_interval: '24h',
  rapid_errors_per_10m: 100,
  failing_errors_per_hour: 5,
  ignore: [],
  reports_folder: 'reports',
};

/** The daemon with Grafana Cloud's stand-in holding `ENTRIES`, and the Loki Connector as it was before the setups. */
async function withGrafana(config: Record<string, unknown> = LEGACY_LOKI) {
  const grafana = await FakeGrafana.start();
  hosted.push(grafana);
  grafana.stream(SHOP, ENTRIES);
  const keychain = new FakeKeychain();
  await grafana.signedIn(keychain);
  const ctx = await startMonitor({ hosts: { grafana: grafana.url }, keychain });
  // Checked just now: a list read checks a Connector with no recent check in the background, which calls this Grafana.
  setConnector(ctx.store, ConnectorId.LokiLogs, {
    status: HealthStatus.Ok,
    config: JSON.stringify(config),
    lastCheckedAt: new Date().toISOString(),
  });
  return { ctx, grafana, keychain };
}

/** The daemon and a Loki stand-in of its own, holding `ENTRIES`. */
async function withLoki(configure: (loki: FakeLoki) => void = () => {}) {
  const loki = await FakeLoki.start();
  hosted.push(loki);
  loki.stream(SHOP, ENTRIES);
  configure(loki);
  const keychain = new FakeKeychain();
  const ctx = await startMonitor({ keychain });
  return { ctx, loki, keychain };
}

const connectDirect = (ctx: Ctx, body: Record<string, unknown>) =>
  ctx.http.post('/connectors/loki_logs/connect', { route: 'direct', ...body });

/** What the daemon keeps on disk, the Write-Ahead Log included. */
const disk = (ctx: Ctx): string =>
  ['state.db', 'state.db-wal']
    .map((name) => path.join(ctx.daemon.dataDir, name))
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file).toString('latin1'))
    .join('');

describe('the Local and Prod setups of Loki logs', () => {
  it('reads a Connector stored before the setups as its Prod setup, active, with an empty Local one, and scans it as before', async () => {
    const { ctx } = await withGrafana();
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({
      status: 'ok',
      via: 'Grafana Cloud MCP',
      config: {
        active_setup: 'prod',
        route: 'grafana_cloud',
        datasource_uid: 'loki-main',
        url: '',
        org_id: '',
        parked: { route: 'direct', datasource_uid: '', url: 'http://localhost:3100', org_id: '' },
      },
    });
    expect(await scanSource(ctx, 'loki_logs', { envs: ['prod'] })).toMatchObject({
      status: 'ok',
      notes: [],
    });
    expect(await alertLines(ctx)).toEqual([
      ['shop-api', 'NullPointerException in OrderService'],
      ['shop-api', 'upstream down'],
    ]);
  });

  it('switches to the Local setup and back, each side keeping its own fields, the sign-in and the tokens', async () => {
    const { ctx, loki, keychain } = await withLoki();
    // Prod is the Connector's own: a self-hosted Loki with a tenant and a token. Local is parked.
    expect((await connectDirect(ctx, { url: loki.url, org_id: 'prod-tenant', token: 'prod-token' })).status).toBe(202);
    await ctx.http.patch('/connectors/loki_logs', {
      config: { parked: { url: loki.url, org_id: 'local-tenant' } },
    });
    keychain.values.set('connection:loki_logs_token_local', 'local-token');
    keychain.values.set(LOKI_OAUTH_KEY, 'grafana-sign-in');

    const switched = await ctx.http.post('/connectors/loki_logs/setup', { setup: 'local' });
    expect(switched.status).toBe(200);
    expect(switched.body.data.config).toMatchObject({
      active_setup: 'local',
      route: 'direct',
      url: loki.url,
      org_id: 'local-tenant',
      parked: { route: 'direct', url: loki.url, org_id: 'prod-tenant' },
    });
    // Local's token is not Prod's: the stand-in wants Prod's, so Local reads as refused.
    loki.requireToken('prod-token');
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({ status: 'ok' });
    expect((await ctx.http.post('/connectors/loki_logs/checks')).body.data).toMatchObject({
      status: 'auth',
      status_detail: expect.stringContaining('Loki refused the token'),
    });

    const back = await ctx.http.post('/connectors/loki_logs/setup', { setup: 'prod' });
    expect(back.body.data.config).toMatchObject({
      active_setup: 'prod',
      route: 'direct',
      url: loki.url,
      org_id: 'prod-tenant',
      parked: { route: 'direct', url: loki.url, org_id: 'local-tenant' },
    });
    expect(back.body.data.status).toBe('ok');
    expect(keychain.values.get('connection:loki_logs_token_prod')).toBe('prod-token');
    expect(keychain.values.get('connection:loki_logs_token_local')).toBe('local-token');
    expect(keychain.values.get(LOKI_OAUTH_KEY)).toBe('grafana-sign-in');
  });

  it('brings a Grafana Cloud Prod setup back as it was after a visit to a Local one', async () => {
    const { ctx, loki } = await withLoki();
    setConnector(ctx.store, ConnectorId.LokiLogs, {
      status: HealthStatus.Ok,
      config: JSON.stringify({
        ...LEGACY_LOKI,
        parked: { route: 'direct', datasource_uid: '', url: loki.url, org_id: '' },
      }),
    });
    await ctx.http.post('/connectors/loki_logs/setup', { setup: 'local' });
    const local = await connectorOf(ctx, 'loki_logs');
    expect(local).toMatchObject({
      status: 'ok',
      via: 'Loki HTTP API',
      account_label: new URL(loki.url).host,
      config: { route: 'direct', datasource_uid: '', url: loki.url },
    });
    const prod = (await ctx.http.post('/connectors/loki_logs/setup', { setup: 'prod' })).body.data;
    expect(prod.config).toMatchObject({ route: 'grafana_cloud', datasource_uid: 'loki-main', url: '', org_id: '' });
    expect(prod.via).toBe('Grafana Cloud MCP');
  });

  it('does nothing when the setup asked for is the active one', async () => {
    const { ctx, grafana } = await withGrafana();
    // The daemon's own start-up check may still reach Grafana, and records what it read after: read and count once
    // neither the calls nor the Connector change.
    let calls = -1;
    let seen = '';
    await until(
      async () => {
        const now = grafana.calls().length;
        const shown = JSON.stringify(await connectorOf(ctx, 'loki_logs'));
        const still = now === calls && shown === seen;
        calls = now;
        seen = shown;
        if (!still) await new Promise((resolve) => setTimeout(resolve, 300));
        return still;
      },
      (still) => still,
      'Grafana calls and the Connector to settle',
    );
    const before = await connectorOf(ctx, 'loki_logs');
    const again = await ctx.http.post('/connectors/loki_logs/setup', { setup: 'prod' });
    expect(again.status).toBe(200);
    expect(again.body.data).toEqual(before);
    expect(grafana.calls()).toHaveLength(calls);
  });

  it('refuses any other Connector and any other setup name', async () => {
    const { ctx } = await withGrafana();
    const other = await ctx.http.post('/connectors/datadog/setup', { setup: 'local' });
    expect(other).toMatchObject({ status: 400, body: { error: { code: 'validation_failed' } } });
    const odd = await ctx.http.post('/connectors/loki_logs/setup', { setup: 'staging' });
    expect(odd).toMatchObject({ status: 400, body: { error: { code: 'validation_failed' } } });
  });

  it('refuses while a Scan of the source runs, changes nothing, and switches once the Scan has ended', async () => {
    const { ctx, grafana } = await withGrafana({
      ...LEGACY_LOKI,
      parked: { ...DEFAULT_PARKED, url: 'http://127.0.0.1:9' },
    });
    grafana.behaveOn('counts', 'hang');
    const started = await ctx.http.post('/scans', { service_id: null, connector: 'loki_logs', envs: ['prod'] });
    await until(
      () => grafana.queries().length,
      (asked) => asked >= 2,
      'the Scan to be reading',
    );
    const refused = await ctx.http.post('/connectors/loki_logs/setup', { setup: 'local' });
    expect(refused).toMatchObject({ status: 409, body: { error: { code: 'invalid_state' } } });
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({ config: { active_setup: 'prod' } });
    await ctx.http.post(`/scans/${started.body.data.id}/cancel`);
    await until(
      () => ctx.http.get(`/scans/${started.body.data.id}`).then((res) => res.body.data.status),
      (status) => status !== 'running',
      'the Scan to end',
    );
    const switched = await ctx.http.post('/connectors/loki_logs/setup', { setup: 'local' });
    expect(switched.body.data.config).toMatchObject({ active_setup: 'local' });
  });

  it('reads a setup that holds nothing as off and asking to be set up, and a Local Loki that is not running as down with the reason', async () => {
    const { ctx, loki } = await withLoki();
    await connectDirect(ctx, { url: loki.url });
    const off = (await ctx.http.post('/connectors/loki_logs/setup', { setup: 'local' })).body.data;
    // The parked Local setup holds the usual address, where no Loki runs here: aim it at a closed port.
    expect(off.status).toBe('fail');
    const closed = await closedAddress();
    await ctx.http.patch('/connectors/loki_logs', { config: { url: closed } });
    await ctx.http.post('/connectors/loki_logs/checks');
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({
      status: 'fail',
      status_detail: expect.stringMatching(/^Could not reach Loki at 127\.0\.0\.1:\d+/),
    });
    // A Prod setup with no data source is a setup that was never made.
    setConnector(ctx.store, ConnectorId.LokiLogs, {
      config: JSON.stringify({
        ...DEFAULT_CONNECTOR_CONFIG[ConnectorId.LokiLogs],
        active_setup: 'local',
        route: 'direct',
        url: loki.url,
        parked: { route: 'grafana_cloud', datasource_uid: '', url: '', org_id: '' },
      }),
    });
    const empty = (await ctx.http.post('/connectors/loki_logs/setup', { setup: 'prod' })).body.data;
    expect(empty).toMatchObject({
      status: 'off',
      status_detail: expect.stringContaining('not set up'),
      config: { active_setup: 'prod', datasource_uid: '' },
    });
  });

  it('removes only the active setup secrets on Disconnect, and leaves the parked setup and the Alerts', async () => {
    const { ctx, loki, keychain } = await withLoki();
    await connectDirect(ctx, { url: loki.url, token: 'prod-token' });
    await ctx.http.patch('/connectors/loki_logs', { config: { parked: { url: loki.url } } });
    keychain.values.set('connection:loki_logs_token_local', 'local-token');
    await scanSource(ctx, 'loki_logs', { envs: ['prod'] });
    const alerts = (await alertList(ctx)).length;
    expect(alerts).toBeGreaterThan(0);

    const off = await ctx.http.delete('/connectors/loki_logs/credentials');
    expect(off.body.data).toMatchObject({ status: 'off', config: { active_setup: 'prod', parked: { url: loki.url } } });
    expect(keychain.values.has('connection:loki_logs_token_prod')).toBe(false);
    expect(keychain.values.get('connection:loki_logs_token_local')).toBe('local-token');
    expect(await alertList(ctx)).toHaveLength(alerts);
  });
});

const DEFAULT_PARKED = { route: 'direct', datasource_uid: '', url: 'http://localhost:3100', org_id: '' };

describe('Loki read at its own address', () => {
  it('connects after reading /ready and the labels, keeps the token in the Keychain only, and registers no Grafana server', async () => {
    const { ctx, loki, keychain } = await withLoki((one) => one.requireToken('secret-token-1').requireOrg('acme'));
    const connected = await connectDirect(ctx, { url: `${loki.url}/`, org_id: 'acme', token: 'secret-token-1' });
    expect(connected.status).toBe(202);
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({
      status: 'ok',
      via: 'Loki HTTP API',
      account_label: new URL(loki.url).host,
      config: { route: 'direct', url: loki.url, org_id: 'acme', active_setup: 'prod' },
    });
    expect(loki.requests.map((request) => request.path)).toEqual(['/ready', '/loki/api/v1/labels']);
    expect(keychain.values.get('connection:loki_logs_token_prod')).toBe('secret-token-1');
    const servers = (await ctx.http.get('/mcp-servers')).body.data.map((server: { name: string }) => server.name);
    expect(servers).not.toContain('grafana');

    await scanSource(ctx, 'loki_logs', { envs: ['prod'] });
    await ctx.http.post('/connectors/loki_logs/checks');
    const everything = JSON.stringify([
      (await ctx.http.get('/connectors')).body,
      (await ctx.http.get('/alerts')).body,
      (await ctx.http.get('/scans')).body,
      ctx.daemon.log,
    ]);
    expect(everything).not.toContain('secret-token-1');
    expect(disk(ctx)).not.toContain('secret-token-1');
  });

  it('sends the tenant and the token with every read', async () => {
    const { ctx, loki } = await withLoki((one) => one.requireToken('secret-token-2').requireOrg('acme'));
    await connectDirect(ctx, { url: loki.url, org_id: 'acme', token: 'secret-token-2' });
    await scanSource(ctx, 'loki_logs', { envs: ['prod'] });
    expect(loki.requests.length).toBeGreaterThan(4);
    for (const { headers } of loki.requests) {
      expect(headers['x-scope-orgid']).toBe('acme');
      expect(headers.authorization).toBe('Bearer secret-token-2');
    }
  });

  it('keeps the stored token and tenant when a Reconnect leaves them out', async () => {
    const { ctx, loki, keychain } = await withLoki((one) => one.requireToken('secret-token-3').requireOrg('acme'));
    await connectDirect(ctx, { url: loki.url, org_id: 'acme', token: 'secret-token-3' });
    const again = await connectDirect(ctx, { url: `${loki.url}/` });
    expect(again.status).toBe(202);
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({ status: 'ok', config: { org_id: 'acme' } });
    expect(keychain.values.get('connection:loki_logs_token_prod')).toBe('secret-token-3');
  });

  it('refuses a token Loki refuses, an address nothing answers at, and an address that is not a Loki, storing nothing', async () => {
    const { ctx, loki, keychain } = await withLoki((one) => one.requireToken('right-token'));
    const refused = await connectDirect(ctx, { url: loki.url, token: 'wrong-token' });
    expect(refused).toMatchObject({
      status: 422,
      body: { error: { code: 'validation_failed', message: 'Loki refused the token' } },
    });
    const closed = await closedAddress();
    const unreachable = await connectDirect(ctx, { url: closed, token: 'right-token' });
    expect(unreachable.status).toBe(502);
    expect(unreachable.body.error.message).toMatch(/^Could not reach Loki at 127\.0\.0\.1:\d+/);
    loki.behave('notALoki');
    const other = await connectDirect(ctx, { url: loki.url });
    expect(other).toMatchObject({
      status: 422,
      body: { error: { code: 'validation_failed', message: 'that address is not a Loki' } },
    });
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({ status: 'off', config: { url: '' } });
    expect([...keychain.values.keys()]).toEqual([]);
  });

  it('refuses an address that is not http or https, holds a user or password, is empty or is too long', async () => {
    const { ctx } = await withLoki();
    for (const url of [
      'ftp://localhost:3100',
      'http://user:pass@localhost:3100',
      `http://localhost/${'a'.repeat(500)}`,
      'loki',
    ]) {
      const refused = await connectDirect(ctx, { url });
      expect(refused, url).toMatchObject({ status: 400, body: { error: { code: 'validation_failed' } } });
    }
    const empty = await connectDirect(ctx, {});
    expect(empty).toMatchObject({ status: 400, body: { error: { code: 'validation_failed' } } });
  });

  it('reads a Loki that is not ready yet as down, and a token it later refuses as needing a token', async () => {
    const { ctx, loki } = await withLoki((one) => one.requireToken('good'));
    await connectDirect(ctx, { url: loki.url, token: 'good' });
    loki.behave('notReady');
    expect((await ctx.http.post('/connectors/loki_logs/checks')).body.data).toMatchObject({
      status: 'fail',
      status_detail: expect.stringContaining('not ready'),
    });
    loki.behave(null).requireToken('rotated');
    expect((await ctx.http.post('/connectors/loki_logs/checks')).body.data).toMatchObject({
      status: 'auth',
      status_detail: expect.stringContaining('Loki refused the token'),
    });
  });

  it('gives a Scan the same Services, Alerts and notes as Grafana Cloud does for the same lines', async () => {
    const { ctx: cloud } = await withGrafana();
    const { ctx: direct, loki } = await withLoki();
    await connectDirect(direct, { url: loki.url });
    const read = async (ctx: Ctx) => {
      const ended = await scanSource(ctx, 'loki_logs', { envs: ['prod'] });
      const alerts = await alertList(ctx);
      return {
        status: ended.status,
        services: (await ctx.http.get('/services')).body.data.map((s: { name: string; env: string }) => [
          s.name,
          s.env,
        ]),
        alerts: alerts
          .map((a: Record<string, unknown>) => [a.title, a.severity, a.event_count, a.http_status, a.log_line])
          .sort(),
        samples: await Promise.all(
          alerts.map(async (a: { id: string }) =>
            ((await ctx.http.get(`/alerts/${a.id}`)).body.data.samples as { message: string }[]).map((s) => s.message),
          ),
        ),
      };
    };
    const viaCloud = await read(cloud);
    const viaLoki = await read(direct);
    expect(viaLoki.alerts.length).toBe(2);
    expect(viaLoki.services).toEqual(viaCloud.services);
    expect(viaLoki.alerts).toEqual(viaCloud.alerts);
    expect(viaLoki.samples.flat().sort()).toEqual(viaCloud.samples.flat().sort());
    expect(viaLoki.status).toBe('ok');
  });

  it('lists the Services and status codes and counts an Alert for a recheck as the Grafana route does', async () => {
    const { ctx, loki } = await withLoki();
    await connectDirect(ctx, { url: loki.url });
    expect((await ctx.http.get('/monitor/envs?connector=loki_logs')).body.data).toContainEqual({
      name: 'prod',
      configured: true,
    });
    const listed = await ctx.http.get('/monitor/log-services?connector=loki_logs&window=24h&envs=prod');
    expect(listed.body.data).toMatchObject([{ name: 'shop-api', envs: ['prod'], errors: 3 }]);
    const codes = await ctx.http.get('/monitor/status-codes?connector=loki_logs&window=24h');
    expect(codes.body.data).toEqual([
      { code: 500, count: 2 },
      { code: 503, count: 1 },
    ]);
  });

  it('fails a Scan with the words of a Loki that refuses the token mid-way, and a Loki that throttles', async () => {
    const { ctx, loki } = await withLoki();
    await connectDirect(ctx, { url: loki.url });
    loki.behave('throttle');
    expect(await scanSource(ctx, 'loki_logs', { envs: ['prod'] })).toMatchObject({
      status: 'rate_limited',
      error_code: 'rate_limited',
    });
    loki.behave(null).requireToken('changed');
    const refused = await scanSource(ctx, 'loki_logs', { envs: ['prod'] });
    expect(refused).toMatchObject({ status: 'failed', error_code: 'upstream_failed' });
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({ status: 'auth' });
  });

  it('gives the agent no Grafana server and a brief with the Samples and the filter only', () => {
    const grafana = (CONNECTOR_SERVERS[ConnectorId.LokiLogs] as { name: string }).name;
    for (const purpose of [RunPurpose.Verify, RunPurpose.Fix, RunPurpose.Chat]) {
      expect(mcpScope(purpose, ConnectorId.LokiLogs, false).withoutConnectors).not.toContain(grafana);
    }
    expect(mcpScope(RunPurpose.Verify, ConnectorId.LokiLogs, true).withoutConnectors).toContain(grafana);
    expect(mcpScope(RunPurpose.Chat, null, true).withoutConnectors).toContain(grafana);
    expect(logSourceRule(ConnectorId.LokiLogs, 'grafana_cloud')).toContain("Grafana MCP Server's Loki tools");
    const rule = logSourceRule(ConnectorId.LokiLogs, 'direct');
    expect(rule).toContain('You have no log tool');
    expect(rule).not.toContain('Grafana MCP');
  });
});

describe('the Local and Prod setups of OpenTelemetry logs', () => {
  const shop = (minutes: number, body: string): OtelRecord => ({
    at: minutesAgo(minutes),
    service: 'shop-api',
    resource: { 'deployment.environment.name': 'prod' },
    severity: 17,
    body,
    attributes: { 'http.response.status_code': 500, 'http.request.method': 'POST', 'http.route': '/orders' },
  });

  it('reads a Connector stored before the setups as its Prod setup, with the folder it had', async () => {
    const ctx = await startMonitor();
    await writeLogFile(ctx.logs, 'logs.jsonl', [otlpLine(shop(5, 'prod failure'))]);
    expect((await ctx.http.post('/connectors/otel_logs/connect', { folder: ctx.logs })).status).toBe(202);
    expect(await connectorOf(ctx, 'otel_logs')).toMatchObject({
      status: 'ok',
      config: { folder: ctx.logs, active_setup: 'prod', parked: { folder: '' } },
    });
  });

  it('changes which folder a Scan reads, says which setup it read, and brings the other folder back on the way back', async () => {
    const ctx = await startMonitor();
    const local = path.join(await tempDir('ops-console-local-logs-'), 'dev');
    await mkdir(local, { recursive: true });
    await writeLogFile(ctx.logs, 'logs.jsonl', [otlpLine(shop(5, 'prod failure'))]);
    await writeLogFile(local, 'logs.jsonl', [otlpLine(shop(5, 'local failure'))]);
    await ctx.http.post('/connectors/otel_logs/connect', { folder: ctx.logs });
    await ctx.http.patch('/connectors/otel_logs', { config: { parked: { folder: local } } });

    const switched = await ctx.http.post('/connectors/otel_logs/setup', { setup: 'local' });
    expect(switched.body.data).toMatchObject({
      status: 'ok',
      account_label: local,
      config: { active_setup: 'local', folder: local, parked: { folder: ctx.logs } },
    });
    expect(await scanSource(ctx, 'otel_logs', { envs: ['prod'] })).toMatchObject({
      status: 'ok',
      notes: ['Reading the Local setup'],
    });
    expect(await alertLines(ctx)).toEqual([['shop-api', 'local failure']]);

    const back = await ctx.http.post('/connectors/otel_logs/setup', { setup: 'prod' });
    expect(back.body.data.config).toMatchObject({ active_setup: 'prod', folder: ctx.logs, parked: { folder: local } });
    expect(await scanSource(ctx, 'otel_logs', { envs: ['prod'] })).toMatchObject({
      notes: [],
    });
    // The Local Alert stays with the console; the Prod one joins it.
    expect(await alertLines(ctx)).toEqual([
      ['shop-api', 'local failure'],
      ['shop-api', 'prod failure'],
    ]);
  });

  it('reads an empty Local setup as off and asking to be set up, and Connect fills it', async () => {
    const ctx = await startMonitor();
    await writeLogFile(ctx.logs, 'logs.jsonl', [otlpLine(shop(5, 'prod failure'))]);
    await ctx.http.post('/connectors/otel_logs/connect', { folder: ctx.logs });
    const off = (await ctx.http.post('/connectors/otel_logs/setup', { setup: 'local' })).body.data;
    expect(off).toMatchObject({
      status: 'off',
      status_detail: expect.stringContaining('not set up'),
      config: { active_setup: 'local', folder: '', parked: { folder: ctx.logs } },
    });
    const none = await ctx.http.post('/scans', { service_id: null, connector: 'otel_logs' });
    expect(none).toMatchObject({ status: 409, body: { error: { code: 'connector_not_connected' } } });
  });
});

/** A stand-in Loki, started for a test that needs a second one beside the daemon's own sources. */
async function aLoki(configure: (loki: FakeLoki) => void = () => {}) {
  const loki = await FakeLoki.start();
  hosted.push(loki);
  loki.stream(SHOP, ENTRIES);
  configure(loki);
  return loki;
}

const mcpNames = async (ctx: Ctx): Promise<string[]> =>
  (await ctx.http.get('/mcp-servers')).body.data.map((server: { name: string }) => server.name);

describe('configuring the setup that is not active', () => {
  it('saves a Local Loki beside an active Grafana Cloud Prod, reads it for its own status, and touches nothing of the active setup', async () => {
    const { ctx, grafana, keychain } = await withGrafana();
    const local = await aLoki((one) => one.requireToken('local-secret').requireOrg('dev'));
    // Read once now, so a list read starts no check of its own while the test runs.
    await ctx.http.post('/connectors/loki_logs/checks');
    const before = await connectorOf(ctx, 'loki_logs');
    const cloudCalls = grafana.calls().length;
    const servers = await mcpNames(ctx);

    const saved = await ctx.http.post('/connectors/loki_logs/connect', {
      setup: 'local',
      route: 'direct',
      url: local.url,
      org_id: 'dev',
      token: 'local-secret',
    });
    expect(saved.status).toBe(202);
    const after = await connectorOf(ctx, 'loki_logs');
    expect(after.config.parked).toMatchObject({
      route: 'direct',
      url: local.url,
      org_id: 'dev',
      status: 'ok',
      status_detail: null,
    });
    expect(after.config.parked.checked_at).not.toBeNull();
    // The active setup: its fields, status, check time, sign-in, registered server and the Monitor's reads.
    expect(after).toMatchObject({
      status: before.status,
      last_checked_at: before.last_checked_at,
      config: { active_setup: 'prod', route: 'grafana_cloud', datasource_uid: 'loki-main', url: '', org_id: '' },
    });
    expect(grafana.calls()).toHaveLength(cloudCalls);
    expect(await mcpNames(ctx)).toEqual(servers);
    expect(keychain.values.get('connection:loki_logs_token_local')).toBe('local-secret');
    expect(keychain.values.has('connection:loki_logs_token_prod')).toBe(false);
    expect(keychain.values.has(LOKI_OAUTH_KEY)).toBe(true);
  });

  it('reads a parked setup whose token is refused as needing a token, and one nothing answers at as down, each with its reason', async () => {
    const { ctx } = await withGrafana();
    const local = await aLoki((one) => one.requireToken('right'));
    await ctx.http.post('/connectors/loki_logs/connect', { setup: 'local', url: local.url, token: 'wrong' });
    expect((await connectorOf(ctx, 'loki_logs')).config.parked).toMatchObject({
      url: local.url,
      status: 'auth',
      status_detail: expect.stringContaining('Loki refused the token'),
    });
    const closed = await closedAddress();
    await ctx.http.post('/connectors/loki_logs/connect', { setup: 'local', url: closed });
    expect((await connectorOf(ctx, 'loki_logs')).config.parked).toMatchObject({
      status: 'fail',
      status_detail: expect.stringMatching(/^Could not reach Loki at 127\.0\.0\.1:\d+/),
    });
    // The active setup stayed connected through both.
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({ status: 'ok', config: { active_setup: 'prod' } });
  });

  it('refuses a bad address for the parked setup and keeps what it held', async () => {
    const { ctx } = await withGrafana();
    const refused = await ctx.http.post('/connectors/loki_logs/connect', {
      setup: 'local',
      url: 'http://user:pass@localhost:3100',
    });
    expect(refused).toMatchObject({ status: 400, body: { error: { code: 'validation_failed' } } });
    expect((await connectorOf(ctx, 'loki_logs')).config.parked).toMatchObject({
      url: 'http://localhost:3100',
      status: 'off',
    });
  });

  it('reads the parked setup again when its fields are edited, and a Cloud setup through the sign-in the Keychain holds, with no server registered', async () => {
    const { ctx, keychain, grafana } = await withGrafana({
      ...LEGACY_LOKI,
      active_setup: 'local',
      route: 'direct',
      datasource_uid: '',
      url: 'http://127.0.0.1:9',
      parked: { route: 'grafana_cloud', datasource_uid: '', url: '', org_id: '' },
    });
    expect(keychain.values.has(LOKI_OAUTH_KEY)).toBe(true);
    const picked = await ctx.http.post('/connectors/loki_logs/connect', {
      setup: 'prod',
      route: 'grafana_cloud',
      datasource_uid: 'loki-main',
    });
    expect(picked.status).toBe(202);
    await until(
      async () => (await connectorOf(ctx, 'loki_logs')).config.parked.status,
      (status) => status === 'ok',
      'the parked Cloud setup to be read',
    );
    expect((await connectorOf(ctx, 'loki_logs')).config.parked).toMatchObject({
      route: 'grafana_cloud',
      datasource_uid: 'loki-main',
    });
    expect(await mcpNames(ctx)).not.toContain('grafana');
    expect(grafana.commands()).not.toContain('query_loki_logs');
    // An edit of the parked fields is read at once.
    await ctx.http.patch('/connectors/loki_logs', { config: { parked: { datasource_uid: 'gone' } } });
    expect((await connectorOf(ctx, 'loki_logs')).config.parked).toMatchObject({
      status: 'fail',
      status_detail: expect.stringContaining('not in this Grafana stack'),
    });
    // Use this setup registers Grafana's server for the agent.
    await ctx.http.patch('/connectors/loki_logs', { config: { parked: { datasource_uid: 'loki-main' } } });
    const used = await ctx.http.post('/connectors/loki_logs/setup', { setup: 'prod' });
    expect(used.body.data).toMatchObject({ status: 'ok', config: { active_setup: 'prod', route: 'grafana_cloud' } });
    expect(await mcpNames(ctx)).toContain('grafana');
  });

  it('configures a Local Log folder beside the Prod one, each with its own status, and a Scan reads the active one only', async () => {
    const ctx = await startMonitor();
    const local = path.join(await tempDir('ops-console-local-logs-'), 'dev');
    await mkdir(local, { recursive: true });
    await writeLogFile(ctx.logs, 'logs.jsonl', [otlpLine(prodRecord(5, 'prod failure'))]);
    await writeLogFile(local, 'logs.jsonl', [otlpLine(prodRecord(5, 'local failure'))]);
    await ctx.http.post('/connectors/otel_logs/connect', { folder: ctx.logs });
    const before = await connectorOf(ctx, 'otel_logs');

    expect((await ctx.http.post('/connectors/otel_logs/connect', { folder: local, setup: 'local' })).status).toBe(202);
    const after = await connectorOf(ctx, 'otel_logs');
    expect(after).toMatchObject({
      status: 'ok',
      last_checked_at: before.last_checked_at,
      config: { active_setup: 'prod', folder: ctx.logs, parked: { folder: local, status: 'ok' } },
    });
    await scanSource(ctx, 'otel_logs', { envs: ['prod'] });
    expect(await alertLines(ctx)).toEqual([['shop-api', 'prod failure']]);

    // A folder that is not there is kept and reads down, for the parked setup only.
    const gone = path.join(local, 'missing');
    expect((await ctx.http.post('/connectors/otel_logs/connect', { folder: gone, setup: 'local' })).status).toBe(202);
    expect(await connectorOf(ctx, 'otel_logs')).toMatchObject({
      status: 'ok',
      config: { parked: { folder: gone, status: 'fail', status_detail: 'Folder not found' } },
    });
    const relative = await ctx.http.post('/connectors/otel_logs/connect', { folder: 'logs', setup: 'local' });
    expect(relative).toMatchObject({ status: 400, body: { error: { code: 'validation_failed' } } });
  });

  it('gives each setup its status when Use this setup swaps them: the one leaving keeps what it read, the one arriving is read again', async () => {
    const { ctx } = await withGrafana();
    const local = await aLoki();
    await ctx.http.post('/connectors/loki_logs/checks');
    await ctx.http.post('/connectors/loki_logs/connect', { setup: 'local', url: local.url });
    expect((await connectorOf(ctx, 'loki_logs')).config.parked.status).toBe('ok');

    // The Local Loki stops being ready after it was read, and Prod (Cloud) stays connected.
    local.behave('notReady');
    expect((await connectorOf(ctx, 'loki_logs')).config.parked.status).toBe('ok');
    const toLocal = (await ctx.http.post('/connectors/loki_logs/setup', { setup: 'local' })).body.data;
    expect(toLocal).toMatchObject({
      status: 'fail',
      status_detail: expect.stringContaining('not ready'),
      config: { active_setup: 'local', parked: { route: 'grafana_cloud', status: 'ok', status_detail: null } },
    });
    expect(toLocal.config.parked.checked_at).not.toBeNull();

    local.behave(null);
    await ctx.http.post('/connectors/loki_logs/checks');
    const toProd = (await ctx.http.post('/connectors/loki_logs/setup', { setup: 'prod' })).body.data;
    expect(toProd).toMatchObject({
      status: 'ok',
      config: { active_setup: 'prod', parked: { route: 'direct', url: local.url, status: 'ok' } },
    });
  });
});

const prodRecord = (minutes: number, body: string): OtelRecord => ({
  at: minutesAgo(minutes),
  service: 'shop-api',
  resource: { 'deployment.environment.name': 'prod' },
  severity: 17,
  body,
  attributes: { 'http.response.status_code': 500, 'http.request.method': 'POST', 'http.route': '/orders' },
});

const SOURCES = [
  { uid: 'prom', name: 'Prometheus', type: 'prometheus' },
  { uid: 'loki-main', name: 'Loki (prod)', type: 'loki' },
];

const connectGrafana = (ctx: Ctx, body: Record<string, unknown>) =>
  ctx.http.post('/connectors/loki_logs/connect', { route: 'grafana_url', ...body });

describe('Loki behind a self-hosted Grafana', () => {
  it('lists the Loki data sources, connects with the service account token, and keeps the token in the Keychain only', async () => {
    const { ctx, loki, keychain } = await withLoki((one) => one.grafana(SOURCES).requireToken('sa-secret-1'));
    const connected = await connectGrafana(ctx, { url: `${loki.url}/`, token: 'sa-secret-1' });
    expect(connected.status).toBe(202);
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({
      status: 'ok',
      via: 'Grafana API',
      account_label: 'Loki (prod)',
      config: { route: 'grafana_url', url: loki.url, datasource_uid: 'loki-main', org_id: '', active_setup: 'prod' },
    });
    expect(loki.requests.map((request) => request.path)).toEqual([
      '/api/datasources',
      '/api/datasources/proxy/uid/loki-main/loki/api/v1/labels',
    ]);
    expect(keychain.values.get('connection:loki_logs_token_prod')).toBe('sa-secret-1');
    expect(await mcpNames(ctx)).not.toContain('grafana');

    await scanSource(ctx, 'loki_logs', { envs: ['prod'] });
    await ctx.http.post('/connectors/loki_logs/checks');
    const everything = JSON.stringify([
      (await ctx.http.get('/connectors')).body,
      (await ctx.http.get('/alerts')).body,
      (await ctx.http.get('/scans')).body,
      ctx.daemon.log,
    ]);
    expect(everything).not.toContain('sa-secret-1');
    expect(disk(ctx)).not.toContain('sa-secret-1');
  });

  it('gives a Scan the same Services, Alerts and Samples as Grafana Cloud does, asking through the data source proxy with the token only', async () => {
    const { ctx: cloud } = await withGrafana();
    const { ctx, loki } = await withLoki((one) => one.grafana(SOURCES).requireToken('sa-secret-2'));
    await connectGrafana(ctx, { url: loki.url, token: 'sa-secret-2' });
    const read = async (one: Ctx) => {
      await scanSource(one, 'loki_logs', { envs: ['prod'] });
      const alerts = await alertList(one);
      return {
        services: (await one.http.get('/services')).body.data.map((s: { name: string; env: string }) => [
          s.name,
          s.env,
        ]),
        alerts: alerts
          .map((a: Record<string, unknown>) => [a.title, a.severity, a.event_count, a.http_status, a.log_line])
          .sort(),
        samples: (
          await Promise.all(
            alerts.map(async (a: { id: string }) =>
              ((await one.http.get(`/alerts/${a.id}`)).body.data.samples as { message: string }[]).map(
                (x) => x.message,
              ),
            ),
          )
        )
          .flat()
          .sort(),
      };
    };
    const viaCloud = await read(cloud);
    const viaGrafana = await read(ctx);
    expect(viaGrafana.alerts).toHaveLength(2);
    expect(viaGrafana).toEqual(viaCloud);
    const queries = loki.requests.filter((request) => request.path.includes('/query'));
    expect(queries.length).toBeGreaterThan(3);
    for (const { path: asked, headers } of queries) {
      expect(asked.startsWith('/api/datasources/proxy/uid/loki-main/loki/api/v1/')).toBe(true);
      expect(headers.authorization).toBe('Bearer sa-secret-2');
      expect(headers['x-scope-orgid']).toBeUndefined();
    }
  });

  it('refuses a token Grafana refuses, an address that is not a Grafana, a Grafana with no Loki and one nothing answers at, storing nothing', async () => {
    const { ctx, loki, keychain } = await withLoki((one) => one.grafana(SOURCES).requireToken('right'));
    expect(await connectGrafana(ctx, { url: loki.url, token: 'wrong' })).toMatchObject({
      status: 422,
      body: { error: { code: 'validation_failed', message: 'Grafana refused the token' } },
    });
    const none = await aLoki((one) => one.grafana([SOURCES[0] as (typeof SOURCES)[number]]));
    expect(await connectGrafana(ctx, { url: none.url, token: 'any' })).toMatchObject({
      status: 422,
      body: { error: { message: 'that Grafana has no Loki data source' } },
    });
    const plain = await aLoki((one) => one.behave('notALoki'));
    expect(await connectGrafana(ctx, { url: plain.url, token: 'any' })).toMatchObject({
      status: 422,
      body: { error: { message: 'that address is not a Grafana' } },
    });
    const closed = await connectGrafana(ctx, { url: await closedAddress(), token: 'any' });
    expect(closed.status).toBe(502);
    expect(closed.body.error.message).toMatch(/^Could not reach Grafana at 127\.0\.0\.1:\d+/);
    expect(await connectGrafana(ctx, { url: loki.url })).toMatchObject({
      status: 400,
      body: { error: { code: 'validation_failed', message: 'a service account token is required' } },
    });
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({ status: 'off', config: { url: '' } });
    expect([...keychain.values.keys()]).toEqual([]);
  });

  it('waits on the pick when the Grafana has several Loki data sources, lists them for either setup, and finishes when one is picked', async () => {
    const two = [...SOURCES, { uid: 'loki-two', name: 'Loki (staging)', type: 'loki' }];
    const { ctx, loki } = await withLoki((one) => one.grafana(two).requireToken('sa-secret-3'));
    await connectGrafana(ctx, { url: loki.url, token: 'sa-secret-3' });
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({
      status: 'auth',
      pick: 'data_source',
      config: { route: 'grafana_url', datasource_uid: '' },
    });
    const listed = await ctx.http.get('/connectors/loki_logs/datasources?setup=prod');
    expect(listed.body.data).toEqual([
      { id: 'loki-main', name: 'Loki (prod)' },
      { id: 'loki-two', name: 'Loki (staging)' },
    ]);
    // The token is kept: the pick needs none again.
    expect((await connectGrafana(ctx, { datasource_uid: 'nope' })).status).toBe(422);
    expect((await connectGrafana(ctx, { datasource_uid: 'loki-two' })).status).toBe(202);
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({
      status: 'ok',
      pick: null,
      account_label: 'Loki (staging)',
      config: { datasource_uid: 'loki-two' },
    });
    const refusedList = await ctx.http.get('/connectors/loki_logs/datasources?setup=local');
    expect(refusedList).toMatchObject({ status: 409, body: { error: { code: 'invalid_state' } } });
  });

  it('configures a Local Grafana beside the active setup with its own token, and reads it as its own status', async () => {
    const { ctx, keychain, grafana } = await withGrafana();
    const local = await aLoki((one) => one.grafana(SOURCES).requireToken('sa-local'));
    const cloudCalls = grafana.calls().length;
    await connectGrafana(ctx, { setup: 'local', url: local.url, token: 'sa-local' });
    expect((await connectorOf(ctx, 'loki_logs')).config.parked).toMatchObject({
      route: 'grafana_url',
      url: local.url,
      datasource_uid: 'loki-main',
      status: 'ok',
    });
    expect(keychain.values.get('connection:loki_logs_token_local')).toBe('sa-local');
    expect(grafana.calls()).toHaveLength(cloudCalls);
    // The token the Grafana later refuses reads as the parked setup's reason, not the Connector's.
    local.requireToken('rotated');
    await ctx.http.patch('/connectors/loki_logs', { config: { parked: { org_id: '' } } });
    expect(await connectorOf(ctx, 'loki_logs')).toMatchObject({
      status: 'ok',
      config: { parked: { status: 'auth', status_detail: expect.stringContaining('Grafana refused the token') } },
    });
    // Use this setup, then Disconnect: the active setup's token goes, and the other's stays.
    keychain.values.set('connection:loki_logs_token_prod', 'prod-token');
    await ctx.http.post('/connectors/loki_logs/setup', { setup: 'local' });
    await ctx.http.delete('/connectors/loki_logs/credentials');
    expect(keychain.values.has('connection:loki_logs_token_local')).toBe(false);
    expect(keychain.values.get('connection:loki_logs_token_prod')).toBe('prod-token');
  });

  it('gives the agent no Grafana server for it, and a brief with the Samples and the filter only', () => {
    const rule = logSourceRule(ConnectorId.LokiLogs, 'grafana_url');
    expect(rule).toContain('You have no log tool');
    expect(rule).not.toContain('Grafana MCP');
  });
});
