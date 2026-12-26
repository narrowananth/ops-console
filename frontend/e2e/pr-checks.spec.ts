import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { openPullRequest, PULL, pullRequest, routeHost } from './pr-host-fixture';

const check = (name: string, state: string, extra: Record<string, unknown> = {}) => ({
  name,
  state,
  url: `https://ci.example.com/${name}`,
  required: false,
  description: null,
  run_id: null,
  ...extra,
});

async function answerChecks(page: Page, checks: unknown[]) {
  await page.route(`**${PULL}/checks`, (route) =>
    route.fulfill({ json: { data: checks, meta: { next_cursor: null } } }),
  );
}

test('Checks lists each check with its link and Required, failing first, and Fix in a Session names them', async ({
  page,
}) => {
  const detail = { current: pullRequest({ checks: 'failed' }) };
  const sent = await routeHost(page, detail, (one) =>
    one.path.endsWith('/fix-sessions')
      ? { status: 201, json: { data: fakeSession({ id: 's-fix', branch: 'fix/empty-cart' }) } }
      : { status: 200, json: { data: detail.current } },
  );
  await answerChecks(page, [
    check('lint', 'passed'),
    check('unit', 'failed', { required: true }),
    check('e2e', 'failed'),
  ]);
  await openPullRequest(page);

  const card = page.getByRole('region', { name: 'Checks' });
  await expect(card.getByRole('heading')).toContainText('1 of 3 checks passed');
  const rows = card.getByRole('list', { name: 'Each check' }).getByRole('listitem');
  await expect(rows).toHaveText([/e2e.*failed/, /unit.*Required.*failed/, /lint.*passed/]);
  await expect(card.getByRole('link', { name: 'unit' })).toHaveAttribute('href', 'https://ci.example.com/unit');

  await card.getByRole('button', { name: 'Fix in a Session' }).click();
  await expect(page).toHaveURL(/s-fix/);
  expect(sent).toEqual([
    { method: 'POST', path: `${PULL}/fix-sessions`, body: { kind: 'failing_checks', checks: ['e2e', 'unit'] } },
  ]);
});

test('A check links only to a web page', async ({ page }) => {
  await routeHost(page, { current: pullRequest() });
  await answerChecks(page, [
    check('site', 'passed', { url: 'http://ci.example.com/site' }),
    check('script', 'passed', { url: 'javascript:alert(1)' }),
    check('file', 'passed', { url: 'file:///etc/hosts' }),
  ]);
  await openPullRequest(page);
  const rows = page.getByRole('list', { name: 'Each check' });
  await expect(rows.getByRole('listitem')).toHaveText([/file/, /script/, /site/]);
  await expect(rows.getByRole('link')).toHaveText(['site']);
});

test('One failing check fixes on its own, and a run from a fork waits for Approve and run', async ({ page }) => {
  const detail = { current: pullRequest({ capabilities: ['checks', 'approve_workflows'] }) };
  const sent = await routeHost(page, detail, (one) =>
    one.path.endsWith('/approve-runs')
      ? { status: 204 }
      : { status: 201, json: { data: fakeSession({ id: 's-one' }) } },
  );
  await answerChecks(page, [
    check('unit', 'failed'),
    check('build', 'waiting_approval', { run_id: '41' }),
    check('deploy', 'waiting_approval', { run_id: '41' }),
  ]);
  await openPullRequest(page);
  const card = page.getByRole('region', { name: 'Checks' });
  await card.getByRole('button', { name: 'Approve and run' }).click();
  await expect.poll(() => sent.length).toBe(1);
  await card.getByRole('button', { name: 'Fix unit in a Session' }).click();
  await expect(page).toHaveURL(/s-one/);
  expect(sent).toEqual([
    { method: 'POST', path: `${PULL}/approve-runs`, body: { run_ids: ['41'] } },
    { method: 'POST', path: `${PULL}/fix-sessions`, body: { kind: 'failing_checks', checks: ['unit'] } },
  ]);
});

test('A conflicted pull request resolves its conflicts in a Session', async ({ page }) => {
  const detail = {
    current: pullRequest({ conflicts: { state: 'conflict', files: ['src/cart.ts'], checked_at: null } }),
  };
  const sent = await routeHost(page, detail, () => ({
    status: 201,
    json: { data: fakeSession({ id: 's-merge' }) },
  }));
  await openPullRequest(page);
  await page
    .getByRole('region', { name: 'Merge conflicts' })
    .getByRole('button', { name: 'Resolve in a Session' })
    .click();
  await expect(page).toHaveURL(/s-merge/);
  expect(sent).toEqual([{ method: 'POST', path: `${PULL}/fix-sessions`, body: { kind: 'conflicts' } }]);
});

test('A branch behind its base says by how many commits under Ready to merge?', async ({ page }) => {
  const detail = {
    current: pullRequest({ conflicts: { state: 'clean', files: [], checked_at: null, behind_by: 3 } }),
  };
  await routeHost(page, detail);
  await openPullRequest(page);
  const chip = page.getByRole('region', { name: 'Merge readiness' }).getByRole('button', { name: /^Conflicts:/ });
  await expect(chip).toHaveAttribute('title', /3 behind main.*fix\/empty-cart is 3 commits behind main/);
});
