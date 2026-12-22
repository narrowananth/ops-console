import { expect, test } from '@playwright/test';
import { openPullRequest, PULL, pullRequest, routeHost } from './pr-host-fixture';

const file = (name: string) => ({ name, additions: 1, deletions: 0, lines: [{ sign: '+', text: 'const one = 1;' }] });

test('Viewed ticks are kept with the pull request: a reload, or another browser, shows the same ones', async ({
  page,
}) => {
  const detail = {
    current: pullRequest({
      files: [file('src/a.ts'), file('src/b.ts')],
      viewed_files: ['src/a.ts'],
      capabilities: ['viewed_on_host'],
    }),
  };
  const sent = await routeHost(page, detail, (one) => {
    const { path, viewed } = one.body as { path: string; viewed: boolean };
    const rest = detail.current.viewed_files.filter((name) => name !== path);
    detail.current = { ...detail.current, viewed_files: viewed ? [...rest, path] : rest };
    return { status: 200, json: { data: detail.current.viewed_files } };
  });
  await openPullRequest(page);
  await page.getByRole('tab', { name: 'Files changed' }).click();
  await expect(page.getByText('1 / 2 viewed')).toBeVisible();
  await expect(page.getByTitle(/kept on github/)).toBeVisible();

  await page.getByRole('region', { name: 'src/b.ts' }).getByText('Viewed', { exact: true }).click();
  await expect(page.getByText('2 / 2 viewed')).toBeVisible();
  await page.getByRole('region', { name: 'src/a.ts' }).getByText('Viewed', { exact: true }).click();
  await expect(page.getByText('1 / 2 viewed')).toBeVisible();

  await page.reload();
  await page.getByRole('tab', { name: 'Files changed' }).click();
  await expect(page.getByText('1 / 2 viewed')).toBeVisible();
  await expect(page.getByRole('region', { name: 'src/b.ts' }).getByRole('checkbox')).toBeChecked();
  expect(sent).toEqual([
    { method: 'PUT', path: `${PULL}/viewed`, body: { path: 'src/b.ts', viewed: true } },
    { method: 'PUT', path: `${PULL}/viewed`, body: { path: 'src/a.ts', viewed: false } },
  ]);
});

test('A tick the host refuses goes back, and says why', async ({ page }) => {
  const detail = { current: pullRequest({ files: [file('src/a.ts')], viewed_files: [] as string[] }) };
  await routeHost(page, detail, () => ({ status: 502, json: { error: { code: 'host_error', message: 'host down' } } }));
  await openPullRequest(page);
  await page.getByRole('tab', { name: 'Files changed' }).click();
  await page.getByRole('region', { name: 'src/a.ts' }).getByText('Viewed', { exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Could not keep the tick');
  await expect(page.getByText('0 / 1 viewed')).toBeVisible();
});
