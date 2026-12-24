import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-03T09:00:00.000Z';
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

const PARTS = ['[data-approval-id]', '[data-secret-request]', '[role=listitem]', 'li', '[role=alertdialog]'];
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

/** Puts a Custom theme on with this css, in both modes, before the page draws. The outline shows whether css applies. */
async function wear(page: Page, css: string) {
  await page.evaluate((text) => {
    const theme = {
      version: 1,
      name: 'Night shift',
      appearance: 'light',
      colors: { canvas: '#faf9f7' },
      variants: { dark: { canvas: '#1b1b1d' } },
      css: text,
    };
    localStorage.setItem('ops-console-custom-themes', JSON.stringify([theme]));
    localStorage.setItem('ops-console-theme-picks', JSON.stringify({ light: 'night-shift', dark: 'night-shift' }));
  }, `${css}\nhtml { outline: 3px solid rgb(1, 2, 3); }`);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme-id', 'night-shift');
}

const outline = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).outlineColor);
const picture = (card: Locator) => card.screenshot({ animations: 'disabled' });

/** The daemon with one Session, asking what `waiting` holds. */
async function open(page: Page, path: string, waiting: { approvals: unknown[]; secrets: unknown[] }) {
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  const session = fakeSession({ access_mode: 'supervised', state: 'working', created_at: NOW, last_active_at: NOW });
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [session] } }));
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => route.fulfill({ json: { data: [] } }));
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
