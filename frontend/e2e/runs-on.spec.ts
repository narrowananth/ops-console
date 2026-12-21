import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession, type SessionChange } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-22T09:00:00.000Z';

const REPO = {
  id: 'r1',
  name: 'checkout-api',
  path: '/work/checkout-api',
  host: 'github',
  remote_slug: 'example/checkout-api',
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 1,
};

const session = (fields: SessionChange) =>
  fakeSession({
    title: 'Fix the checkout 500s',
    model: 'gpt-6.3-astra',
    access_mode: 'full',
    agent: 'codex',
    harness: 'codex',
    harnesses: ['claude', 'codex'],
    supports: { edit: true, warm: false, steer: 'native', plan: true, goals: 'controls', compact: true },
    ...fields,
  });

/** The Session page with `fields` over a Codex Session; returns the PATCH bodies sent. */
async function open(page: Page, fields: SessionChange = {}) {
  const patched: unknown[] = [];
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [session(fields)] } }));
  await page.route(/\/api\/sessions\/s1$/, (route) => {
    const body = route.request().postDataJSON() ?? {};
    if (route.request().method() === 'PATCH') patched.push(body);
    return route.fulfill({ json: { data: session({ ...fields, ...body }) } });
  });
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return patched;
}

test('Runs on picks the program a Session goes through, among those that can carry its agent', async ({ page }) => {
  const patched = await open(page);
  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  const runsOn = page.getByRole('radiogroup', { name: 'Runs on' });
  await expect(runsOn.getByRole('radio', { name: 'Codex' })).toHaveAttribute('aria-checked', 'true');
  await expect(runsOn).toHaveAttribute('title', /staying keeps it whole/);
  await runsOn.getByRole('radio', { name: 'Claude Code' }).click();
  await expect.poll(() => patched).toEqual([{ harness: 'claude' }]);
});

test('Runs on waits for the run to end before the program changes', async ({ page }) => {
  await open(page, { state: 'working' });
  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  const runsOn = page.getByRole('radiogroup', { name: 'Runs on' });
  await expect(runsOn.getByRole('radio', { name: 'Claude Code' })).toBeDisabled();
  await expect(runsOn).toHaveAttribute('title', 'Applies after this run.');
});

test('Handoff size saves a whole number of tokens from 1,024 to 64,000', async ({ page }) => {
  const patched: unknown[] = [];
  await page.route(/\/api\/settings$/, (route) => {
    if (route.request().method() === 'PATCH') patched.push(route.request().postDataJSON());
    return route.continue();
  });
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const size = page.getByRole('spinbutton', { name: 'Handoff size' });
  await expect(size).toHaveValue('16000');
  await size.fill('500');
  await size.blur();
  await expect(page.getByText('Pick a whole number from 1,024 to 64,000.')).toBeVisible();
  await size.fill('8192');
  await size.blur();
  await expect.poll(() => patched).toEqual([{ handoff_tokens: 8192 }]);
  // The daemon is shared by every spec: the size goes back to its default.
  await page.request.patch(`${daemon.url}/api/settings`, {
    headers: { authorization: `Bearer ${daemon.token}` },
    data: { handoff_tokens: 16_000 },
  });
});
