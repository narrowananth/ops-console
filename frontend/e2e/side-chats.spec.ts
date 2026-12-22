import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-20T09:00:00.000Z';

const REPO = {
  id: 'r1',
  name: 'checkout-api',
  path: '/work/checkout-api',
  host: 'github',
  remote_slug: 'example/checkout-api',
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 1,
};

const said = (id: string, role: 'user' | 'agent', text: string) => ({
  id,
  role,
  status: 'done',
  parts: [{ kind: 'text', text }],
  created_at: NOW,
});

type Chat = { id: string; used: boolean; text: string | null };

/** A daemon with one Session, s1, whose side chats are made by `POST /sessions/s1/side-chats`. */
async function open(page: Page, options: { parentState?: string } = {}) {
  const state = { chats: [] as Chat[], posted: [] as object[], deleted: [] as string[], sent: [] as string[] };
  const parent = () =>
    fakeSession({
      id: 's1',
      title: 'Fix the checkout 500s',
      state: (options.parentState ?? 'idle') as 'idle',
      side_chats: state.chats.map((chat) => ({ id: chat.id, title: 'Side chat', state: 'idle', used: chat.used })),
    });
  const chatSession = (chat: Chat) =>
    fakeSession({
      id: chat.id,
      title: 'Side chat',
      last_active_at: '2026-12-20T10:00:00.000Z',
      side_chat_of: { id: 's1', title: 'Fix the checkout 500s' },
    });
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions\?kind=repo/, (route) =>
    route.fulfill({ json: { data: [parent(), ...state.chats.map(chatSession)] } }),
  );
  await page.route(/\/api\/sessions\?kind=(anonymous|devtools)/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => {
    if (route.request().method() === 'POST') {
      state.sent.push(route.request().postDataJSON().text);
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    return route.fulfill({
      json: {
        data: [
          said('m1', 'user', 'why do checkouts fail?'),
          said('m2', 'agent', 'The payment client retries twice and then gives up.'),
        ],
      },
    });
  });
  await page.route(/\/api\/sessions\/c\d+\/messages$/, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    const chat = state.chats.find((one) => one.id === id);
    if (route.request().method() === 'POST') {
      if (chat) chat.used = true;
      return route.fulfill({ status: 202, json: { data: { message_id: 'm10' } } });
    }
    return route.fulfill({
      json: {
        data:
          chat?.text === null || !chat
            ? []
            : [said(`${id}-q`, 'user', chat.text), said(`${id}-a`, 'agent', 'Twice, with a second between.')],
      },
    });
  });
  await page.route(/\/api\/sessions\/[^/]+\/questions$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s1\/side-chats$/, (route) => {
    const body = route.request().postDataJSON() ?? {};
    state.posted.push(body);
    const chat: Chat = { id: `c${state.chats.length + 1}`, used: body.text !== undefined, text: body.text ?? null };
    state.chats.push(chat);
    return route.fulfill({ status: 201, json: { data: chatSession(chat) } });
  });
  await page.route(/\/api\/sessions\/c\d+(\?.*)?$/, (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1) ?? '';
    if (route.request().method() === 'DELETE') {
      state.deleted.push(id);
      state.chats = state.chats.filter((one) => one.id !== id);
      return route.fulfill({ status: 204 });
    }
    const chat = state.chats.find((one) => one.id === id);
    return chat ? route.fulfill({ json: { data: chatSession(chat) } }) : route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return state;
}

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('side-chats-cleared')) {
      for (const key of Object.keys(localStorage)) {
        if (/^ops-console:(workspace\.(draft|side-chat|session-|right-panel)|side-chat-open-in)/.test(key))
          localStorage.removeItem(key);
      }
      sessionStorage.setItem('side-chats-cleared', '1');
    }
  });
});

test('/side opens a side chat beside the Session with the question sent, and the inbox leaves it out', async ({
  page,
}) => {
  const state = await open(page, { parentState: 'working' });
  await box(page).first().fill('/side how many retries are there?');
  await box(page).first().press('Enter');
  await expect.poll(() => state.posted).toEqual([{ text: 'how many retries are there?' }]);
  const pane = page.getByRole('region', { name: 'Side chat Side chat' });
  await expect(pane).toBeVisible();
  await expect(pane.getByRole('link', { name: 'Context from Fix the checkout 500s' })).toBeVisible();
  await expect(pane).toContainText('Twice, with a second between.');
  // The Session's own conversation got nothing, and its box is empty again.
  expect(state.sent).toEqual([]);
  await expect(box(page).first()).toHaveText('');
  // The inbox lists the Session, not its side chat.
  await expect(page.getByRole('listitem').filter({ hasText: /^Side chat/ })).toHaveCount(0);
});

test('Ask in side chat quotes the selected passage in a new side chat, unsent', async ({ page }) => {
  const state = await open(page);
  const reply = page.locator('li[data-role="agent"]').getByText('The payment client retries twice');
  await reply.selectText();
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Ask in side chat' }).click();
  await expect.poll(() => state.posted).toEqual([{}]);
  const pane = page.getByRole('region', { name: 'Side chat Side chat' });
  await expect(pane.getByRole('textbox', { name: 'Message' })).toContainText(
    '> The payment client retries twice and then gives up.',
  );
  expect(state.sent).toEqual([]);
});

test('Add to chat puts the side chat in the Session’s next message; closing an unused one deletes it', async ({
  page,
}) => {
  const state = await open(page);
  await box(page).first().fill('/btw is the cache warm?');
  await box(page).first().press('Enter');
  const pane = page.getByRole('region', { name: 'Side chat Side chat' });
  await expect(pane).toContainText('Twice, with a second between.');
  await pane.getByRole('button', { name: 'Add to chat' }).click();
  await expect(box(page).first().getByRole('img', { name: 'Session Side chat' })).toBeVisible();
  await pane.getByRole('button', { name: 'Close side chat' }).click();
  await expect(pane).toHaveCount(0);
  expect(state.deleted).toEqual([]);

  // Closing the side chat's tab shows the tab beside it: the Session panel.
  await expect(page.getByRole('complementary', { name: 'Session' })).toBeVisible();
  // A side chat with no message yet goes when its tab closes.
  await page.getByRole('button', { name: 'New side chat' }).click();
  await expect.poll(() => state.chats.length).toBe(2);
  await page
    .getByRole('region', { name: 'Side chat Side chat' })
    .getByRole('button', { name: 'Close side chat' })
    .click();
  await expect.poll(() => state.deleted).toEqual(['c2']);
});

test('the Session panel lists side chats, and Settings can open them in the main view', async ({ page }) => {
  const state = await open(page);
  await box(page).first().fill('/side first question');
  await box(page).first().press('Enter');
  await expect.poll(() => state.chats.length).toBe(1);
  await page
    .getByRole('region', { name: 'Side chat Side chat' })
    .getByRole('button', { name: 'Close side chat' })
    .click();
  const panel = page.getByRole('complementary', { name: 'Session' });
  await expect(panel.getByRole('link', { name: /Side chat/ })).toBeVisible();
  await panel.getByRole('link', { name: /Side chat/ }).click();
  await expect(page.getByRole('region', { name: 'Side chat Side chat' })).toBeVisible();

  await page.goto(`${daemon.url}/settings?tab=chat#token=${daemon.token}`);
  await page.locator('#chat').getByText('Main view', { exact: true }).click();
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await box(page).first().fill('/side second question');
  await box(page).first().press('Enter');
  await expect(page).toHaveURL(/session=c2|sessions\/c2/);
  await expect(page.getByRole('link', { name: 'Context from Fix the checkout 500s' })).toBeVisible();
});
