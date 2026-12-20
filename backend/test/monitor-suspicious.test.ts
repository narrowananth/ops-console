import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PupDatadog } from '../src/monitor/datadog';
import { fingerprint } from '../src/monitor/fingerprint';
import { fakeProgram, tempDir } from './helpers';
import { alertList, scanSource, startMonitor, stopAll } from './monitor-no-service-support';

afterEach(stopAll);

const PUP = fakeProgram(path.join(import.meta.dirname, 'fakes/pup.mjs'));

type Listed = {
  id: string;
  title: string;
  severity: string;
  fingerprint: string;
  suspicious: string | null;
  route: { path: string };
  service: { id: string };
};

/** Two failing logs with the same status, count and message: a probe of /wp-login.php and a normal route. */
const log = (id: string, route: string) => ({
  at: Date.now() - 5 * 60_000,
  id,
  env: 'prod',
  service: 'shop-api',
  status: 404,
  method: 'POST',
  path: route,
  message: 'Not Found',
});

describe('Suspicious Alerts', () => {
  it('lists an Alert whose route is a probe path with its reason, a normal one with null, and changes nothing else', async () => {
    const state = path.join(await tempDir('ops-console-pup-'), 'state.json');
    writeFileSync(state, JSON.stringify({ logs: [log('a', '/wp-login.php'), log('b', '/v1/orders')] }));
    process.env.PUP_FAKE_STATE = state;
    const ctx = await startMonitor({ datadog: new PupDatadog(PUP) });
    await scanSource(ctx, 'datadog', { envs: ['prod'] });

    const list: Listed[] = await alertList(ctx);
    // Both are listed: the badge only labels.
    expect(list.map((alert) => alert.route.path).sort()).toEqual(['/v1/orders', '/wp-login.php']);
    const probe = list.find((alert) => alert.route.path === '/wp-login.php');
    const normal = list.find((alert) => alert.route.path === '/v1/orders');
    expect(probe?.suspicious).toBe('Known probe path');
    expect(normal?.suspicious).toBeNull();

    // The same read ranks both alike, and the Fingerprint is the one the Route, status and message give.
    expect(probe?.severity).toBe(normal?.severity);
    expect(probe?.fingerprint).toBe(fingerprint(probe?.service.id ?? '', 'POST', '/wp-login.php', 'Not Found', 404));

    // The detail carries the reason too.
    const detail = (await ctx.http.get(`/alerts/${probe?.id}`)).body.data;
    expect(detail.suspicious).toBe('Known probe path');
  });
});
