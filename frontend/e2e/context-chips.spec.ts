import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { type FakeSession, fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-21T09:00:00.000Z';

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
  session_count: 3,
};

const pull = (number: number, title: string, extra: Record<string, unknown> = {}) => ({
  repo_id: 'r1',
  host: 'github',
  slug: 'example/checkout-api',
  number,
  url: `https://github.com/example/checkout-api/pull/${number}`,
  title,
  author: 'me',
  branch: `fix/${number}`,
  base_branch: 'main',
  head_sha: '9c1e4b7d00000000000000000000000000000000',
  state: 'open',
  review_state: 'none',
  approved_by: [],
  checks: 'passed',
  additions: 3,
  deletions: 1,
  opened_at: NOW,
  merged_at: null,
  is_mine: true,
  by_agent: false,
  comment_count: 0,
  resolved_count: 0,
  agent_session_id: null,
  latest_agent_review: null,
  ...extra,
});

const said = (id: string, role: 'user' | 'agent', text: string) => ({
  id,
  role,
  status: 'done',
  parts: [{ kind: 'text', text }],
  created_at: NOW,
});

const SELF = fakeSession({
  id: 's1',
  title: 'Fix the tax rule',
  created_at: NOW,
  last_active_at: NOW,
  side_chats: [{ id: 's3', title: 'Why the rounding', state: 'idle', used: true }],
  pull_requests: [{ number: 12, url: 'https://github.com/example/checkout-api/pull/12', branch: 'fix/12' }],
});
const OTHER = fakeSession({ id: 's2', title: 'Retry the webhook', created_at: NOW, last_active_at: NOW });
const SIDE = fakeSession({
  id: 's3',
  title: 'Why the rounding',
  created_at: NOW,
  last_active_at: '2026-12-20T09:00:00.000Z',
  side_chat_of: { id: 's1', title: 'Fix the tax rule' },
});

async function open(page: Page, sessions: FakeSession[] = [SELF, OTHER, SIDE]) {
  const state = { sent: [] as string[], uploads: [] as string[] };
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions\?kind=repo/, (route) => route.fulfill({ json: { data: sessions } }));
  await page.route(/\/api\/sessions\?kind=(anonymous|devtools)/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/file-menu\?.*/, (route) => route.fulfill({ json: { data: { items: [] } } }));
  await page.route(/\/api\/pull-requests\?/, (route) => {
    const state = new URL(route.request().url()).searchParams.get('state');
    const data =
      state === 'merged'
        ? [pull(3, 'Drop the old index', { state: 'merged', merged_at: NOW })]
        : [pull(15, 'Guard empty carts'), pull(12, 'Round tax per line')];
    return route.fulfill({ json: { data, meta: { synced_at: NOW, stale: false, next_cursor: null } } });
  });
  await page.route(/\/api\/sessions\/s\d\/messages$/, (route) => {
    if (route.request().method() === 'POST') {
      state.sent.push(route.request().postDataJSON().text);
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    const id = /sessions\/(s\d)\//.exec(route.request().url())?.[1];
    return route.fulfill({
      json: {
        data:
          id === 's1'
            ? [
                said('m1', 'user', 'why is tax off'),
                said('m2', 'agent', 'The rounding happens per order, not per line.'),
              ]
            : [],
      },
    });
  });
  await page.route(/\/api\/sessions\/s\d\/questions$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s\d\/attachments\?/, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    state.uploads.push(name);
    return route.fulfill({
      json: { data: { name, path: `/data/attachments/${name}`, type: 'text/plain', size: 5 } },
    });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return state;
}

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });

test('@ lists linked Sessions first, then Repos as folders and models, and each goes in as a chip', async ({
  page,
}) => {
  const state = await open(page);
  const menu = page.getByRole('listbox', { name: 'Mentions' });
  await box(page).click();
  await page.keyboard.type('@');
  // The side chat is linked, so it comes before a newer Session that is not. The Session itself is not listed.
  await expect(menu.getByRole('option').nth(0)).toContainText('Why the rounding');
  await expect(menu.getByRole('option').nth(0)).toContainText('side chat');
  await expect(menu.getByRole('option').nth(1)).toContainText('Retry the webhook');
  await expect(menu.getByRole('option').nth(2)).toContainText('checkout-api');
  await expect(menu).not.toContainText('Fix the tax rule');
  await menu.getByRole('option', { name: /Retry the webhook/ }).click();

  await page.keyboard.type('and @checkout');
  await page.keyboard.press('Enter');
  await page.keyboard.type('with @opus');
  await expect(menu.getByRole('option').first()).toContainText('Model');
  await page.keyboard.press('Enter');

  const chips = box(page).locator('[data-mention]');
  await expect(chips).toHaveCount(3);
  await expect(chips.nth(0)).toHaveAttribute('aria-label', 'Session Retry the webhook');
  await expect(chips.nth(1)).toHaveAttribute('aria-label', 'Folder checkout-api');
  await expect(chips.nth(2)).toHaveAttribute('aria-label', /^Model /);
  await page.keyboard.press('Enter');
  await expect
    .poll(() => state.sent)
    .toEqual([expect.stringMatching(/^\[@Retry the webhook\]\(session:s2\) and @\/work\/checkout-api\/ with @model:/)]);
});

test("# lists the Repo's pull requests, the Session's own first; digits narrow by number", async ({ page }) => {
  const state = await open(page);
  const menu = page.getByRole('listbox', { name: 'Pull requests' });
  await box(page).click();
  await page.keyboard.type('see #');
  await expect(menu.getByRole('option').nth(0)).toContainText('#12');
  await expect(menu.getByRole('option').nth(1)).toContainText('#15');
  await expect(menu.getByRole('option').nth(2)).toContainText('merged');
  await page.keyboard.type('1');
  await expect(menu.getByRole('option')).toHaveCount(2);
  await page.keyboard.type('5');
  await expect(menu.getByRole('option')).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(box(page).locator('[data-mention]')).toHaveAttribute('aria-label', 'Pull request #15');
  await page.keyboard.press('Enter');
  await expect
    .poll(() => state.sent)
    .toEqual(['see [#15 Guard empty carts](https://github.com/example/checkout-api/pull/15)']);
});

/** Selects `text` inside the agent reply. */
async function selectInReply(page: Page, text: string) {
  await page.locator('li[data-role="agent"]').getByText('The rounding happens').waitFor();
  await page.evaluate((wanted) => {
    const reply = document.querySelector('li[data-role="agent"]');
    const walker = document.createTreeWalker(reply ?? document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);
      return;
    }
  }, text);
}

test('Cite puts a selected passage in the composer as a chip with a comment, and it goes before the words', async ({
  page,
}) => {
  const state = await open(page);
  await selectInReply(page, 'per order, not per line');
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Cite' }).click();
  const cites = page.getByRole('list', { name: 'Cited passages' });
  await expect(cites.getByRole('listitem')).toHaveCount(1);
  await expect(cites).toContainText('per order, not per line');

  await cites.getByRole('button', { name: 'Add a comment' }).click();
  await page.getByRole('textbox', { name: 'Comment' }).fill('this is the bug');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(cites).toContainText('this is the bug');

  // The stash keeps the cite with the words, and gives both back.
  await box(page).click();
  await page.keyboard.type('fix it');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(cites).toHaveCount(0);
  await expect(box(page)).toHaveText('');
  await page.keyboard.press('ControlOrMeta+s');
  await expect(cites.getByRole('listitem')).toHaveCount(1);
  await expect(box(page)).toHaveText('fix it');

  await page.keyboard.press('Enter');
  await expect.poll(() => state.sent).toEqual(['> per order, not per line\n\nthis is the bug\n\nfix it']);
  await expect(cites).toHaveCount(0);
});

test('a Cite comment still open goes with the message', async ({ page }) => {
  const state = await open(page);
  await selectInReply(page, 'per order, not per line');
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Cite' }).click();
  await page.getByRole('button', { name: 'Add a comment' }).click();
  await page.getByRole('textbox', { name: 'Comment' }).fill('this is the bug');
  await box(page).click();
  await page.keyboard.type('fix it');
  await page.keyboard.press('Enter');
  await expect.poll(() => state.sent).toEqual(['> per order, not per line\n\nthis is the bug\n\nfix it']);
  await expect(page.getByRole('textbox', { name: 'Comment' })).toHaveCount(0);
});

test('a pasted Session link and a Session dragged from the list go in as Session chips', async ({ page }) => {
  const state = await open(page);
  const editor = box(page);
  await editor.evaluate((element, value) => {
    element.focus();
    const data = new DataTransfer();
    data.setData('text/plain', value);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, `${daemon.url}/sessions?session=s3`);
  await expect(editor.locator('[data-mention]')).toHaveAttribute('aria-label', 'Session Why the rounding');

  await page.locator('li[data-row-id="s2"]').dragTo(editor);
  await expect(editor.locator('[data-mention]')).toHaveCount(2);
  await expect(editor.locator('[data-mention]').nth(1)).toHaveAttribute('aria-label', 'Session Retry the webhook');
  await editor.press('Enter');
  await expect.poll(() => state.sent).toEqual(['[@Why the rounding](session:s3) [@Retry the webhook](session:s2)']);
});

test("files dropped on a Session's row open it with the files in its composer", async ({ page }) => {
  const state = await open(page);
  const row = page.locator('li[data-row-id="s2"]');
  const files = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    return data;
  });
  await row.dispatchEvent('dragover', { dataTransfer: files });
  await row.dispatchEvent('drop', { dataTransfer: files });
  await expect(page).toHaveURL(/session=s2/);
  await expect.poll(() => state.uploads).toEqual(['notes.txt']);
  await expect(box(page).locator('[data-mention]')).toHaveAttribute('aria-label', 'Attached file notes.txt');
});
