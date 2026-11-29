import { afterEach, describe, expect, it } from 'vitest';
import { type OtelRecord, otlpLine, writeLogFile } from './fakes/otlp';
import { alertLines, alertList, scanSource, startMonitor, stopAll } from './monitor-no-service-support';

afterEach(stopAll);

const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;

/** A failing record of the shop service. */
const shop = (minutes: number, extra: Partial<OtelRecord> = {}): OtelRecord => ({
  at: minutesAgo(minutes),
  service: 'shop-api',
  resource: { 'deployment.environment.name': 'prod' },
  severity: 17,
  body: 'NullPointerException in OrderService',
  attributes: { 'http.response.status_code': 500, 'http.request.method': 'POST', 'http.route': '/orders' },
  ...extra,
});

/** A record whose resource has no `service.name`. */
const unnamed = (minutes: number, extra: Partial<OtelRecord> = {}): OtelRecord =>
  shop(minutes, { service: undefined, ...extra });

/** A Log folder holding `records`, connected to the OpenTelemetry source. */
async function withLogs(records: OtelRecord[]) {
  const ctx = await startMonitor();
  await writeLogFile(
    ctx.logs,
    'logs.jsonl',
    records.map((record) => otlpLine(record)),
  );
  const connected = await ctx.http.post('/connectors/otel_logs/connect', { folder: ctx.logs });
  expect(connected.status).toBe(202);
  return ctx;
}

describe('OpenTelemetry records with no service.name', () => {
  it('reads a failing record with no service.name as the Service (no service) of its env, by status or by severity', async () => {
    const ctx = await withLogs([
      shop(5),
      // A status of 503 and no severity; an error severity and no status code.
      unnamed(6, { severity: undefined, body: 'upstream down', attributes: { 'http.response.status_code': 503 } }),
      unnamed(7, { body: 'test.error_log', attributes: {} }),
      // Another env, and a record that is not failing.
      unnamed(8, { resource: { 'deployment.environment.name': 'staging' } }),
      unnamed(9, { severity: 9, attributes: { 'http.response.status_code': 200 } }),
    ]);
    const ended = await scanSource(ctx, 'otel_logs', { envs: ['prod'] });
    expect(ended).toMatchObject({ status: 'ok' });
    expect((await ctx.http.get('/services')).body.data).toMatchObject([
      { name: '(no service)', env: 'prod' },
      { name: 'shop-api', env: 'prod' },
    ]);
    expect(await alertLines(ctx)).toEqual([
      ['(no service)', 'test.error_log'],
      ['(no service)', 'upstream down'],
      ['shop-api', 'NullPointerException in OrderService'],
    ]);
  });

  it('reads it with no Service restriction, and in a Scan of ticked Services only when it is ticked', async () => {
    const records = [shop(5), unnamed(6, { body: 'unnamed failure' })];
    const ticked = await withLogs(records);
    await scanSource(ticked, 'otel_logs', { envs: ['prod'], services: ['shop-api'] });
    expect(await alertLines(ticked)).toEqual([['shop-api', 'NullPointerException in OrderService']]);
    const only = await withLogs(records);
    await scanSource(only, 'otel_logs', { envs: ['prod'], services: ['(no service)'] });
    expect(await alertLines(only)).toEqual([['(no service)', 'unnamed failure']]);
  });

  it('lists (no service) with its error count in the log Services, counts its status codes and keeps a filter for its Alert', async () => {
    const ctx = await withLogs([shop(5), unnamed(6, { attributes: { 'http.response.status_code': 503 } }), unnamed(7)]);
    const listed = await ctx.http.get('/monitor/log-services?connector=otel_logs&window=24h&envs=prod');
    expect(listed.body.data).toMatchObject([
      { name: '(no service)', envs: ['prod'], errors: 2 },
      { name: 'shop-api', envs: ['prod'], errors: 1 },
    ]);
    const codes = await ctx.http.get('/monitor/status-codes?connector=otel_logs&window=24h');
    expect(codes.body.data).toEqual([
      { code: 500, count: 2 },
      { code: 503, count: 1 },
    ]);
    await scanSource(ctx, 'otel_logs', { envs: ['prod'] });
    const [found] = (await alertList(ctx)).filter(
      (alert: { service: { name: string } }) => alert.service.name === '(no service)',
    );
    // The Alert's filter names the Service, so a Recheck counts its records.
    const detail = (await ctx.http.get(`/alerts/${found.id}`)).body.data;
    expect(JSON.parse(detail.source_query)).toMatchObject({ service: '(no service)', env: 'prod' });
  });

  it('names the Service (no service) only for a record with no service.name, not for one that names itself', async () => {
    const ctx = await withLogs([shop(5), shop(6, { service: 'unknown_service:node', body: 'sdk default name' })]);
    const listed = await ctx.http.get('/monitor/log-services?connector=otel_logs&window=24h&envs=prod');
    expect(listed.body.data.map((one: { name: string }) => one.name).sort()).toEqual([
      'shop-api',
      'unknown_service:node',
    ]);
  });
});
