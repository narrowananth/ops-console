import { expect, test } from '@playwright/test';
import { HEAD, NOW, openPullRequest, PULL, pullRequest, routeHost } from './pr-host-fixture';

test('Merge asks for a method, names the commit read, and can delete the branch and drop agent credit', async ({
  page,
}) => {
  const detail = { current: pullRequest() };
  const sent = await routeHost(page, detail);
  await openPullRequest(page);

  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Merge #7?' });
  await expect(dialog).toContainText('9c1e4b7');
  // The host's default comes first and is picked.
  await expect(dialog.getByRole('radio', { name: 'Squash' })).toBeChecked();
  await dialog.getByText('Remove agent credit from the message').click();
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(sent).toEqual([
    {
      method: 'POST',
      path: `${PULL}/merge`,
      body: { expected_head_sha: HEAD, method: 'squash', delete_branch: true, remove_agent_credit: true },
    },
  ]);
});

test('Merge starts with the Default merge method the repository allows, and Settings puts the repository default back', async ({
  page,
}) => {
  const detail = { current: pullRequest() };
  await routeHost(page, detail);
  const stored: { merge_method: string | null } = { merge_method: 'rebase' };
  const patches: unknown[] = [];
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() as { merge_method: string | null };
      patches.push(body);
      stored.merge_method = body.merge_method;
    }
    const real = await route.fetch({ method: 'GET', postData: undefined });
    const body = (await real.json()) as { data: Record<string, unknown> };
    return route.fulfill({ json: { data: { ...body.data, ...stored } } });
  });
  await openPullRequest(page);
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Merge #7?' });
  await expect(dialog.getByRole('radio', { name: 'Rebase' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  await page.goto(`${page.url().split('/').slice(0, 3).join('/')}/settings?tab=diffs`);
  const defaults = page.getByRole('group', { name: 'Default merge method' });
  await expect(defaults.getByRole('radio', { name: 'Rebase' })).toBeChecked();
  await defaults.getByText('Repository default', { exact: true }).click();
  await expect.poll(() => patches).toEqual([{ merge_method: null }]);
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('A merge refused because the branch moved says so and reads the pull request again', async ({ page }) => {
  const detail = { current: pullRequest() };
  await routeHost(page, detail, () => ({
    status: 409,
    json: { error: { code: 'head_moved', message: 'moved' } },
  }));
  await openPullRequest(page);
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Merge #7?' });
  await dialog.getByRole('radio', { name: 'Rebase' }).check({ force: true });
  await expect(dialog.getByText('Remove agent credit from the message')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Merge', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('Someone pushed to the branch since you read it');
});

test('Merge when ready sets auto-merge, which shows on the page and turns off from the menu', async ({ page }) => {
  const detail = { current: pullRequest() };
  const sent = await routeHost(page, detail, (one) => {
    detail.current = pullRequest({ auto_merge: one.method === 'PUT' ? 'squash' : null });
    return { status: 200, json: { data: detail.current } };
  });
  await openPullRequest(page);
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.getByRole('button', { name: 'Merge when ready' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Auto-merge is on' })).toContainText('squash');

  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Turn off auto-merge' }).click();
  await expect(page.getByText('Auto-merge is on')).toHaveCount(0);
  expect(sent).toEqual([
    { method: 'PUT', path: `${PULL}/auto-merge`, body: { method: 'squash', expected_head_sha: HEAD } },
    { method: 'DELETE', path: `${PULL}/auto-merge`, body: null },
  ]);
});

test('Edit, draft, close, reopen and update branch go to the host from the More actions menu', async ({ page }) => {
  const detail = { current: pullRequest() };
  const sent = await routeHost(page, detail, (one) => {
    const body = (one.body ?? {}) as Record<string, unknown>;
    if (one.method === 'PATCH') detail.current = { ...detail.current, ...body } as typeof detail.current;
    return { status: 200, json: { data: detail.current } };
  });
  await openPullRequest(page);
  const menu = page.getByRole('button', { name: 'More actions' });

  await menu.click();
  await page.getByRole('menuitem', { name: 'Edit title and description' }).click();
  const edit = page.getByRole('alertdialog', { name: 'Edit title and description' });
  await edit.getByRole('textbox', { name: 'Title' }).fill('Guard empty and null carts');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { name: '#7 Guard empty and null carts' })).toBeVisible();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Convert to draft' }).click();
  await expect(page.getByRole('button', { name: 'Merge', exact: true })).toBeDisabled();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Update branch' }).click();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Close PR…' }).click();
  await page.getByRole('alertdialog', { name: 'Close #7?' }).getByRole('button', { name: 'Close PR' }).click();
  await menu.click();
  await expect(page.getByRole('menuitem', { name: 'Reopen PR' })).toBeVisible();
  await page.keyboard.press('Escape');

  expect(sent).toEqual([
    { method: 'PATCH', path: PULL, body: { title: 'Guard empty and null carts' } },
    { method: 'PATCH', path: PULL, body: { draft: true } },
    { method: 'POST', path: `${PULL}/update-branch`, body: { expected_head_sha: HEAD } },
    { method: 'PATCH', path: PULL, body: { state: 'closed' } },
  ]);
});

test('A merged pull request offers Revert, which opens the new one, and Delete branch, which asks first', async ({
  page,
}) => {
  const detail = { current: pullRequest({ state: 'merged', merged_at: NOW }) };
  const sent = await routeHost(page, detail, (one) =>
    one.path.endsWith('/revert')
      ? {
          status: 201,
          json: {
            data: { number: 8, url: 'https://github.com/example/checkout-api/pull/8', branch: 'revert-7-9c1e4b7' },
          },
        }
      : { status: 200, json: { data: detail.current } },
  );
  await openPullRequest(page);
  const menu = page.getByRole('button', { name: 'More actions' });
  await menu.click();
  await expect(page.getByRole('menuitem', { name: /Close PR|Reopen PR/ })).toHaveCount(0);
  await page.getByRole('menuitem', { name: 'Delete branch…' }).click();
  await page
    .getByRole('alertdialog', { name: 'Delete fix/empty-cart?' })
    .getByRole('button', { name: 'Delete branch' })
    .click();

  await menu.click();
  await page.getByRole('menuitem', { name: 'Revert…' }).click();
  await page.getByRole('alertdialog', { name: 'Revert #7?' }).getByRole('button', { name: 'Open revert PR' }).click();
  await expect(page).toHaveURL(/pr=r1%2F8/);
  expect(sent.map((one) => `${one.method} ${one.path}`)).toEqual([`DELETE ${PULL}/branch`, `POST ${PULL}/revert`]);
});

test('GitLab says merge request: Review MR, the button titles and Close MR in the menu', async ({ page }) => {
  const detail = {
    current: pullRequest({ host: 'gitlab', url: 'https://gitlab.com/example/checkout-api/-/merge_requests/7' }),
  };
  await routeHost(page, detail);
  await openPullRequest(page);
  await expect(page.getByRole('button', { name: 'Review MR' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveAttribute(
    'title',
    /^Approve this merge request/,
  );
  await expect(page.getByRole('button', { name: 'Merge', exact: true })).toHaveAttribute(
    'title',
    'Merge this merge request on the Git host. You confirm first.',
  );
  await page.getByRole('button', { name: 'More actions' }).click();
  await expect(page.getByRole('menuitem', { name: 'Close MR…' })).toBeVisible();
});
