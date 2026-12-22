import { readFileSync } from 'node:fs';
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
