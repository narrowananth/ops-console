import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-16T10:00:00.000Z';
const IN_AN_HOUR = new Date(Date.now() + 3_600_000).toISOString();
const ALL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink'];
const META_AGENTS = { codex: null, gemini: null, grok: null, deepseek: null, antigravity: null, cursor: null };

type Settings = {
  display_name: string | null;
  accent_color: string | null;
  launch_args: string | null;
  endpoint: { base_url: string; auth: string; has_key: boolean } | null;
  program: string | null;
  check_timeout_s: number | null;
  variables: { name: string; secret: boolean; value: string | null }[];
  models: { id: string; name: string | null; efforts: string[] }[];
};

const EMPTY: Settings = {
  display_name: null,
  accent_color: null,
  launch_args: null,
  endpoint: null,
  program: null,
  check_timeout_s: null,
  variables: [],
  models: [],
};

const account = (id: string, email: string, agent: string, settings: Settings = EMPTY) => ({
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
  last_checked_at: null,
  created_at: NOW,
  // Cursor's is the active account, so Defaults for new sessions lists Cursor's models.
  is_active: agent === 'cursor',
  sign_in_link: null,
  sign_in_code: null,
  sign_in_paste: false,
  settings,
});

/**
 * Answers the account list and the Account settings calls as the daemon does: a secret's value is kept here and never
 * sent back, `CLAUDE_CONFIG_DIR` is refused as a name the console sets, and Program takes only an absolute path.
 * Returns the bodies the page sent, by path.
 */
async function routeAccounts(page: Page) {
  let list = [account('c1', 'ops@example.com', 'claude'), account('u1', 'dev@cursor.example', 'cursor')];
  const sent: { method: string; path: string; body: unknown }[] = [];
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
  const change = (id: string, next: (settings: Settings) => Settings) => {
    list = list.map((one) => (one.id === id ? { ...one, settings: next(one.settings) } : one));
    return list.find((one) => one.id === id);
  };
  await page.route('**/api/agent-accounts**', (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/api', '');
    if (request.method() === 'GET' && path === '/agent-accounts/models') {
      const custom = list.flatMap((one) =>
        one.settings.models.map((model) => ({ ...model, agent: one.agent, owner: one.id })),
      );
      return route.fulfill({
        json: {
          data: [
            { id: 'claude-sonnet-5-5', agent: 'claude', name: 'Claude Sonnet 5.5', efforts: ALL_EFFORTS },
            ...custom.map((model) => ({
              id: model.id,
              agent: model.agent,
              name: model.name ?? model.id,
              efforts: model.efforts,
              custom: true,
              account_ids: [model.owner],
            })),
          ],
        },
      });
    }
    if (request.method() === 'GET') {
      return route.fulfill({
        json: {
          data: list,
          meta: {
            next_cursor: null,
            active_account_id: 'u1',
            smart_pick: null,
            active_by_agent: { claude: 'c1', ...META_AGENTS, cursor: 'u1' },
            smart_pick_by_agent: { claude: null, ...META_AGENTS },
            removed: [],
          },
        },
      });
    }
    const body = request.postDataJSON() as Record<string, unknown> | null;
    sent.push({ method: request.method(), path, body });
    const patch = path.match(/^\/agent-accounts\/([^/]+)$/);
    if (patch?.[1] && request.method() === 'PATCH') {
      const program = body?.program;
      if (typeof program === 'string' && !program.startsWith('/')) {
        return route.fulfill({
          status: 422,
          json: {
            error: { code: 'invalid_program', message: `${program} is not an absolute path to a file that runs` },
          },
        });
      }
      return route.fulfill({ json: { data: change(patch[1], (one) => ({ ...one, ...body })) } });
    }
    const variable = path.match(/^\/agent-accounts\/([^/]+)\/variables\/([^/]+)$/);
    if (variable?.[1] && variable[2]) {
      const [, id, name] = variable;
      if (request.method() === 'DELETE') {
        change(id, (one) => ({ ...one, variables: one.variables.filter((it) => it.name !== name) }));
        return route.fulfill({ status: 204 });
      }
      if (name === 'CLAUDE_CONFIG_DIR') {
        return route.fulfill({
          status: 422,
          json: {
            error: { code: 'reserved_variable', message: 'CLAUDE_CONFIG_DIR is set by the console for Claude Code' },
          },
        });
      }
      const { value, secret } = body as { value: string; secret: boolean };
      const kept = { name, secret, value: secret ? null : value };
      return route.fulfill({
        json: {
          data: change(id, (one) => ({
            ...one,
            variables: one.variables.some((it) => it.name === name)
              ? one.variables.map((it) => (it.name === name ? kept : it))
              : [...one.variables, kept],
          })),
        },
      });
    }
    const endpoint = path.match(/^\/agent-accounts\/([^/]+)\/endpoint$/);
    if (endpoint?.[1]) {
      const given = body as { base_url: string; auth: string; api_key?: string } | null;
      return route.fulfill({
        json: {
          data: change(endpoint[1], (one) => ({
            ...one,
            endpoint:
              request.method() === 'DELETE' || given === null
                ? null
                : { base_url: given.base_url, auth: given.auth, has_key: given.api_key !== undefined },
          })),
        },
      });
    }
    const models = path.match(/^\/agent-accounts\/([^/]+)\/models$/);
    if (models?.[1]) {
      const owner = list.find((one) => one.id === models[1]);
      const prefix = owner?.agent === 'cursor' ? 'cursor-' : '';
      const given = (body as { models: { id: string; name: string | null; efforts: string[] | null }[] }).models;
      return route.fulfill({
        json: {
          data: change(models[1], (one) => ({
            ...one,
            models: given.map((model) => ({
              id: model.id.startsWith(prefix) ? model.id : `${prefix}${model.id}`,
              name: model.name,
              efforts: model.efforts ?? (owner?.agent === 'cursor' ? ['medium'] : ALL_EFFORTS),
            })),
          })),
        },
      });
    }
    return route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'no such route' } } });
  });
  return sent;
}

async function openSettings(page: Page, label: string) {
  await page.goto(`${daemon.url}/settings?tab=accounts#token=${daemon.token}`);
  await page.getByRole('button', { name: `Settings for ${label}` }).click();
  return page.getByRole('dialog', { name: 'Account settings' });
}

test("an account's settings start empty, and every account takes a Program", async ({ page }) => {
  const sent = await routeAccounts(page);
  const claude = await openSettings(page, 'ops@example.com');
  await expect(claude).toContainText('ops@example.com');
  await expect(claude.getByRole('region', { name: 'Program' })).toContainText('the Claude Code the console ships');
  await expect(claude.getByRole('region', { name: 'Custom models' })).toContainText(
    "None. The account uses the agent's defaults.",
  );
  await expect(claude.getByRole('region', { name: 'Environment' })).toContainText(
    "None. The account uses the agent's defaults.",
  );
  await claude.getByRole('button', { name: 'Close' }).click();
  await expect(claude).toHaveCount(0);

  const cursor = await openSettings(page, 'dev@cursor.example');
  const program = cursor.getByRole('region', { name: 'Program' });
  await program.getByRole('textbox', { name: 'Program' }).fill('cursor-agent');
  await program.getByRole('button', { name: 'Save' }).click();
  // The daemon's refusal shows beside the field.
  await expect(program.getByRole('alert')).toHaveText('cursor-agent is not an absolute path to a file that runs');
  await program.getByRole('textbox', { name: 'Program' }).fill('/opt/cursor-beta/cursor-agent');
  await program.getByRole('button', { name: 'Save' }).click();
  await expect(program.getByRole('button', { name: 'Clear' })).toBeVisible();
  expect(sent.at(-1)).toEqual({
    method: 'PATCH',
    path: '/agent-accounts/u1',
    body: { program: '/opt/cursor-beta/cursor-agent' },
  });

  const timeout = cursor.getByRole('region', { name: 'Check timeout' });
  await timeout.getByRole('spinbutton', { name: 'Check timeout' }).fill('4');
  await expect(timeout.getByRole('button', { name: 'Save' })).toBeDisabled();
  await timeout.getByRole('spinbutton', { name: 'Check timeout' }).fill('90');
  await timeout.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => sent.at(-1)?.body).toEqual({ check_timeout_s: 90 });
});

test('a secret variable shows masked and never comes back; a name the console sets is refused', async ({ page }) => {
  const sent = await routeAccounts(page);
  const panel = await openSettings(page, 'ops@example.com');
  const environment = panel.getByRole('region', { name: 'Environment' });

  await environment.getByRole('textbox', { name: 'Variable name' }).fill('COMPANY_TOKEN');
  await environment.getByLabel('Variable value').fill('tok-ui-secret-1');
  await environment.getByRole('button', { name: 'Add variable' }).click();
  const row = environment.getByRole('listitem', { name: 'COMPANY_TOKEN' });
  await expect(row).toContainText('••••••');
  await expect(page.getByText('tok-ui-secret-1')).toHaveCount(0);
  await expect(row.getByRole('switch', { name: 'COMPANY_TOKEN secret' })).toHaveAttribute('aria-checked', 'true');
  expect(sent.at(-1)).toEqual({
    method: 'PUT',
    path: '/agent-accounts/c1/variables/COMPANY_TOKEN',
    body: { value: 'tok-ui-secret-1', secret: true },
  });

  // A plain one shows as typed.
  await environment.getByRole('switch', { name: 'New variable secret' }).click();
  await environment.getByRole('textbox', { name: 'Variable name' }).fill('HTTPS_PROXY');
  await environment.getByLabel('Variable value').fill('http://proxy.example.com:3128');
  await environment.getByRole('button', { name: 'Add variable' }).click();
  await expect(environment.getByRole('textbox', { name: 'HTTPS_PROXY value' })).toHaveValue(
    'http://proxy.example.com:3128',
  );

  await environment.getByRole('textbox', { name: 'Variable name' }).fill('CLAUDE_CONFIG_DIR');
  await environment.getByLabel('Variable value').fill('/tmp/x');
  await environment.getByRole('button', { name: 'Add variable' }).click();
  await expect(environment.getByRole('alert')).toContainText('CLAUDE_CONFIG_DIR is set by the console');

  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(environment.getByRole('listitem', { name: 'COMPANY_TOKEN' })).toHaveCount(0);
});

test('a Custom model saves without the prefix, and the model picker tags it Custom', async ({ page }) => {
  const sent = await routeAccounts(page);
  const panel = await openSettings(page, 'dev@cursor.example');
  const models = panel.getByRole('region', { name: 'Custom models' });
  await models.getByRole('textbox', { name: 'Model id' }).fill('gpt-9-preview');
  await models.getByRole('textbox', { name: 'Model name' }).fill('GPT 9 Preview');
  await models.getByRole('button', { name: 'Add model' }).click();
  await expect(models.getByRole('listitem', { name: 'cursor-gpt-9-preview' })).toContainText('gpt-9-preview');
  expect(sent.at(-1)?.body).toEqual({ models: [{ id: 'gpt-9-preview', name: 'GPT 9 Preview', efforts: null }] });
  await panel.getByRole('button', { name: 'Close' }).click();

  // Defaults for new sessions lists Cursor's models: the Custom one is tagged, with the account that lists it.
  const defaults = page.getByRole('region', { name: 'Defaults for new sessions' });
  await defaults.getByRole('button', { name: 'Default model' }).click();
  const custom = page.getByRole('option', { name: /GPT 9 Preview/ });
  await expect(custom).toContainText('Custom');
  await expect(custom).toContainText('Runs only on dev@cursor.example');
});

test('a name and colour show on the account, Launch arguments save, and a Custom endpoint keeps its key out of the page', async ({
  page,
}) => {
  const sent = await routeAccounts(page);
  const panel = await openSettings(page, 'ops@example.com');
  const identity = panel.getByRole('region', { name: 'Name and colour' });
  await identity.getByRole('textbox', { name: 'Display name' }).fill('Work Claude');
  await identity.getByRole('button', { name: '#30a46c' }).click();
  await identity.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => sent.at(-1)?.body).toEqual({ display_name: 'Work Claude', accent_color: '#30a46c' });
  await identity.getByRole('textbox', { name: 'Accent colour as #RRGGBB' }).fill('green');
  await expect(identity.getByText('A colour as #RRGGBB')).toBeVisible();
  await expect(identity.getByRole('button', { name: 'Save' })).toBeDisabled();

  const launch = panel.getByRole('region', { name: 'Launch arguments' });
  await launch.getByRole('textbox', { name: 'Launch arguments' }).fill('--chrome');
  await launch.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => sent.at(-1)?.body).toEqual({ launch_args: '--chrome' });

  const endpoint = panel.getByRole('region', { name: 'Custom endpoint' });
  await endpoint.getByRole('textbox', { name: 'Endpoint base URL' }).fill('https://gateway.example.com/');
  await endpoint.getByLabel('Endpoint key').fill('sk-gateway-ui-secret');
  await endpoint.getByRole('button', { name: 'Save' }).click();
  await expect
    .poll(() => sent.at(-1))
    .toEqual({
      method: 'PUT',
      path: '/agent-accounts/c1/endpoint',
      body: { base_url: 'https://gateway.example.com', auth: 'x-api-key', api_key: 'sk-gateway-ui-secret' },
    });
  await expect(endpoint.getByLabel('Endpoint key')).toHaveAttribute('placeholder', /saved in the Keychain/);
  await expect(page.getByText('sk-gateway-ui-secret')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Close' }).click();

  // The row shows the name, the email under it, the badge in the account's colour and the endpoint chip.
  const row = page.getByRole('listitem', { name: 'ops@example.com' });
  await expect(row).toContainText('Work Claude');
  await expect(row).toContainText('CUSTOM ENDPOINT');
  await expect(row.locator('[data-accent="#30a46c"]')).toHaveText('WC');

  // Cursor has no API an endpoint could stand in for.
  const cursor = await openSettings(page, 'dev@cursor.example');
  await expect(cursor.getByRole('region', { name: 'Custom endpoint' })).toHaveCount(0);
});
