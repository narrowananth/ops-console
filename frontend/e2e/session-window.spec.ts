import { readFileSync } from 'node:fs';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const auth = { Authorization: `Bearer ${daemon.token}` };
const api = (path: string) => `${daemon.url}/api${path}`;

// Other specs count the daemon's Sessions, so each one made here is deleted.
const made: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.delete(api(`/sessions/${id}`), { headers: auth });
});

async function newSession(request: APIRequestContext): Promise<string> {
  const response = await request.post(api('/sessions'), { headers: auth, data: { kind: 'anonymous' } });
  const id = ((await response.json()) as { data: { id: string } }).data.id;
  made.push(id);
  return id;
}

async function popOut(page: Page, request: APIRequestContext) {
  const id = await newSession(request);
  await page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Open in a window' }).click(),
  ]);
  return { id, popup };
}

test('a Session opens in a window of its own, and the Sessions page steps aside until it closes (pop-out 1, 2)', async ({
  page,
  request,
}) => {
  const { id, popup } = await popOut(page, request);
  // The address names the Session, never the token; the window has no sidebar and no pop-out button of its own.
  expect(popup.url()).toMatch(new RegExp(`/session-window/${id}$`));
  expect(popup.url()).not.toContain(daemon.token);
  await expect(popup.getByRole('textbox').first()).toBeVisible();
  await expect(popup.getByRole('navigation')).toHaveCount(0);
  await expect(popup.getByRole('button', { name: 'Open in a window' })).toHaveCount(0);

  await expect(page.getByText('This Session is open in its own window.')).toBeVisible();
  await popup.close();
  await expect(page.getByRole('button', { name: 'Open in a window' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('This Session is open in its own window.')).toHaveCount(0);
});

test('Bring it back closes the window and the page shows the Session again (pop-out 3)', async ({ page, request }) => {
  const { popup } = await popOut(page, request);
  await page.getByRole('button', { name: 'Bring it back' }).click();
  await expect(page.getByRole('button', { name: 'Open in a window' })).toBeVisible();
  await expect.poll(() => popup.isClosed()).toBe(true);
});

test('a page the Session window is sent to opens in the window that opened it (pop-out 4)', async ({
  page,
  request,
}) => {
  const { id, popup } = await popOut(page, request);
  await expect(popup.getByRole('button', { name: 'Session', exact: true })).toBeVisible();
  // A router navigation inside the window, as a pull request or Alert link makes.
  await popup.evaluate(() => {
    window.history.pushState(null, '', '/settings');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page).toHaveURL(/\/settings$/);
  await expect(popup).toHaveURL(new RegExp(`/session-window/${id}$`));
  await expect(popup.getByRole('button', { name: 'Session', exact: true })).toBeVisible();
});

test('a Session deleted in its window says so there, and the page that opened it lets go of it (pop-out 5)', async ({
  page,
  request,
}) => {
  const { popup } = await popOut(page, request);
  await popup.getByRole('complementary', { name: 'Session' }).getByRole('button', { name: 'Delete' }).click();
  await popup.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(popup.getByText('This Session was deleted.')).toBeVisible({ timeout: 10_000 });
  await popup.close();
  await expect(page.getByText('Pick a Session, or start one on a branch.')).toBeVisible({ timeout: 10_000 });
});
