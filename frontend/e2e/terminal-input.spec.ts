import { readFileSync } from 'node:fs';
import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

// A Session's terminals take the mouse and the keys an operator gives them: a click focuses the terminal clicked, the
// wheel scrolls its output, the copy and paste keys work, and each draws as one surface, on the graphics chip where
// there is one.

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const auth = { Authorization: `Bearer ${daemon.token}` };
const api = (path: string) => `${daemon.url}/api${path}`;

// A shell takes about 11s to start on a loaded machine, against 5s for an expect.
const shellStarts = { timeout: 30_000 };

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

/** The Session open, with its dock showing one running shell. */
async function dockWithShell(page: Page, request: APIRequestContext): Promise<Locator> {
  const id = await newSession(request);
  await page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Session', exact: true }).waitFor();
  await page.getByRole('button', { name: /^Terminals( \d+)?$/ }).click();
  const dock = page.getByRole('region', { name: 'Terminals' });
  await dock.getByRole('button', { name: 'New terminal' }).last().click();
  await expect(dock.getByTitle(/^Running · started/)).toBeVisible(shellStarts);
  await expect(dock.locator('.xterm-rows:visible')).toContainText(/\S/, shellStarts);
  return dock;
}

/** A row of a terminal's screen that reads exactly `text`. */
const row = (terminal: Locator, text: string) =>
  terminal.locator('.xterm-rows > div').filter({ hasText: new RegExp(`^${text}\\s*$`) });

/** The terminal of the process named in the Processes list, by its place there. */
const terminalAt = (dock: Locator, index: number) => dock.locator('[data-process]').nth(index);

/**
 * A second shell started after the first, then the first picked again from the list: the second stays in the box
 * behind it, hidden, as every process does.
 */
async function firstOfTwo(page: Page, request: APIRequestContext): Promise<{ dock: Locator; first: Locator }> {
  const dock = await dockWithShell(page, request);
  await dock.getByRole('button', { name: 'New terminal' }).last().click();
  const list = dock.getByRole('tablist', { name: 'Processes' });
  await expect(list.getByRole('tab')).toHaveCount(2, shellStarts);
  await expect(list.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  await list.getByRole('tab').first().click();
  await expect(list.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
  return { dock, first: terminalAt(dock, 0) };
}

/** Clicks a terminal's screen `times` times where the row reading `text` is, at its first letter. */
async function clickRow(page: Page, terminal: Locator, text: string, times = 1): Promise<void> {
  const box = await row(terminal, text).boundingBox();
  if (box === null) throw new Error(`no row ${text}`);
  await page.mouse.click(box.x + 3, box.y + box.height / 2, { clickCount: times });
}

const mac = process.platform === 'darwin';

test('a click focuses the terminal clicked: split ones, and one with another shell hidden behind it', async ({
  page,
  request,
}) => {
  test.slow();
  const { dock, first } = await firstOfTwo(page, request);
  const list = dock.getByRole('tablist', { name: 'Processes' });
  await first.locator('.xterm-screen').click();
  await expect(list.getByRole('tab').first()).toHaveAttribute('aria-selected', 'true');
  await expect(first.locator('.xterm-helper-textarea')).toBeFocused();

  // Split right: the first and a third shell side by side, the second hidden behind both.
  await dock.getByRole('button', { name: 'Split terminal', exact: true }).click();
  const split = dock.locator('[data-split="horizontal"]');
  await expect(split).toHaveCount(2, shellStarts);
  const [left, right] = [split.nth(0), split.nth(1)];
  await expect(right.locator('.xterm-rows')).toContainText(/\S/, shellStarts);

  await left.locator('.xterm-screen').click();
  await expect(left.locator('.xterm-helper-textarea')).toBeFocused();
  // The command line holds `$((2+3))`, not `5`: only the output reads `left-5`.
  await page.keyboard.type('echo left-$((2+3))\n');
  await expect(row(left, 'left-5')).toHaveCount(1, shellStarts);
  await expect(row(right, 'left-5')).toHaveCount(0);

  await right.locator('.xterm-screen').click();
  await expect(right.locator('.xterm-helper-textarea')).toBeFocused();
  await page.keyboard.type('echo right-$((3+4))\n');
  await expect(row(right, 'right-7')).toHaveCount(1, shellStarts);
  await expect(row(left, 'right-7')).toHaveCount(0);

  await left.locator('.xterm-screen').click();
  await expect(left.locator('.xterm-helper-textarea')).toBeFocused();
  await expect(split).toHaveCount(2);
});

test('the wheel scrolls a terminal back through its output', async ({ page, request }) => {
  test.slow();
  const { first } = await firstOfTwo(page, request);
  await first.locator('.xterm-screen').click();
  await page.keyboard.type("seq -f 'row-%g' 1 60\n");
  await expect(row(first, 'row-60')).toHaveCount(1, shellStarts);
  await expect(row(first, 'row-3')).toHaveCount(0);

  // A notch scrolls a few lines, however far it turns: the wheel turns until the first lines show.
  await first.locator('.xterm-screen').hover();
  await expect
    .poll(
      async () => {
        await page.mouse.wheel(0, -100);
        return row(first, 'row-3').count();
      },
      { intervals: [50], timeout: 15_000 },
    )
    .toBe(1);
  await expect(row(first, 'row-60')).toHaveCount(0);
});

test('the copy key copies the selection and the paste key types into the shell', async ({ page, request, context }) => {
  test.slow();
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: daemon.url });
  const { first } = await firstOfTwo(page, request);
  await first.locator('.xterm-screen').click();
  await page.keyboard.type('echo copy-me-$((6+1))\n');
  await expect(row(first, 'copy-me-7')).toHaveCount(1, shellStarts);

  // A double click selects the word, as in any terminal.
  await clickRow(page, first, 'copy-me-7', 2);
  await page.keyboard.press(mac ? 'Meta+c' : 'Control+Shift+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('copy-me-7');
  if (!mac) {
    // Off a Mac, Ctrl+C with a selection copies too; without one it stays the shell's interrupt.
    await page.evaluate(() => navigator.clipboard.writeText(''));
    await clickRow(page, first, 'copy-me-7', 2);
    await page.keyboard.press('Control+c');
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('copy-me-7');
  }

  await page.evaluate(() => navigator.clipboard.writeText('echo pasted-$((4+4))'));
  await first.locator('.xterm-screen').click();
  await page.keyboard.press(mac ? 'Meta+v' : 'Control+Shift+v');
  // The paste lands on the command line, unrun, before Enter runs it.
  await expect(first.locator('.xterm-rows')).toContainText('echo pasted-$((4+4))');
  await page.keyboard.press('Enter');
  await expect(row(first, 'pasted-8')).toHaveCount(1, shellStarts);
});

/**
 * The Session open, with its dock showing one shell drawn on the chip. The suite's Chrome draws on the CPU, where a
 * terminal stays text: here it gives a graphics chip's name.
 */
async function dockOnChip(page: Page, request: APIRequestContext): Promise<{ dock: Locator; first: Locator }> {
  await page.addInitScript(() => {
    const real = WebGL2RenderingContext.prototype.getParameter;
    WebGL2RenderingContext.prototype.getParameter = function (name: number) {
      const unmaskedRenderer = 0x9246;
      return name === unmaskedRenderer ? 'A graphics chip' : real.call(this, name);
    };
  });
  const id = await newSession(request);
  await page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Session', exact: true }).waitFor();
  await page.getByRole('button', { name: /^Terminals( \d+)?$/ }).click();
  const dock = page.getByRole('region', { name: 'Terminals' });
  await dock.getByRole('button', { name: 'New terminal' }).last().click();
  await expect(dock.getByTitle(/^Running · started/)).toBeVisible(shellStarts);
  const first = terminalAt(dock, 0);
  await expect(drawing(first)).toBeVisible();
  await expect(first.locator('.xterm-rows')).toHaveCount(0);
  return { dock, first };
}

/** What a terminal draws on the chip, on top of its links' own canvas. */
const drawing = (terminal: Locator) => terminal.locator('.xterm-screen canvas').last();

test('a terminal on show draws on the graphics chip, and as text while hidden and once the chip drops it', async ({
  page,
  request,
}) => {
  test.slow();
  const { dock, first } = await dockOnChip(page, request);
  await first.locator('.xterm-screen').click();
  await page.keyboard.type('echo drawn-$((3+4))\n');

  // Another terminal hides it.
  await dock.getByRole('button', { name: 'New terminal' }).last().click();
  await expect(drawing(terminalAt(dock, 1))).toBeVisible(shellStarts);
  await expect(first.locator('.xterm-rows')).toContainText('drawn-7', shellStarts);
  await expect(drawing(first)).toHaveCount(0);

  await dock.getByRole('tablist', { name: 'Processes' }).getByRole('tab').first().click();
  await expect(drawing(first)).toBeVisible();
  await expect(first.locator('.xterm-rows')).toHaveCount(0);

  await drawing(first).evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext(),
  );
  await expect(first.locator('.xterm-rows')).toContainText(/\S/, { timeout: 10_000 });
  // Text is wider than what the chip draws: the shell has the size that fits now, so a full line stays on one row,
  // inside the terminal. What was on the screen may be gone: a shell redraws its prompt at the new size, over the rows
  // above a long one.
  await first.locator('.xterm-screen').click();
  const fullLine =
    process.platform === 'win32' ? "'x' * $Host.UI.RawUI.WindowSize.Width" : "printf 'x%.0s' $(seq $(tput cols)); echo";
  await page.keyboard.type(`${fullLine}; echo full-$((3+4))\n`);
  await expect(row(first, 'full-7')).toBeVisible(shellStarts);
  const line = row(first, 'x+');
  await expect(line).toHaveCount(1);
  const right = async (part: Locator) => part.evaluate((element) => element.getBoundingClientRect().right);
  expect(await right(line)).toBeLessThanOrEqual(await right(first));
});

test('a terminal on the graphics chip fits its box again on a screen of another density', async ({ page, request }) => {
  const chrome = await page.context().newCDPSession(page);
  const density = (deviceScaleFactor: number) =>
    chrome.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor, mobile: false });
  await density(1.5);
  const { first } = await dockOnChip(page, request);
  const besideColumns = () =>
    first.locator('.xterm').evaluate((terminal) => {
      const width = (element: Element | null) => element?.getBoundingClientRect().width ?? Number.NaN;
      return width(terminal.parentElement) - width(terminal.querySelector('.xterm-screen'));
    });

  // The columns have another width here. Chrome's emulation leaves out the event a real screen sends.
  await density(1);
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  // The scroll bar's 14 pixels and less than one more column.
  await expect.poll(besideColumns).toBeLessThan(22);
  expect(await besideColumns()).toBeGreaterThanOrEqual(14);
});

test('a letter the graphics chip drew before its font arrived is drawn again in that font', async ({
  page,
  request,
}) => {
  test.slow();
  // The chip's letters are not in the page: what the shell printed is read off its socket.
  let printed = '';
  page.on('websocket', (socket) =>
    socket.on('framereceived', ({ payload }) => {
      printed += payload;
    }),
  );
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  await page.route(/jetbrains-mono.*\.woff2?$/, async (route) => {
    await arrived;
    await route.continue();
  });
  const { first } = await dockOnChip(page, request);
  await first.locator('.xterm-screen').click();
  await page.keyboard.type('clear; echo agjlrQW$((3+4))\n');
  await expect.poll(() => printed, shellStarts).toContain('agjlrQW7');
  // Playwright's own screenshot waits for the fonts.
  const chrome = await page.context().newCDPSession(page);
  const box = await first.locator('.xterm-screen').boundingBox();
  if (box === null) throw new Error('no terminal');
  const firstLetters = async () =>
    (await chrome.send('Page.captureScreenshot', { clip: { x: box.x, y: box.y, width: 40, height: 14, scale: 1 } }))
      .data;
  let before = '';
  await expect(async () => {
    before = await firstLetters();
    await page.waitForTimeout(500);
    expect(await firstLetters()).toBe(before);
  }).toPass(shellStarts);
  arrive();
  await expect.poll(firstLetters).not.toBe(before);
});

for (const theme of ['ops-console', 'orchid', 'grove', 'ocean', 'ember', 'iris']) {
  test(`a terminal draws one dark surface, with no frame of another colour, under the ${theme} theme in light mode`, async ({
    page,
    request,
  }) => {
    test.slow();
    await page.addInitScript((id) => {
      localStorage.setItem('ops-console-theme-picks', JSON.stringify({ light: id, dark: id }));
    }, theme);
    await page.emulateMedia({ colorScheme: 'light' });
    const dock = await dockWithShell(page, request);
    const terminal = terminalAt(dock, 0);
    const background = (selector: string) =>
      terminal.locator(selector).evaluate((node) => getComputedStyle(node).backgroundColor);
    // xterm paints its screen; the padding round it, and the strip below its last whole row, are the box's own.
    const screen = await background('.xterm-scrollable-element');
    expect(await background(':scope > div')).toBe(screen);
    expect(await background('.xterm-viewport')).toMatch(
      new RegExp(`^(${screen.replace(/[()]/g, '\\$&')}|rgba\\(0, 0, 0, 0\\))$`),
    );
    // Dark in light mode too: a terminal is never a light screen.
    const [r = 255, g = 255, b = 255] = (screen.match(/\d+/g) ?? []).map(Number);
    expect((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255).toBeLessThan(0.3);
  });
}
