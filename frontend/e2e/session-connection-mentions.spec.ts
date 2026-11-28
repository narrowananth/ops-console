import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-02T09:00:00.000Z';

const connection = (id: string, name: string, type: string, env: string, access: string) => ({
  id,
  name,
  type,
  env,
  access,
  config: {},
  status: 'ok',
  status_detail: null,
  latency_ms: 4,
  last_checked_at: NOW,
  created_at: NOW,
  is_prod: env === 'prod',
  secret_stored: true,
});

const CONNECTIONS = [
  connection('c2', 'pg-tenant', 'postgres', 'local', 'read'),
  connection('c1', 'mongo-prod', 'mongodb', 'prod', 'read'),
  connection('c3', 'redis-local', 'redis', 'local', 'none'),
  connection('c4', 'pg-staging', 'postgres', 'staging', 'read'),
];

const session = (overrides: Record<string, unknown> = {}) => ({
  id: 's1',
  kind: 'anonymous',
  title: 'Where is acme stored',
  model: 'claude-opus-5-5',
  effort: 'medium',
  access_mode: 'full',
  account_id: null,
  repo_id: null,
  branch: null,
  pr_number: null,
  pr_action: null,
  connection_ids: [],
  extra_repo_ids: [],
  pull_request: null,
  pull_requests: [],
  alert_id: null,
  state: 'idle',
  last_message_preview: null,
  last_error: null,
  created_at: NOW,
  last_active_at: NOW,
  playbook: null,
  queued_message: null,
  spawned_by: null,
  spawned: [],
  subagents: [],
  ...overrides,
});

async function mockSession(page: Page, sent: unknown[], overrides: Record<string, unknown> = {}) {
  await page.route('**/api/connections', (route) =>
    route.fulfill({ json: { data: CONNECTIONS, meta: { next_cursor: null } } }),
  );
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [], meta: { next_cursor: null } } }));
  await page.route('**/api/playbooks', (route) => route.fulfill({ json: { data: { items: [], blocks: [] } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({ json: { data: kind === 'anonymous' || kind === 'repo' ? [session(overrides)] : [] } });
  });
  await page.route(/\/api\/sessions\/s1$/, (route) => route.fulfill({ json: { data: session(overrides) } }));
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => {
    if (route.request().method() === 'POST') {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    return route.fulfill({ json: { data: [] } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
}

test('typing # lists the Connections with access A to Z, filters by the typed name, and Enter inserts its chip', async ({
  page,
}) => {
  const sent: unknown[] = [];
  await mockSession(page, sent);
  const box = page.getByRole('textbox', { name: 'Message' });
  const menu = page.getByRole('listbox', { name: 'Connections' });

  await box.click();
  await page.keyboard.type('how many shops in #');
  // redis-local has Access Level none, so it is not offered.
  await expect(menu.getByRole('option')).toHaveText([/mongo-prod\s*PROD/, /pg-staging/, /pg-tenant/]);

  await page.keyboard.type('pg-');
  await expect(menu.getByRole('option')).toHaveText([/pg-staging/, /pg-tenant/]);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(menu).toHaveCount(0);
  // The pick is a chip like a skill's, in the middle of the sentence; the message still reads `#pg-tenant`.
  await expect(box.getByRole('img', { name: 'Connection pg-tenant' })).toBeVisible();
  await expect(box).toHaveText('how many shops in pg-tenant ');

  await page.keyboard.type('and #zzz');
  await expect(menu).toContainText('No connections match');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await page.keyboard.press('Enter');
  await expect.poll(() => sent).toEqual([{ text: 'how many shops in #pg-tenant and #zzz' }]);
});

test('Tab picks the first Connection and a click picks another', async ({ page }) => {
  await mockSession(page, []);
  const box = page.getByRole('textbox', { name: 'Message' });
  const menu = page.getByRole('listbox', { name: 'Connections' });
  await box.click();
  await page.keyboard.type('#m');
  await page.keyboard.press('Tab');
  await expect(box.getByRole('img', { name: 'Connection mongo-prod' })).toBeVisible();
  await page.keyboard.type('#');
  await menu.getByRole('option', { name: /pg-staging/ }).click();
  await expect(box.getByRole('img', { name: 'Connection pg-staging' })).toBeVisible();
  await expect(box).toHaveText('mongo-prod pg-staging ');
});

test('a #name typed out in full becomes a chip at the space, and a word that is no Connection stays text', async ({
  page,
}) => {
  const sent: unknown[] = [];
  await mockSession(page, sent);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await page.keyboard.type('count rows in #pg-tenant ');
  await expect(box.getByRole('img', { name: 'Connection pg-tenant' })).toBeVisible();
  // Access Level none is not offered, so it is not drawn as a Connection either.
  await page.keyboard.type('and #redis-local ');
  await expect(box.getByRole('img', { name: 'Connection redis-local' })).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect.poll(() => sent).toEqual([{ text: 'count rows in #pg-tenant and #redis-local' }]);
});

test('a chip in the middle of the message is taken whole by Backspace', async ({ page }) => {
  await mockSession(page, []);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await page.keyboard.type('a #pg-tenant ');
  await expect(box.getByRole('img', { name: 'Connection pg-tenant' })).toBeVisible();
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect(box.getByRole('img', { name: 'Connection pg-tenant' })).toHaveCount(0);
});

test('a heading marker or ## opens no menu', async ({ page }) => {
  await mockSession(page, []);
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await page.keyboard.type('# ');
  await expect(page.getByRole('listbox', { name: 'Connections' })).toHaveCount(0);
  await page.keyboard.type('##');
  await expect(page.getByRole('listbox', { name: 'Connections' })).toHaveCount(0);
});

test('a PR Session shows no # menu', async ({ page }) => {
  await mockSession(page, [], { kind: 'repo', repo_id: 'r1', branch: 'feat', pr_number: 7, pr_action: 'review' });
  const box = page.getByRole('textbox', { name: 'Message' });
  await box.click();
  await page.keyboard.type('look at #pg');
  await expect(page.getByRole('listbox', { name: 'Connections' })).toHaveCount(0);
});
