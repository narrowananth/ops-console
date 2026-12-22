import { readFileSync } from 'node:fs';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

// docs/specs/workspace-wiring.md, items 1–9 and 12–15, against the real daemon: a Session's own folder, its files and
// its shells. Only the conversation is answered in the page, since no agent runs here.

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const auth = { Authorization: `Bearer ${daemon.token}` };
const api = (path: string) => `${daemon.url}/api${path}`;

// A shell takes about 11s to start on a loaded machine, against 5s for an expect.
const shellStarts = { timeout: 30_000 };

const APP = ['const a = 1;', 'const b = 2;', 'export const sum = a + b;', ''].join('\n');
const NOTEBOOK = JSON.stringify({
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {},
  cells: [
    { cell_type: 'markdown', metadata: {}, source: ['# Cart totals'] },
    {
      cell_type: 'code',
      metadata: {},
      execution_count: 1,
      source: ['print(6 * 7)'],
      outputs: [{ output_type: 'stream', name: 'stdout', text: ['42-from-the-notebook\n'] }],
    },
  ],
});

// Other specs count the daemon's Sessions, so each Session made here is deleted, which also ends its processes.
const made: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.delete(api(`/sessions/${id}`), { headers: auth });
});

type ProcessView = { id: string; name: string; state: string };
const processesOf = async (request: APIRequestContext, id: string): Promise<ProcessView[]> =>
  ((await (await request.get(api(`/sessions/${id}/processes`), { headers: auth })).json()) as { data: ProcessView[] })
    .data;

/** A Session with a folder holding `src/app.ts` and `notes.ipynb`, written by a process as the operator would. */
async function sessionWithFiles(request: APIRequestContext): Promise<string> {
  const response = await request.post(api('/sessions'), { headers: auth, data: { kind: 'anonymous' } });
  const id = ((await response.json()) as { data: { id: string } }).data.id;
  made.push(id);
  const b64 = (text: string) => Buffer.from(text).toString('base64');
  const writer = await request.post(api(`/sessions/${id}/processes`), {
    headers: auth,
    data: {
      name: 'setup',
      command: `mkdir -p src && echo ${b64(APP)} | base64 --decode > src/app.ts && echo ${b64(NOTEBOOK)} | base64 --decode > notes.ipynb`,
    },
  });
  expect(writer.status()).toBe(201);
  await expect.poll(async () => (await processesOf(request, id))[0]?.state, shellStarts).toBe('exited');
  await request.delete(api(`/processes/${(await processesOf(request, id))[0]?.id}`), { headers: auth });
  return id;
}

const fileOnDisk = async (request: APIRequestContext, id: string, path: string) =>
  (
    (await (
      await request.get(api(`/sessions/${id}/file?${new URLSearchParams({ path })}`), { headers: auth })
    ).json()) as { data: { text: string | null; version: string | null } }
  ).data;

const openSession = async (page: Page, id: string) => {
  await page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Session', exact: true }).waitFor();
};

const strip = (page: Page) => page.getByRole('tablist', { name: 'Panel tabs' });
const tabNames = (page: Page) => strip(page).getByRole('tab');

/** Opens a surface the strip does not hold yet, from its + menu. */
async function openFromPlus(page: Page, name: string) {
  await page.getByRole('button', { name: 'Open in the panel' }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${name}`) }).click();
}

test('the right panel is a strip of tabs that close, stay through a reload and reopen in turn (1, 2, 3)', async ({
  page,
  request,
}) => {
  const id = await sessionWithFiles(request);
  await openSession(page, id);
  // A Session with no panel kept yet opens on the Session panel.
  await expect(tabNames(page)).toHaveText(['Session']);

  await openFromPlus(page, 'Diff');
  await openFromPlus(page, 'Files');
  await expect(tabNames(page)).toHaveText(['Session', 'Diff', 'Files']);
  await expect(strip(page).getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'Files' })).toBeVisible();

  // A click shows a tab; its × closes it, and the strip shows its neighbour.
  await strip(page).getByRole('tab', { name: 'Diff' }).click();
  await expect(strip(page).getByRole('tab', { name: 'Diff' })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Close tab Diff' }).click();
  await expect(tabNames(page)).toHaveText(['Session', 'Files']);

  // A middle click closes a tab too.
  await strip(page).getByRole('tab', { name: 'Session' }).click({ button: 'middle' });
  await expect(tabNames(page)).toHaveText(['Files']);

  // The strip and the tab on show are kept per Session through a reload.
  await page.reload();
  await expect(tabNames(page)).toHaveText(['Files']);
  await expect(page.getByRole('region', { name: 'Files' })).toBeVisible();

  // Reopen closed view brings back the newest closed tab first.
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('ControlOrMeta+Shift+T');
  await expect(tabNames(page)).toHaveText(['Files', 'Session']);
  await page.keyboard.press('ControlOrMeta+Shift+T');
  await expect(tabNames(page)).toHaveText(['Files', 'Session', 'Diff']);

  // Close others, from the tab's right-click menu.
  await strip(page).getByRole('tab', { name: 'Session' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Close others' }).click();
  await expect(tabNames(page)).toHaveText(['Session']);
});

test('the Files tab narrows by name and opens a File tab that edits, saves and says when the file changed on disk (5, 6, 7)', async ({
  page,
  request,
}) => {
  const id = await sessionWithFiles(request);
  await openSession(page, id);
  await openFromPlus(page, 'Files');
  const files = page.getByRole('region', { name: 'Files' });
  const list = files.getByRole('list', { name: 'Session files' });
  await expect(list.getByRole('button', { name: /app\.ts/ })).toBeVisible();
  await files.getByRole('textbox', { name: 'Find a file' }).fill('ipynb');
  await expect(list.getByRole('button')).toHaveCount(1);
  await expect(list.getByRole('button', { name: /notes\.ipynb/ })).toBeVisible();
  await files.getByRole('textbox', { name: 'Find a file' }).fill('app');
  await list.getByRole('button', { name: /app\.ts/ }).click();

  await expect(strip(page).getByRole('tab', { name: 'app.ts' })).toHaveAttribute('aria-selected', 'true');
  const tab = page.getByRole('region', { name: 'File src/app.ts' });
  await expect(tab.locator('tr[data-line]')).toHaveCount(3);
  await expect(tab.locator('tr[data-line="3"]')).toContainText('export const sum = a + b;');

  // Edit and Save write the file.
  await tab.getByRole('button', { name: 'Edit' }).click();
  const box = tab.getByRole('textbox', { name: 'Edit src/app.ts' });
  await box.fill(APP.replace('const b = 2;', 'const b = 3;'));
  await tab.getByRole('button', { name: 'Save' }).click();
  await expect(tab.getByRole('button', { name: 'Edit' })).toBeVisible();
  expect((await fileOnDisk(request, id, 'src/app.ts')).text).toContain('const b = 3;');
  await expect(tab.locator('tr[data-line="2"]')).toContainText('const b = 3;');

  // The file changes on disk while the operator edits: Save says so instead of writing over it.
  await tab.getByRole('button', { name: 'Edit' }).click();
  await box.fill(APP.replace('const a = 1;', 'const a = 10;'));
  const behind = await fileOnDisk(request, id, 'src/app.ts');
  const agent = await request.put(api(`/sessions/${id}/file`), {
    headers: auth,
    data: { path: 'src/app.ts', text: 'agent wrote this\n', base_version: behind.version, force: false },
  });
  expect(agent.ok()).toBe(true);
  await tab.getByRole('button', { name: 'Save' }).click();
  const notice = tab.getByRole('alert').filter({ hasText: 'changed on disk' });
  await expect(notice).toBeVisible();
  expect((await fileOnDisk(request, id, 'src/app.ts')).text).toBe('agent wrote this\n');
  // The operator's text is still in the box until they pick.
  await expect(box).toHaveValue(/const a = 10;/);

  // Overwrite writes the operator's text.
  await notice.getByRole('button', { name: 'Overwrite' }).click();
  await expect(tab.getByRole('button', { name: 'Edit' })).toBeVisible();
  expect((await fileOnDisk(request, id, 'src/app.ts')).text).toContain('const a = 10;');

  // Reload takes the disk's version into the box instead.
  await tab.getByRole('button', { name: 'Edit' }).click();
  await box.fill('the operator typed this\n');
  const now = await fileOnDisk(request, id, 'src/app.ts');
  await request.put(api(`/sessions/${id}/file`), {
    headers: auth,
    data: { path: 'src/app.ts', text: 'agent again\n', base_version: now.version, force: false },
  });
  await tab.getByRole('button', { name: 'Save' }).click();
  await notice.getByRole('button', { name: 'Reload' }).click();
  await expect(box).toHaveValue('agent again\n');
  await expect(notice).toHaveCount(0);
  expect((await fileOnDisk(request, id, 'src/app.ts')).text).toBe('agent again\n');
});

test("Preview draws a notebook's cells and outputs from the file's own bytes (8)", async ({ page, request }) => {
  const id = await sessionWithFiles(request);
  await openSession(page, id);
  await openFromPlus(page, 'Files');
  await page.getByRole('button', { name: /notes\.ipynb/ }).click();
  const tab = page.getByRole('region', { name: 'File notes.ipynb' });
  await tab.getByRole('button', { name: 'Preview notes.ipynb' }).click();
  const viewer = page.getByRole('dialog', { name: 'notes.ipynb' });
  const cells = viewer.getByRole('list', { name: 'Cells' });
  await expect(cells.getByRole('heading', { name: 'Cart totals' })).toBeVisible();
  await expect(cells).toContainText('print(6 * 7)');
  await expect(cells).toContainText('42-from-the-notebook');
});

test('a path:line in a reply opens the editor on a click and a File tab at that line on Cmd or Ctrl-click (6, 9)', async ({
  page,
  request,
}) => {
  const id = await sessionWithFiles(request);
  await page.route(`**/api/sessions/${id}/messages`, (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'm1',
            role: 'agent',
            status: 'done',
            created_at: new Date().toISOString(),
            parts: [
              {
                kind: 'text',
                text: 'The sum is wrong at `src/app.ts:3`, and `../elsewhere.ts:4` is outside the folder.',
              },
            ],
          },
        ],
      },
    }),
  );
  const opened: unknown[] = [];
  await page.route(`**/api/sessions/${id}/open-folder`, (route) => {
    opened.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await openSession(page, id);
  const conversation = page.getByRole('log', { name: 'Conversation' }).or(page.getByLabel('Conversation'));
  const link = conversation.getByRole('link', { name: 'src/app.ts:3' });
  await expect(link).toBeVisible();
  // A path outside the Session's folder stays text.
  await expect(conversation.getByRole('link', { name: '../elsewhere.ts:4' })).toHaveCount(0);
  await expect(conversation.getByText('../elsewhere.ts:4')).toBeVisible();

  await link.click();
  await expect.poll(() => opened).toEqual([expect.objectContaining({ target: 'editor', path: 'src/app.ts', line: 3 })]);
  await expect(strip(page).getByRole('tab', { name: 'app.ts' })).toHaveCount(0);

  await link.click({ modifiers: ['ControlOrMeta'] });
  await expect(strip(page).getByRole('tab', { name: 'app.ts' })).toHaveAttribute('aria-selected', 'true');
  const tab = page.getByRole('region', { name: 'File src/app.ts' });
  await expect(tab.locator('tr[aria-current="true"]')).toHaveAttribute('data-line', '3');
  expect(opened).toHaveLength(1);

  // The right click offers the editor, Reveal and Copy path.
  await link.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /Reveal/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /Copy path/ })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('a terminal finds, clears, adds its lines to chat, splits down and moves into the panel (12, 13, 14, 15)', async ({
  page,
  request,
}) => {
  test.slow();
  const id = await sessionWithFiles(request);
  await openSession(page, id);
  await page.getByRole('button', { name: /^Terminals( \d+)?$/ }).click();
  const dock = page.getByRole('region', { name: 'Terminals' });
  await dock.getByRole('button', { name: 'New terminal' }).last().click();
  await expect(dock.getByTitle(/^Running · started/)).toBeVisible(shellStarts);
  await dock.locator('.xterm-helper-textarea').focus();
  // The command line holds `$((1+1))`, not `2`: only the two printed lines match.
  await page.keyboard.type('echo find-$((1+1))-me; echo find-$((1+1))-me\n');
  const screen = dock.locator('.xterm-rows:visible');
  await expect(screen).toContainText('find-2-me', shellStarts);

  // Find, by its key with the terminal in focus: it counts and steps, and Escape closes it.
  await dock.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('ControlOrMeta+f');
  const find = dock.getByRole('search', { name: 'Find in terminal' });
  await find.getByRole('textbox', { name: 'Find in terminal' }).fill('find-2-me');
  await expect(find).toContainText(/\d of 2/);
  const first = await find.textContent();
  await find.getByRole('button', { name: 'Next match' }).click();
  await expect(find).not.toHaveText(first ?? '');
  await find.getByRole('textbox', { name: 'Find in terminal' }).press('Escape');
  await expect(find).toHaveCount(0);

  // Add to chat puts the selected lines in the composer as a Cite naming the terminal.
  const terminal = dock.locator('[data-process]').first();
  await terminal.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Add to chat' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Select all' }).click();
  await terminal.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to chat' }).click();
  const cites = page.getByRole('list', { name: 'Cited passages' });
  await expect(cites.getByRole('listitem')).toHaveCount(1);
  await expect(cites.getByRole('listitem')).toContainText(/shell/);
  await expect(cites.getByRole('listitem')).toHaveAttribute('title', /find-2-me/);

  // Clear, from the menu.
  await terminal.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Clear' }).click();
  await expect(screen).not.toContainText('find-2-me');

  // Split down puts a second shell under the first, and the split is kept through a reload.
  await dock.getByRole('button', { name: 'Split terminal down' }).click();
  await expect(dock.locator('[data-split="vertical"]')).toHaveCount(2, shellStarts);
  await expect.poll(async () => (await processesOf(request, id)).length, shellStarts).toBe(2);
  // The dock stays open through the reload too, with the rest of the Session's terminal layout.
  await page.reload();
  await expect(dock.locator('[data-split="vertical"]')).toHaveCount(2, shellStarts);

  // The dock moves into the right panel as the Terminals tab, and back.
  await dock.getByRole('button', { name: 'Move terminals to the panel' }).click();
  await expect(strip(page).getByRole('tab', { name: 'Terminals' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'Terminals' })).toHaveCount(1);
  await expect(page.locator('[data-split="vertical"]')).toHaveCount(2, shellStarts);
  await page
    .getByRole('region', { name: 'Terminals' })
    .getByRole('button', { name: 'Move terminals to the dock' })
    .click();
  await expect(strip(page).getByRole('tab', { name: 'Terminals' })).toHaveCount(0);
  await expect(dock.locator('[data-split="vertical"]')).toHaveCount(2, shellStarts);
});
