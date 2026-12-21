import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-03T09:00:00.000Z';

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
  model: 'claude-opus-5-5',
  effort: 'medium',
  access_mode: 'full',
  interaction_mode: 'plan',
  agent: 'claude',
  supports: { edit: true, warm: true, plan: true },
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
  queued_message: null,
  spawned_by: null,
  spawned: [],
  subagents: [],
  ...fields,
});

const PLAN = '# Guard the empty cart\n\n1. Read the handler.\n2. Return 400 on an empty cart.';

/** The Session page with `fields` over the plan-mode Session, its plan in the transcript; returns the bodies sent. */
async function open(page: Page, fields: object = {}) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const keep = (route: Parameters<Parameters<Page['route']>[1]>[0]) =>
    sent.push({ url: route.request().url(), method: route.request().method(), body: route.request().postDataJSON() });
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [session(fields)] } }));
  await page.route(/\/api\/sessions\/s1$/, (route) => {
    keep(route);
    return route.fulfill({ json: { data: session({ ...fields, ...(route.request().postDataJSON() ?? {}) }) } });
  });
  await page.route(/\/api\/sessions\/s1\/plan\/approve$/, (route) => {
    keep(route);
    return route.fulfill({ status: 202, json: { data: { message_id: 'm3' } } });
  });
  await page.route(/\/api\/sessions\/s1\/plan\/save$/, (route) => {
    keep(route);
    return route.fulfill({
      status: 201,
      json: { data: { name: 'guard-the-empty-cart.md', size: 80, modified_at: NOW } },
    });
  });
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) =>
    route.fulfill({
      json: {
        data: [
          { id: 'm1', role: 'user', status: 'done', created_at: NOW, parts: [{ kind: 'text', text: 'Plan it' }] },
          { id: 'm2', role: 'agent', status: 'done', created_at: NOW, parts: [{ kind: 'plan', text: PLAN }] },
        ],
      },
    }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return sent;
}

test('a proposed plan shows as a card: Edit changes it, Save writes it, Approve sends it as edited', async ({
  page,
}) => {
  const sent = await open(page);
  const card = page.getByRole('region', { name: 'Proposed plan' });
  await expect(card.getByRole('heading', { name: 'Guard the empty cart' })).toBeVisible();
  await expect(card.getByText('Return 400 on an empty cart.')).toBeVisible();

  await card.getByRole('button', { name: 'Edit' }).click();
  await card.getByRole('textbox', { name: 'Edit the plan' }).fill(`${PLAN}\n3. Add a test.`);
  await card.getByRole('button', { name: 'Done' }).click();
  await expect(card.getByText('Add a test.')).toBeVisible();

  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByText('Saved as guard-the-empty-cart.md')).toBeVisible();
  await page.screenshot({ path: 'test-results/plan-card.png' });

  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card.getByRole('button', { name: 'Approved' })).toBeDisabled();
  const posted = sent.filter((one) => one.method === 'POST').map((one) => [new URL(one.url).pathname, one.body]);
  expect(posted).toEqual([
    ['/api/sessions/s1/plan/save', { markdown: `${PLAN}\n3. Add a test.` }],
    ['/api/sessions/s1/plan/approve', { markdown: `${PLAN}\n3. Add a test.` }],
  ]);
});

test('the Plan switch sits beside the Access chip and turns plan mode off and on', async ({ page }) => {
  const sent = await open(page);
  const pill = page.getByRole('button', { name: 'Model, effort and access' });
  await expect(pill).toContainText('Plan');
  await pill.click();
  const plan = page.getByRole('switch', { name: 'Plan' });
  await expect(plan).toHaveAttribute('aria-checked', 'true');
  await plan.click();
  await expect
    .poll(() => sent.filter((one) => one.method === 'PATCH').map((one) => one.body))
    .toEqual([{ interaction_mode: 'default' }]);
});

test('the Plan switch is off, with the reason, on an agent with no plan mode', async ({ page }) => {
  await open(page, {
    model: 'cursor-auto',
    agent: 'cursor',
    interaction_mode: 'default',
    supports: { edit: false, warm: false, plan: false },
  });
  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  const plan = page.getByRole('switch', { name: /Plan/ });
  await expect(plan).toBeDisabled();
  await expect(plan).toHaveAttribute('title', 'Cursor runs through ACP, which has no plan mode.');
});
