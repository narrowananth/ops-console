import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-01T09:00:00.000Z';
const HEAD = '9c1e4b7d00000000000000000000000000000000';

const file = (name: string) => ({ name, additions: 2, deletions: 0, lines: [{ sign: '+' as const, text: name }] });

const pull = {
  repo_id: 'r1',
  host: 'github',
  slug: 'example/checkout-api',
  number: 7,
  url: 'https://github.com/example/checkout-api/pull/7',
  title: 'Round the checkout total',
  author: 'me',
  branch: 'fix/round',
  base_branch: 'main',
  head_sha: HEAD,
  state: 'open',
  review_state: 'none',
  approved_by: [],
  checks: 'passed',
  additions: 4,
  deletions: 0,
  body: '',
  opened_at: NOW,
  merged_at: null,
  is_mine: true,
  by_agent: false,
  comment_count: 0,
  resolved_count: 0,
  agent_session_id: null,
  latest_agent_review: null,
  files: [file('src/total.ts'), file('src/total.test.ts')],
  comments: [],
  action_sessions: [],
  commits: [],
  conflicts: { state: 'clean', files: [], checked_at: null },
};

const guide = {
  head_sha: HEAD,
  generated_at: NOW,
  stale: false,
  stops: [
    {
      title: 'Totals round half-up',
      summary: 'The total is rounded once, at the end.',
      attention: { kind: 'contract', note: 'Callers now get whole cents.' },
      files: [{ path: 'src/total.ts', note: 'the rounding' }],
      questions: ['Why round on the server?'],
    },
    {
      title: 'The test',
      summary: 'Proves it.',
      attention: null,
      files: [{ path: 'src/total.test.ts', note: '' }],
      questions: [],
    },
  ],
};

test('Review guide writes numbered stops through the diff, and a file opens in Files changed', async ({ page }) => {
  let writes = 0;
  await page.route('**/api/sessions', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/repos/r1/pull-requests/7', (route) => route.fulfill({ json: { data: pull } }));
  await page.route('**/api/repos/r1/pull-requests/7/review-guide', (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { data: null } });
    writes++;
    return route.fulfill({ json: { data: guide } });
  });
  await page.goto(`${daemon.url}/pull-requests?pr=r1/7#token=${daemon.token}`);
  await page.getByRole('tab', { name: 'Review guide' }).click();

  const panel = page.getByRole('region', { name: 'Review guide' });
  await panel.getByRole('button', { name: 'Write guide' }).click();
  const first = panel.getByRole('listitem', { name: 'Stop 1: Totals round half-up' });
  await expect(first).toContainText('Contract: Callers now get whole cents.');
  await expect(first).toContainText('Why round on the server?');
  await expect(panel.getByRole('listitem', { name: 'Stop 2: The test' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Write again' })).toBeVisible();
  expect(writes).toBe(1);

  await first.getByRole('button', { name: 'src/total.ts' }).click();
  await expect(page.getByRole('tab', { name: 'Files changed' })).toHaveAttribute('aria-selected', 'true');
});

test('Review guide says why it could not be written', async ({ page }) => {
  await page.route('**/api/sessions', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/repos/r1/pull-requests/7', (route) => route.fulfill({ json: { data: pull } }));
  await page.route('**/api/repos/r1/pull-requests/7/review-guide', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { data: { ...guide, stale: true } } })
      : route.fulfill({
          status: 409,
          json: {
            error: {
              code: 'invalid_state',
              message: 'A Review guide needs a text generator. Choose one in Settings › Text generation.',
            },
          },
        }),
  );
  await page.goto(`${daemon.url}/pull-requests?pr=r1/7#token=${daemon.token}`);
  await page.getByRole('tab', { name: 'Review guide' }).click();
  const panel = page.getByRole('region', { name: 'Review guide' });
  await expect(panel).toContainText('Written for an older head');
  await panel.getByRole('button', { name: 'Write again' }).click();
  await expect(panel.getByRole('alert')).toContainText('needs a text generator');
});
