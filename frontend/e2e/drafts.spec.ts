import { readFileSync } from 'node:fs';
import { type APIRequestContext, type Browser, expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const headers = { authorization: `Bearer ${daemon.token}` };

const said = (id: string, role: 'user' | 'agent', text: string, second: number) => ({
  id,
  role,
  status: 'done',
  parts: [{ kind: 'text', text }],
  created_at: `2026-12-20T09:00:0${second}.000Z`,
  ended_at: role === 'agent' ? `2026-12-20T09:00:0${second}.500Z` : null,
});
const FIRST = [said('m1', 'user', 'add a guard', 0), said('m2', 'agent', 'Added the guard.', 1)];
const THEN = [...FIRST, said('m3', 'user', 'now test it', 2), said('m4', 'agent', 'Tests pass.', 3)];

/** A Session at the real daemon, which keeps its drafts; its conversation is a fixture. */
async function makeSession(request: APIRequestContext): Promise<string> {
  const made = await request.post(`${daemon.url}/api/sessions`, { headers, data: { kind: 'anonymous' } });
  return ((await made.json()) as { data: { id: string } }).data.id;
}

async function open(page: Page, id: string, messages = FIRST) {
  await page.route(new RegExp(`/api/sessions/${id}/messages$`), (route) =>
    route.request().method() === 'GET' ? route.fulfill({ json: { data: messages } }) : route.fallback(),
  );
  await page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);
  await expect(page.getByText('Added the guard.')).toBeVisible();
}

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });
const editBox = (page: Page) => page.getByRole('textbox', { name: 'Edit message' });

/** A window with storage of its own: another browser, or the desktop app beside one. */
const otherBrowser = async (browser: Browser) => (await browser.newContext()).newPage();

test('a Draft shows in every window, and clears in all of them', async ({ page, context, browser, request }) => {
  const id = await makeSession(request);
  const tab = await context.newPage();
  const other = await otherBrowser(browser);
  for (const one of [page, tab, other]) await open(one, id);

  await box(page).click();
  await page.keyboard.type('check the retry path');
  await expect(box(tab)).toHaveText('check the retry path');
  await expect(box(other)).toHaveText('check the retry path');

  await box(other).click();
  await other.keyboard.press('End');
  await other.keyboard.type(' twice');
  await expect(box(page)).toHaveText('check the retry path twice');

  await box(page).click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await expect(box(tab)).toHaveText('');
  await expect(box(other)).toHaveText('');
  await other.context().close();
});

test('a Draft typed just before the window goes is there in a new one', async ({ context, browser, request }) => {
  const id = await makeSession(request);
  const page = await context.newPage();
  await open(page, id);
  await box(page).click();
  await page.keyboard.type('half a thought');
  await page.close({ runBeforeUnload: true });

  const other = await otherBrowser(browser);
  await expect(async () => {
    await open(other, id);
    await expect(box(other)).toHaveText('half a thought', { timeout: 1000 });
  }).toPass();
  await other.context().close();
});

test('typing while the daemon is away is sent once it is back', async ({ page, context, browser, request }) => {
  const id = await makeSession(request);
  await open(page, id);
  await context.setOffline(true);
  await box(page).click();
  await page.keyboard.type('written offline');
  await page.waitForTimeout(600);
  await context.setOffline(false);
  await page.reload();
  await expect(box(page)).toHaveText('written offline');
  const other = await otherBrowser(browser);
  await open(other, id);
  await expect(box(other)).toHaveText('written offline');
  await other.context().close();
});

test('an edit of a sent message keeps its words through a reload and in another window', async ({
  page,
  browser,
  request,
}) => {
  const id = await makeSession(request);
  await open(page, id);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await editBox(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' and a test');
  await expect(editBox(page)).toHaveText('add a guard and a test');
  await page.reload();
  await expect(editBox(page)).toHaveText('add a guard and a test');

  const other = await otherBrowser(browser);
  await open(other, id);
  await expect(editBox(other)).toHaveText('add a guard and a test');
  await other.context().close();
});

test('an edit of a message that is no longer the last goes to the stash', async ({ page, request }) => {
  const id = await makeSession(request);
  await open(page, id);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await editBox(page).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' and a test');
  await page.waitForTimeout(500);
  await open(page, id, THEN);
  await page.reload();
  await expect(page.getByText('Tests pass.')).toBeVisible();
  await expect(editBox(page)).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => JSON.stringify({ ...localStorage })))
    .toMatch(/prompt-stash.*add a guard and a test/);
});

test('words added in another window leave the cursor where it is', async ({ page, browser, request }) => {
  const id = await makeSession(request);
  const other = await otherBrowser(browser);
  for (const one of [page, other]) await open(one, id);
  await box(page).click();
  await page.keyboard.type('check the path');
  await expect(box(other)).toHaveText('check the path');
  for (let step = 0; step < ' path'.length; step++) await page.keyboard.press('ArrowLeft');

  await box(other).click();
  await other.keyboard.press('End');
  await other.keyboard.type(' twice');
  await expect(box(page)).toHaveText('check the path twice');
  await page.keyboard.type(' retry');
  await expect(box(page)).toHaveText('check the retry path twice');
  await other.context().close();
});

test('a file removed in one window leaves the others', async ({ page, browser, request }) => {
  const id = await makeSession(request);
  const other = await otherBrowser(browser);
  for (const one of [page, other]) await open(one, id);
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('remember this') });
  await expect(other.getByRole('button', { name: /^Remove notes\.txt/ })).toBeVisible();
  await other.getByRole('button', { name: /^Remove notes\.txt/ }).click();
  await expect(page.getByRole('button', { name: /^Remove notes\.txt/ })).toHaveCount(0);
  await other.context().close();
});
