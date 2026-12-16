import { readFileSync } from 'node:fs';
import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-02T09:00:00.000Z';

const connection = (id: string, name: string, type: string, access: string, change: Record<string, unknown> = {}) => ({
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
  ...change,
});

const CONNECTIONS = [
  connection('c2', 'pg-tenant', 'postgres', 'read'),
  connection('c1', 'mongo-orders', 'mongodb', 'read'),
  connection('c3', 'redis-local', 'redis', 'none'),
];

const session = () => ({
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
});

/** The daemon as one Session sees it, with these Connections and this conversation. */
async function route(page: Page, connections: () => unknown[], messages: unknown[] = []) {
  await page.route('**/api/connections', (route) =>
    route.fulfill({ json: { data: connections(), meta: { next_cursor: null } } }),
  );
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({ json: { data: kind === 'anonymous' ? [session()] : [] } });
  });
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => route.fulfill({ json: { data: messages } }));
  await page.route(/\/api\/sessions\/s1$/, (route) => route.fulfill({ json: { data: session() } }));
}

test('every Session reaches every Connection: no Connections icon in the composer and no list in the Session panel', async ({
  page,
}) => {
  await route(page, () => CONNECTIONS);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Connections: / })).toHaveCount(0);
  await expect(
    page.getByRole('complementary', { name: 'Session' }).getByRole('list', { name: 'Connections the agent may reach' }),
  ).toHaveCount(0);
});

/** The agent queried pg-tenant through its MCP tool, asked for a password through the console's own, and named mongo-orders. */
const MESSAGES = [
  { id: 'm1', role: 'user', status: 'done', parts: [{ kind: 'text', text: 'Where is acme stored?' }], created_at: NOW },
  {
    id: 'm2',
    role: 'agent',
    status: 'done',
    created_at: NOW,
    parts: [
      { kind: 'step', text: 'pg-tenant (read-only): execute_sql' },
      { kind: 'step', text: 'ops-console: request_secret' },
      { kind: 'text', text: 'acme is in pg-tenant. I did not need mongo-orders.' },
    ],
  },
];

const checked = (id: string, status: string, detail: string | null) =>
  JSON.stringify({
    event: 'connection.checked',
    at: new Date().toISOString(),
    data: { target: 'connection', id, status, detail, latency_ms: null },
  });

test('a Connection the agent called that stops answering shows why above the message box, and goes once it answers', async ({
  page,
}) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws', (ws) => {
    socket = ws;
  });
  let connections = CONNECTIONS;
  await route(page, () => connections, MESSAGES);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await expect(page.getByText('acme is in pg-tenant.')).toBeVisible();
  const notices = page.getByRole('status').filter({ hasText: 'Ask the agent to fix it' });
  await expect(notices).toHaveCount(0);
  await expect.poll(() => socket !== undefined).toBe(true);

  // The failed call re-checked pg-tenant. mongo-orders fails too, but this Session's agent never called it.
  connections = [
    connection('c2', 'pg-tenant', 'postgres', 'read', {
      status: 'auth',
      status_detail: 'password authentication failed for user "reader".',
    }),
    connection('c1', 'mongo-orders', 'mongodb', 'read', { status: 'fail', status_detail: 'connection timed out' }),
    connection('c3', 'redis-local', 'redis', 'none'),
  ];
  socket?.send(checked('c2', 'auth', 'password authentication failed for user "reader".'));
  await expect(notices).toHaveText([
    'pg-tenant: password authentication failed for user "reader". Ask the agent to fix it, or tell it what changed.',
  ]);

  connections = CONNECTIONS;
  socket?.send(checked('c2', 'ok', null));
  await expect(notices).toHaveCount(0);
});
