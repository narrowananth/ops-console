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
