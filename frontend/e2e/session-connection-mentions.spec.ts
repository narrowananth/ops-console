import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-02T09:00:00.000Z';

const connection = (id: string, name: string, type: string, access: string) => ({
  id,
  name,
  type,
  access,
  config: {},
  status: 'ok',
  status_detail: null,
  latency_ms: 4,
  last_checked_at: NOW,
  created_at: NOW,
  secret_stored: true,
});

const CONNECTIONS = [
  connection('c2', 'pg-tenant', 'postgres', 'read'),
  connection('c1', 'mongo-prod', 'mongodb', 'read'),
  connection('c3', 'redis-local', 'redis', 'none'),
  connection('c4', 'pg-staging', 'postgres', 'read'),
];

const session = (overrides: Record<string, unknown> = {}) => ({
  id: 's1',
  kind: 'anonymous',
  title: 'Where is acme stored',
  model: 'claude-opus-5-5',
  effort: 'medium',
  access_mode: 'full',
  agent: 'claude',
  supports: { edit: true, warm: true },
  account_id: null,
  repo_id: null,
  branch: null,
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
  ...overrides,
});

async function mockSession(page: Page, sent: unknown[], overrides: Record<string, unknown> = {}) {
  await page.route('**/api/connections', (route) =>
    route.fulfill({ json: { data: CONNECTIONS, meta: { next_cursor: null } } }),
  );
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [], meta: { next_cursor: null } } }));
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

test("# opens no menu and a Connection's #name stays text: every Session reaches every Connection", async ({
  page,
}) => {
  const sent: unknown[] = [];
  await mockSession(page, sent);
  const box = page.getByRole('textbox', { name: 'Message' });
  await expect(box).toHaveAttribute('aria-placeholder', 'Ask anything. @ files, $ skills, / commands, & repos');

  await box.click();
  await page.keyboard.type('how many shops in #pg');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await page.keyboard.type('-tenant and ## ');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(box.locator('[data-mention]')).toHaveCount(0);
  await expect(box).toHaveText('how many shops in #pg-tenant and ## ');

  await page.keyboard.press('Enter');
  await expect.poll(() => sent).toEqual([{ text: 'how many shops in #pg-tenant and ##' }]);
});
