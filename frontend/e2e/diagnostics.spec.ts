import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const show = (page: Page, view: string) =>
  page.getByRole('group', { name: 'Diagnostics view' }).getByText(view, { exact: true }).click();

test('Diagnostics shows the daemon log, its spans and processes, and saves an OTLP URL only without credentials', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/settings?tab=diagnostics#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Problems' })).toBeVisible();
  const pane = page.getByRole('region', { name: 'Diagnostics' });
  await expect(pane.getByRole('link', { name: 'Failed runs' })).toHaveAttribute('href', '/activity?tab=failures');
  await expect(pane.getByRole('link', { name: 'Insights' })).toHaveAttribute('href', '/activity?tab=insights');

  await show(page, 'Log');
  const log = page.getByRole('region', { name: 'Daemon log' });
  await expect(log.getByText('INFO', { exact: true }).first()).toBeVisible();
  await log.getByText('Errors', { exact: true }).click();
  await expect(log.getByText('INFO', { exact: true })).toHaveCount(0);

  await show(page, 'Traces');
  const spans = page.getByRole('region', { name: 'Trace spans' });
  await expect(spans.getByRole('cell', { name: /^GET \/api\// }).first()).toBeVisible();

  await show(page, 'Setup');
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
  await metrics.fill('http://127.0.0.1:2/v1/metrics');
  await otlp.getByRole('button', { name: 'Discard' }).click();
  await expect(metrics).toHaveValue('');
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
  await page.goto(`${daemon.url}/settings?tab=diagnostics&view=machine#token=${daemon.token}`);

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

  await show(page, 'Traces');
  const spans = page.getByRole('region', { name: 'Trace spans' });
  await expect(spans.getByText(/lines? not read/)).toBeVisible();
  await spans
    .getByRole('button', { name: /^GET \/api\// })
    .first()
    .click();
  await spans.getByRole('button', { name: 'Copy trace id' }).click();
  await expect(spans.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^[0-9a-f]{32}$/);
});

test('Diagnostics sets what the daemon logs, shows heap growth and writes a heap snapshot', async ({ page }) => {
  await page.route('**/api/diagnostics/heap-snapshots', (route) =>
    route.fulfill({ status: 201, json: { data: { path: '/tmp/example/logs/daemon-1.heapsnapshot', bytes: 2048 } } }),
  );
  await page.goto(`${daemon.url}/settings?tab=diagnostics&view=setup#token=${daemon.token}`);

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

  await show(page, 'Traces');
  const spent = page.getByRole('region', { name: 'Where the time goes' });
  await expect(spent.getByRole('columnheader', { name: 'Heap growth' })).toBeVisible();

  await show(page, 'Machine');
  const resources = page.getByRole('region', { name: 'Resources' });
  await resources.getByRole('button', { name: 'Heap snapshot' }).click();
  await expect(resources.getByTestId('heap-snapshot')).toContainText('daemon-1.heapsnapshot');
});

test('a Problem opens to each time it happened, its log and an agent, and stays hidden until it happens again', async ({
  page,
  request,
}) => {
  // A failure no other spec makes, posted as the page posts a request of its own that failed.
  const name = 'GET /api/e2e-problem';
  const fail = async () => {
    const now = Date.now();
    const answer = await request.post(`${daemon.url}/api/diagnostics/browser-spans`, {
      headers: { Authorization: `Bearer ${daemon.token}` },
      data: { spans: [{ name, start_ms: now - 20, end_ms: now, failure: 'upstream_failed' }] },
    });
    expect(answer.status()).toBe(204);
  };
  await fail();
  await fail();
  const sent: { description?: string; problem?: string }[] = [];
  await page.route('**/api/triage', async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 500, json: { message: 'No agent here' } });
  });
  await page.goto(`${daemon.url}/settings?tab=diagnostics#token=${daemon.token}`);

  const problems = page.getByRole('list', { name: 'Problems' });
  const row = problems.getByRole('listitem').filter({ hasText: name }).first();
  await row.getByRole('button').first().click();
  await expect(row.getByText('Trace id', { exact: true })).toBeVisible();
  await expect(row.getByRole('group', { name: 'Each time' }).getByRole('button').nth(1)).toBeVisible();

  await row.getByRole('button', { name: 'Ask an agent' }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(sent[0]?.problem).toMatch(/GET \/api\/e2e-problem[\s\S]*Trace id [0-9a-f]{32}/);
  // Log text is never passed off as what the operator said.
  expect(sent[0]?.description).toBeUndefined();

  await row.getByRole('button', { name: 'Show in the log' }).click();
  await expect(page).toHaveURL(/view=log&at=/);
  await expect(page.getByText(/^10 seconds either side of/)).toBeVisible();
  await page.goBack();

  await row.getByRole('button').first().click();
  await row.getByRole('button', { name: 'Hide', exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.reload();
  await expect(page.getByText(/hidden until/)).toBeVisible();
  await expect(row).toHaveCount(0);
  await fail();
  await expect(row).toBeVisible({ timeout: 15_000 });
});

test('the Log opens at the latest line, and Pause holds what it shows', async ({ page }) => {
  let count = 200;
  await page.route(/\/api\/diagnostics\/logs(\?.*)?$/, (route) => {
    const after = Number(new URL(route.request().url()).searchParams.get('after') ?? 0);
    const lines = Array.from({ length: count }, (_, index) => ({
      seq: index + 1,
      at: new Date(Date.UTC(2026, 11, 24, 9, 0, index)).toISOString(),
      level: 'info',
      context: 'Scan',
      message: `line number ${index + 1}.`,
    })).filter((line) => line.seq > after);
    return route.fulfill({
      json: { data: lines, meta: { next_cursor: String(count), kept: count, started_at: '2026-12-24T09:00:00.000Z' } },
    });
  });
  await page.goto(`${daemon.url}/settings?tab=diagnostics&view=log#token=${daemon.token}`);
  const log = page.getByRole('region', { name: 'Daemon log' });
  await expect(log.getByText('line number 200.')).toBeInViewport();

  await log.getByRole('button', { name: 'Pause' }).click();
  count = 201;
  await page.waitForTimeout(2500);
  await expect(log.getByText('line number 201.')).toHaveCount(0);
  await log.getByRole('button', { name: 'Resume' }).click();
  await expect(log.getByText('line number 201.')).toBeInViewport();
});
