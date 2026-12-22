import { expect, type Locator, test } from '@playwright/test';
import { HEAD, openPullRequest, PULL, pullRequest, routeHost } from './pr-host-fixture';

/** Opens the comment box on a line: its + shows while the pointer is on the line. */
async function commentOn(file: Locator, line: number, text: string) {
  await file
    .getByRole('row')
    .filter({ has: file.page().getByRole('cell', { name: String(line), exact: true }) })
    .first()
    .hover();
  await file.getByRole('button', { name: `Comment on line ${line}` }).click();
  await file.getByRole('textbox', { name: `Comment on src/cart.ts line ${line}` }).fill(text);
}

const CART = {
  name: 'src/cart.ts',
  additions: 1,
  deletions: 0,
  lines: [
    { sign: ' ', text: '@@ -1,1 +1,2 @@' },
    { sign: ' ', text: 'export function total() {' },
    { sign: '+', text: '  if (!cart.length) return 0;' },
  ],
};

test('Line comments wait in a review, survive a reload, and go to the host together with it', async ({ page }) => {
  const detail = { current: pullRequest({ files: [CART] }) };
  const sent = await routeHost(page, detail);
  await openPullRequest(page);
  await page.getByRole('tab', { name: 'Files changed' }).click();
  const file = page.getByRole('region', { name: 'src/cart.ts' });

  await commentOn(file, 2, 'Return early here?');
  await file.getByRole('button', { name: 'Start a review' }).click();
  await expect(file.getByRole('note', { name: 'Pending comment on line 2' })).toContainText('Return early here?');

  await commentOn(file, 1, 'Name it cartTotal');
  await file.getByRole('button', { name: 'Add to review' }).click();
  const bar = page.getByRole('region', { name: 'Pending review' });
  await expect(bar).toContainText('Your review · 2 pending comments');
  expect(sent).toEqual([]);

  await page.reload();
  await expect(bar).toContainText('Your review · 2 pending comments');
  await bar.getByRole('textbox', { name: 'Review summary' }).fill('Two small things.');
  await bar.getByRole('button', { name: 'Request changes' }).click();
  await expect(bar).toHaveCount(0);
  expect(sent).toEqual([
    {
      method: 'POST',
      path: `${PULL}/reviews`,
      body: {
        event: 'request_changes',
        body: 'Two small things.',
        comments: [
          { body: 'Return early here?', file_path: 'src/cart.ts', line: 2 },
          { body: 'Name it cartTotal', file_path: 'src/cart.ts', line: 1 },
        ],
        expected_head_sha: HEAD,
      },
    },
  ]);
});

test('Remove takes one pending comment out, and Discard drops the review', async ({ page }) => {
  const detail = { current: pullRequest({ files: [CART] }) };
  const sent = await routeHost(page, detail);
  await openPullRequest(page);
  await page.getByRole('tab', { name: 'Files changed' }).click();
  const file = page.getByRole('region', { name: 'src/cart.ts' });
  for (const line of [1, 2]) {
    await commentOn(file, line, `Note ${line}`);
    await file.getByRole('button', { name: /Start a review|Add to review/ }).click();
  }
  await file.getByRole('note', { name: 'Pending comment on line 1' }).getByRole('button', { name: 'Remove' }).click();
  const bar = page.getByRole('region', { name: 'Pending review' });
  await expect(bar).toContainText('1 pending comment');
  await bar.getByRole('button', { name: 'Discard' }).click();
  await expect(bar).toHaveCount(0);
  await expect(file.getByRole('note')).toHaveCount(0);
  expect(sent).toEqual([]);
});

test('A host that takes no line comments with a review offers no Start a review', async ({ page }) => {
  const base = pullRequest({ files: [CART] });
  const detail = { current: { ...base, capabilities: base.capabilities.filter((one) => one !== 'batch_review') } };
  await routeHost(page, detail);
  await openPullRequest(page);
  await page.getByRole('tab', { name: 'Files changed' }).click();
  const file = page.getByRole('region', { name: 'src/cart.ts' });
  await commentOn(file, 2, 'Return early here?');
  await expect(file.getByRole('button', { name: 'Add comment' })).toBeVisible();
  await expect(file.getByRole('button', { name: 'Start a review' })).toHaveCount(0);
});
