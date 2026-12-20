import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PupDatadog } from '../src/monitor/datadog';
import { fakeProgram, tempDir } from './helpers';
import { alertLines, alertList, type Ctx, scanSource, startMonitor, stopAll } from './monitor-no-service-support';

afterEach(stopAll);

const PUP = fakeProgram(path.join(import.meta.dirname, 'fakes/pup.mjs'));
const minutesAgo = (minutes: number) => Date.now() - minutes * 60_000;

type Log = {
  at: number;
  id: string;
  env?: string;
  service?: string;
  status?: number;
  method?: string;
  path?: string;
  message: string;
};

/** A log of the shop service, failing with a 500 on a route. */
const shop = (id: string, extra: Partial<Log> = {}): Log => ({
  at: minutesAgo(5),
  id,
  env: 'prod',
  service: 'shop-api',
  status: 500,
  method: 'POST',
  path: '/orders',
  message: 'NullPointerException in OrderService',
  ...extra,
});

/** A log with no `service` tag. */
const unnamed = (id: string, extra: Partial<Log> = {}): Log => shop(id, { service: undefined, ...extra });

/** A daemon whose Datadog is the `pup` stand-in over `logs`. */
async function withDatadog(logs: Log[]): Promise<Ctx> {
  const state = path.join(await tempDir('ops-console-pup-'), 'state.json');
  writeFileSync(state, JSON.stringify({ logs }));
  process.env.PUP_FAKE_STATE = state;
  return startMonitor({ datadog: new PupDatadog(PUP) });
}

describe('Datadog logs with no service tag', () => {
  it('reads a failing log with no service tag as the Service (no service) of its env, and groups its Alert like any Service', async () => {
    const ctx = await withDatadog([
      shop('a'),
      unnamed('b', { status: 503, method: 'GET', path: '/health', message: 'upstream down' }),
      unnamed('c', { status: 503, method: 'GET', path: '/health', message: 'upstream down' }),
      // Another env, and a log that is not failing.
      unnamed('d', { env: 'staging' }),
      unnamed('e', { status: 200 }),
    ]);
    const ended = await scanSource(ctx, 'datadog', { envs: ['prod'] });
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
    expect(found).toMatchObject({
      http_status: 503,
      route: { method: 'GET', path: '/health' },
      log_line: 'upstream down',
    });
    // Its Alert reads both logs, and its query finds them again.
    const detail = (await ctx.http.get(`/alerts/${found.id}`)).body.data;
    expect(detail.samples).toHaveLength(2);
    expect(detail.source_query).toContain('-service:*');
  });

  it('reads it with no Service restriction, and in a Scan of ticked Services only when it is ticked', async () => {
    const logs = [shop('a'), unnamed('b', { message: 'unnamed failure' })];
    const ticked = await withDatadog(logs);
    await scanSource(ticked, 'datadog', { envs: ['prod'], services: ['shop-api'] });
    expect(await alertLines(ticked)).toEqual([['shop-api', 'NullPointerException in OrderService']]);
    const only = await withDatadog(logs);
    await scanSource(only, 'datadog', { envs: ['prod'], services: ['(no service)'] });
    expect(await alertLines(only)).toEqual([['(no service)', 'unnamed failure']]);
  });

  it('lists (no service) with its error count in the log Services, and counts its status codes', async () => {
    const ctx = await withDatadog([shop('a'), unnamed('b', { status: 503 }), unnamed('c', { status: 503 })]);
    const listed = await ctx.http.get('/monitor/log-services?connector=datadog&window=24h&envs=prod');
    expect(listed.body.data).toMatchObject([
      { name: '(no service)', envs: ['prod'], errors: 2 },
      { name: 'shop-api', envs: ['prod'], errors: 1 },
    ]);
    const codes = await ctx.http.get('/monitor/status-codes?connector=datadog&window=24h');
    expect(codes.body.data).toEqual([
      { code: 503, count: 2 },
      { code: 500, count: 1 },
    ]);
  });

  it('lists no (no service) when every failing log names its service', async () => {
    const ctx = await withDatadog([shop('a'), unnamed('b', { status: 200 })]);
    const listed = await ctx.http.get('/monitor/log-services?connector=datadog&window=24h&envs=prod');
    expect(listed.body.data.map((one: { name: string }) => one.name)).toEqual(['shop-api']);
  });
});
