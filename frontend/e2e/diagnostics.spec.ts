import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

test('Diagnostics shows the daemon log, its spans and processes, and saves an OTLP URL only without credentials', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/settings?tab=diagnostics#token=${daemon.token}`);
  for (const title of ['Daemon log', 'Daemon errors', 'Trace spans', 'Resources', 'Child processes', 'OTLP export']) {
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
  }
  const pane = page.getByRole('region', { name: 'Diagnostics' });
  await expect(pane.getByRole('link', { name: 'Failed runs' })).toHaveAttribute('href', '/activity?tab=failures');
  await expect(pane.getByRole('link', { name: 'Insights' })).toHaveAttribute('href', '/activity?tab=insights');

  const log = page.getByRole('region', { name: 'Daemon log' });
  await expect(log.getByText('INFO', { exact: true }).first()).toBeVisible();
  await log.getByText('Errors', { exact: true }).click();
  await expect(log.getByText('INFO', { exact: true })).toHaveCount(0);

  const spans = page.getByRole('region', { name: 'Trace spans' });
  await expect(spans.getByRole('cell', { name: /^GET \/api\// }).first()).toBeVisible();

  const otlp = page.getByRole('region', { name: 'OTLP export' });
  const traces = otlp.getByLabel('Traces');
  await traces.fill('http://user:pw@127.0.0.1:1/v1/traces');
  await otlp.getByRole('button', { name: 'Save' }).click();
  await expect(otlp.getByText(/must not hold a user name, password or query/)).toBeVisible();

  await traces.fill('http://127.0.0.1:1/v1/traces');
  await otlp.getByRole('button', { name: 'Save' }).click();
  await expect(otlp.getByText('saved here')).toBeVisible();
  await otlp.getByRole('button', { name: 'Test' }).first().click();
  await expect(otlp.getByText('Unreachable')).toBeVisible();

  await traces.fill('http://127.0.0.1:2/v1/traces');
  await otlp.getByRole('button', { name: 'Discard' }).click();
  await expect(traces).toHaveValue('http://127.0.0.1:1/v1/traces');

  const metrics = otlp.getByLabel('Metrics');
  await metrics.fill('http://127.0.0.1:1/v1/metrics');
  await otlp.getByRole('button', { name: 'Save' }).click();
  await expect(otlp.getByText('saved here')).toHaveCount(2);

  // The daemon is shared with the other specs: turn the export off again.
  await traces.fill('');
  await metrics.fill('');
  await otlp.getByRole('button', { name: 'Save' }).click();
  await expect(otlp.getByText('saved here')).toHaveCount(0);
});

test('Diagnostics reads the machine, retries a reading, opens the logs folder and copies a trace id', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // Opening the folder would start this machine's file manager: the spec answers the route and checks it was asked.
  let opened = 0;
  await page.route('**/api/diagnostics/logs-folder/open', (route) => {
    opened += 1;
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${daemon.url}/settings?tab=diagnostics#token=${daemon.token}`);

  const machine = page.getByRole('region', { name: 'This machine' });
  await expect(machine.getByText('cores', { exact: false }).first()).toBeVisible();
  await expect(machine.getByText(/daemon memory, pid \d+/)).toBeVisible();
  await expect(machine.getByText(/every \d+s, \d+ kept/)).toBeVisible();
  await machine.getByRole('button', { name: 'Retry' }).click();
  await expect(machine.getByText(/last (just now|\d+s ago)/)).toBeVisible();
  await machine.getByRole('button', { name: 'Open logs folder' }).click();
  await expect.poll(() => opened).toBe(1);

  await expect(page.getByText(/^Checked /)).toBeVisible();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText(/^Checked /)).toBeVisible();

  const resources = page.getByRole('region', { name: 'Resources' });
  for (const label of ['5 min', '15 min', '30 min', '1 h'])
    await expect(resources.getByText(label, { exact: true })).toBeVisible();
  await resources.getByText('30 min', { exact: true }).click();
  await expect(resources.getByText('average CPU', { exact: true })).toBeVisible();
  await expect(resources.getByRole('columnheader', { name: 'Kind' }).first()).toBeVisible();

  const spans = page.getByRole('region', { name: 'Trace spans' });
  await expect(spans.getByText(/lines? not read/)).toBeVisible();
  await spans.getByRole('button', { name: 'Copy trace id' }).first().click();
  await expect(spans.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^[0-9a-f]{32}$/);
});

test('Diagnostics sets what the daemon logs, shows heap growth and writes a heap snapshot', async ({ page }) => {
  await page.route('**/api/diagnostics/heap-snapshots', (route) =>
    route.fulfill({ status: 201, json: { data: { path: '/tmp/example/logs/daemon-1.heapsnapshot', bytes: 2048 } } }),
  );
  await page.goto(`${daemon.url}/settings?tab=diagnostics#token=${daemon.token}`);

  const logging = page.getByRole('region', { name: 'Logging' });
  const pushed = logging.getByRole('switch', { name: 'Log pushed events' });
  await expect(pushed).toHaveAttribute('aria-checked', 'false');
  await pushed.click();
  await expect(pushed).toHaveAttribute('aria-checked', 'true');
  await logging.getByRole('button', { name: 'Lowest level written' }).click();
  await page.getByRole('option', { name: /^Warnings/ }).click();
  await expect(logging.getByRole('button', { name: 'Lowest level written' })).toContainText('Warnings');
  await page.reload();
  await expect(pushed).toHaveAttribute('aria-checked', 'true');
  // The daemon is shared with the other specs: put the log back.
  await pushed.click();
  await logging.getByRole('button', { name: 'Lowest level written' }).click();
  await page.getByRole('option', { name: /^Info/ }).click();
  await expect(logging.getByRole('button', { name: 'Lowest level written' })).toContainText('Info');
  await expect(pushed).toHaveAttribute('aria-checked', 'false');

  const spans = page.getByRole('region', { name: 'Trace spans' });
  await expect(spans.getByRole('columnheader', { name: 'Heap growth' })).toBeVisible();

  const resources = page.getByRole('region', { name: 'Resources' });
  await resources.getByRole('button', { name: 'Heap snapshot' }).click();
  await expect(resources.getByTestId('heap-snapshot')).toContainText('daemon-1.heapsnapshot');
});
