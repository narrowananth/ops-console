import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-16T10:00:00.000Z';
const IN_AN_HOUR = new Date(Date.now() + 3_600_000).toISOString();
const TEN_MINUTES_AGO = new Date(Date.now() - 10 * 60_000).toISOString();
const META_AGENTS = { gemini: null, grok: null, deepseek: null, antigravity: null, cursor: null };

const EMPTY = {
  display_name: null as string | null,
  accent_color: null as string | null,
  launch_args: null,
  endpoint: null,
  program: null,
  check_timeout_s: null as number | null,
  variables: [] as { name: string; secret: boolean; value: string | null }[],
  models: [],
};

type Account = ReturnType<typeof account>;

const account = (id: string, email: string, agent: string, extra: Record<string, unknown> = {}) => ({
  id,
  agent,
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
  last_checked_at: TEN_MINUTES_AGO as string | null,
  read_usage: true,
  created_at: NOW,
  is_active: true,
  sign_in_link: null as { url: string | null; expires_at: string } | null,
  sign_in_code: null,
  sign_in_paste: false,
  settings: { ...EMPTY },
  ...extra,
});

/** Answers the account calls as the daemon does, and records what the page sent, as `METHOD /path?query`. */
async function routeAccounts(page: Page, start: Account[]) {
  let list = start;
  const sent: { call: string; body: unknown }[] = [];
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
    const url = new URL(request.url());
    const path = url.pathname.replace('/api', '');
    if (request.method() === 'GET' && path === '/agent-accounts/models') return route.fulfill({ json: { data: [] } });
    if (request.method() === 'GET') {
      return route.fulfill({
        json: {
          data: list,
          meta: {
            next_cursor: null,
            active_account_id: 'c1',
            smart_pick: null,
            active_by_agent: { claude: 'c1', codex: 'x1', ...META_AGENTS },
            smart_pick_by_agent: { claude: null, codex: null, ...META_AGENTS },
            removed: [],
          },
        },
      });
    }
    const body = request.postDataJSON() as Record<string, unknown> | null;
    sent.push({ call: `${request.method()} ${path}${url.search}`, body });
    const one = (id: string) => list.find((it) => it.id === id);
    const set = (id: string, next: (it: Account) => Account) => {
      list = list.map((it) => (it.id === id ? next(it) : it));
      return one(id);
    };
    if (path === '/agent-accounts/checks') {
      list = list.map((it) => (it.signed_in ? { ...it, last_checked_at: new Date().toISOString() } : it));
      return route.fulfill({ json: { data: list } });
    }
    if (request.method() === 'POST' && path === '/agent-accounts') {
      const added = account('n1', 'New account', String(body?.agent), {
        signed_in: false,
        is_active: false,
        email: null,
        last_checked_at: null,
        settings: { ...EMPTY, display_name: (body?.display_name as string | undefined) ?? null },
      });
      list = [...list, added];
      return route.fulfill({ json: { data: { account: added, sign_in_command: null } } });
    }
    const login = path.match(/^\/agent-accounts\/([^/]+)\/logins$/);
    if (login?.[1] && request.method() === 'POST') {
      return route.fulfill({
        json: {
          data: set(login[1], (it) => ({
            ...it,
            signing_in: true,
            sign_in_link: { url: 'https://auth.example.com/device', expires_at: IN_AN_HOUR },
          })),
        },
      });
    }
    if (login?.[1] && request.method() === 'DELETE') {
      if (url.searchParams.get('keep') === 'true') {
        set(login[1], (it) => ({ ...it, signing_in: false, sign_in_link: null }));
      } else {
        list = list.filter((it) => it.id !== login[1]);
      }
      return route.fulfill({ status: 204 });
    }
    const reset = path.match(/^\/agent-accounts\/([^/]+)\/settings$/);
    if (reset?.[1])
      return route.fulfill({ json: { data: set(reset[1], (it) => ({ ...it, settings: { ...EMPTY } })) } });
    const patch = path.match(/^\/agent-accounts\/([^/]+)$/);
    if (patch?.[1] && request.method() === 'PATCH') {
      return route.fulfill({
        json: {
          data: set(patch[1], (it) =>
            body && 'read_usage' in body
              ? { ...it, read_usage: Boolean(body.read_usage) }
              : { ...it, settings: { ...it.settings, ...body } },
          ),
        },
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'no such route' } } });
  });
  return sent;
}

const CLAUDE = () =>
  account('c1', 'ops@example.com', 'claude', {
    settings: { ...EMPTY, display_name: 'Main', check_timeout_s: 30 },
  });
const CODEX = () => account('x1', 'dev@chatgpt.example.com', 'codex');

test('Accounts: each row says when it was checked, Check all checks them, and Manage usage opens the plan page', async ({
  page,
}) => {
  const sent = await routeAccounts(page, [CLAUDE(), CODEX()]);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);
  const codex = page.getByRole('listitem', { name: 'dev@chatgpt.example.com' });
  await expect(codex).toContainText('checked 10m ago');
  await expect(codex.getByRole('link', { name: 'Manage usage' })).toHaveAttribute(
    'href',
    'https://chatgpt.com/codex/settings/usage',
  );
  const claude = page.getByRole('listitem', { name: 'ops@example.com' });
  await expect(claude.getByRole('link', { name: 'Manage usage' })).toHaveAttribute(
    'href',
    'https://claude.ai/settings/usage',
  );

  const header = page.getByRole('region', { name: 'Agent accounts' });
  await expect(header.getByRole('status').first()).toHaveText('Last checked 10m ago');
  await header.getByRole('button', { name: 'Check all' }).click();
  await expect.poll(() => sent.map((one) => one.call)).toContain('POST /agent-accounts/checks');
  await expect(codex).toContainText('checked just now');
});

test('Account settings: Read usage off says so on the row, and Reset to defaults clears every setting after asking', async ({
  page,
}) => {
  const sent = await routeAccounts(page, [CLAUDE(), CODEX()]);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Settings for ops@example.com' }).click();
  const panel = page.getByRole('dialog', { name: 'Account settings' });
  const usage = panel.getByRole('region', { name: 'Usage' });
  await usage.getByRole('switch', { name: 'Read usage from Anthropic' }).click();
  await expect.poll(() => sent.at(-1)).toEqual({ call: 'PATCH /agent-accounts/c1', body: { read_usage: false } });
  await expect(usage.getByRole('switch', { name: 'Read usage from Anthropic' })).not.toBeChecked();
  // The Codex account has no such switch: the console reads only Claude Code's usage.
  await expect(panel.getByRole('textbox', { name: 'Display name' })).toHaveValue('Main');

  await panel
    .getByRole('region', { name: 'Reset to defaults' })
    .getByRole('button', { name: 'Reset to defaults' })
    .click();
  const confirm = page.getByRole('alertdialog', { name: 'Reset Main to defaults?' });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect(sent.map((one) => one.call)).not.toContain('DELETE /agent-accounts/c1/settings');
  await panel
    .getByRole('region', { name: 'Reset to defaults' })
    .getByRole('button', { name: 'Reset to defaults' })
    .click();
  await confirm.getByRole('button', { name: 'Reset' }).click();
  await expect.poll(() => sent.map((one) => one.call)).toContain('DELETE /agent-accounts/c1/settings');
  await expect(panel.getByRole('textbox', { name: 'Display name' })).toHaveValue('');
  await expect(
    panel.getByRole('region', { name: 'Reset to defaults' }).getByRole('button', { name: 'Reset to defaults' }),
  ).toBeDisabled();
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('listitem', { name: 'ops@example.com' })).toContainText('usage reading off');

  await page.getByRole('button', { name: 'Settings for dev@chatgpt.example.com' }).click();
  await expect(panel.getByRole('region', { name: 'Usage' })).toHaveCount(0);
});

test('Add an account: Name it first sends the name with the new account, and Skip for now keeps it unsigned', async ({
  page,
}) => {
  const sent = await routeAccounts(page, [CLAUDE(), CODEX()]);
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);
  const add = page.getByRole('button', { name: 'Add a Codex account' });
  // The card sits below the fold; a scroll that lands after the click would close its menu.
  await add.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await add.click();
  await page.getByRole('menuitem', { name: 'Name it first…' }).click();
  const naming = page.getByRole('alertdialog', { name: 'Add a Codex account' });
  await naming.getByRole('textbox', { name: 'Account name' }).fill('Side project');
  await naming.getByRole('radio', { name: 'Sign-in link' }).check({ force: true });
  await naming.getByRole('button', { name: 'Sign in' }).click();
  await expect
    .poll(() => sent.find((one) => one.call === 'POST /agent-accounts')?.body)
    .toEqual({ agent: 'codex', display_name: 'Side project' });

  const dialog = page.getByRole('dialog', { name: /Codex/ });
  await expect(dialog.getByRole('button', { name: 'Skip for now' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Skip for now' }).click();
  await expect.poll(() => sent.map((one) => one.call)).toContain('DELETE /agent-accounts/n1/logins?keep=true');
  const kept = page.getByRole('listitem', { name: 'New account' });
  await expect(kept).toContainText('Side project');
  await expect(kept).toContainText('Not signed in.');
});

test('Agent CLIs: Remove asks, names the command, then runs it', async ({ page }) => {
  const cli = (id: string, name: string, agent: string, remove: string | null) => ({
    id,
    name,
    agent,
    path: `/opt/homebrew/bin/${id}` as string | null,
    version: '1.0.0',
    latest: '1.0.0',
    status: 'up_to_date',
    install: remove ? 'homebrew' : 'own',
    command: remove ? `brew upgrade --cask ${id}` : `${id} update`,
    manual: null,
    remove_command: remove,
    updating: false,
    last: null as { ok: boolean; message: string; at: string; output: string } | null,
    runs_going: 0,
  });
  let clis = [
    cli('claude', 'Claude Code', 'claude', null),
    cli('cursor-agent', 'Cursor', 'cursor', 'brew uninstall --cask cursor-cli'),
  ];
  const calls: string[] = [];
  await routeAccounts(page, [CLAUDE()]);
  await page.route('**/api/updates/agent-clis**', (route) => {
    const request = route.request();
    calls.push(`${request.method()} ${new URL(request.url()).pathname}`);
    if (request.method() === 'DELETE') {
      clis = clis.map((one) =>
        one.id === 'cursor-agent'
          ? { ...one, status: 'missing', path: null, last: { ok: true, message: 'Removed.', at: NOW, output: '' } }
          : one,
      );
      return route.fulfill({
        status: 202,
        json: { data: { clis, auto_update: false, update_checks: true, checked_at: NOW } },
      });
    }
    return route.fulfill({ json: { data: { clis, auto_update: false, update_checks: true, checked_at: NOW } } });
  });
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);
  const section = page.getByRole('region', { name: 'Agent CLIs' });
  await expect(section.getByRole('button', { name: 'Remove' })).toHaveCount(1);
  await section.getByRole('button', { name: 'Remove' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Remove the Cursor CLI?' });
  await expect(confirm).toContainText('brew uninstall --cask cursor-cli');
  await confirm.getByRole('button', { name: 'Remove' }).click();
  await expect.poll(() => calls).toContain('DELETE /api/updates/agent-clis/cursor-agent');
  await expect(section).toContainText('Removed.');
  await expect(section.getByRole('button', { name: 'Remove' })).toHaveCount(0);
});
