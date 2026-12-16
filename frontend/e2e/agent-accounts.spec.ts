import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-16T10:00:00.000Z';
const IN_AN_HOUR = new Date(Date.now() + 3_600_000).toISOString();

const account = (id: string, email: string, change: Record<string, unknown> = {}) => ({
  id,
  agent: 'claude',
  label: email,
  position: 1,
  signed_in: true,
  signing_in: false,
  enabled: true,
  email,
  plan: 'pro',
  five_hour_pct: 20,
  five_hour_resets_at: IN_AN_HOUR,
  weekly_pct: 40,
  weekly_resets_at: IN_AN_HOUR,
  usage_seen_at: new Date().toISOString(),
  usage_error: null,
  last_checked_at: null,
  created_at: NOW,
  is_active: false,
  sign_in_link: null,
  ...change,
});

/** What `GET /agent-accounts/models` answers: Claude Code's models under names the console does not use itself. */
const SERVED = [
  { id: 'claude-opus-5-5', agent: 'claude', name: 'Claude Opus 5.5 (served)', efforts: ['low', 'high'] },
  { id: 'claude-sonnet-5-5', agent: 'claude', name: 'Claude Sonnet 5.5 (served)', efforts: ['low', 'high'] },
];

const LINK = 'https://claude.example.com/cai/oauth/authorize?code=true&state=fake-state';

/**
 * Answers the account list, its models and CLIProxy (off) as the daemon would. Adding an account puts a new one in the
 * list, and starting its sign-in leaves it waiting, by link when asked; the requests the page sends are returned.
 */
async function routeAccounts(page: Page, start: ReturnType<typeof account>[]) {
  let list = start;
  const sent: { path: string; body: unknown }[] = [];
  await page.route('**/api/cliproxy**', (route) =>
    route.fulfill({
      json: {
        data: {
          enabled: false,
          address: 'http://127.0.0.1:8317',
          has_key: false,
          status: 'no_key',
          status_detail: null,
          checked_at: null,
        },
      },
    }),
  );
  await page.route('**/api/agent-accounts**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api', '');
    if (request.method() === 'GET') {
      const active = list.find((one) => one.is_active)?.id ?? null;
      return route.fulfill({
        json: {
          data: list,
          meta: {
            next_cursor: null,
            active_account_id: active,
            smart_pick: null,
            active_by_agent: { claude: active },
            smart_pick_by_agent: { claude: null },
            removed: [],
          },
        },
      });
    }
    sent.push({ path, body: request.postDataJSON() });
    if (path === '/agent-accounts') {
      const added = account('new', 'New account', { signed_in: false, email: null, plan: null });
      list = [...list, added];
      return route.fulfill({ status: 201, json: { data: { account: added, sign_in_command: 'claude auth login' } } });
    }
    if (path === '/agent-accounts/new/logins') {
      const byLink = (request.postDataJSON() as { via?: string }).via === 'link';
      const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
      const waiting = account('new', 'New account', {
        signed_in: false,
        signing_in: true,
        email: null,
        plan: null,
        sign_in_link: byLink ? { url: LINK, expires_at: expiresAt } : null,
      });
      list = list.map((one) => (one.id === 'new' ? waiting : one));
      return route.fulfill({ json: { data: waiting } });
    }
    return route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'no such route' } } });
  });
  await page.route('**/api/agent-accounts/models', (route) => route.fulfill({ json: { data: SERVED } }));
  return sent;
}

/**
 * Opens a card's menu with the mouse. Playwright scrolls the card into view in the same frame as its click, and the
 * scroll event that follows would close the menu the click just opened, as any scroll does; so the scroll lands first.
 */
async function openMenu(page: Page, card: Locator) {
  await card.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await card.click();
}

const TWO = [account('a1', 'ops@example.com', { is_active: true }), account('a2', 'sam@example.com')];

const session = (change: Record<string, unknown> = {}) => ({
  id: 's1',
  kind: 'repo',
  title: 'engage platform',
  model: 'claude-opus-5-5',
  effort: 'medium',
  access_mode: 'auto',
  agent: null,
  supports: { edit: true, warm: true },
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
  ...change,
});

/** One Repo and its one Session, with one message sent; returns the warm-start calls the page makes. */
async function routeSession(page: Page, change: Record<string, unknown> = {}) {
  const repo = {
    id: 'r1',
    name: 'apis',
    path: '/work/apis',
    host: 'github',
    remote_slug: 'example/apis',
    origin_slug: null,
    default_branch: 'main',
    created_at: NOW,
    branch: 'main',
    dirty: false,
    missing: false,
    session_count: 1,
  };
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [repo], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions\?kind=repo/, (route) => route.fulfill({ json: { data: [session(change)] } }));
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'm1',
            role: 'user',
            status: 'done',
            parts: [{ kind: 'text', text: 'add a health check' }],
            created_at: NOW,
          },
        ],
      },
    }),
  );
  const warmed: string[] = [];
  await page.route('**/api/sessions/s1/warm', (route) => {
    warmed.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  return warmed;
}

test('Settings › Accounts groups the accounts by agent, with CLIProxy inside the Claude Code group', async ({
  page,
}) => {
  await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings#token=${daemon.token}`);

  // The Accounts tab's pane: the Settings list beside it has an Agent accounts group of its own.
  const pane = page.getByRole('region', { name: 'Accounts', exact: true });
  const view = pane.getByRole('region', { name: 'Agent accounts' });
  await expect(view.getByRole('heading', { name: 'Agent accounts' })).toBeVisible();
  const claude = view.getByRole('region', { name: 'Claude Code', exact: true });
  await expect(claude.getByRole('heading', { name: 'Claude Code', exact: true })).toBeVisible();
  await expect(claude.getByRole('list', { name: 'Claude Code accounts' }).getByRole('listitem')).toHaveText([
    /ops@example\.com/,
    /sam@example\.com/,
  ]);
  await expect(page.getByRole('button', { name: /^\+ Add/ })).toHaveCount(0);
  await expect(claude.getByRole('button', { name: 'Refresh all' })).toBeVisible();
  await expect(claude.getByRole('region', { name: 'CLIProxy' })).toContainText('Use CLIProxy');
  await expect(claude.getByRole('region', { name: 'Account switching' })).toBeVisible();
  await expect(page.getByText('Claude account hub')).toHaveCount(0);

  // The Session defaults' model list is grouped by agent too, from the models endpoint.
  await page.getByRole('button', { name: 'Default model' }).click();
  const models = page.getByRole('listbox', { name: 'Default model' }).getByRole('group', { name: 'Claude Code' });
  await expect(models.getByRole('option', { name: /Claude Opus 5\.5 \(served\)/ })).toBeVisible();
});

test('an agent with no account shows its empty state, and its card in Add an account', async ({ page }) => {
  await routeAccounts(page, []);
  await page.goto(`${daemon.url}/settings#token=${daemon.token}`);

  const claude = page.getByRole('region', { name: 'Claude Code', exact: true });
  await expect(claude).toContainText('No Claude Code account yet.');
  await expect(page.getByRole('region', { name: 'Add an account' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByText('Could not load the agent accounts.')).toHaveCount(0);
});

test('Add an account has a card per agent, whose menu starts the sign-in it names', async ({ page }) => {
  const sent = await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings#token=${daemon.token}`);

  const grid = page.getByRole('region', { name: 'Add an account' });
  const card = grid.getByRole('button', { name: 'Add a Claude Code account' });
  await expect(grid.getByRole('listitem')).toHaveCount(1);
  await expect(card).toContainText('Claude Code');
  await expect(card).toContainText('Browser sign-in · Sign-in link');

  // The keyboard opens the menu on its first option, the arrows move, and Escape closes it on the card.
  await card.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Add a Claude Code account' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Sign in in this browser', 'Get a sign-in link']);
  await expect(menu.getByRole('menuitem', { name: 'Sign in in this browser' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Get a sign-in link' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(card).toBeFocused();

  // In this browser: the same add and login the old button sent, and the card waits on it.
  await openMenu(page, card);
  await menu.getByRole('menuitem', { name: 'Sign in in this browser' }).click();
  await expect
    .poll(() => sent)
    .toEqual([
      { path: '/agent-accounts', body: { agent: 'claude' } },
      { path: '/agent-accounts/new/logins', body: { via: 'browser' } },
    ]);
  await expect(card).toContainText('• Awaiting authorization');
  await expect(
    page.getByRole('listitem', { name: 'New account' }).getByRole('button', { name: 'Cancel' }),
  ).toBeVisible();
});

test('Get a sign-in link opens the sign-in link dialog', async ({ page }) => {
  const sent = await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings#token=${daemon.token}`);

  await openMenu(page, page.getByRole('button', { name: 'Add a Claude Code account' }));
  await page.getByRole('menuitem', { name: 'Get a sign-in link' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in by link' });
  await expect(dialog.getByRole('link', { name: 'Open link' })).toHaveAttribute('href', LINK);
  expect(sent.at(-1)).toEqual({ path: '/agent-accounts/new/logins', body: { via: 'link' } });
});

test('the sidebar card opens Agent accounts, with each agent that has an account under its name', async ({ page }) => {
  await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/#token=${daemon.token}`);

  const pill = page.getByRole('button', { name: 'Agent accounts', exact: true });
  await expect(pill).toContainText('ops');
  await expect(pill).toHaveAttribute('title', /^ops is active on Claude Code\./);
  await pill.click();
  const popover = page.getByRole('dialog', { name: 'Agent accounts' });
  await expect(popover.getByText('Agent accounts', { exact: true })).toBeVisible();
  await expect(popover.getByRole('button', { name: 'Refresh all' })).toBeVisible();
  const claude = popover.getByRole('region', { name: 'Claude Code', exact: true });
  await expect(claude.getByRole('heading', { name: 'Claude Code', exact: true })).toBeVisible();
  await expect(claude.getByRole('list', { name: 'Claude Code accounts' }).getByRole('listitem')).toHaveText([
    /ops@example\.com.*ACTIVE/,
    /sam@example\.com/,
  ]);
});

test('the composer model picker groups the models by agent, from the models endpoint', async ({ page }) => {
  await routeAccounts(page, TWO);
  await routeSession(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  const listbox = page
    .getByRole('dialog', { name: 'Model, effort and access' })
    .getByRole('listbox', { name: 'Model' });
  const group = listbox.getByRole('group', { name: 'Claude Code' });
  await expect(group).toContainText('Claude Code');
  // The served names, and Claude Code's other models as before.
  await expect(group.getByRole('option')).toHaveText([
    /Opus 5\.5 \(served\)/,
    /Sonnet 5\.5 \(served\)/,
    /Haiku/,
    /Fable/,
  ]);
});

test("a Session that has run lists only its agent's models, and offers edit and the warm start only where its agent does", async ({
  page,
}) => {
  await routeAccounts(page, TWO);
  const warmed = await routeSession(page, { agent: 'claude', supports: { edit: false, warm: false } });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  const listbox = page
    .getByRole('dialog', { name: 'Model, effort and access' })
    .getByRole('listbox', { name: 'Model' });
  await expect(listbox.getByRole('group')).toHaveCount(1);
  await expect(listbox.getByRole('group', { name: 'Claude Code' })).toBeVisible();
  await page.keyboard.press('Escape');

  await expect(page.getByText('add a health check')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit from here' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete prompt' })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Message' }).fill('hi');
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
  expect(warmed).toEqual([]);
});

test('a Session whose agent supports edit and the warm start shows Edit and Delete and starts the agent up', async ({
  page,
}) => {
  await routeAccounts(page, TWO);
  const warmed = await routeSession(page, { agent: 'claude' });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await expect(page.getByText('add a health check')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit from here' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Delete prompt' })).toHaveCount(1);
  await expect.poll(() => warmed.length).toBeGreaterThan(0);
});
