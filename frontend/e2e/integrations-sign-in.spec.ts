import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const CHECKED_AT = '2026-12-01T10:00:00.000Z';

const notion = (extra: Record<string, unknown> = {}) => ({
  id: 'notion',
  name: 'Notion',
  via: 'Notion MCP',
  status: 'ok',
  status_detail: null as string | null,
  account_label: null,
  login: null,
  config: {},
  last_checked_at: CHECKED_AT,
  sign_in: null,
  pick: null,
  check: { result: 'signed_in', detail: null, account: null, checked_at: CHECKED_AT } as Record<string, unknown>,
  ...extra,
});

const hosted = (name: string, usedBy: string | null, extra: Record<string, unknown> = {}) => ({
  name,
  scope: 'user',
  repo_id: null,
  transport: 'http',
  target: `https://mcp.example.com/${name}`,
  config_file: '~/.claude.json',
  auth: 'oauth',
  status: 'ok',
  status_detail: null,
  tools: ['whoami'],
  tool_count: 1,
  env_keys: [],
  has_headers: false,
  enabled: true,
  registered: true,
  used_by: usedBy,
  sign_in: {
    holder: 'console',
    accounts_signed_in: [] as string[],
    accounts_missing: [] as string[],
    can_share: false,
    refused: null as string | null,
  },
  check: { result: 'signed_in', detail: null, account: null, checked_at: CHECKED_AT } as Record<string, unknown>,
  ...extra,
});

/** The hub runs sign in through, as `GET /relay` answers it. */
async function hub(page: Page, mode: 'relay' | 'folders') {
  await page.route('**/api/relay', (route) =>
    route.fulfill({
      json: {
        data: {
          mode,
          serving: mode === 'relay',
          check: { status: 'unchecked', detail: null, at: null },
          fallbacks: [],
        },
      },
    }),
  );
}

async function openIntegrations(page: Page, connectors: unknown[], servers: unknown[]) {
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: connectors, meta: { next_cursor: null } } }),
  );
  await page.route('**/api/mcp-servers', (route) =>
    route.fulfill({ json: { data: servers, meta: { next_cursor: null, connection_server_count: 0 } } }),
  );
  await page.route('**/api/mcp-servers/signed-in-checks', (route) => route.fulfill({ status: 202 }));
  const checks = page.waitForRequest((request) => request.url().endsWith('/api/mcp-servers/signed-in-checks'));
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  await checks;
  return page.getByRole('main');
}

test('opening Integrations checks the sign-ins, and a Daemon sign-in reads signed in for every account', async ({
  page,
}) => {
  const main = await openIntegrations(page, [notion()], [hosted('notion', 'notion')]);
  const row = main.getByRole('listitem', { name: 'Notion' });
  await expect(row).toContainText('● signed in');
  await expect(row).toContainText('every account');

  await row.getByRole('button', { name: 'Manage', exact: true }).click();
  const section = main.getByRole('complementary', { name: 'Integration' }).getByRole('region', { name: 'Sign-in' });
  await expect(section).toContainText(
    'Ops Console signed in once. Every Claude account and CLIProxy use this sign-in.',
  );
  await expect(section.getByRole('button', { name: 'Use for every account' })).toHaveCount(0);
});

test('a refused call reads needs sign-in with the reason, though the server listed its tools', async ({ page }) => {
  const refused = {
    result: 'needs_sign_in',
    detail: 'Notion refused the sign-in',
    account: null,
    checked_at: CHECKED_AT,
  };
  const main = await openIntegrations(
    page,
    [notion({ status: 'auth', status_detail: 'Notion refused the sign-in', check: refused })],
    [hosted('notion', 'notion', { status: 'auth', status_detail: 'Notion refused the sign-in', check: refused })],
  );
  await expect(main.getByRole('listitem', { name: 'Notion' })).toContainText('◐ needs sign-in');
});

test('a per-account server names the accounts, offers Use for every account and signs in the others', async ({
  page,
}) => {
  const tracker = hosted('tracker', null, {
    sign_in: {
      holder: 'per_account',
      accounts_signed_in: ['one@example.com'],
      accounts_missing: ['two@example.com'],
      can_share: true,
      refused: null,
    },
    check: {
      result: 'not_checked',
      detail: 'tracker answered',
      account: 'one@example.com',
      checked_at: CHECKED_AT,
    },
  });
  await page.route('**/api/mcp-servers/tracker/share', (route) => route.fulfill({ status: 202 }));
  await page.route('**/api/mcp-servers/tracker/sign-ins', (route) => route.fulfill({ status: 202 }));
  // Each account keeps its own sign-in only while runs work in their accounts' own folders, when the relay cannot run.
  await hub(page, 'folders');
  const main = await openIntegrations(page, [], [tracker]);
  const row = main.getByRole('listitem', { name: 'tracker' });
  await expect(row).toContainText('● reachable, sign-in not checked');
  await expect(row).toContainText('one@example.com');
  // An account signed in since still needs this server's sign-in: the row and the sidebar ask for it.
  await expect(row).toContainText('needs a sign-in for two@example.com');
  await expect(page.getByRole('navigation').getByRole('link', { name: /Integrations/ })).toContainText('1');
  const fromRow = page.waitForRequest((request) => request.url().endsWith('/api/mcp-servers/tracker/sign-ins'));
  await row.getByRole('button', { name: 'Sign in for the other accounts' }).click();
  expect((await fromRow).method()).toBe('POST');

  await row
    .getByRole('button', { name: /tracker/ })
    .first()
    .click();
  const section = main.getByRole('complementary', { name: 'Integration' }).getByRole('region', { name: 'Sign-in' });
  await expect(section).toContainText('Signed in: one@example.com · Not signed in: two@example.com');

  const shared = page.waitForRequest((request) => request.url().endsWith('/api/mcp-servers/tracker/share'));
  await section.getByRole('button', { name: 'Use for every account' }).click();
  expect((await shared).method()).toBe('POST');

  const others = page.waitForRequest((request) => request.url().endsWith('/api/mcp-servers/tracker/sign-ins'));
  await section.getByRole('button', { name: 'Sign in for the other accounts' }).click();
  expect((await others).method()).toBe('POST');
});

test('through the Console relay the home signs in once for every account: no Sign in for the other accounts', async ({
  page,
}) => {
  const tracker = hosted('tracker', null, {
    status: 'auth',
    sign_in: {
      holder: 'per_account',
      accounts_signed_in: [],
      accounts_missing: ['every account'],
      can_share: false,
      refused: null,
    },
    check: null,
  });
  await hub(page, 'relay');
  const main = await openIntegrations(page, [], [tracker]);
  await main
    .getByRole('listitem', { name: 'tracker' })
    .getByRole('button', { name: /tracker/ })
    .first()
    .click();
  const section = main.getByRole('complementary', { name: 'Integration' }).getByRole('region', { name: 'Sign-in' });
  await expect(section).toContainText('Signed in: none · Not signed in: every account');
  await expect(section.getByRole('button', { name: 'Sign in for the other accounts' })).toHaveCount(0);
});
