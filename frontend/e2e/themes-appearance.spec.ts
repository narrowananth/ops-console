import { readFileSync } from 'node:fs';
import { injectHtmlRenderBootstrap } from '@ops-console/shared';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const openAppearance = (page: Page) => page.goto(`${daemon.url}/settings?tab=appearance#token=${daemon.token}`);
const rootVar = (page: Page, name: string) =>
  page.evaluate((one) => document.documentElement.style.getPropertyValue(one), name);
const card = (page: Page, label: string) => page.getByRole('listitem', { name: label, exact: true });

test('Use on a theme card draws it, and a reload keeps it', async ({ page }) => {
  await openAppearance(page);
  await card(page, 'Orchid').getByRole('button', { name: 'Use Orchid' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme-id', 'orchid');
  expect(await rootVar(page, '--app-theme-canvas')).toContain('oklch');
  await expect(card(page, 'Orchid')).toContainText('In use');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme-id', 'orchid');
});

test('the saved theme is on the page before any of the console’s script runs', async ({ page }) => {
  await openAppearance(page);
  await card(page, 'Orchid').getByRole('button', { name: 'Use Orchid' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme-id', 'orchid');
  const canvas = await rootVar(page, '--app-theme-canvas');

  // With the bundle held back only the script in index.html runs: what it draws is what the first paint shows.
  await page.route(/\/assets\/.*\.js$/, (route) => route.abort());
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme-id', 'orchid');
  expect(await rootVar(page, '--app-theme-canvas')).toBe(canvas);
});

test('the theme editor opens from its shortcut, and Save keeps the new theme in this browser and puts it on', async ({
  page,
}) => {
  await openAppearance(page);
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+Alt+Shift+T');
  const editor = page.getByRole('dialog', { name: 'Theme editor' });
  await expect(editor).toBeVisible();
  await editor.getByLabel('Name').fill('Night shift');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  // A theme keeps the id it was made with; the name is only its label.
  await expect(page.locator('html')).toHaveAttribute('data-theme-id', 'my-theme');
  await expect(card(page, 'Night shift')).toContainText('This browser');

  // The shortcut closes the editor as well.
  await page.keyboard.press('ControlOrMeta+Alt+Shift+T');
  await expect(editor).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+Shift+T');
  await expect(editor).toBeHidden();
});

test('every theme card has Edit; a built-in opens the editor on a copy of it', async ({ page }) => {
  await openAppearance(page);
  for (const name of ['Ops Console', 'Orchid', 'Grove', 'Ocean', 'Ember', 'Iris'])
    await expect(page.getByRole('button', { name: `Edit ${name}` })).toBeVisible();
  await page.getByRole('button', { name: 'Edit Orchid' }).click();
  const editor = page.getByRole('dialog', { name: 'Theme editor' });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('textbox', { name: /Name/ })).toHaveValue('Orchid copy');
});

test('custom CSS in the editor styles the page, and CSS that fetches is left out with a warning', async ({ page }) => {
  await openAppearance(page);
  await page.getByRole('button', { name: 'Create theme' }).click();
  const editor = page.getByRole('dialog', { name: 'Theme editor' });
  const css = editor.getByLabel('Custom CSS');
  await css.fill('html { outline: 3px solid rgb(1, 2, 3); }');
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).outlineColor))
    .toBe('rgb(1, 2, 3)');

  await css.fill('html { background-image: url("https://example.com/beacon.png"); }');
  await expect(editor.getByRole('alert')).toContainText('loads files from elsewhere');
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundImage)).toBe('none');
});

test('Import reads a pasted VS Code theme, then offers Update or Keep both for the same name', async ({ page }) => {
  await openAppearance(page);
  const file = JSON.stringify({
    name: 'Harbor Night',
    type: 'dark',
    colors: { 'editor.background': '#10161c', 'editor.foreground': '#d8dee4', focusBorder: '#3fa7d6' },
  });
  const importOnce = async () => {
    await page.getByRole('button', { name: 'Import…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import themes' });
    await dialog.getByRole('textbox', { name: 'Theme file' }).fill(file);
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    return dialog;
  };

  await importOnce();
  await expect(page.getByRole('status')).toHaveText('Imported 1 theme.');
  await expect(card(page, 'Harbor Night')).toContainText('Dark');

  const dialog = await importOnce();
  await expect(dialog).toContainText('already here');
  await dialog.getByRole('button', { name: 'Keep both' }).click();
  await expect(card(page, 'Harbor Night')).toBeVisible();
  await expect(card(page, 'Harbor Night 2')).toBeVisible();
});

test('Import says that a theme carries Custom CSS before it takes the theme', async ({ page }) => {
  await openAppearance(page);
  await page.getByRole('button', { name: 'Import…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import themes' });
  await dialog.getByRole('textbox', { name: 'Theme file' }).fill(
    JSON.stringify({
      version: 1,
      name: 'Harbour',
      appearance: 'dark',
      colors: { canvas: '#101820' },
      css: '.card { opacity: 0.9; }',
    }),
  );
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(dialog).toContainText('Harbour carries Custom CSS, which can restyle any part of the page.');
  await expect(card(page, 'Harbour')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('Imported 1 theme.');
  await expect(card(page, 'Harbour')).toBeVisible();
});

test('a theme an agent sets is named in a notice, whose Undo puts the operator’s own back', async ({ page }) => {
  const theme = {
    id: 'agent-night',
    name: 'Agent night',
    appearance: 'dark',
    canvas: '#101820',
    accent: '#3aa0ff',
    css: 'html { outline: 3px solid rgb(1, 2, 3); }',
  };
  let defaults = { theme: '', theme_set_at: '', appearance: '', appearance_set_at: '', set_by_agent: false };
  await page.route('**/api/themes', (route) =>
    route.fulfill({ json: { data: { defaults, themes: [theme], themes_dir: '/tmp/themes' } } }),
  );
  await openAppearance(page);
  await page.getByRole('button', { name: 'Use Orchid' }).click();
  const drawn = () => page.evaluate(() => document.documentElement.getAttribute('data-theme-id'));
  await expect.poll(drawn).toBe('orchid');

  const at = '2026-12-25T10:00:00.000Z';
  defaults = { theme: 'agent-night', theme_set_at: at, appearance: 'dark', appearance_set_at: at, set_by_agent: true };
  await page.reload();
  const toast = page.getByRole('region', { name: 'Notification toasts' }).getByRole('listitem');
  await expect(toast).toContainText('An agent changed the theme');
  await expect(toast).toContainText('Agent night, with Custom CSS');
  await expect.poll(drawn).toBe('agent-night');
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(drawn).toBe('orchid');
  await expect(toast).toHaveCount(0);

  // The operator's own set, from the CLI or another browser, needs no notice.
  const later = '2026-12-25T11:00:00.000Z';
  defaults = { ...defaults, theme_set_at: later, appearance_set_at: later, set_by_agent: false };
  await page.reload();
  await expect.poll(drawn).toBe('agent-night');
  await expect(toast).toHaveCount(0);
});

test('fonts: a typed family and a size reach the page, and Reset fonts puts the defaults back', async ({ page }) => {
  await openAppearance(page);
  await page.getByRole('slider', { name: 'Code font size' }).fill('16');
  expect(await rootVar(page, '--font-size-code')).toBe('16px');

  await page.getByRole('button', { name: 'Interface font' }).click();
  await page.getByRole('searchbox', { name: 'Search Interface font' }).fill('Georgia');
  await page.getByRole('option', { name: /Use "Georgia"/ }).click();
  await expect.poll(() => rootVar(page, '--font-body')).toMatch(/^Georgia, /);

  await page.reload();
  expect(await rootVar(page, '--font-size-code')).toBe('16px');
  await page.getByRole('button', { name: 'Reset fonts' }).click();
  expect(await rootVar(page, '--font-size-code')).toBe('');
  expect(await rootVar(page, '--font-body')).toBe('');
});

test('contrast above 100% sharpens text, and its reset puts it back', async ({ page }) => {
  await openAppearance(page);
  await page.getByRole('slider', { name: 'Contrast' }).fill('150');
  expect(await rootVar(page, '--appearance-contrast-boost')).toBe('50%');
  await page.getByRole('slider', { name: 'Contrast' }).fill('100');
  expect(await rootVar(page, '--appearance-contrast-boost')).toBe('');
});

test('chat width Comfortable caps a Session’s messages and composer; Full lifts the cap', async ({ page }) => {
  await openAppearance(page);
  const widths = page.getByRole('group', { name: 'Chat width' });
  await widths.getByText('Comfortable').click();
  expect(await rootVar(page, '--chat-max-width')).toBe('48rem');
  await widths.getByText('Full').click();
  expect(await rootVar(page, '--chat-max-width')).toBe('');
});

test('the Sessions list draws rows as the saved Session row layout places their pieces', async ({ page }) => {
  const session = fakeSession({ id: 's1', title: 'Checkout 502' });
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({ json: { data: kind === 'anonymous' || kind === 'devtools' ? [] : [session] } });
  });
  await page.route('**/api/agent-runs', (route) => route.fulfill({ json: { data: [] } }));

  await openAppearance(page);
  const rows = page.locator('#session-rows');
  // The model goes from the bottom line to Hidden; the title moves up to the top line.
  await rows.getByRole('button', { name: /^Model, Bottom line/ }).press('ArrowDown');
  await expect(rows.getByRole('group', { name: 'Hidden' }).getByRole('button', { name: /^Model/ })).toBeVisible();
  await rows.getByRole('button', { name: /^Title, Middle line/ }).press('ArrowUp');
  await expect(rows.getByRole('group', { name: 'Top line' }).getByRole('button', { name: /^Title/ })).toBeVisible();

  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
  const row = page.locator('[data-session-row]').filter({ hasText: 'Checkout 502' });
  await expect(row.locator('[data-row-line="top"]')).toContainText('Checkout 502');
  await expect(row.locator('[data-row-line="middle"]')).not.toContainText('Checkout 502');
  await expect(row).not.toContainText(/opus/i);

  await openAppearance(page);
  await page.getByRole('button', { name: 'Reset rows' }).click();
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
  await expect(row.locator('[data-row-line="middle"]')).toContainText('Checkout 502');
  await expect(row).toContainText(/opus/i);
});

const T0 = '2026-12-21T10:00:00.000Z';
const PREVIEW = '<!doctype html><html><body><h1>Weekly chart</h1><div style="height:200px"></div></body></html>';

/** Opens Session s1 in Repo r1, its conversation `parts` from the agent after one message, or empty with `started` false. */
async function openSession(page: Page, { parts = [], started = true }: { parts?: object[]; started?: boolean } = {}) {
  await page.route('**/api/repos', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'r1',
            name: 'apis',
            path: '/work/apis',
            host: 'github',
            remote_slug: 'example/apis',
            origin_slug: null,
            default_branch: 'main',
            created_at: T0,
            branch: 'main',
            dirty: false,
            missing: false,
            session_count: 1,
          },
        ],
        meta: { next_cursor: null },
      },
    }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [fakeSession({ title: 'pages', created_at: T0, last_active_at: T0 })] } }),
  );
  await page.route('**/api/sessions/s1/messages', (route) =>
    route.fulfill({
      json: {
        data: started
          ? [
              { id: 'u1', role: 'user', status: 'done', created_at: T0, parts: [{ kind: 'text', text: 'Show me' }] },
              {
                id: 'm1',
                role: 'agent',
                status: 'done',
                created_at: T0,
                parts: [...parts, { kind: 'text', text: 'Done.' }],
              },
            ]
          : [],
      },
    }),
  );
  await page.route('**/api/sessions/s1/outputs', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/sessions/s1/diff', (route) =>
    route.fulfill({ json: { data: { branch: 'main', base: 'origin/main', additions: 0, deletions: 0, files: [] } } }),
  );
  await page.route('**/api/sessions/s1/html-renders/r-1', (route) =>
    route.fulfill({
      json: { data: { call_id: 'r-1', title: 'Weekly chart', height: 240, heights: [], created_at: T0 } },
    }),
  );
  await page.route('**/api/sessions/s1/html-renders/r-1/document', (route) =>
    route.fulfill({ contentType: 'text/html', body: injectHtmlRenderBootstrap(PREVIEW) }),
  );
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
}

const pick = (page: Page, group: string, option: string) =>
  page.getByRole('group', { name: group }).getByText(option, { exact: true }).click();

test('HTML preview width Wide lets a published page grow past a Comfortable chat; Match chat keeps it in', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await openAppearance(page);
  await pick(page, 'Chat width', 'Comfortable');
  await pick(page, 'HTML preview width', 'Wide');
  await expect(page.locator('html')).toHaveAttribute('data-html-preview-width', 'wide');

  await openSession(page, { parts: [{ kind: 'html_render', call_id: 'r-1', title: 'Weekly chart' }] });
  const preview = page.locator('[data-html-render="r-1"]');
  await expect(preview).toBeVisible();
  const width = async () => (await preview.boundingBox())?.width ?? 0;
  await expect.poll(width).toBeGreaterThan(48 * 16 + 100);

  await openAppearance(page);
  await pick(page, 'HTML preview width', 'Match chat');
  await expect(page.locator('html')).not.toHaveAttribute('data-html-preview-width', /.*/);
  await openSession(page, { parts: [{ kind: 'html_render', call_id: 'r-1', title: 'Weekly chart' }] });
  await expect(preview).toBeVisible();
  await expect.poll(width).toBeLessThanOrEqual(48 * 16);
});

test('Environment marker draws a band or a pill on a nightly, and nothing with None', async ({ page }) => {
  await page.route('**/api/health', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.version = '1.4.1-nightly.20261222.1';
    await route.fulfill({ response, json: body });
  });
  await openAppearance(page);
  const brand = page.locator('[data-environment-marker]');
  await expect(brand).toHaveAttribute('data-environment-marker', 'band');
  await expect(page.getByText('This console is a nightly')).toBeVisible();

  await pick(page, 'Environment marker', 'Pill');
  await expect(brand).toHaveAttribute('data-environment-marker', 'pill');
  await expect(brand.getByText('Nightly', { exact: true })).toBeVisible();

  await pick(page, 'Environment marker', 'None');
  await expect(brand).toHaveCount(0);
});

test('the branch strip shows under a new Session’s composer, and stays after the first message only when kept', async ({
  page,
}) => {
  const strip = page.getByRole('group', { name: 'Branch and folder' });
  await openSession(page, { started: false });
  await expect(strip).toContainText('Session worktree');

  await page.unrouteAll();
  await openAppearance(page);
  await openSession(page);
  await expect(page.getByText('Done.')).toBeVisible();
  await expect(strip).toHaveCount(0);

  await openAppearance(page);
  await page.getByRole('switch', { name: 'Keep the branch strip' }).click();
  await openSession(page);
  await expect(strip).toBeVisible();
});

test('with Shared right-panel width off, a Session keeps the width it was dragged to for itself', async ({ page }) => {
  // Wide enough that the Session panel may grow past its starting width.
  await page.setViewportSize({ width: 1920, height: 1000 });
  await openAppearance(page);
  await page.getByRole('switch', { name: 'Shared right-panel width' }).click();
  await openSession(page);
  const handle = page.getByRole('separator', { name: 'Resize the Session panel' });
  await expect(handle).toHaveAttribute('aria-valuenow', '380');
  await handle.press('ArrowLeft');
  await expect(handle).toHaveAttribute('aria-valuenow', '412');
  const stored = (key: string) => page.evaluate((one) => localStorage.getItem(one), key);
  expect(await stored('ops-console:workspace.session-card-width:s1')).toBe('412');
  expect(await stored('ops-console:workspace.session-card-width')).toBeNull();

  // Shared again, every Session takes the one shared width.
  await openAppearance(page);
  await page.getByRole('switch', { name: 'Shared right-panel width' }).click();
  await openSession(page);
  await expect(handle).toHaveAttribute('aria-valuenow', '380');
});
