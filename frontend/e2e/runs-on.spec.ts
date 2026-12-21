import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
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

const session = (fields: object) => ({
  id: 's1',
  kind: 'repo',
  title: 'Fix the checkout 500s',
  model: 'gpt-6.3-astra',
  effort: 'medium',
  access_mode: 'full',
  interaction_mode: 'default',
  agent: 'codex',
  harness: 'codex',
  harnesses: ['claude', 'codex'],
  supports: { edit: true, warm: false, steer: 'native', plan: true },
  account_id: null,
  repo_id: 'r1',
  branch: 'main',
  pr_number: null,
  pr_action: null,
  extra_repo_ids: [],
  pull_request: null,
  pull_requests: [],
  alert_id: null,
  state: 'idle',
  last_message_preview: null,
  last_error: null,
  created_at: NOW,
  last_active_at: NOW,
  queued_messages: [],
  pinned_at: null,
  pin_order: null,
  active_order: null,
  settled_at: null,
  settled_by: null,
  reopened_at: null,
  snoozed_at: null,
  snoozed_until: null,
  archived_at: null,
  auto_settle: true,
  spawned_by: null,
  spawned: [],
  subagents: [],
  ...fields,
});

/** The Session page with `fields` over a Codex Session; returns the PATCH bodies sent. */
async function open(page: Page, fields: object = {}) {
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
  await page.route(/\/api\/settings$/, async (route) => {
    if (route.request().method() === 'PATCH') {
      patched.push(route.request().postDataJSON());
      return route.fulfill({ json: { data: { ...(await (await route.fetch()).json()).data, handoff_tokens: 8192 } } });
    }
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
});
