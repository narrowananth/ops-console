import { ConnectorId, DEFAULT_CONNECTOR_CONFIG, HealthStatus } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeKeychain } from './fakes/keychain';
import { FakeGrafana } from './fakes/loki-logs';
import {
  alertLines,
  alertList,
  hosted,
  scanSource,
  setConnector,
  startMonitor,
  stopAll,
} from './monitor-no-service-support';

afterEach(stopAll);

const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;

/** A stream of the shop service, and one whose labels name an env but no service. */
const SHOP = { service_name: 'shop-api', deployment_environment_name: 'prod' };
const UNNAMED = { deployment_environment_name: 'prod' };

/** A failing JSON line, `minutes` ago. */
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

type Entry = ReturnType<typeof failure>;

/** A Grafana Cloud stand-in with one stream per entry of `streams`, and the Loki Connector connected to it. */
async function withLoki(streams: [Record<string, string>, Entry[]][]) {
  const grafana = await FakeGrafana.start();
  hosted.push(grafana);
  for (const [labels, entries] of streams) grafana.stream(labels, entries);
  const keychain = new FakeKeychain();
  await grafana.signedIn(keychain);
  const ctx = await startMonitor({ hosts: { grafana: grafana.url }, keychain });
  setConnector(ctx.store, ConnectorId.LokiLogs, {
    status: HealthStatus.Ok,
    config: JSON.stringify({ ...DEFAULT_CONNECTOR_CONFIG[ConnectorId.LokiLogs], datasource_uid: 'loki-main' }),
  });
  return ctx;
}

describe('Loki streams with no service_name label', () => {
  it('reads a failing line of a stream with no service_name as the Service (no service) of its env, and groups its Alert like any Service', async () => {
    const ctx = await withLoki([
      [SHOP, [failure(5)]],
      [
        UNNAMED,
        [
          failure(6, { status: 503, method: 'GET', path: '/health', message: 'upstream down' }),
          failure(7, { status: 503, method: 'GET', path: '/health', message: 'upstream down' }),
          // A line that is not failing.
          failure(8, { status: 200, level: 'info' }),
        ],
      ],
      // Another env.
      [{ deployment_environment_name: 'staging' }, [failure(9)]],
    ]);
    const ended = await scanSource(ctx, 'loki_logs', { envs: ['prod'] });
    expect(ended).toMatchObject({ status: 'ok' });
    expect((await ctx.http.get('/services')).body.data).toMatchObject([
      { name: '(no service)', env: 'prod' },
      { name: 'shop-api', env: 'prod' },
    ]);
    const list = await alertList(ctx);
    expect(list.map((alert: { title: string }) => alert.title).sort()).toEqual([
      '500 POST /orders failing on shop-api',
      '503 GET /health failing on (no service)',
    ]);
    const found = list.find((alert: { service: { name: string } }) => alert.service.name === '(no service)');
    expect(found).toMatchObject({ http_status: 503, log_line: 'upstream down' });
    // Its Alert reads both lines, and its filter names the Service so a Recheck finds them again.
    const detail = (await ctx.http.get(`/alerts/${found.id}`)).body.data;
    expect(detail.samples).toHaveLength(2);
    expect(JSON.parse(detail.source_query)).toMatchObject({ service: '(no service)', env: 'prod', status: 503 });
  });

  it('reads it with no Service restriction, and in a Scan of ticked Services only when it is ticked', async () => {
    const streams: [Record<string, string>, Entry[]][] = [
      [SHOP, [failure(5)]],
      [UNNAMED, [failure(6, { message: 'unnamed failure' })]],
    ];
    const ticked = await withLoki(streams);
    await scanSource(ticked, 'loki_logs', { envs: ['prod'], services: ['shop-api'] });
    expect(await alertLines(ticked)).toEqual([['shop-api', 'NullPointerException in OrderService']]);
    const only = await withLoki(streams);
    await scanSource(only, 'loki_logs', { envs: ['prod'], services: ['(no service)'] });
    expect(await alertLines(only)).toEqual([['(no service)', 'unnamed failure']]);
  });

  it('lists (no service) with its error count in the log Services, and counts its status codes', async () => {
    const ctx = await withLoki([
      [SHOP, [failure(5)]],
      [UNNAMED, [failure(6, { status: 503 }), failure(7, { status: 503 })]],
    ]);
    const listed = await ctx.http.get('/monitor/log-services?connector=loki_logs&window=24h&envs=prod');
    expect(listed.body.data).toMatchObject([
      { name: '(no service)', envs: ['prod'], errors: 2 },
      { name: 'shop-api', envs: ['prod'], errors: 1 },
    ]);
    const codes = await ctx.http.get('/monitor/status-codes?connector=loki_logs&window=24h');
    expect(codes.body.data).toEqual([
      { code: 503, count: 2 },
      { code: 500, count: 1 },
    ]);
  });

  it('lists no (no service) when every failing line names its service', async () => {
    const ctx = await withLoki([
      [SHOP, [failure(5)]],
      [UNNAMED, [failure(6, { status: 200, level: 'info' })]],
    ]);
    const listed = await ctx.http.get('/monitor/log-services?connector=loki_logs&window=24h&envs=prod');
    expect(listed.body.data.map((one: { name: string }) => one.name)).toEqual(['shop-api']);
  });
});
