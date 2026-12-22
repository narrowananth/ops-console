import { readFileSync } from 'node:fs';
import type { RepoTextGeneration, TextGeneration } from '@ops-console/shared';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-01T09:00:00.000Z';

const REPO = {
  id: 'r1',
  name: 'orders-api',
  path: '/Users/operator/code/orders-api',
  host: 'github',
  remote_slug: 'acme/orders-api',
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 0,
};

const GENERATOR = {
  id: 'g1',
  kind: 'openai_compatible',
  label: 'Work OpenAI',
  base_url: 'https://api.openai.com/v1',
  model: 'gpt-5-mini',
  enabled: true,
  has_key: true,
  last_error: null,
};

/** A console whose text generation lives in the test: the page's PATCH and PUT change what it reads next. */
async function fakeTextGeneration(page: Page) {
  const state: { setting: Omit<TextGeneration, 'generators' | 'repos'>; repos: RepoTextGeneration[] } = {
    setting: {
      generator_id: 'g1',
      source_control_generator_id: null,
      style: 'repo_conventions' as TextGeneration['style'],
      custom_instructions: '',
      title_instructions: '',
      transcript_instructions: '',
    },
    repos: [],
  };
  const puts: unknown[] = [];
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route('**/api/text-generation', (route) =>
    route.fulfill({ json: { data: { ...state.setting, generators: [GENERATOR], repos: state.repos } } }),
  );
  await page.route('**/api/settings', (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const body = route.request().postDataJSON() as { text_generation?: typeof state.setting };
    if (body.text_generation) state.setting = body.text_generation;
    return route.fulfill({ json: { data: {} } });
  });
  await page.route('**/api/text-generation/repos/r1', (route) => {
    if (route.request().method() === 'DELETE') {
      state.repos = [];
      return route.fulfill({ status: 204 });
    }
    const body = route.request().postDataJSON() as Omit<RepoTextGeneration, 'repo_id'>;
    puts.push(body);
    state.repos = [{ repo_id: 'r1', ...body }];
    return route.fulfill({ json: { data: state.repos[0] } });
  });
  return { state, puts };
}

test('Session title instructions save for every Repo, and a Repo overrides them and the generator, then resets', async ({
  page,
}) => {
  const fake = await fakeTextGeneration(page);
  await page.goto(`${daemon.url}/settings?tab=text#token=${daemon.token}`);

  const titles = page.getByRole('textbox', { name: /Session title instructions/ });
  await titles.fill('Titles in French.');
  await page.getByRole('button', { name: 'Save session title instructions' }).click();
  await expect.poll(() => fake.state.setting.title_instructions).toBe('Titles in French.');
  await expect(page.getByRole('button', { name: 'Reset', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Settings for' }).click();
  await page.getByRole('option', { name: /orders-api/ }).click();
  await expect(page.getByText("orders-api's own settings")).toBeVisible();
  await expect(page.getByText("Inherits the console's.").last()).toBeVisible();
  // A Repo's instructions start from the console's, and saving makes them its own.
  const own = page.getByRole('textbox', { name: /Session title instructions/ });
  await expect(own).toHaveValue('Titles in French.');
  await own.fill('Titles in German.');
  await page.getByRole('button', { name: 'Save session title instructions' }).click();
  await expect
    .poll(() => fake.puts.at(-1))
    .toMatchObject({ title_instructions: 'Titles in German.', generator_id: null });

  await page.getByRole('button', { name: 'Text generator' }).click();
  await page.getByRole('option', { name: /^Default/ }).click();
  await expect
    .poll(() => fake.puts.at(-1))
    .toMatchObject({ generator_id: 'default', title_instructions: 'Titles in German.' });

  await page.getByRole('button', { name: 'Reset all', exact: true }).click();
  await expect.poll(() => fake.state.repos).toEqual([]);
  await expect(page.getByRole('textbox', { name: /Session title instructions/ })).toHaveValue('Titles in French.');
});

test('an Agent account is added as a generator with no key, and its models come through the Console relay', async ({
  page,
}) => {
  await fakeTextGeneration(page);
  await page.route('**/api/agent-accounts', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.data = [
      {
        id: 'acc-1',
        label: 'Work Max',
        position: 1,
        agent: 'claude',
        signed_in: true,
        signing_in: false,
        enabled: true,
        email: null,
        plan: 'max',
        five_hour_pct: null,
        five_hour_resets_at: null,
        weekly_pct: null,
        weekly_resets_at: null,
        usage_seen_at: null,
        usage_error: null,
        last_checked_at: null,
        created_at: NOW,
        is_active: true,
        sign_in_link: null,
      },
    ];
    return route.fulfill({ response, json });
  });
  const sent: unknown[] = [];
  await page.route('**/api/text-generation/models', (route) => {
    // The saved generator reads its own list by id when the pane opens; only the form's request counts here.
    const body = route.request().postDataJSON() as { id?: string };
    if (!body.id) sent.push(body);
    return route.fulfill({ json: { data: { models: [{ id: 'claude-haiku-5', name: 'Claude Haiku 5' }] } } });
  });
  await page.route('**/api/text-generation/generators', (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({
      status: 201,
      json: {
        data: {
          ...GENERATOR,
          id: 'g2',
          kind: 'agent_account',
          label: 'Claude Code: Work Max',
          base_url: '',
          account_id: 'acc-1',
          has_key: false,
        },
      },
    });
  });
  await page.goto(`${daemon.url}/settings?tab=text#token=${daemon.token}`);

  await page.getByRole('button', { name: 'Add generator' }).click();
  await page.getByText('Agent account', { exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'API key', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Agent account', exact: true }).click();
  await page.getByRole('option', { name: /Work Max/ }).click();
  // The saved generator below has a Show models of its own; the form's comes first.
  await page.getByRole('button', { name: 'Show models' }).first().click();
  await expect(page.getByText('1 models listed.')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect
    .poll(() => sent)
    .toEqual([{ account_id: 'acc-1' }, { kind: 'agent_account', account_id: 'acc-1', enabled: true }]);
});
