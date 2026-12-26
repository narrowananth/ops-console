import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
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

type Queued = { id: string; text: string; created_at: string };

/** A Session as the daemon sends it today. */
const session = (fields: object) => ({
  id: 's1',
  kind: 'repo',
  title: 'Fix the checkout 500s',
  model: 'claude-opus-5-5',
  effort: 'medium',
  access_mode: 'full',
  interaction_mode: 'default',
  account_id: null,
  agent: 'claude',
  supports: { edit: true, warm: false, steer: 'native', plan: true },
  repo_id: 'r1',
  branch: 'main',
  pr_number: null,
  pr_action: null,
  pull_request: null,
  pull_requests: [],
  alert_id: null,
  extra_repo_ids: [],
  state: 'working',
  last_message_preview: null,
  last_error: null,
  created_at: NOW,
  last_active_at: NOW,
  queued_messages: [] as Queued[],
  spawned_by: null,
  spawned: [],
  subagents: [],
  pinned_at: null,
  pin_order: null,
  active_order: null,
  settled_at: null,
  settled_by: null,
  reopened_at: null,
  archived_at: null,
  auto_settle: true,
  ...fields,
});

const said = (id: string, role: 'user' | 'agent', text: string) => ({
  id,
  role,
  status: 'done',
  parts: [{ kind: 'text', text }],
  created_at: NOW,
});

/**
 * A daemon that keeps a Session's queue as the real one does: Queue adds at the end, Steer goes into the turn (or to
 * the queue with a note when `refuseSteer` is set), Send now takes one out, Resume starts the oldest.
 */
async function open(page: Page, state: { state?: string; queued?: string[]; refuseSteer?: string } = {}) {
  const daemonState = {
    state: state.state ?? 'working',
    queued: (state.queued ?? []).map((text, index) => ({ id: `q${index}`, text, created_at: NOW })) as Queued[],
    effort: 'medium',
    calls: [] as string[],
    steered: [] as string[],
    sent: [] as string[],
    next: 100,
  };
  const current = () =>
    session({ state: daemonState.state, queued_messages: daemonState.queued, effort: daemonState.effort });
  const log = (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    const url = new URL(route.request().url());
    daemonState.calls.push(`${route.request().method()} ${url.pathname.replace('/api', '')}`);
  };
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [current()] } }));
  await page.route(/\/api\/sessions\/s1$/, (route) => {
    log(route);
    const patch = route.request().postDataJSON() ?? {};
    if (patch.effort) daemonState.effort = patch.effort;
    return route.fulfill({ json: { data: current() } });
  });
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => {
    if (route.request().method() === 'POST') {
      log(route);
      daemonState.sent.push(route.request().postDataJSON().text);
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    return route.fulfill({
      json: {
        data: [
          said('m1', 'user', 'read the checkout handler'),
          said('m2', 'agent', 'Read it.'),
          said('m3', 'user', 'now add a guard'),
          said('m4', 'agent', 'Added.'),
        ],
      },
    });
  });
  await page.route(/\/api\/sessions\/s1\/questions$/, (route) => route.fulfill({ json: { data: [] } }));
  const followUp = (queued: boolean, id: string | null, note: string | null) => ({
    json: { data: { steered: !queued, queued, id, note } },
  });
  await page.route(/\/api\/sessions\/s1\/queue$/, (route) => {
    log(route);
    const id = `q${daemonState.next++}`;
    daemonState.queued.push({ id, text: route.request().postDataJSON().text, created_at: NOW });
    return route.fulfill(followUp(true, id, null));
  });
  await page.route(/\/api\/sessions\/s1\/steer$/, (route) => {
    log(route);
    const text = route.request().postDataJSON().text;
    if (state.refuseSteer) {
      const id = `q${daemonState.next++}`;
      daemonState.queued.push({ id, text, created_at: NOW });
      return route.fulfill(followUp(true, id, state.refuseSteer));
    }
    daemonState.steered.push(text);
    return route.fulfill(followUp(false, null, null));
  });
  await page.route(/\/api\/sessions\/s1\/queue\/resume$/, (route) => {
    log(route);
    const oldest = daemonState.queued.shift();
    if (oldest) daemonState.sent.push(oldest.text);
    daemonState.state = 'working';
    return route.fulfill({ status: 204 });
  });
  await page.route(/\/api\/sessions\/s1\/queue\/[^/]+\/send$/, (route) => {
    log(route);
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    const one = daemonState.queued.find((item) => item.id === id);
    daemonState.queued = daemonState.queued.filter((item) => item.id !== id);
    if (one) (daemonState.state === 'working' ? daemonState.steered : daemonState.sent).push(one.text);
    return route.fulfill(followUp(false, null, null));
  });
  await page.route(/\/api\/sessions\/s1\/queue\/(?!resume$)[^/]+$/, (route) => {
    log(route);
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    if (route.request().method() === 'DELETE') {
      daemonState.queued = daemonState.queued.filter((item) => item.id !== id);
      return route.fulfill({ status: 204 });
    }
    const text = route.request().postDataJSON().text;
    daemonState.queued = daemonState.queued.map((item) => (item.id === id ? { ...item, text } : item));
    return route.fulfill({ json: { data: { id, text, created_at: NOW } } });
  });
  await page.route(/\/api\/sessions\/s1\/queue\/[^/]+\/move$/, (route) => {
    log(route);
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    const before = route.request().postDataJSON().before_id as string | null;
    const moving = daemonState.queued.find((item) => item.id === id);
    const rest = daemonState.queued.filter((item) => item.id !== id);
    const at = before === null ? rest.length : rest.findIndex((item) => item.id === before);
    if (moving) rest.splice(at, 0, moving);
    daemonState.queued = rest;
    return route.fulfill({ status: 204 });
  });
  await page.route(/\/api\/sessions\/s1\/stop$/, (route) => {
    log(route);
    daemonState.state = 'idle';
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return daemonState;
}

const queueCard = (page: Page) => page.getByRole('region', { name: /queued (message|messages)$/ });
const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });

test.beforeEach(async ({ page }) => {
  // Each test starts with no stash and the default Follow-up behaviour.
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('composer-keys-cleared')) {
      for (const key of Object.keys(localStorage)) {
        if (/^ops-console:(prompt-stash|follow-up|workspace\.(draft|queued-edit))/.test(key))
          localStorage.removeItem(key);
      }
      sessionStorage.setItem('composer-keys-cleared', '1');
    }
  });
});

test('Follow-up behaviour: Steer by default, Queue from Settings, and mod+Enter does the other', async ({ page }) => {
  const daemonState = await open(page);
  await box(page).fill('skip the migration');
  await expect(page.getByRole('button', { name: 'Steer', exact: true })).toBeVisible();
  await box(page).press('Enter');
  await expect.poll(() => daemonState.steered).toEqual(['skip the migration']);
  await box(page).fill('then run the tests');
  await box(page).press('ControlOrMeta+Enter');
  await expect(queueCard(page)).toContainText('then run the tests');
  expect(daemonState.calls).toContain('POST /sessions/s1/queue');

  await page.goto(`${daemon.url}/settings?tab=chat#token=${daemon.token}`);
  const chat = page.locator('#chat');
  await chat.getByText('Queue', { exact: true }).click();
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await expect(page.getByRole('button', { name: 'Queue', exact: true })).toHaveCount(0);
  await box(page).fill('one more');
  await expect(page.getByRole('button', { name: 'Queue', exact: true })).toBeVisible();
  await box(page).press('ControlOrMeta+Enter');
  await expect.poll(() => daemonState.steered).toEqual(['skip the migration', 'one more']);
});

test('a held Enter sends nothing: it takes a new press', async ({ page }) => {
  const daemonState = await open(page, { state: 'idle' });
  await box(page).fill('drop the old table');
  // The key goes down away from the message box, as on a dialog's button, and is still down when the box has the focus.
  await box(page).blur();
  for (const key of ['Enter', 'ControlOrMeta+Enter']) {
    const [mod] = key.includes('+') ? key.split('+') : [];
    if (mod) await page.keyboard.down(mod);
    await page.keyboard.down('Enter');
    await box(page).focus();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    if (mod) await page.keyboard.up(mod);
    await box(page).blur();
    await expect(box(page), key).toHaveText('drop the old table');
    expect(daemonState.sent, key).toEqual([]);
  }
  await box(page).press('Enter');
  await expect.poll(() => daemonState.sent).toEqual(['drop the old table']);
});

test('a steer the turn cannot take goes to the queue, and the note says why', async ({ page }) => {
  await open(page, { refuseSteer: 'A command waits for the turn to end.' });
  await box(page).fill('/compact');
  await box(page).press('Enter');
  await expect(queueCard(page)).toContainText('/compact');
  await expect(page.getByRole('status').filter({ hasText: 'A command waits for the turn to end.' })).toBeVisible();
});

test('the queue folds after three, and Remove takes a message out without asking', async ({ page }) => {
  const daemonState = await open(page, { queued: ['first', 'second', 'third', 'fourth'] });
  const card = queueCard(page);
  await expect(card).toContainText('4 queued');
  await expect(card.getByRole('listitem')).toHaveCount(2);
  await card.getByRole('button', { name: 'Show all 4 queued' }).click();
  await expect(card.getByRole('listitem')).toHaveCount(4);
  await card.getByRole('button', { name: 'Show fewer' }).click();
  await expect(card.getByRole('listitem')).toHaveCount(2);

  await card.getByRole('listitem').first().getByRole('button', { name: 'Remove queued message' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect.poll(() => daemonState.queued.map((one) => one.text)).toEqual(['second', 'third', 'fourth']);
  await expect(card).toContainText('3 queued');
});

test('Move up and Move down reorder the queue', async ({ page }) => {
  const daemonState = await open(page, { queued: ['first', 'second', 'third'] });
  const rows = queueCard(page).getByRole('listitem');
  await rows.nth(2).getByRole('button', { name: 'Move up' }).click();
  await expect.poll(() => daemonState.queued.map((one) => one.text)).toEqual(['first', 'third', 'second']);
  await expect(rows.nth(1)).toContainText('third');
  await rows.nth(0).getByRole('button', { name: 'Move down' }).click();
  await expect.poll(() => daemonState.queued.map((one) => one.text)).toEqual(['third', 'first', 'second']);
  await expect(rows.nth(0).getByRole('button', { name: 'Move up' })).toBeDisabled();
});

test('a held queue shows On hold with Resume, and Enter in the empty box resumes it', async ({ page }) => {
  const daemonState = await open(page, { state: 'idle', queued: ['after the stop'] });
  const card = queueCard(page);
  await expect(card).toContainText('On hold');
  await expect(page.getByRole('button', { name: 'Resume', exact: true }).first()).toBeVisible();
  await box(page).click();
  await box(page).press('Enter');
  await expect.poll(() => daemonState.sent).toEqual(['after the stop']);
  await expect(card).toHaveCount(0);
});

test('Edit opens a queued message in the composer, keeps the draft aside, and Enter saves it in place', async ({
  page,
}) => {
  const daemonState = await open(page, { queued: ['check the totals'] });
  await box(page).fill('my half-typed draft');
  await queueCard(page).getByRole('button', { name: 'Edit queued message' }).click();
  const edit = page.getByRole('textbox', { name: 'Edit queued message' });
  await expect(edit).toHaveText('check the totals');
  await expect(queueCard(page)).toContainText('Editing in the composer');
  // Cancel takes Stop's place, as tall as the save button beside it.
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  const cancel = await page.getByRole('button', { name: 'Cancel', exact: true }).boundingBox();
  const save = await page.getByRole('button', { name: 'Update queued message' }).boundingBox();
  expect(cancel?.height).toBe(save?.height);
  expect(cancel?.y).toBe(save?.y);
  await edit.fill('check the totals and the tax');
  await edit.press('Enter');
  await expect.poll(() => daemonState.queued[0]?.text).toBe('check the totals and the tax');
  await expect(box(page)).toHaveText('my half-typed draft');
  await expect(queueCard(page)).not.toContainText('Editing in the composer');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
});

test('words typed while a queued edit saves stay in the open edit', async ({ page }) => {
  const daemonState = await open(page, { queued: ['check the totals'] });
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route(/\/api\/sessions\/s1\/queue\/(?!resume$)[^/]+$/, async (route) => {
    await held;
    return route.fallback();
  });
  await queueCard(page).getByRole('button', { name: 'Edit queued message' }).click();
  const edit = page.getByRole('textbox', { name: 'Edit queued message' });
  await edit.press('End');
  await page.keyboard.type(' twice');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' and the tax');
  answer();
  await expect.poll(() => daemonState.queued[0]?.text).toBe('check the totals twice');
  await expect(edit).toHaveText('check the totals twice and the tax');
});

test('Alt+Up at the start of the box edits the newest queued message; mod+Shift+Enter sends the oldest now', async ({
  page,
}) => {
  const daemonState = await open(page, { queued: ['oldest', 'newest'] });
  await box(page).click();
  await box(page).press('Alt+ArrowUp');
  await expect(page.getByRole('textbox', { name: 'Edit queued message' })).toHaveText('newest');
  await queueCard(page).getByRole('button', { name: 'Cancel editing queued message' }).click();
  await box(page).fill('typing still');
  await box(page).press('ControlOrMeta+Shift+Enter');
  await expect.poll(() => daemonState.steered).toEqual(['oldest']);
  await expect(box(page)).toHaveText('typing still');
});

test('mod+S stashes the draft, the badge counts it, and mod+S in an empty box brings it back', async ({ page }) => {
  await open(page, { state: 'idle' });
  await box(page).fill('a prompt for later');
  await box(page).press('ControlOrMeta+s');
  await expect(box(page)).toHaveText('');
  const badge = page.getByRole('button', { name: /^Stashed prompts: 1/ });
  await expect(badge).toBeVisible();
  await box(page).press('ControlOrMeta+s');
  await expect(box(page)).toHaveText('a prompt for later');
  await expect(badge).toHaveCount(0);

  // Two stashed: mod+S in the empty box opens the menu; Enter restores the highlighted, newest first.
  await box(page).press('ControlOrMeta+s');
  await box(page).fill('second prompt');
  await box(page).press('ControlOrMeta+s');
  await box(page).press('ControlOrMeta+s');
  const menu = page.getByRole('dialog', { name: 'Stash' });
  await expect(menu.getByRole('listitem')).toHaveCount(2);
  await menu.getByRole('button', { name: 'Delete stashed prompt' }).first().click();
  await expect(menu.getByRole('listitem')).toHaveCount(1);
  await menu.getByRole('button', { name: /^Restore stashed prompt: a prompt for later/ }).click();
  await expect(box(page)).toHaveText('a prompt for later');
  // Kept through a reload while it sits in the stash, and gone once restored.
  await page.reload();
  await expect(page.getByRole('button', { name: /^Stashed prompts/ })).toHaveCount(0);
});

test('ArrowUp in an empty box recalls earlier prompts, and ArrowDown goes forward to an empty box', async ({
  page,
}) => {
  await open(page, { state: 'idle' });
  await box(page).click();
  await box(page).press('ArrowUp');
  await expect(box(page)).toHaveText('now add a guard');
  await box(page).press('ArrowUp');
  await expect(box(page)).toHaveText('read the checkout handler');
  await box(page).press('ArrowDown');
  await expect(box(page)).toHaveText('now add a guard');
  await box(page).press('ArrowDown');
  await expect(box(page)).toHaveText('');
});

test('mod+Shift+M opens the model picker, and Ctrl+Shift+. raises the effort without it', async ({ page }) => {
  const daemonState = await open(page, { state: 'idle' });
  await box(page).click();
  await page.keyboard.press('ControlOrMeta+Shift+m');
  await expect(page.getByRole('dialog', { name: 'Model, effort and access' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search models' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Model, effort and access' })).toHaveCount(0);
  await box(page).click();
  await page.keyboard.press('Control+Shift+.');
  await expect.poll(() => daemonState.effort).toBe('high');
});

test('a Session whose agent has no account shows an alert naming that agent, with the way to Settings › Accounts', async ({
  page,
}) => {
  await open(page, { state: 'idle' });
  const message = 'No Codex account is signed in. Add one in Settings › Accounts to send messages in this Session.';
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 409, json: { error: { code: 'no_account', message } } })
      : route.fallback(),
  );
  await box(page).fill('add the guard');
  await box(page).press('Enter');
  const alert = page.getByRole('alert').filter({ hasText: message });
  await expect(alert).toBeVisible();
  await alert.getByRole('link', { name: 'Open Accounts' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=accounts/);
});

for (const height of [420, 650, 1000]) {
  test(`the settings popover shows whole over a tall draft in a window ${height}px high`, async ({ page }) => {
    await page.setViewportSize({ width: 1000, height });
    await open(page, { state: 'idle' });
    const box = page.getByRole('textbox', { name: 'Message' });
    await box.fill(Array.from({ length: 40 }, (_, line) => `line ${line}`).join('\n'));
    await page.getByRole('button', { name: 'Model, effort and access' }).click();
    const picker = page.getByRole('dialog', { name: 'Model, effort and access' });
    const search = picker.getByRole('searchbox', { name: 'Search models' });
    await expect(search).toBeFocused();
    await expect(picker).toBeInViewport({ ratio: 1 });
    // A real click fails when a pane clips the search or the page's header covers it.
    await search.click();
    await expect(picker.getByRole('option').first()).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(picker).toBeHidden();
  });
}
