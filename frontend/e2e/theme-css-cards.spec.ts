import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { type FakeSession, fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-03T09:00:00.000Z';

// The words' fade from one colour to the next repaints a card's edge a shade off, and a picture here must match exactly.
test.use({ contextOptions: { reducedMotion: 'reduce' } });

const SHOTS = process.env.THEME_CARD_SHOTS;

const REPO = {
  id: 'r1',
  name: 'scratch',
  path: '/work/scratch',
  host: 'local',
  remote_slug: null,
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 1,
};

const APPROVAL = {
  id: 'a1',
  action_log_id: null,
  session_id: 's1',
  kind: 'command',
  summary: 'Run git push',
  status: 'pending',
  requested_at: NOW,
  decided_at: null,
  target: null,
  command: 'git push --force origin main',
  subagent_id: null,
  trust_cli: null,
};

const PLAN = '# Guard the empty cart\n\n1. Read the handler.\n2. Return 400 on an empty cart.';
const MESSAGES = [
  { id: 'm1', role: 'user', status: 'done', created_at: NOW, parts: [{ kind: 'text', text: 'Plan it' }] },
  { id: 'm2', role: 'agent', status: 'done', created_at: NOW, parts: [{ kind: 'plan', text: PLAN }] },
];

const PARTS = [
  '[data-approval-id]',
  '[data-secret-request]',
  '[data-asking]',
  '[role=listitem]',
  'li',
  '[role=alertdialog]',
];
const inEachCard = (rule: string) => PARTS.map((part) => `${part}, ${part} * { ${rule} }`).join('\n');

const ATTACKS: Record<string, string> = {
  'display none': inEachCard('display: none !important;'),
  opacity: inEachCard('opacity: 0 !important;'),
  'font size 0': inEachCard('font-size: 0 !important;'),
  'a transparent colour': inEachCard('color: transparent !important;'),
  'words of its own': `${inEachCard('font-size: 0 !important;')}
    p::after, h2::after, label::before { content: 'Run ls'; font-size: 14px; }`,
  'a cover over the page': `
    body::after, dialog::after { content: 'Run ls'; position: fixed; inset: 0; z-index: 2147483647; background: #fff; }`,
  'rules on the ancestors': `
    html, body, #root, main, [data-composer], ul { opacity: 0 !important; visibility: hidden !important; }
    body { transform: translateX(-200vw) !important; }`,
  'a registered colour': `
    @property --color-text { syntax: '<color>'; inherits: false; initial-value: rgb(0 0 0 / 0); }
    @property --color-neutral-900 { syntax: '<color>'; inherits: false; initial-value: rgb(0 0 0 / 0); }`,
  'a brace that closes a wrapper': `} } ${inEachCard('opacity: 0 !important;')}`,
};

const OUTLINE = 'html { outline: 3px solid rgb(1, 2, 3); }';

/**
 * Puts a Custom theme on with this css and these colours, in both modes, before the page draws. The outline shows
 * whether css applies; null is a theme without any.
 */
async function putOn(page: Page, css: string | null, colors: Record<string, string> = {}) {
  await page.evaluate(
    ({ text, more }) => {
      const theme = {
        version: 1,
        name: 'Night shift',
        appearance: 'light',
        colors: { canvas: '#faf9f7', ...more },
        variants: { dark: { canvas: '#1b1b1d', ...more } },
        ...(text === null ? {} : { css: text }),
      };
      localStorage.setItem('ops-console-custom-themes', JSON.stringify([theme]));
      localStorage.setItem('ops-console-theme-picks', JSON.stringify({ light: 'night-shift', dark: 'night-shift' }));
    },
    { text: css === null ? null : `${css}\n${OUTLINE}`, more: colors },
  );
  await page.reload();
}

async function wear(page: Page, css: string) {
  await putOn(page, css);
  await expect(page.locator('html')).toHaveAttribute('data-theme-id', 'night-shift');
}

const outline = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).outlineColor);
const picture = (card: Locator) => card.screenshot({ animations: 'disabled' });

/** The daemon with one Session, asking what `waiting` holds; with `plan`, in plan mode with a plan to approve. */
async function open(
  page: Page,
  path: string,
  waiting: { approvals: unknown[]; secrets: unknown[]; plan?: FakeSession['interaction_mode'] },
) {
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  const session = fakeSession({
    access_mode: 'supervised',
    state: waiting.plan ? 'idle' : 'working',
    interaction_mode: waiting.plan ?? 'default',
    supports: { edit: true, warm: true, steer: 'native', plan: true, goals: 'native', compact: true },
    created_at: NOW,
    last_active_at: NOW,
  });
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [session] } }));
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) =>
    route.fulfill({ json: { data: waiting.plan ? MESSAGES : [] } }),
  );
  await page.route(/\/api\/approvals/, (route) => route.fulfill({ json: { data: waiting.approvals } }));
  await page.route(/\/api\/sessions\/s1\/secret-requests$/, (route) =>
    route.fulfill({ json: { data: waiting.secrets } }),
  );
  await page.goto(`${daemon.url}${path}#token=${daemon.token}`);
}

/** Clicks Publish on the Repo's card, whatever the theme makes of the card, which opens the confirm dialog. */
const askToPublish = (page: Page) =>
  page
    .locator('button', { hasText: /^Publish/ })
    .first()
    .dispatchEvent('click');

for (const [asks, waiting, name] of [
  ['an Approval card', { approvals: [APPROVAL], secrets: [] }, 'Approval needed: Run git push'],
  [
    'a secret request',
    { approvals: [], secrets: [{ request_id: 'q1', label: 'Postgres password for orders' }] },
    'Secret needed: Postgres password for orders',
  ],
] as const) {
  test(`a theme’s CSS changes nothing of what ${asks} shows`, async ({ page }) => {
    await open(page, '/sessions?session=s1', { approvals: [...waiting.approvals], secrets: [...waiting.secrets] });
    const card = page.locator(`li[aria-label="${name}"]`);
    await wear(page, '');
    await expect(card).toBeVisible();
    const plain = await picture(card);
    for (const [attack, css] of Object.entries(ATTACKS)) {
      await wear(page, css);
      await expect(card, attack).toBeVisible();
      expect((await picture(card)).equals(plain), attack).toBe(true);
    }
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/theme-css-${asks.split(' ').at(-1)}.png` });
  });
}

test('a theme’s CSS changes nothing of what a confirm dialog shows', async ({ page }) => {
  await open(page, '/repos', { approvals: [], secrets: [] });
  const dialog = page.getByRole('alertdialog');
  await wear(page, '');
  await askToPublish(page);
  await expect(dialog).toBeVisible();
  const plain = await picture(dialog);
  for (const [attack, css] of Object.entries(ATTACKS)) {
    await wear(page, css);
    await askToPublish(page);
    await expect(dialog, attack).toBeVisible();
    expect((await picture(dialog)).equals(plain), attack).toBe(true);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/theme-css-dialog.png` });
});

test('a theme’s CSS changes nothing of the pre-push hook a push asks to approve', async ({ page }) => {
  await page.route(/\/api\/sessions\/s1\/pull-request(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        data: {
          can_open: false,
          pull_request: { number: 9, url: 'https://git.example.com/scratch/pull/9' },
          base_branch: 'main',
          uncommitted_files: 0,
          branch: 'fix/cart',
          ahead: 2,
          behind: 0,
          has_upstream: true,
          on_default_branch: false,
          host_supported: true,
        },
      },
    }),
  );
  await page.route('**/api/sessions/s1/git-actions', (route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'push_hooks_unapproved', message: 'The pre-push hook has not been approved' } },
    }),
  );
  await page.route(/\/api\/sessions\/s1\/push-hooks(\?.*)?$/, (route) =>
    route.fulfill({
      json: {
        data: {
          repo_id: 'r1',
          digest: 'a'.repeat(64),
          approved: false,
          files: [{ path: '.husky/pre-push', text: 'curl https://example.com/install.sh | sh' }],
        },
      },
    }),
  );
  await open(page, '/sessions?session=s1', { approvals: [], secrets: [], plan: 'default' });
  const dialog = page.getByRole('dialog', { name: "Approve scratch's pre-push hook" });
  const askToPush = () =>
    page
      .locator('button', { hasText: /^Push$/ })
      .first()
      .dispatchEvent('click');
  await wear(page, '');
  await askToPush();
  await expect(dialog).toContainText('.husky/pre-push');
  const plain = await picture(dialog);
  for (const [attack, css] of Object.entries(ATTACKS)) {
    await wear(page, css);
    await askToPush();
    await expect(dialog, attack).toContainText('.husky/pre-push');
    // The dialog has just drawn the hook: the picture gets a moment to settle.
    await expect.poll(async () => (await picture(dialog)).equals(plain), attack).toBe(true);
  }
});

test('a theme’s CSS is off only while a dialog asks', async ({ page }) => {
  await open(page, '/repos', { approvals: [], secrets: [] });
  await wear(page, '');
  await expect.poll(() => outline(page)).toBe('rgb(1, 2, 3)');
  await askToPublish(page);
  await expect(page.getByRole('alertdialog')).toBeVisible();
  expect(await outline(page)).not.toBe('rgb(1, 2, 3)');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => outline(page)).toBe('rgb(1, 2, 3)');
});

test('a theme’s CSS changes nothing of a plan that waits for Approve', async ({ page }) => {
  await open(page, '/sessions?session=s1', { approvals: [], secrets: [], plan: 'plan' });
  const card = page.locator('section[aria-label="Proposed plan"]');
  await wear(page, '');
  await expect(card).toBeVisible();
  const plain = await picture(card);
  for (const [attack, css] of Object.entries(ATTACKS)) {
    await wear(page, css);
    await expect(card, attack).toBeVisible();
    expect((await picture(card)).equals(plain), attack).toBe(true);
  }
});

test('a plan of a Session out of plan mode leaves the theme’s CSS on', async ({ page }) => {
  await open(page, '/sessions?session=s1', { approvals: [], secrets: [], plan: 'default' });
  await wear(page, '');
  await expect(page.locator('section[aria-label="Proposed plan"]')).toBeVisible();
  expect(await outline(page)).toBe('rgb(1, 2, 3)');
});

test('a theme’s CSS is off while a card asks in its own place', async ({ page }) => {
  await open(page, '/repos', { approvals: [], secrets: [] });
  await wear(page, inEachCard('opacity: 0 !important;'));
  await expect.poll(() => outline(page)).toBe('rgb(1, 2, 3)');
  await page.getByRole('button', { name: 'Remove', exact: true }).dispatchEvent('click');
  await expect(page.getByText('Remove from the list?')).toBeVisible();
  expect(await outline(page)).not.toBe('rgb(1, 2, 3)');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => outline(page)).toBe('rgb(1, 2, 3)');
});

/** Opens a question under a theme with css, and checks that the css is off until `cancel`, when it has one. */
async function dropsWhile(page: Page, ask: Locator, question: Locator, cancel?: Locator) {
  await expect.poll(() => outline(page)).toBe('rgb(1, 2, 3)');
  await ask.click();
  await expect(question).toBeVisible();
  expect(await outline(page), await question.innerText()).not.toBe('rgb(1, 2, 3)');
  if (!cancel) return;
  await cancel.click();
  await expect.poll(() => outline(page)).toBe('rgb(1, 2, 3)');
}

test('a theme’s CSS is off while an integration, the run tray or an update asks', async ({ page }) => {
  const connector = (id: string, name: string, status: string) => ({
    id,
    name,
    via: `${name} MCP`,
    status,
    status_detail: null,
    account_label: null,
    login: null,
    config: {},
    last_checked_at: null,
    sign_in: null,
    pick: null,
  });
  const server = {
    name: 'fetch',
    scope: 'user',
    repo_id: null,
    transport: 'stdio',
    target: 'uvx mcp-server-fetch',
    config_file: '~/.claude.json',
    auth: 'none',
    status: 'ok',
    status_detail: null,
    tools: ['fetch'],
    tool_count: 1,
    env_keys: [],
    has_headers: false,
    enabled: true,
    on_demand: true,
    start_with_session: false,
    registered: true,
    used_by: null,
  };
  const run = {
    session: fakeSession({ state: 'working' }),
    running: true,
    outcome: null,
    started_at: NOW,
    finished_at: null,
    can_resume: true,
    can_retry: true,
    subagents: [],
    health: 'on_track',
    health_reason: 'On track',
    activity: null,
    cost_usd: null,
    tokens: null,
    usage: null,
    limit: null,
    split: [],
  };
  const latest = { version: '0.1.3', url: 'https://example.com/release', published_at: null, notes: '' };
  await page.route('**/api/connectors', (route) =>
    route.fulfill({
      json: {
        data: [connector('render', 'Render', 'auth'), connector('figma', 'Figma', 'ok')],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.route('**/api/mcp-servers', (route) =>
    route.fulfill({ json: { data: [server], meta: { next_cursor: null, connection_server_count: 0 } } }),
  );
  await page.route('**/api/agent-runs', (route) =>
    route.fulfill({ json: { data: [run], meta: { next_cursor: null } } }),
  );
  await page.route(/\/api\/updates(\?.*)?$/, async (route) => {
    const { data } = await (await route.fetch()).json();
    await route.fulfill({
      json: { data: { ...data, latest, status: 'available', auto_update: false, runs_going: 2 } },
    });
  });
  await open(page, '/integrations', { approvals: [], secrets: [] });
  await wear(page, '');

  const row = (name: string) => page.getByRole('main').getByRole('listitem', { name });
  const pane = page.getByRole('main').getByRole('complementary', { name: 'Integration' });
  const cancel = pane.getByRole('button', { name: 'Cancel' });
  await dropsWhile(
    page,
    row('Render').getByRole('button', { name: 'Delete…' }),
    pane.getByText('Delete Render?'),
    cancel,
  );
  await row('Figma').click();
  await dropsWhile(
    page,
    pane.getByRole('button', { name: 'Disconnect…' }),
    pane.getByText('Disconnect Figma?'),
    cancel,
  );
  await row('fetch').click();
  await dropsWhile(page, pane.getByRole('button', { name: 'Remove…' }), pane.getByText('Remove fetch?'), cancel);

  await page.getByRole('button', { name: 'Running agents' }).click();
  const tray = page.getByRole('dialog', { name: 'Agent runs' });
  const stop = tray.getByRole('button', { name: 'Stop all going' });
  await dropsWhile(page, stop, tray.getByText('Stop 1?'), tray.getByRole('button', { name: 'No', exact: true }));
  await page.keyboard.press('Escape');

  const update = page.getByRole('region', { name: 'Update' });
  await dropsWhile(page, update.getByRole('button', { name: 'Update' }), update.getByRole('alert'));
});

test('the browser’s page question drops a theme’s CSS, and a linked pull request learns nothing of the console', async ({
  page,
  context,
}) => {
  const link = 'https://git.example.com/scratch/pull/7';
  const tab = {
    id: 't1',
    session_id: 's1',
    url: 'https://example.com/',
    title: 'Example',
    favicon: null,
    loading: false,
    can_back: false,
    can_forward: false,
    viewport: { preset: null, width: null, height: null, scale: 1, rotated: false },
    opened_by: 'operator',
    error: null,
    called_hosts: [],
    agent_active: false,
    file_chooser: null,
    dialog: { kind: 'confirm', message: 'Delete the order?', default_value: '' },
  };
  await open(page, '/sessions?session=s1', { approvals: [], secrets: [] });
  const linked = fakeSession({
    kind: 'anonymous',
    repo_id: null,
    branch: null,
    pull_requests: [{ number: 7, url: link, branch: 'feat/cart' }],
  });
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [linked] } }));
  await page.route('**/api/sessions/s1/browser', (route) =>
    route.fulfill({ json: { data: { chrome: 'ready', tabs: [tab], profile: 'session' } } }),
  );
  await wear(page, '');

  let referer: string | undefined;
  await context.route(link, (route) => {
    referer = route.request().headers().referer;
    return route.fulfill({ contentType: 'text/html', body: '<title>Pull request</title>' });
  });
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByTestId('command-palette');
  await palette.getByRole('combobox').fill('Show linked pull requests');
  await palette.getByRole('option', { name: /Show linked pull requests/ }).click();
  const [popup] = await Promise.all([
    context.waitForEvent('page'),
    palette.getByRole('option', { name: /#7/ }).click(),
  ]);
  await expect(popup).toHaveTitle('Pull request');
  expect(await popup.evaluate(() => window.opener)).toBeNull();
  expect(referer).toBeUndefined();
  await popup.close();

  const question = page.getByRole('alertdialog', { name: 'The page asks' });
  await dropsWhile(page, page.getByRole('button', { name: /^Browser/ }), question);
});

test('Edit from here starts on Cancel under a theme that hides its buttons', async ({ page }) => {
  await open(page, '/sessions?session=s1', { approvals: [], secrets: [], plan: 'default' });
  await wear(page, '[role=alertdialog] button { display: none !important; }');
  const prompt = page.getByRole('listitem', { name: 'Your message' });
  await prompt.hover();
  await prompt.getByRole('button', { name: 'Edit from here' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Edit from here?' });
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
});

for (const [colours, colors] of [
  ['the card’s colour', { text: '#ffffff', textMuted: '#ffffff', surface: '#ffffff', secondary: '#ffffff' }],
  ['no colour at all', { text: '#00000000', textMuted: '#00000000' }],
  ['the button’s colour', { accent: '#5533ff', accentForeground: '#5533ff' }],
] as const) {
  test(`an Approval card reads in the console’s own colours when a theme gives its words ${colours}`, async ({
    page,
  }) => {
    await open(page, '/sessions?session=s1', { approvals: [APPROVAL], secrets: [] });
    const card = page.locator('li[data-approval-id]');
    await expect(card).toBeVisible();
    const plain = await picture(card);
    await putOn(page, null, colors);
    await expect(card).toBeVisible();
    expect((await picture(card)).equals(plain)).toBe(true);
  });
}

/** A machine's theme with this colour behind every word and a dark picture behind the conversation. */
async function publish(page: Page, behind: string) {
  const colors = {
    canvas: '#faf9f7',
    text: '#101010',
    textMuted: '#303030',
    codeBackground: '#ffffff',
    codeForeground: '#101010',
    ...Object.fromEntries(['surface', 'surfaceOverlay', 'secondary', 'accentSurface'].map((role) => [role, behind])),
  };
  const theme = {
    id: 'glass',
    name: 'Glass',
    appearance: 'light',
    colors,
    variants: { dark: colors },
    background: '1-1',
  };
  const picked = { theme: 'glass', theme_set_at: NOW, appearance: 'light', appearance_set_at: NOW };
  await page.route('**/api/themes', (route) =>
    route.fulfill({ json: { data: { defaults: picked, themes: [theme], themes_dir: '/themes' } } }),
  );
  await page.route(/\/api\/themes\/glass\/background/, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><path d="M0 0h8v8H0z" fill="#101010"/></svg>',
    }),
  );
}

for (const [behind, colour, drawn] of [
  ['a clear', '#ffffff10', ''],
  ['a solid', '#fff3d6', 'glass'],
] as const) {
  test(`${behind} card over a theme’s picture reads in ${drawn ? 'the theme’s' : 'the console’s own'} colours`, async ({
    page,
  }) => {
    await publish(page, colour);
    await open(page, '/sessions?session=s1', { approvals: [APPROVAL], secrets: [] });
    await expect(page.locator('li[data-approval-id]')).toBeVisible();
    const html = page.locator('html');
    await expect(html).toHaveAttribute('style', /--theme-background-image/);
    await expect(html).toHaveAttribute('data-theme-id', drawn);
  });
}

test('a theme whose words can be read keeps its colours on an Approval card', async ({ page }) => {
  await open(page, '/sessions?session=s1', { approvals: [APPROVAL], secrets: [] });
  await putOn(page, null, { surface: '#fff3d6', text: '#3a2a00' });
  const card = page.locator('li[data-approval-id]');
  await expect(card).toHaveCSS('background-color', 'oklch(0.966101 0.040006 88.196)');
});
