import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { fakeSession, type SessionChange } from './fixtures';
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
  sign_in_link: null as { url: string; expires_at: string } | null,
  sign_in_code: null as string | null,
  sign_in_paste: false,
  ...change,
});

const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink'];

/**
 * What `GET /agent-accounts/models` answers for the agents with a signed-in account: two of Claude Code's models, the
 * one model a free Codex plan offers and one of Code Assist's for Gemini, with the efforts each takes.
 */
const SERVED = [
  { id: 'claude-opus-5-5', agent: 'claude', name: 'Claude Opus 5.5', efforts: ALL_EFFORTS },
  { id: 'claude-sonnet-5-5', agent: 'claude', name: 'Claude Sonnet 5.5', efforts: ALL_EFFORTS },
  { id: 'gpt-6-luna', agent: 'codex', name: 'GPT 6.0 Luna', efforts: ['low', 'medium', 'high'] },
  // Codex names some models as their ids.
  { id: 'gpt-5.6-luna', agent: 'codex', name: 'GPT-5.6-Luna', efforts: ['low', 'medium', 'high'] },
  { id: 'gemini-3-pro-preview', agent: 'gemini', name: 'Gemini 3 Pro Preview', efforts: ['low', 'high'] },
];

const LINK = 'https://claude.example.com/cai/oauth/authorize?code=true&state=fake-state';

const CODEX_PAGE = 'https://auth.example.com/codex/device';
const GEMINI_PAGE = 'https://auth.example.com/gemini/authorize';
const PORT_BUSY = 'Port 1455 is busy; close the other ChatGPT sign-in or use a code instead';
/** DeepSeek takes this key and refuses any other. */
const GOOD_KEY = 'sk-deepseek-good-0123456789';

/** Whether the mocked Mac has Cursor's CLI: the Install test puts it in. */
let cursorInstalled = true;
test.afterEach(() => {
  cursorInstalled = true;
});

const META_AGENTS = { codex: null, gemini: null, grok: null, deepseek: null, antigravity: null, cursor: null };

/**
 * Answers the account list, its models and CLIProxy (off) as the daemon would, and returns the requests the page sends.
 * Adding an account puts `new-<agent>` in the list; starting its sign-in leaves it waiting: Claude Code by link or in
 * the browser, Codex's link with a code, Gemini's link with a box to paste into, another agent's browser page, or
 * DeepSeek's key, which signs in when it is `GOOD_KEY` and is removed otherwise. `busy`: agents whose browser
 * sign-in finds its port taken.
 */
async function routeAccounts(page: Page, start: ReturnType<typeof account>[], busy: string[] = []) {
  let list = start;
  const sent: { path: string; body: unknown }[] = [];
  const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();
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
      const active = list.find((one) => one.is_active);
      return route.fulfill({
        json: {
          data: list,
          meta: {
            next_cursor: null,
            active_account_id: active?.id ?? null,
            smart_pick: null,
            active_by_agent: { claude: null, ...META_AGENTS, ...(active ? { [active.agent]: active.id } : {}) },
            smart_pick_by_agent: { claude: null, ...META_AGENTS },
            removed: [],
          },
        },
      });
    }
    const body = request.postDataJSON() as {
      agent?: string;
      via?: string;
      api_key?: string;
      client_secret?: string;
      code?: string;
    } | null;
    sent.push({ path, body });
    if (path === '/agent-accounts') {
      const agent = body?.agent ?? 'claude';
      const added = account(`new-${agent}`, 'New account', { agent, signed_in: false, email: null, plan: null });
      list = [...list, added];
      return route.fulfill({
        status: 201,
        json: { data: { account: added, sign_in_command: agent === 'claude' ? 'claude auth login' : null } },
      });
    }
    // Use makes the account the one active account, of any agent; Refresh checks it; both answer the account.
    const action = path.match(/^\/agent-accounts\/([^/]+)\/(activate|checks)$/);
    const acted = list.find((one) => one.id === action?.[1]);
    if (action && acted) {
      if (action[2] === 'activate') {
        list = list.map((one) => ({ ...one, is_active: one.id === acted.id }));
      }
      return route.fulfill({ json: { data: list.find((one) => one.id === acted.id) } });
    }
    const login = path.match(/^\/agent-accounts\/([^/]+)\/logins$/);
    const id = login?.[1];
    const target = list.find((one) => one.id === id);
    if (request.method() === 'DELETE' && target) {
      // Cancel removes an account that never signed in; one signed in before stops waiting.
      list = list
        .filter((one) => one.id !== id || one.signed_in)
        .map((one) =>
          one.id === id
            ? { ...one, signing_in: false, sign_in_link: null, sign_in_code: null, sign_in_paste: false }
            : one,
        );
      return route.fulfill({ status: 204 });
    }
    if (target && body) {
      const agent = target.agent;
      if (body.via === 'api_key') {
        const waiting = { ...target, signing_in: true, sign_in_link: { url: '', expires_at: expiresAt } };
        // The daemon checks the key after it answers: the account signs in, or it is removed.
        list =
          body.api_key === GOOD_KEY
            ? list.map((one) =>
                one.id === id
                  ? { ...target, signed_in: true, label: 'dev@deepseek.example', email: 'dev@deepseek.example' }
                  : one,
              )
            : list.filter((one) => one.id !== id);
        return route.fulfill({ json: { data: waiting } });
      }
      // Cursor's CLI is not installed until the test says so; the daemon removes the new account it was for.
      if (agent === 'cursor' && !cursorInstalled) {
        list = list.filter((one) => one.id !== id || one.signed_in);
        return route.fulfill({
          status: 409,
          json: {
            error: { code: 'tool_missing', message: "Cursor's CLI, cursor-agent, is not installed on this machine" },
          },
        });
      }
      // Antigravity's sign-in takes its OAuth client secret, and none is saved on this Mac.
      if (agent === 'antigravity' && !body.client_secret) {
        // The daemon removes the new account a sign-in that never started was for.
        list = list.filter((one) => one.id !== id || one.signed_in);
        return route.fulfill({
          status: 409,
          json: { error: { code: 'client_secret_missing', message: 'the client secret is needed once' } },
        });
      }
      if (body.via === 'browser' && busy.includes(agent)) {
        return route.fulfill({ status: 409, json: { error: { code: 'port_busy', message: PORT_BUSY } } });
      }
      const byLink = body.via === 'link';
      const url =
        agent === 'claude'
          ? byLink
            ? LINK
            : null
          : agent === 'gemini'
            ? GEMINI_PAGE
            : byLink
              ? CODEX_PAGE
              : `https://auth.example.com/${agent}/authorize`;
      const waiting = {
        ...target,
        signing_in: true,
        sign_in_link: url === null ? null : { url, expires_at: expiresAt },
        sign_in_code: byLink && agent === 'codex' ? 'WXYZ-4821' : null,
        sign_in_paste: byLink && agent === 'gemini',
      };
      list = list.map((one) => (one.id === id ? waiting : one));
      return route.fulfill({ json: { data: waiting } });
    }
    if (path.endsWith('/logins/code'))
      return route.fulfill({ json: { data: list.find((one) => path.includes(one.id)) } });
    return route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'no such route' } } });
  });
  await page.route('**/api/agent-accounts/models', (route) =>
    route.fulfill({
      json: { data: SERVED.filter((model) => list.some((one) => one.agent === model.agent && one.signed_in)) },
    }),
  );
  // A provider page a browser sign-in opens in a new tab.
  await page.context().route('https://auth.example.com/**', (route) => route.fulfill({ body: 'Sign in' }));
  return sent;
}

/**
 * Opens a card's menu, or a dropdown, with the mouse. Playwright scrolls the card into view in the same frame as its click, and the
 * scroll event that follows would close the menu the click just opened, as any scroll does; so the scroll lands first.
 */
async function openMenu(page: Page, card: Locator) {
  await card.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await card.click();
}

const TWO = [account('a1', 'ops@example.com', { is_active: true }), account('a2', 'sam@example.com')];

const session = (change: SessionChange = {}) =>
  fakeSession({
    title: 'engage platform',
    agent: null,
    created_at: NOW,
    last_active_at: NOW,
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

/** Answers the Session's PATCHes with the change applied, and returns their bodies. */
async function recordPatches(page: Page): Promise<unknown[]> {
  const patches: unknown[] = [];
  let current = session();
  await page.route('**/api/sessions/s1', (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const body = route.request().postDataJSON();
    patches.push(body);
    current = { ...current, ...body };
    return route.fulfill({ json: { data: current } });
  });
  return patches;
}

test('Settings › Accounts reads CLIProxy, Agent accounts with a group per agent, switching, then the defaults', async ({
  page,
}) => {
  await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  // The Accounts tab's pane: the Settings list beside it has an Agent accounts group of its own.
  const pane = page.getByRole('region', { name: 'Accounts', exact: true });
  await expect(pane.getByRole('heading', { level: 2 })).toHaveText([
    'CLIProxy',
    'Agent accounts',
    'Account switching',
    'Defaults for new sessions',
    'Models',
    'Agent CLIs',
  ]);
  const view = pane.getByRole('region', { name: 'Agent accounts' });
  await expect(view.getByRole('heading', { level: 3 })).toHaveText(['Add an account', 'Claude Code accounts']);
  // No large heading per agent: the group is its accounts' section, its mark small beside the title.
  await expect(pane.getByRole('heading', { name: 'Claude Code', exact: true })).toHaveCount(0);
  const claude = view.getByRole('region', { name: 'Claude Code accounts' });
  await expect(claude.getByRole('list', { name: 'Claude Code accounts' }).getByRole('listitem')).toHaveText([
    /ops@example\.com/,
    /sam@example\.com/,
  ]);
  await expect(page.getByRole('button', { name: /^\+ Add/ })).toHaveCount(0);
  await expect(claude.getByRole('button', { name: 'Refresh all' })).toBeVisible();
  await expect(pane.getByRole('region', { name: 'CLIProxy' })).toContainText('Use CLIProxy');
  await expect(pane.getByRole('region', { name: 'Account switching' })).toContainText(
    "apply to every agent's accounts",
  );
  await expect(page.getByText('Claude account hub')).toHaveCount(0);
  await expect(pane.getByRole('region', { name: 'Display' })).toHaveCount(0);
  await expect(pane.getByRole('region', { name: 'Notifications' })).toHaveCount(0);
});

test('the defaults for new sessions are the agent, its model, the effort and the access', async ({ page }) => {
  await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  const defaults = page.getByRole('region', { name: 'Defaults for new sessions' });
  const controls = defaults.getByRole('button');
  await expect(controls).toHaveCount(4);
  for (const [at, name] of ['Default agent', 'Default model', 'Default effort', 'Default access'].entries()) {
    await expect(controls.nth(at)).toHaveAccessibleName(name);
  }
  await expect(controls.nth(0)).toHaveText('Claude Code');
  // Every agent has its driver: one with no signed-in account says to sign in first, and cannot be picked.
  await openMenu(page, defaults.getByRole('button', { name: 'Default agent' }));
  const agents = page.getByRole('listbox', { name: 'Default agent' });
  await expect(agents.getByRole('option')).toHaveText([
    /Antigravity.*Sign in to an Antigravity account first/,
    /Claude Code/,
    /Codex.*Sign in to a Codex account first/,
    /Cursor.*Sign in to a Cursor account first/,
    /DeepSeek.*Sign in to a DeepSeek account first/,
    /Google Gemini.*Sign in to a Google Gemini account first/,
    /Grok.*Sign in to a Grok account first/,
  ]);
  await expect(agents.getByText(/arrives with its agent driver/)).toHaveCount(0);
  await expect(agents.getByRole('option', { name: /Codex/ })).toBeDisabled();
  await page.keyboard.press('Escape');

  // The model list is the chosen agent's, from the models endpoint.
  await openMenu(page, defaults.getByRole('button', { name: 'Default model' }));
  const models = page.getByRole('listbox', { name: 'Default model' });
  await expect(models.getByRole('group')).toHaveCount(1);
  await expect(
    models.getByRole('group', { name: 'Claude Code' }).getByRole('option', { name: /Claude Opus 5\.5/ }),
  ).toBeVisible();
});

test('an agent with no account shows its empty state, and its card in Add an account', async ({ page }) => {
  await routeAccounts(page, []);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  const claude = page.getByRole('region', { name: 'Claude Code accounts' });
  await expect(claude).toContainText('No Claude Code account yet.');
  await expect(page.getByRole('region', { name: 'Add an account' }).getByRole('listitem')).toHaveCount(7);
  // An agent the console only signs in for has no group until it has an account.
  await expect(page.getByRole('region', { name: 'Codex accounts' })).toHaveCount(0);
  await expect(page.getByText('Could not load the agent accounts.')).toHaveCount(0);
});

test('General holds Language and time, Confirmations, Sidebar and lists, Background work and On this machine, and no account', async ({
  page,
}) => {
  await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);

  const pane = page.getByRole('region', { name: 'General', exact: true });
  await expect(pane.getByRole('heading', { level: 2 })).toHaveText([
    // Confirmations holds this browser's asks; only its Quit shortcut row is the Desktop app's.
    'Language and time',
    'Confirmations',
    'Sidebar and lists',
    'Background work',
    'On this machine',
  ]);
  await expect(pane.getByRole('region', { name: 'Agent accounts' })).toHaveCount(0);
});

test('Add an account has a card per agent, whose menu starts the sign-in it names', async ({ page }) => {
  const sent = await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  const grid = page.getByRole('region', { name: 'Add an account' });
  const card = grid.getByRole('button', { name: 'Add a Claude Code account' });
  await expect(grid.getByRole('listitem')).toHaveText([
    /^Antigravity\s*Browser sign-in\+$/,
    /Claude Code\s*Browser sign-in · Sign-in link/,
    /Codex\s*Browser sign-in · Sign-in link/,
    /Cursor\s*Browser sign-in · Sign-in link/,
    /DeepSeek\s*API key/,
    /^Google Gemini\s*Browser sign-in\+$/,
    /Grok\s*Browser sign-in · Sign-in link/,
  ]);
  await expect(card).toContainText('Claude Code');
  await expect(card).toContainText('Browser sign-in · Sign-in link');

  // The keyboard opens the menu on its first option, the arrows move, and Escape closes it on the card.
  await card.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Add a Claude Code account' });
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Sign in in this browser',
    'Get a sign-in link',
    'Name it first…',
  ]);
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
      { path: '/agent-accounts/new-claude/logins', body: { via: 'browser' } },
    ]);
  await expect(card).toContainText('• Awaiting authorization');
  await expect(
    page.getByRole('listitem', { name: 'New account' }).getByRole('button', { name: 'Delete sign-in' }),
  ).toBeVisible();
});

test('Get a sign-in link opens the sign-in link dialog', async ({ page }) => {
  const sent = await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  await openMenu(page, page.getByRole('button', { name: 'Add a Claude Code account' }));
  await page.getByRole('menuitem', { name: 'Get a sign-in link' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign in by link' });
  await expect(dialog.getByRole('link', { name: 'Open link' })).toHaveAttribute('href', LINK);
  expect(sent.at(-1)).toEqual({ path: '/agent-accounts/new-claude/logins', body: { via: 'link' } });

  // Closing it keeps the sign-in waiting in its row, whose Show link opens it again.
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  expect(sent.at(-1)).toEqual({ path: '/agent-accounts/new-claude/logins', body: { via: 'link' } });
  const row = page.getByRole('listitem', { name: 'New account' });
  await expect(page.getByRole('button', { name: 'Add a Claude Code account' })).toContainText('Awaiting authorization');
  await row.getByRole('button', { name: 'Show link' }).click();
  await expect(dialog.getByRole('link', { name: 'Open link' })).toHaveAttribute('href', LINK);
  await page.keyboard.press('Escape');

  // Delete sign-in stops it, and the new account goes with it.
  await row.getByRole('button', { name: 'Delete sign-in' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ path: '/agent-accounts/new-claude/logins', body: null });
  await expect(row).toHaveCount(0);
});

test("closing another agent's sign-in by link keeps it in its row until Delete sign-in", async ({ page }) => {
  const sent = await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  await addBy(page, 'Codex', 'Get a sign-in link');
  const dialog = page.getByRole('dialog', { name: 'Sign in to Codex by link' });
  await expect(dialog.getByRole('link', { name: 'Open sign-in page' })).toBeVisible();
  // A click on the dimmed page closes it; the sign-in waits on.
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
  expect(sent.at(-1)).toEqual({ path: '/agent-accounts/new-codex/logins', body: { via: 'link' } });
  await expect(page.getByRole('button', { name: 'Add a Codex account' })).toContainText('Awaiting authorization');
  const row = page.getByRole('listitem', { name: 'New account' });
  await row.getByRole('button', { name: 'Show sign-in' }).click();
  await expect(dialog.getByRole('status', { name: 'Sign-in code' })).toHaveText('WXYZ-4821');
  await dialog.getByRole('button', { name: 'Delete sign-in' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ path: '/agent-accounts/new-codex/logins', body: null });
  await expect(row).toHaveCount(0);
});

/** Picks one of an agent's sign-in options from its card in Add an account. */
async function addBy(page: Page, agent: string, option: string) {
  await openMenu(page, page.getByRole('button', { name: `Add a ${agent} account` }));
  await page
    .getByRole('menu', { name: `Add a ${agent} account` })
    .getByRole('menuitem', { name: option })
    .click();
}

test("DeepSeek's card takes an API key, which never shows on the page, and signs the account in", async ({ page }) => {
  const sent = await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  await addBy(page, 'DeepSeek', 'Add an API key');
  const dialog = page.getByRole('dialog', { name: 'Add a DeepSeek API key' });
  await expect(dialog.getByRole('link', { name: /API keys page/ })).toHaveAttribute(
    'href',
    'https://platform.deepseek.com/api_keys',
  );
  await dialog.getByLabel('API key').fill(GOOD_KEY);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect
    .poll(() => sent)
    .toEqual([
      { path: '/agent-accounts', body: { agent: 'deepseek' } },
      { path: '/agent-accounts/new-deepseek/logins', body: { via: 'api_key', api_key: GOOD_KEY } },
    ]);
  await expect(dialog).toHaveCount(0);
  const row = page
    .getByRole('region', { name: 'DeepSeek accounts' })
    .getByRole('listitem', { name: 'dev@deepseek.example' });
  await expect(row).toContainText('Signed in. DeepSeek names no usage window to show.');
  expect(await page.content()).not.toContain(GOOD_KEY);
});

test('a key DeepSeek refuses says so, and another can be tried', async ({ page }) => {
  await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  await addBy(page, 'DeepSeek', 'Add an API key');
  const dialog = page.getByRole('dialog', { name: 'Add a DeepSeek API key' });
  await dialog.getByLabel('API key').fill('sk-wrong');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('DeepSeek refused the API key.');
  expect(await page.content()).not.toContain('sk-wrong');
  await dialog.getByRole('button', { name: 'Try another key' }).click();
  await expect(dialog.getByLabel('API key')).toHaveValue('');
});

test('a Codex sign-in link shows the page and the code to enter, and Cancel stops it', async ({ page }) => {
  const sent = await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  await addBy(page, 'Codex', 'Get a sign-in link');
  const dialog = page.getByRole('dialog', { name: 'Sign in to Codex by link' });
  await expect(dialog.getByRole('link', { name: 'Open sign-in page' })).toHaveAttribute('href', CODEX_PAGE);
  await expect(dialog.getByRole('status', { name: 'Sign-in code' })).toHaveText('WXYZ-4821');
  await expect(dialog).toContainText(/ends in 1[45]:\d\d/);
  await expect(page.getByRole('button', { name: 'Add a Codex account' })).toContainText('• Awaiting authorization');
  await dialog.getByRole('button', { name: 'Delete sign-in' }).click();
  await expect(dialog).toHaveCount(0);
  expect(sent.at(-1)).toEqual({ path: '/agent-accounts/new-codex/logins', body: null });
  await expect(page.getByRole('region', { name: 'Codex accounts' })).toHaveCount(0);
});

test('Google Gemini and Antigravity sign in in this browser only: no sign-in link', async ({ page }) => {
  await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  for (const agent of ['Google Gemini', 'Antigravity']) {
    await openMenu(page, page.getByRole('button', { name: `Add a ${agent} account` }));
    const menu = page.getByRole('menu', { name: `Add a ${agent} account` });
    await expect(menu.getByRole('menuitem')).toHaveText(['Sign in in this browser', 'Name it first…']);
    await page.keyboard.press('Escape');
  }
});

test("Cursor's card offers Install when its CLI is missing, then signs in", async ({ page }) => {
  cursorInstalled = false;
  const sent = await routeAccounts(page, TWO);
  let installed = false;
  const installs: unknown[] = [];
  const tool = () => ({
    id: 'cursor-agent',
    name: "Cursor's CLI (cursor-agent)",
    found: installed,
    version: installed ? '2026.12.15' : null,
    detail: null,
    installing: false,
    items: [],
    kind: 'connector',
    used_by: [],
    installable: true,
    hint: null,
    output: [],
    install_failed: false,
  });
  await page.route('**/api/machine/local-tools', (route) => route.fulfill({ json: { data: [tool()] } }));
  await page.route('**/api/machine/local-tools/install', (route) => {
    installs.push(route.request().postDataJSON());
    installed = true;
    cursorInstalled = true;
    return route.fulfill({ json: { data: [tool()] } });
  });
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  await addBy(page, 'Cursor', 'Get a sign-in link');
  const dialog = page.getByRole('dialog', { name: 'Sign in to Cursor by link' });
  await expect(dialog).toContainText('brew install --cask cursor-cli');
  await dialog.getByRole('button', { name: 'Install' }).click();
  expect(installs).toEqual([{ ids: ['cursor-agent'] }]);
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ path: '/agent-accounts/new-cursor/logins', body: { via: 'link' } });
  await expect(
    page.getByRole('dialog', { name: 'Sign in to Cursor by link' }).getByRole('link', { name: 'Open sign-in page' }),
  ).toBeVisible();
});

test('a sign-in that takes an OAuth client secret asks for it once, then signs in', async ({ page }) => {
  const sent = await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  await addBy(page, 'Antigravity', 'Sign in in this browser');
  const dialog = page.getByRole('dialog', { name: 'Sign in to Antigravity' });
  const secret = dialog.getByLabel('OAuth client secret');
  await secret.fill('test-client-secret');
  await dialog.getByRole('button', { name: 'Continue' }).click();
  await expect(dialog.getByRole('link', { name: 'Open sign-in page' })).toHaveAttribute(
    'href',
    'https://auth.example.com/antigravity/authorize',
  );
  expect(sent.at(-1)).toEqual({
    path: '/agent-accounts/new-antigravity/logins',
    body: { via: 'browser', client_secret: 'test-client-secret' },
  });
  await expect(secret).toHaveCount(0);
});

test('a browser sign-in opens the provider page in a new tab', async ({ page }) => {
  const sent = await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  const opened = page.waitForEvent('popup');
  await addBy(page, 'Grok', 'Sign in in this browser');
  const tab = await opened;
  await expect(tab).toHaveURL('https://auth.example.com/grok/authorize');
  expect(sent.at(-1)).toEqual({ path: '/agent-accounts/new-grok/logins', body: { via: 'browser' } });
  await expect(page.getByRole('button', { name: 'Add a Grok account' })).toContainText('• Awaiting authorization');
});

test('a browser sign-in whose port is busy says so and offers a sign-in link', async ({ page }) => {
  const sent = await routeAccounts(page, TWO, ['codex']);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  await addBy(page, 'Codex', 'Sign in in this browser');
  const dialog = page.getByRole('dialog', { name: 'Sign in to Codex' });
  await expect(dialog.getByRole('alert')).toHaveText(PORT_BUSY);
  await dialog.getByRole('button', { name: 'Get a sign-in link instead' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Sign in to Codex by link' }).getByRole('status', { name: 'Sign-in code' }),
  ).toHaveText('WXYZ-4821');
  expect(sent.at(-1)).toEqual({ path: '/agent-accounts/new-codex/logins', body: { via: 'link' } });
});

test("every agent's rows have Claude Code's actions; a harness agent's says it names no usage window", async ({
  page,
}) => {
  const sent = await routeAccounts(page, [
    ...TWO,
    account('c1', 'dev@example.com', { agent: 'codex', plan: 'plus' }),
    account('c2', 'two@example.com', { agent: 'codex', plan: 'pro' }),
    account('g1', 'me@example.com', { agent: 'gemini', plan: 'free' }),
  ]);
  const pills = page.getByRole('main').getByText('ACTIVE', { exact: true });
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  const codex = page.getByRole('region', { name: 'Codex accounts' });
  const row = codex.getByRole('listitem', { name: 'dev@example.com' });
  await expect(row).toContainText('plus');
  // Email, then the agent's badge, then the status.
  await expect(row).toContainText(/dev@example\.com\s*Codex/);
  await expect(codex.getByRole('listitem', { name: 'two@example.com' })).toContainText(/two@example\.com\s*Codex/);
  // One account is active across every agent.
  await expect(pills).toHaveCount(1);
  await expect(page.getByRole('listitem', { name: 'ops@example.com' })).toContainText('ACTIVE');
  await expect(row).toContainText('5-hour');
  const gemini = page
    .getByRole('region', { name: 'Google Gemini accounts' })
    .getByRole('listitem', { name: 'me@example.com' });
  await expect(gemini).toContainText('Signed in. Google Gemini names no usage window to show.');
  await expect(gemini).not.toContainText('5-hour');
  // Every agent has its driver: Gemini's account can be Used like any other.
  for (const button of ['Sign in again', 'Sign out', 'Refresh me@example.com', 'Use me@example.com']) {
    await expect(gemini.getByRole('button', { name: button })).toBeVisible();
  }
  await expect(page.getByText(/arrive with its agent driver/)).toHaveCount(0);
  for (const name of ['Sign in again', 'Sign out', 'Use dev@example.com', 'Refresh dev@example.com']) {
    await expect(row.getByRole('button', { name })).toBeVisible();
  }
  await expect(row.getByRole('switch', { name: 'Enabled dev@example.com' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Remove dev@example.com' })).toBeVisible();
  await expect(page.getByText(/log ?out/i)).toHaveCount(0);

  // Use makes it the one active account; Claude Code's is no longer active, and the Default agent follows.
  await row.getByRole('button', { name: 'Use dev@example.com' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ path: '/agent-accounts/c1/activate', body: null });
  await expect(row).toContainText('ACTIVE');
  await expect(pills).toHaveCount(1);
  await expect(page.getByRole('listitem', { name: 'ops@example.com' })).not.toContainText('ACTIVE');
  await expect(
    page.getByRole('region', { name: 'Defaults for new sessions' }).getByRole('button', { name: 'Default agent' }),
  ).toHaveText('Codex');

  // Refresh checks the sign-in.
  await row.getByRole('button', { name: 'Refresh dev@example.com' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ path: '/agent-accounts/c1/checks', body: null });

  // Sign in again is a menu, yet the same button as Sign out beside it: same height and corners.
  const again = await row.getByRole('button', { name: 'Sign in again' }).boundingBox();
  const out = await row.getByRole('button', { name: 'Sign out' }).boundingBox();
  expect(again?.height).toBe(out?.height);
  const radius = (name: string) =>
    row.getByRole('button', { name }).evaluate((one) => getComputedStyle(one).borderTopLeftRadius);
  expect(await radius('Sign in again')).toBe(await radius('Sign out'));

  // Sign in again offers Codex's sign-ins for this account, without adding one.
  await openMenu(page, row.getByRole('button', { name: 'Sign in again' }));
  const menu = page.getByRole('menu', { name: 'Sign in again' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Sign in in this browser', 'Get a sign-in link']);
  await menu.getByRole('menuitem', { name: 'Get a sign-in link' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ path: '/agent-accounts/c1/logins', body: { via: 'link' } });
  expect(sent.some((one) => one.path === '/agent-accounts')).toBe(false);
  const dialog = page.getByRole('dialog', { name: 'Sign in to Codex by link' });
  await expect(dialog.getByRole('status', { name: 'Sign-in code' })).toHaveText('WXYZ-4821');
  await dialog.getByRole('button', { name: 'Delete sign-in' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row.getByRole('button', { name: 'Sign in again' })).toBeVisible();

  // The sidebar card names the active account, of Codex; the popover has the one ACTIVE pill.
  const card = page.getByRole('link', { name: 'Usage', exact: true });
  await expect(card).toHaveAttribute('title', /^Open Usage\. dev is active on Codex\./);
  await expect(card.getByTitle('Codex', { exact: true }).first()).toBeVisible();
  // The sidebar lists every agent with a signed-in account, each with its own group.
  await page.getByRole('button', { name: 'Agent accounts', exact: true }).click();
  const popover = page.getByRole('dialog', { name: 'Agent accounts' });
  await expect(popover.getByText('ACTIVE', { exact: true })).toHaveCount(1);
  await expect(popover.getByRole('heading', { level: 3 })).toHaveText(['Claude Code', 'Codex', 'Google Gemini']);
  const group = popover.getByRole('region', { name: 'Codex', exact: true });
  const item = group.getByRole('listitem', { name: 'dev@example.com' });
  await expect(item).toContainText('plus');
  await expect(item).toContainText('ACTIVE');
  await expect(item.getByRole('switch', { name: 'Enabled dev@example.com' })).toBeVisible();
  await expect(item.getByRole('button', { name: 'Refresh dev@example.com' })).toBeVisible();
  await expect(
    group.getByRole('listitem', { name: 'two@example.com' }).getByRole('button', { name: 'Use two@example.com' }),
  ).toBeVisible();
  const geminiGroup = popover.getByRole('region', { name: 'Google Gemini', exact: true });
  await expect(geminiGroup.getByRole('listitem', { name: 'me@example.com' })).toContainText(
    'Google Gemini names no usage window to show.',
  );
  await expect(popover.getByText(/arrive with its agent driver/)).toHaveCount(0);
});

test('the composer picker has a rail of the agents that can run, each with its own models and efforts', async ({
  page,
}) => {
  await routeAccounts(page, [
    ...TWO,
    account('c1', 'dev@example.com', { agent: 'codex' }),
    account('g1', 'me@example.com', { agent: 'gemini' }),
  ]);
  await routeSession(page);
  const patches = await recordPatches(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  const dialog = page.getByRole('dialog', { name: 'Model, effort and access' });
  // Every agent with a signed-in account and models has a tab: Google Gemini's too.
  const rail = dialog.getByRole('tablist', { name: 'Agent' });
  await expect(rail.getByRole('tab')).toHaveText(['Claude Code', 'Codex', 'Google Gemini']);
  await expect(rail.getByRole('tab', { name: 'Claude Code' })).toHaveAttribute('aria-selected', 'true');
  const models = dialog.getByRole('listbox', { name: 'Model' });
  await expect(models.getByRole('option')).toHaveText([
    /Opus 5\.5/,
    /Sonnet 5\.5/,
    /Opus 5\.6/,
    /Sonnet 5\.6/,
    /Haiku/,
    /Fable/,
  ]);

  await rail.getByRole('tab', { name: 'Google Gemini' }).click();
  await expect(models.getByRole('option')).toHaveText([/Gemini 3 Pro Preview/]);

  // Codex lists what its plan offers, a name written as an id made readable; search stays within the agent.
  await rail.getByRole('tab', { name: 'Codex' }).click();
  await expect(models.getByRole('option')).toHaveText([/GPT 6\.0 Luna/, /^GPT 5\.6 Luna/]);
  await dialog.getByRole('searchbox', { name: 'Search models' }).fill('opus');
  await expect(models.getByRole('option')).toHaveCount(0);
  await dialog.getByRole('searchbox', { name: 'Search models' }).fill('');

  // Picking it keeps an effort it takes.
  await models.getByRole('option', { name: /GPT 6\.0 Luna/ }).click();
  await expect.poll(() => patches.at(-1)).toEqual({ model: 'gpt-6-luna' });
  await expect(page.getByRole('button', { name: 'Model, effort and access' })).toContainText('GPT 6.0 Luna Medium');
  // A GPT model takes its own efforts: no Ultrathink.
  await expect(dialog.getByRole('radiogroup', { name: 'Reasoning' }).getByRole('radio')).toHaveText([
    /Low/,
    /Medium/,
    /High/,
  ]);
});

test('a GPT Session reads its model by name in the hover card', async ({ page }) => {
  await routeAccounts(page, [...TWO, account('c1', 'dev@example.com', { agent: 'codex' })]);
  await routeSession(page, { agent: 'codex', model: 'gpt-6-luna', effort: 'high', access_mode: 'full' });
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);

  await page.getByRole('main').getByText('engage platform', { exact: true }).first().hover();
  const tip = page.getByRole('tooltip');
  await expect(tip).toContainText('GPT 6.0 Luna · high effort · full access');
  await expect(tip).not.toContainText('gpt-6-luna');
});

test('a saved default model the plan does not offer reads by name, never its id, and another can be picked', async ({
  page,
}) => {
  await routeAccounts(page, [
    account('a1', 'ops@example.com'),
    account('a2', 'sam@example.com'),
    account('c1', 'dev@example.com', { agent: 'codex', is_active: true }),
  ]);
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const body = await response.json();
    body.data.session_defaults = { model: 'gpt-6.3-astra', effort: 'high', access_mode: 'auto' };
    return route.fulfill({ response, json: body });
  });
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);

  const defaults = page.getByRole('region', { name: 'Defaults for new sessions' });
  await expect(defaults.getByRole('button', { name: 'Default agent' })).toHaveText('Codex');
  const model = defaults.getByRole('button', { name: 'Default model', exact: true });
  await expect(model).toHaveText('GPT 6.3 Astra');
  await expect(defaults).toContainText('GPT 6.3 Astra is not on your plan; pick another.');
  await expect(page.getByRole('main')).not.toContainText('gpt-6.3-astra');
  await openMenu(page, model);
  const list = page.getByRole('listbox', { name: 'Default model' });
  await expect(list.getByRole('option', { name: /GPT 6\.0 Luna/ })).toBeEnabled();
  await expect(list.getByRole('option', { name: /GPT 6\.3 Astra.*Not on your plan/ })).toBeDisabled();
});

test("the sidebar card's arrow opens Agent accounts, with each agent that has an account under its name", async ({
  page,
}) => {
  await routeAccounts(page, TWO);
  await page.goto(`${daemon.url}/#token=${daemon.token}`);

  const card = page.getByRole('link', { name: 'Usage', exact: true });
  await expect(card).toContainText('ops');
  await expect(card).toHaveAttribute('title', /^Open Usage\. ops is active on Claude Code\./);
  await page.getByRole('button', { name: 'Agent accounts', exact: true }).click();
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

test('the composer model picker lists Claude Code models from the models endpoint, with no rail for one agent', async ({
  page,
}) => {
  await routeAccounts(page, TWO);
  await routeSession(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  const dialog = page.getByRole('dialog', { name: 'Model, effort and access' });
  await expect(dialog.getByRole('tablist', { name: 'Agent' })).toHaveCount(0);
  // The served models, and Claude Code's other models as before, by the console's names.
  await expect(dialog.getByRole('listbox', { name: 'Model' }).getByRole('option')).toHaveText([
    /Opus 5\.5/,
    /Sonnet 5\.5/,
    /Opus 5\.6/,
    /Sonnet 5\.6/,
    /Haiku/,
    /Fable/,
  ]);
  await expect(dialog.getByRole('radiogroup', { name: 'Reasoning' }).getByRole('radio')).toHaveText([
    /Low/,
    /Medium/,
    /High/,
    /Extra high/,
    /Max/,
    /Ultrathink/,
  ]);
});

test("a Session that has run offers every signed-in agent's models, and edit and the warm start only where its agent does", async ({
  page,
}) => {
  await routeAccounts(page, [...TWO, account('c1', 'dev@example.com', { agent: 'codex', plan: 'plus' })]);
  const warmed = await routeSession(page, {
    agent: 'claude',
    supports: { edit: false, warm: false, steer: 'restart' },
  });
  const patches = await recordPatches(page);
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);

  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  const dialog = page.getByRole('dialog', { name: 'Model, effort and access' });
  const listbox = dialog.getByRole('listbox', { name: 'Model' });
  // Any agent carries the Session on: another agent's model moves it there from its next run.
  const rail = dialog.getByRole('tablist', { name: 'Agent' });
  await expect(rail.getByRole('tab')).toHaveText(['Claude Code', 'Codex']);
  await expect(listbox.getByRole('option')).toHaveText([/Opus/, /Sonnet/, /Opus/, /Sonnet/, /Haiku/, /Fable/]);
  await page.keyboard.press('Escape');

  await expect(page.getByText('add a health check')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit from here' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete prompt' })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Message' }).fill('hi');
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
  expect(warmed).toEqual([]);

  await page.getByRole('button', { name: 'Model, effort and access' }).click();
  await rail.getByRole('tab', { name: 'Codex' }).click();
  await listbox.getByRole('option', { name: /GPT 6\.0 Luna/ }).click();
  await expect.poll(() => patches.at(-1)).toEqual({ model: 'gpt-6-luna' });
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
