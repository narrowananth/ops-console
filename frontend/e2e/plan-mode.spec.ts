import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { commandBody, fakeSession, type SessionChange } from './fixtures';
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

const session = (fields: SessionChange) =>
  fakeSession({
    title: 'Fix the checkout 500s',
    access_mode: 'full',
    interaction_mode: 'plan',
    supports: { edit: true, warm: true, steer: 'native', plan: true, goals: 'native', compact: true },
    created_at: NOW,
    last_active_at: NOW,
    ...fields,
  });

const PLAN = '# Guard the empty cart\n\n1. Read the handler.\n2. Return 400 on an empty cart.';

/** The Session page with `fields` over the plan-mode Session, its plan in the transcript; returns the bodies sent. */
async function open(page: Page, fields: SessionChange = {}) {
  const sent: { url: string; method: string; body: unknown }[] = [];
  const keep = (route: Parameters<Parameters<Page['route']>[1]>[0]) =>
    sent.push({ url: route.request().url(), method: route.request().method(), body: commandBody(route.request()) });
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [session(fields)] } }));
  await page.route(/\/api\/sessions\/s1$/, (route) => {
    keep(route);
    return route.fulfill({ json: { data: session({ ...fields, ...(commandBody(route.request()) ?? {}) }) } });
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

for (const [agent, harness, model, reason] of [
  ['cursor', 'cursor', 'cursor-composer-2', 'Cursor runs through ACP, which has no plan mode.'],
  [
    'grok',
    'claude',
    'grok-4.5',
    'Grok runs on Claude Code through the Console relay, which offers no plan mode for it.',
  ],
  [
    'codex',
    'claude',
    'gpt-5.6-sol',
    'Codex runs on Claude Code through the Console relay, which offers no plan mode for it.',
  ],
] as const) {
  test(`a Session set to plan says why ${agent} works without plan mode, and shows no Plan pill`, async ({ page }) => {
    await open(page, {
      agent,
      harness,
      model,
      supports: { edit: true, warm: false, steer: 'native', plan: false, goals: 'native', compact: true },
    });
    const pill = page.getByRole('button', { name: 'Model, effort and access' });
    await expect(pill).toBeVisible();
    await expect(pill.getByText('Plan', { exact: true })).toHaveCount(0);
    await expect(pill).toHaveAttribute('title', new RegExp(reason));
    await pill.click();
    const picker = page.getByRole('dialog', { name: 'Model, effort and access' });
    await expect(picker.getByText(reason)).toBeVisible();
    if (process.env.PLAN_SHOTS) await page.screenshot({ path: `${process.env.PLAN_SHOTS}/no-plan-mode-${agent}.png` });
  });
}

test('an agent with plan mode keeps its Plan pill and gives no reason', async ({ page }) => {
  await open(page);
  const pill = page.getByRole('button', { name: 'Model, effort and access' });
  await expect(pill.getByText('Plan', { exact: true })).toBeVisible();
  await pill.click();
  await expect(page.getByRole('dialog', { name: 'Model, effort and access' })).not.toContainText('no plan mode');
});

test('a Session not set to plan says nothing of plan mode for an agent without it', async ({ page }) => {
  await open(page, {
    agent: 'cursor',
    harness: 'cursor',
    interaction_mode: 'default',
    supports: { edit: true, warm: false, steer: 'native', plan: false, goals: 'native', compact: true },
  });
  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  await expect(page.getByRole('dialog', { name: 'Model, effort and access' })).not.toContainText('no plan mode');
});
