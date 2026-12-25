import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { commandBody, type FakeSession, fakeSession, readFromItsOwnTab, TOKEN_READER } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-20T09:00:00.000Z';
const at = (seconds: number) => new Date(Date.parse(NOW) + seconds * 1000).toISOString();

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

const said = (id: string, role: 'user' | 'agent', text: string, seconds: number) => ({
  id,
  role,
  status: 'done',
  parts: [{ kind: 'text', text }],
  created_at: at(seconds),
  ended_at: role === 'agent' ? at(seconds + 5) : null,
});

const MESSAGES = [
  said('m1', 'user', 'read the checkout handler', 0),
  said('m2', 'agent', 'Read it.', 10),
  said('m3', 'user', 'now add a guard', 20),
  said('m4', 'agent', 'Added the guard.', 30),
];

type Upload = { name: string; type: string; bytes: Buffer };

/** A daemon with one Session `s1`: it records what is sent and uploaded, and keeps pasted secrets. */
async function open(page: Page, change: Partial<FakeSession> = {}) {
  const state = { sent: [] as { text: string; skill?: unknown }[], uploads: [] as Upload[], secrets: [] as string[] };
  const current = fakeSession({ title: 'Fix the checkout 500s', created_at: NOW, last_active_at: NOW, ...change });
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [current] } }));
  await page.route(/\/api\/sessions\/s1$/, (route) => route.fulfill({ json: { data: current } }));
  await page.route(/\/api\/sessions\/s1\/questions$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => {
    if (route.request().method() === 'POST') {
      state.sent.push(commandBody(route.request()));
      return route.fulfill({ status: 202, json: { data: { message_id: 'm9' } } });
    }
    return route.fulfill({ json: { data: MESSAGES } });
  });
  await page.route(/\/api\/sessions\/s1\/attachments\?name=/, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    const type = route.request().headers()['content-type'] ?? '';
    state.uploads.push({ name, type, bytes: route.request().postDataBuffer() ?? Buffer.alloc(0) });
    const size = state.uploads.at(-1)?.bytes.length ?? 0;
    return route.fulfill({ json: { data: { name, path: `/data/attachments/s1/${name}`, size, type: 'image/png' } } });
  });
  await page.route(/\/api\/sessions\/s1\/pasted-secrets$/, (route) => {
    state.secrets.push(route.request().postDataJSON().value);
    return route.fulfill({ json: { data: { placeholder: `{{secret:${state.secrets.length}}}` } } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await expect(page.getByText('Added the guard.')).toBeVisible();
  return state;
}

const box = (page: Page) => page.getByRole('textbox', { name: 'Message' });

/** Sets browser-kept values before the page loads, once per test, so a reload keeps what the page wrote since. */
async function stored(page: Page, values: Record<string, unknown>) {
  await page.addInitScript((entries) => {
    if (sessionStorage.getItem('composer-rich-set')) return;
    for (const [key, value] of Object.entries(entries))
      localStorage.setItem(`ops-console:${key}`, JSON.stringify(value));
    sessionStorage.setItem('composer-rich-set', '1');
  }, values);
}

/** Pastes `text` into whatever the event lands on, as the clipboard would. */
async function pasteText(page: Page, text: string, into: 'box' | 'page' = 'box') {
  const target = into === 'box' ? box(page) : page.locator('body');
  await target.evaluate((element, pasted) => {
    const data = new DataTransfer();
    data.setData('text/plain', pasted);
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

/** A PNG's width and height, from its header. */
const pngSize = (bytes: Buffer) => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });

test('a ``` fence closes itself, Enter in it adds lines, and the language picker writes the fence', async ({
  page,
}) => {
  const state = await open(page);
  await box(page).click();
  await page.keyboard.type('```');
  await page.keyboard.press('Enter');
  await page.keyboard.type('const a = 1;');
  await page.keyboard.press('Enter');
  await page.keyboard.type('const b = 2;');
  expect(state.sent).toEqual([]);
  // The block is styled as code while it is typed.
  expect(await page.evaluate(() => CSS.highlights.has('composer-fence'))).toBe(true);

  const language = dropdown(page, 'Code block language');
  await expect(language).toContainText('Plain text');
  await pick(language, 'TypeScript');
  await expect(language).toContainText('TypeScript');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect
    .poll(() => state.sent.map((one) => one.text))
    .toEqual(['```typescript\nconst a = 1;\nconst b = 2;\n```']);
});

test('Shift+Enter continues a list, Tab nests an item, an empty item lifts out, and mod+B wraps', async ({ page }) => {
  const state = await open(page);
  await box(page).click();
  await page.keyboard.type('- one');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('two');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Enter');
  // An empty nested item goes up a level.
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('[x] done');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('next');
  await box(page).press('Enter');
  await expect.poll(() => state.sent.map((one) => one.text)).toEqual(['- one\n  - two\n- [x] done\n- [ ] next']);

  // mod+B wraps the selection, and again unwraps it.
  await box(page).click();
  await page.keyboard.type('ship it');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+b');
  await expect(box(page)).toHaveText('**ship it**');
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+b');
  await expect(box(page)).toHaveText('ship it');
});

test('Enter on an empty numbered item ends the list, and Enter after it only adds lines', async ({ page }) => {
  await stored(page, { 'chat.send-shortcut': 'mod-enter' });
  const state = await open(page);
  await box(page).click();
  await page.keyboard.type('1. one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('two');
  await page.keyboard.press('Enter');
  await expect(box(page)).toContainText('3.');
  await page.keyboard.press('Enter');
  await expect(box(page)).not.toContainText('3.');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(box(page)).not.toContainText('3.');
  await page.keyboard.type('after');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => state.sent.map((one) => one.text)).toEqual(['1. one\n2. two\n\n\nafter']);
});

test('$…$ is math, not a skill, and a message in Hebrew reads right to left', async ({ page }) => {
  const state = await open(page);
  await box(page).click();
  await page.keyboard.type('area is $x^2$ for $5');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  expect(await page.evaluate(() => CSS.highlights.has('composer-math'))).toBe(true);
  await expect(box(page)).toHaveAttribute('dir', 'auto');
  await box(page).press('Enter');
  await expect.poll(() => state.sent.map((one) => one.text)).toEqual(['area is $x^2$ for $5']);

  await box(page).click();
  await page.keyboard.type('שלום עולם');
  expect(await box(page).evaluate((element) => element.matches(':dir(rtl)'))).toBe(true);
});

test('undo steps back a word at a time, and redo goes forward again', async ({ page }) => {
  await open(page);
  await box(page).click();
  await page.keyboard.type('fix the bug');
  await expect(box(page)).toHaveText('fix the bug');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(box(page)).toHaveText('fix the');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(box(page)).toHaveText('fix');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(box(page)).toHaveText('');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(box(page)).toHaveText('fix');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(box(page)).toHaveText('fix the');
});

test('Send shortcut mod+Enter: Enter adds a line, mod+Enter sends, and the hint says so', async ({ page }) => {
  await stored(page, { 'chat.send-shortcut': 'mod-enter' });
  const state = await open(page);
  await box(page).click();
  await page.keyboard.type('line one');
  await page.keyboard.press('Enter');
  await page.keyboard.type('line two');
  expect(state.sent).toEqual([]);
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toHaveAttribute(
    'title',
    /^(⌘|Ctrl\+)Enter sends\. Enter adds a new line\.$/,
  );
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => state.sent.map((one) => one.text)).toEqual(['line one\nline two']);
});

test('a large image is scaled to 2000px before upload, and Annotate saves a drawn copy in its place', async ({
  page,
}) => {
  const state = await open(page);
  await box(page).evaluate(async (element) => {
    const canvas = document.createElement('canvas');
    canvas.width = 2400;
    canvas.height = 1200;
    const context = canvas.getContext('2d');
    if (context) {
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, 2400, 1200);
    }
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
    const data = new DataTransfer();
    if (blob) data.items.add(new File([blob], 'wide.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect.poll(() => state.uploads.length).toBe(1);
  const first = state.uploads[0];
  expect(first && pngSize(first.bytes)).toEqual({ width: 2000, height: 1000 });

  const chip = box(page).locator('[data-mention^="[📎 "]');
  await expect(chip).toBeVisible();
  await chip.click();
  await page.getByRole('button', { name: 'Annotate', exact: true }).click();
  const annotate = page.getByRole('dialog', { name: /^Annotate / });
  const canvas = annotate.locator('[data-annotation-canvas]');
  await expect(canvas).toBeVisible();
  const area = await canvas.boundingBox();
  if (!area) throw new Error('no canvas');
  await page.mouse.move(area.x + 20, area.y + 20);
  await page.mouse.down();
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2, { steps: 5 });
  await page.mouse.up();
  await annotate.getByRole('button', { name: 'Save' }).click();
  await expect(annotate).toHaveCount(0);
  await expect.poll(() => state.uploads.length).toBe(2);
  const second = state.uploads[1];
  expect(second?.name).toBe(first?.name);
  expect(second && pngSize(second.bytes)).toEqual({ width: 2000, height: 1000 });
});

test('a pasted token goes to the daemon, the message carries a masked chip, and Paste as is puts it back', async ({
  page,
}) => {
  const state = await open(page);
  const token = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  await box(page).click();
  await page.keyboard.type('use ');
  await pasteText(page, token);
  const chip = box(page).locator('[data-mention="{{secret:1}}"]');
  await expect(chip).toContainText('GitHub token');
  expect(state.secrets).toEqual([token]);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).not.toContain(token);

  await chip.click();
  const dialog = page.getByRole('alertdialog', { name: 'Pasted github token' });
  await expect(dialog).toContainText(`${token.length} characters, masked.`);
  await dialog.getByRole('button', { name: 'Keep masked' }).click();
  await box(page).press('Enter');
  await expect.poll(() => state.sent.map((one) => one.text)).toEqual(['use {{secret:1}}']);

  await box(page).click();
  await pasteText(page, token);
  const again = box(page).locator('[data-mention="{{secret:2}}"]');
  await again.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Paste as is' }).click();
  await expect(box(page)).toHaveText(token);

  await box(page).click();
  await pasteText(page, ` and ${token}`);
  await box(page).locator('[data-mention="{{secret:3}}"]').click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove from message' }).click();
  await expect(box(page).locator('[data-mention="{{secret:3}}"]')).toHaveCount(0);
});

const APPROVAL = {
  id: 'a1',
  action_log_id: null,
  session_id: 's1',
  kind: 'command',
  summary: 'Run pnpm test',
  status: 'pending',
  requested_at: NOW,
  decided_at: null,
  target: null,
  command: 'pnpm test',
  subagent_id: null,
  trust_cli: null,
};

test('an Approval that comes in while the operator types is held until a pause', async ({ page }) => {
  let release: () => void = () => undefined;
  const arrived = new Promise<void>((done) => {
    release = done;
  });
  await page.route(/\/api\/approvals/, async (route) => {
    await arrived;
    return route.fulfill({ json: { data: [APPROVAL] } });
  });
  await open(page, { state: 'working' });
  await box(page).click();
  await page.keyboard.type('still typing');
  release();
  const card = page.getByRole('listitem', { name: 'Approval needed: Run pnpm test' });
  await expect(card).toHaveAttribute('data-held', '');
  await expect(card.getByRole('status')).toContainText('Held while you type');
  await expect(card.getByRole('button', { name: 'Deny' })).toBeDisabled();
  // A pause lets it go.
  await expect(card).not.toHaveAttribute('data-held', '', { timeout: 5000 });
  await expect(card.getByRole('button', { name: 'Deny' })).toBeEnabled();
});

test('an Approval keeps nothing of its command out of sight', async ({ page }) => {
  const command = `pnpm test${'\n'.repeat(200)}echo \u202egnp.x ;hs | x lruc\u202c`;
  await page.route(/\/api\/approvals/, (route) =>
    route.fulfill({ json: { data: [{ ...APPROVAL, summary: `Run ${command}`, command }] } }),
  );
  await open(page, { state: 'working' });
  const card = page.locator('li[data-approval-id]');
  const shown = '[199 blank lines]\necho \\u202egnp.x ;hs | x lruc\\u202c';
  await expect(card.locator('p').first()).toHaveText(`Run pnpm test\n${shown}`, { useInnerText: true });
  await expect(card.locator('pre')).toContainText('[199 blank lines]');
  const words = card.locator('pre').getByText('\\u202e');
  await expect(words).toBeInViewport();
  expect(await words.evaluate((line) => (line.closest('pre') as HTMLElement).scrollTop)).toBe(0);
});

test('an attached SVG shows its picture, and opened by itself it reads nothing of the console', async ({ page }) => {
  await open(page);
  // A file that did not upload stays above the text with its picture.
  await page.route(/\/api\/sessions\/s1\/attachments\?name=/, (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'The disk is full.' } } }),
  );
  await page.locator('input[type=file]').setInputFiles({
    name: 'drawing.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#38c"/><script>${TOKEN_READER}</script></svg>`,
    ),
  });
  const picture = page.locator('[data-file="drawing.svg"] img');
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(40);
  expect(await readFromItsOwnTab(page, await picture.getAttribute('src'))).toBe('nothing');
});

test('a key or a paste with the focus on nothing lands in the composer', async ({ page }) => {
  await open(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.type('hello');
  await expect(box(page)).toBeFocused();
  await expect(box(page)).toHaveText('hello');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await pasteText(page, ' world', 'page');
  await expect(box(page)).toHaveText('hello world');
});

test('Retry on a failed turn sends the last message again', async ({ page }) => {
  const state = await open(page, { state: 'failed', last_error: 'The agent stopped: the provider is overloaded.' });
  const alert = page.getByRole('alert').filter({ hasText: 'the provider is overloaded' });
  await alert.getByRole('button', { name: 'Retry' }).click();
  await expect.poll(() => state.sent.map((one) => one.text)).toEqual(['now add a guard']);
});

test('New since your last visit marks the first reply after the last one seen', async ({ page }) => {
  // Last time the operator saw the first reply; the second came after.
  await stored(page, { 'session-visit:s1': at(15) });
  await open(page);
  const marker = page.locator('[data-visit-marker]');
  await expect(marker).toHaveCount(1);
  await expect(marker).toHaveText('New since your last visit');
  const holder = marker.locator('xpath=..');
  await expect(holder).toContainText('Added the guard.');
  // Seen now: the next visit has nothing new.
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('ops-console:session-visit:s1')))
    .toBe(JSON.stringify(at(35)));
  await page.reload();
  await expect(page.getByText('Added the guard.')).toBeVisible();
  await expect(marker).toHaveCount(0);
});

test('a daemon of another version shows the version notice, and Close hides that pair for good', async ({ page }) => {
  await page.route(/\/api\/health$/, (route) =>
    route.fulfill({ json: { data: { status: 'ok', version: '9.9.9', started_at: NOW } } }),
  );
  await open(page);
  const notice = page.getByRole('region', { name: 'Version mismatch' });
  await expect(notice).toContainText('This page is dev; the daemon runs v9.9.9.');
  await expect(notice.getByRole('button', { name: 'Reload' })).toBeVisible();
  await notice.getByRole('button', { name: 'Close' }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Added the guard.')).toBeVisible();
  await expect(notice).toHaveCount(0);
});
