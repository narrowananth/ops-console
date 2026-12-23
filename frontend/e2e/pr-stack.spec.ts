import { expect, test } from '@playwright/test';
import { openPullRequest, pullRequest, routeHost } from './pr-host-fixture';

const STACK = [
  { number: 6, title: 'Cart model', branch: 'cart/model', base_branch: 'main' },
  { number: 7, title: 'Guard empty carts', branch: 'fix/empty-cart', base_branch: 'cart/model' },
  { number: 9, title: 'Empty cart page', branch: 'cart/page', base_branch: 'fix/empty-cart' },
];

test('A stacked pull request shows its stack top first, marks itself, and opens the one under it', async ({ page }) => {
  const detail = { current: pullRequest({ base_branch: 'cart/model', stack: STACK }) };
  await routeHost(page, detail);
  await page.route('**/api/repos/r1/pull-requests/6', (route) =>
    route.fulfill({
      json: { data: pullRequest({ number: 6, title: 'Cart model', branch: 'cart/model', stack: STACK }) },
    }),
  );
  await openPullRequest(page);

  const card = page.getByRole('region', { name: 'Stack' });
  await expect(card.getByRole('heading')).toHaveText('Stack · 2 of 3');
  await expect(card.getByRole('listitem')).toHaveText(['#9 Empty cart page', '#7 Guard empty carts', '#6 Cart model']);
  await expect(card.locator('[aria-current="page"]')).toHaveText('#7 Guard empty carts');
  await expect(card).toContainText('into main');

  await page.getByRole('link', { name: 'stacked on #6' }).click();
  await expect(page).toHaveURL(/pr=r1%2F6/);
  await expect(page.getByRole('heading', { name: '#6 Cart model' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Stack' }).getByRole('heading')).toHaveText('Stack · 1 of 3');
});

test('A pull request on its own shows no stack', async ({ page }) => {
  const detail = { current: pullRequest() };
  await routeHost(page, detail);
  await openPullRequest(page);
  await expect(page.getByRole('heading', { name: '#7 Guard empty carts' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Stack' })).toHaveCount(0);
  await expect(page.getByText(/stacked on/)).toHaveCount(0);
});
