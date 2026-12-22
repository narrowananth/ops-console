import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const entry = (name: string, version: string, license: string, notice: string, source: string | null) => ({
  name,
  version,
  license,
  bundles: ['web-ui'],
  source_url: source,
  notice,
});

const MANIFEST = {
  schema_version: 1,
  generated_at: '2026-12-22T10:00:00.000Z',
  entries: [
    entry('react', '18.3.1', 'MIT', 'MIT License\n\nCopyright (c) Meta Platforms', 'https://github.com/facebook/react'),
    entry('zod', '4.6.7', 'MIT', 'MIT License\n\nCopyright (c) Colin McDonnell', 'https://github.com/colinhacks/zod'),
    entry('dompurify', '3.5.0', '(MPL-2.0 OR Apache-2.0)', '', null),
  ],
};

const panel = (page: Page) => page.getByRole('region', { name: 'Open-source licenses', exact: true }).last();

test('the built UI ships a license list the page reads', async ({ request }) => {
  const answer = await request.get(`${daemon.url}/third-party-licenses.json`);
  expect(answer.ok()).toBe(true);
  const manifest = (await answer.json()) as { entries: { name: string }[] };
  expect(manifest.entries.map((one) => one.name)).toContain('react');
});

test('Open-source licenses counts, searches and shows a notice; About links to it', async ({ page }) => {
  await page.route('**/third-party-licenses.json', (route) => route.fulfill({ json: MANIFEST }));
  await page.goto(`${daemon.url}/settings?tab=about#token=${daemon.token}`);
  await page.getByRole('link', { name: 'View' }).click();
  await expect(page).toHaveURL(/tab=licenses/);
  await expect(panel(page)).toContainText('3 packages');
  const list = panel(page).getByRole('list', { name: 'Packages' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(list.getByRole('link', { name: 'Source of react' })).toHaveAttribute(
    'href',
    'https://github.com/facebook/react',
  );

  await panel(page).getByRole('searchbox', { name: 'Search licenses' }).fill('apache');
  await expect(panel(page)).toContainText('1 of 3 packages matching “apache”');
  const purify = list.getByRole('listitem', { name: 'dompurify' });
  await purify.getByRole('button', { name: 'Notice' }).click();
  await expect(purify).toContainText('dompurify ships no license file. Its package declares (MPL-2.0 OR Apache-2.0).');

  await panel(page).getByRole('searchbox', { name: 'Search licenses' }).fill('nothing-like-this');
  await expect(panel(page)).toContainText('No package matches “nothing-like-this”.');
});

test('Open-source licenses says when the list cannot be read and tries again', async ({ page }) => {
  let fail = true;
  await page.route('**/third-party-licenses.json', (route) =>
    fail ? route.fulfill({ status: 500, body: 'no' }) : route.fulfill({ json: MANIFEST }),
  );
  await page.goto(`${daemon.url}/settings?tab=licenses#token=${daemon.token}`);
  await expect(panel(page).getByRole('alert')).toContainText('Could not read the license list: the list answered 500.');
  fail = false;
  await panel(page).getByRole('button', { name: 'Try again' }).click();
  await expect(panel(page)).toContainText('3 packages');
});
