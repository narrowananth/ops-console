import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { type FakeSpawnedSession, fakeSession, type SessionChange } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-02T09:00:00.000Z';

const repo = (id: string, name: string) => ({
  id,
  name,
  path: `/work/${name}`,
  host: 'github',
  remote_slug: `example/${name}`,
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 1,
});

const session = (id: string, repoId: string, extra: SessionChange = {}) =>
  fakeSession({
    id,
    title: `Session ${id}`,
    repo_id: repoId,
    created_at: NOW,
    last_active_at: NOW,
    ...extra,
  });

const child = (id: string, repoName: string, extra: Partial<FakeSpawnedSession> = {}): FakeSpawnedSession => ({
  id,
  title: `Session ${id}`,
  call_id: 'call-1',
  repo_name: repoName,
  branch: 'main',
  state: 'working',
  run_outcome: null,
  pull_request: null,
  role: null,
  result_preview: null,
  delivered: false,
  ...extra,
});

const SPAWN_MESSAGE = {
  id: 'm1',
  role: 'agent',
  status: 'done',
  created_at: NOW,
  parts: [
    {
      kind: 'spawn',
      call_id: 'call-1',
      entries: [
        { repo: 'web', task: 'Fix the cart total.' },
        { repo: 'billing', task: 'Round invoices.' },
      ],
    },
  ],
};

async function route(page: Page, sessions: unknown[]) {
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: { data: [repo('r1', 'orders-api'), repo('r2', 'web'), repo('r3', 'billing')], meta: { next_cursor: null } },
    }),
  );
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({ json: { data: kind === 'anonymous' || kind === 'devtools' ? [] : sessions } });
  });
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => route.fulfill({ json: { data: [SPAWN_MESSAGE] } }));
  await page.route(/\/api\/sessions\/s[23]\/messages$/, (route) => route.fulfill({ json: { data: [] } }));
}

test('the batch card lists each Session the call started, and opens one; the child names its parent', async ({
  page,
}) => {
  const started = [
    child('s2', 'web', { branch: 'fix/cart-total', pull_request: { number: 12, url: 'https://example.com/pull/12' } }),
    child('s3', 'billing', { state: 'idle', run_outcome: 'failed' }),
    // Another call's child never shows on this card.
    child('s4', 'orders-api', { call_id: 'call-2' }),
  ];
  await route(page, [
    session('s1', 'r1', { spawned: started }),
    session('s2', 'r2', { branch: 'fix/cart-total', spawned_by: { id: 's1', title: 'Session s1' } }),
    session('s3', 'r3', { spawned_by: { id: 's1', title: 'Session s1' } }),
  ]);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const card = page.getByRole('region', { name: 'Sessions started together' });
  await expect(card.getByText('Started 2 of 2 Sessions')).toBeVisible();
  await expect(card.getByText('web', { exact: true })).toBeVisible();
  await expect(card.getByText('fix/cart-total')).toBeVisible();
  await expect(card.getByRole('link', { name: 'PR #12 ↗' })).toHaveAttribute('href', 'https://example.com/pull/12');
  await expect(card.getByText('failed', { exact: true })).toBeVisible();
  await expect(card.getByText('orders-api')).toHaveCount(0);

  await card.getByRole('link', { name: 'Open' }).first().click();
  await expect(page).toHaveURL(/\/sessions\?session=s2$/);
  await expect(page.getByRole('link', { name: 'Started from Session s1 →' })).toBeVisible();
});

test('the batch card says nothing started when the call started no Session', async ({ page }) => {
  await route(page, [session('s1', 'r1')]);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const card = page.getByRole('region', { name: 'Sessions started together' });
  await expect(card.getByText('2 Sessions asked for')).toBeVisible();
  await expect(card.getByText(/Not started: the list was refused/)).toBeVisible();
});

test('the batch card shows each role and result, stops a run, and a report names the Session that sent it', async ({
  page,
}) => {
  const started = [
    child('s2', 'web', { role: 'implementation' }),
    child('s3', 'billing', {
      role: 'research',
      state: 'idle',
      run_outcome: 'done',
      result_preview: 'Invoices round in two places.',
      delivered: true,
    }),
  ];
  await route(page, [
    session('s1', 'r1', { spawned: started }),
    session('s2', 'r2', { spawned_by: { id: 's1', title: 'Session s1' } }),
    session('s3', 'r3', { spawned_by: { id: 's1', title: 'Session s1' } }),
  ]);
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) =>
    route.fulfill({
      json: {
        data: [
          SPAWN_MESSAGE,
          {
            id: 'm2',
            role: 'user',
            status: 'done',
            created_at: NOW,
            parts: [{ kind: 'text', text: 'The Session you started finished.' }],
            from_session: { id: 's3', title: 'Session s3' },
          },
        ],
      },
    }),
  );
  const stops: string[] = [];
  await page.route(/\/api\/sessions\/s\d\/stop$/, (route) => {
    stops.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  const card = page.getByRole('region', { name: 'Sessions started together' });
  const web = card.getByRole('listitem', { name: 'Session Session s2' });
  const billing = card.getByRole('listitem', { name: 'Session Session s3' });
  await expect(web.getByText('implement', { exact: true })).toBeVisible();
  await expect(billing.getByText('research', { exact: true })).toBeVisible();
  await expect(billing.getByText('Invoices round in two places.')).toBeVisible();
  await expect(billing.getByText('· sent to this Session')).toBeVisible();
  await expect(billing.getByRole('button', { name: 'Stop' })).toHaveCount(0);

  await web.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(() => stops).toEqual(['/api/sessions/s2/stop']);

  const report = page.getByRole('listitem', { name: 'Message from the Session Session s3' });
  await expect(report.getByRole('link', { name: 'Session s3' })).toBeVisible();
  await expect(report.getByText('The Session you started finished.')).toBeVisible();
});
