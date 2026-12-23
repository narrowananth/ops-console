import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string; chrome: boolean } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const auth = { Authorization: `Bearer ${daemon.token}` };
const api = (path: string) => `${daemon.url}/api${path}`;

// The daemon's own answer, by its rule for this OS: OPS_CONSOLE_CHROME_PATH, else Google Chrome or Chromium where the OS keeps it.
const hasChrome = daemon.chrome;

// Each test drives a real headless Chrome and waits up to 30 s for a tab on its own; the default 30 s test budget would
// end the test before that wait can, on a slow runner.
test.beforeEach(() => {
  test.slow();
});

// Set PICK_SHOTS to a folder to keep screenshots of the toolbar, pick mode and the composer chip.
const shots = process.env.PICK_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
const shoot = async (target: Locator | Page, name: string) => {
  if (shots) await target.screenshot({ path: `${shots}/${name}.png` });
};

// A sign-in button that counts its clicks in the title, a field with a typed password, and a link.
const PAGE = `<!doctype html><title>Pick page</title><style>
body { margin: 0; font: 16px sans-serif; background: rgb(250, 250, 252) }
#sign-in { position: fixed; left: 20px; top: 20px; width: 260px; height: 80px; font-size: 20px; background: rgb(230, 230, 240) }
#pw { position: fixed; left: 20px; top: 140px; width: 260px }
#docs { position: fixed; left: 20px; top: 200px }
</style>
<button id="sign-in" onclick="document.title = 'clicked'">Sign in</button>
<input id="pw" type="password" value="hunter2-password" aria-label="Password">
<a id="docs" href="/docs">Read the docs</a>`;

function needsChrome(): void {
  if (hasChrome) return;
  if (process.env.CI) throw new Error('No Google Chrome found: set OPS_CONSOLE_CHROME_PATH or install it.');
  test.skip(true, 'needs Google Chrome');
}

let dev: Server;
let origin: string;
test.beforeAll(async () => {
  dev = createServer(
    (req, res) =>
      void res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(req.url === '/dash' ? PAGE.replace('Pick page', 'Dashboard') : PAGE),
  );
  await new Promise<void>((resolve) => dev.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(dev.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  dev.closeAllConnections();
  await new Promise((resolve) => dev.close(resolve));
});

// Other specs count the daemon's Sessions, so each one made here is deleted, which also ends its Chrome.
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

const browserButton = (page: Page) => page.getByRole('button', { name: /^Browser( :\d+)?$/ });

/**
 * The canvas has the pixels of its stage at the screen's pixel ratio: the daemon has applied the viewer's size and the
 * page's frame at that size has been drawn. A click before that is mapped with the page's old size and lands elsewhere.
 * Chrome rounds a frame's size its own way and sometimes sends one a pixel short (554 for 555); a still page sends no
 * other, so a pixel or two off still counts.
 */
const drawnAtStageSize = (canvas: Locator) =>
  canvas.evaluate((node: HTMLCanvasElement) => {
    const near = (got: number, want: number) => Math.abs(got - want) <= Math.max(2, want * 0.01);
    return (
      near(node.width, node.clientWidth * devicePixelRatio) && near(node.height, node.clientHeight * devicePixelRatio)
    );
  });

async function openPanel(page: Page, request: APIRequestContext) {
  const id = await newSession(request);
  await page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);
  await browserButton(page).click();
  const panel = page.getByRole('complementary', { name: 'Browser' });
  await panel.getByRole('combobox', { name: 'Address' }).fill(origin);
  await panel.getByRole('combobox', { name: 'Address' }).press('Enter');
  await expect(panel.getByRole('tab', { name: /Pick page/ })).toBeVisible({ timeout: 30_000 });
  await expect(panel.locator('canvas')).toBeVisible();
  await expect.poll(() => drawnAtStageSize(panel.locator('canvas')), { timeout: 30_000 }).toBe(true);
  return { id, panel };
}

/** A point on the drawn page, in the page's own coordinates (the Fill page is drawn 1:1). */
async function onPage(canvas: Locator, x: number, y: number) {
  const box = await canvas.boundingBox();
  if (!box) throw new Error('the page is not drawn');
  return { x: box.x + x, y: box.y + y };
}

/**
 * Moves to the point until Chrome's outline shows in the canvas (pick mode is on in the daemon by then), and returns the
 * click. `arm` presses the Pick button first; later picks in the same mode do not.
 */
async function pickAt(page: Page, panel: Locator, x: number, y: number, arm = true) {
  const canvas = panel.locator('canvas');
  await expect.poll(() => drawnAtStageSize(canvas), { timeout: 30_000 }).toBe(true);
  // A page still settling (a resize, a reload) changes the canvas by itself: take the baseline once it holds still.
  let quiet = await canvas.screenshot();
  await expect(async () => {
    const next = await canvas.screenshot();
    const held = next.equals(quiet);
    quiet = next;
    expect(held).toBe(true);
  }).toPass({ intervals: [300], timeout: 15_000 });
  if (arm) await panel.getByRole('button', { name: 'Pick an element' }).click();
  const at = await onPage(canvas, x, y);
  await expect(async () => {
    await page.mouse.move(at.x + 1, at.y);
    await page.mouse.move(at.x, at.y);
    expect((await canvas.screenshot()).equals(quiet)).toBe(false);
  }).toPass({ timeout: 15_000 });
  return async () => page.mouse.click(at.x, at.y);
}

test.describe('the toolbar', () => {
  test('has an icon for each action, no word, no "..." menu and no link setting (3, 13)', async ({ page, request }) => {
    needsChrome();
    // Wide enough for the panel to keep its default width.
    await page.setViewportSize({ width: 1800, height: 900 });
    const { panel } = await openPanel(page, request);

    for (const name of [
      'Back',
      'Forward',
      'Reload',
      'Open in a window',
      'Pick an element',
      'Inspect',
      'Open in your browser',
      'Cookie profile',
    ]) {
      await expect(panel.getByRole('button', { name, exact: true })).toBeVisible();
    }
    // The external button is an icon: its name is its tooltip, and no word sits beside it.
    const external = panel.getByRole('button', { name: 'Open in your browser' });
    await expect(external).toHaveAttribute('title', 'Open in your browser');
    await expect(external).toHaveText('');
    await expect(panel.getByRole('button', { name: 'Cookie profile' })).toHaveText('');
    await expect(panel.getByRole('button', { name: 'Browser menu' })).toHaveCount(0);
    await expect(panel.getByText('Open links')).toHaveCount(0);
    await expect(panel.getByText('In the external browser')).toHaveCount(0);
    await expect(panel.getByText('External', { exact: true })).toHaveCount(0);

    // With the room, the address field and every button sit on one row.
    const row = async (name: string) => (await panel.getByRole('button', { name, exact: true }).boundingBox())?.y ?? -1;
    const address = (await panel.getByRole('combobox', { name: 'Address' }).boundingBox())?.y ?? -2;
    expect(Math.abs((await row('Open in your browser')) - address)).toBeLessThan(10);
    await shoot(panel.locator('div.border-b').first(), 'toolbar-panel');

    // Clearing the cookies, from the cookie profile menu, still asks first: Cancel sends nothing, Clear does.
    const clearCall = (request: { url(): string; method(): string }) =>
      request.method() === 'POST' && request.url().endsWith('/browser/clear');
    let cleared = 0;
    page.on('request', (call) => {
      if (clearCall(call)) cleared += 1;
    });
    const clearItem = async () => {
      await panel.getByRole('button', { name: 'Cookie profile' }).click();
      await page
        .getByRole('menu', { name: 'Cookie profile' })
        .getByRole('menuitem', { name: "Clear this Session's cookies" })
        .click();
    };
    await clearItem();
    const confirm = page.getByRole('alertdialog', { name: "Clear this Session's cookies?" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    expect(cleared).toBe(0);
    await clearItem();
    const done = page.waitForResponse((response) => clearCall(response.request()));
    await confirm.getByRole('button', { name: 'Clear' }).click();
    expect((await done).status()).toBe(204);
  });

  test('keeps every button in a narrow panel and gives the address field the room that is left (3)', async ({
    page,
    request,
  }) => {
    needsChrome();
    // The narrowest the panel goes.
    await page.addInitScript(() => localStorage.setItem('ops-console:workspace.session-browser-width', '360'));
    const { panel } = await openPanel(page, request);
    const bar = panel.getByRole('combobox', { name: 'Address' });
    const area = await panel.boundingBox();
    if (!area) throw new Error('no panel');
    expect(area.width).toBeLessThan(400);
    for (const name of ['Open in a window', 'Pick an element', 'Inspect', 'Open in your browser', 'Cookie profile']) {
      const box = await panel.getByRole('button', { name, exact: true }).boundingBox();
      expect(box, name).not.toBeNull();
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(area.x + area.width);
    }
    expect((await bar.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(120);
    await shoot(panel.locator('div.border-b').first(), 'toolbar-panel-narrow');
  });

  test('a loopback link in the conversation opens in the panel, with no setting to say otherwise (13)', async ({
    page,
    request,
  }) => {
    needsChrome();
    await page.route(/\/api\/sessions\/[^/]+\/messages$/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const agent = {
        id: 'm1',
        role: 'agent',
        status: 'done',
        parts: [{ kind: 'text', text: `Open [the app](${origin}/) to see it.` }],
        created_at: new Date().toISOString(),
      };
      return route.fulfill({ json: { data: [agent] } });
    });
    const id = await newSession(request);
    await page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);
    await page.getByRole('link', { name: 'the app' }).click();
    await expect(
      page.getByRole('complementary', { name: 'Browser' }).getByRole('tab', { name: /Pick page/ }),
    ).toBeVisible({ timeout: 30_000 });
    expect(page.context().pages()).toHaveLength(1);
  });
});

test.describe('picking an element', () => {
  test('highlights what is under the pointer, adds a chip with the crop to the message and does not click the page (pick)', async ({
    page,
    request,
  }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    const canvas = panel.locator('canvas');
    const pick = panel.getByRole('button', { name: 'Pick an element' });
    await expect(pick).toHaveAttribute('aria-pressed', 'false');

    // Chrome draws the outline into the page, and the frames carry it to the canvas.
    const click = await pickAt(page, panel, 100, 60);
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    await shoot(panel, 'pick-mode-highlight');
    await shoot(panel.locator('div.border-b').first(), 'toolbar-pick-on');

    await click();
    const chips = page.getByRole('list', { name: 'Picked elements' });
    await expect(chips.getByText('button#sign-in: Sign in')).toBeVisible({ timeout: 15_000 });
    await expect(chips.locator('img')).toBeVisible();
    // Pick mode stays on, and the page saw no click: its title follows the page within two seconds.
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(2500);
    await expect(panel.getByRole('tab', { name: 'Pick page' })).toBeVisible();

    // A second pick without pressing the arrow again makes a second chip.
    await (await pickAt(page, panel, 40, 210, false))();
    await expect(chips.getByText('a#docs: Read the docs')).toBeVisible({ timeout: 15_000 });
    await expect(chips.getByRole('listitem')).toHaveCount(2);
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    await shoot(
      page.getByRole('textbox', { name: 'Message' }).locator('xpath=ancestor::div[contains(@class,"rounded-3xl")]'),
      'composer-chip',
    );

    // Clicking the message box turns pick mode off, and the page takes clicks again.
    await page.getByRole('textbox', { name: 'Message' }).click();
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    await chips.getByRole('button', { name: 'Remove a#docs: Read the docs' }).click();
    await expect(chips.getByRole('listitem')).toHaveCount(1);
    const button = await onPage(canvas, 100, 60);
    await expect(async () => {
      await page.mouse.click(button.x, button.y);
      await expect(panel.getByRole('tab', { name: 'clicked' })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
  });

  test('the arrow toggles pick mode, and the page takes clicks while it is off (pick)', async ({ page, request }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    const pick = panel.getByRole('button', { name: 'Pick an element' });
    await pick.click();
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    await pick.click();
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    // Pressed twice: nothing is armed, so a hover draws no outline and a click reaches the page.
    const canvas = panel.locator('canvas');
    const button = await onPage(canvas, 100, 60);
    await expect(async () => {
      await page.mouse.click(button.x, button.y);
      await expect(panel.getByRole('tab', { name: 'clicked' })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByRole('list', { name: 'Picked elements' })).toHaveCount(0);
  });

  test('sends the element in a delimited block with its crop attached, and nothing the operator typed into the page (pick)', async ({
    page,
    request,
  }) => {
    needsChrome();
    const sent: string[] = [];
    await page.route(/\/api\/sessions\/[^/]+\/messages$/, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      sent.push((route.request().postDataJSON() as { text: string }).text);
      return route.fulfill({ status: 201, json: { data: { message_id: 'sent' } } });
    });
    const { panel } = await openPanel(page, request);
    await (await pickAt(page, panel, 100, 60))();
    const chips = page.getByRole('list', { name: 'Picked elements' });
    await expect(chips.getByText('button#sign-in: Sign in')).toBeVisible({ timeout: 15_000 });

    // The password field is picked too: its chip has no image, and no value is anywhere.
    await (await pickAt(page, panel, 100, 150, false))();
    await expect(chips.getByRole('listitem')).toHaveCount(2, { timeout: 15_000 });
    await expect(chips.getByRole('listitem').nth(1).locator('img')).toHaveCount(0);

    const message = page.getByRole('textbox', { name: 'Message' });
    await message.fill('make this button blue');
    // The crop is uploaded before Send.
    await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled({ timeout: 15_000 });
    await message.press('Enter');
    await expect.poll(() => sent.length).toBe(1);

    const text = sent[0] ?? '';
    expect(text).toMatch(
      /^make this button blue\n\n<picked-element page="http:\/\/127\.0\.0\.1:\d+\/" selector="#sign-in" image="button#sign-in: Sign in\.jpg">/,
    );
    expect(text).toContain('text: Sign in');
    expect(text).toContain('<button id="sign-in"');
    expect(text).toContain('background-color: rgb(230, 230, 240)');
    expect(text).toContain('</picked-element>');
    expect(text).toContain('selector="#pw"');
    // The file's absolute path on this OS: `/…` on macOS and Linux, `C:\…` on Windows.
    expect(text).toMatch(
      /Attached files \(open each with the Read tool\):\n- button#sign-in: Sign in\.jpg: (\/|[A-Z]:\\)/,
    );
    expect(text).not.toContain('hunter2');
    // Sent: the chips are gone.
    await expect(chips).toHaveCount(0);
  });

  test('Escape leaves pick mode, and the page takes clicks again (pick)', async ({ page, request }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    const canvas = panel.locator('canvas');
    const pick = panel.getByRole('button', { name: 'Pick an element' });
    await pick.click();
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    const button = await onPage(canvas, 100, 60);
    await page.mouse.move(button.x, button.y);
    await page.keyboard.press('Escape');
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('list', { name: 'Picked elements' })).toHaveCount(0);

    await expect(async () => {
      await page.mouse.click(button.x, button.y);
      await expect(panel.getByRole('tab', { name: 'clicked' })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
  });

  test("a tab's own window picks too, and the element lands in the console's message box (pick)", async ({
    page,
    request,
  }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      panel.getByRole('button', { name: 'Open in a window' }).click(),
    ]);
    const canvas = popup.locator('canvas');
    await expect(canvas).toBeVisible();
    await shoot(popup.locator('div.border-b').first(), 'toolbar-window');

    const pick = popup.getByRole('button', { name: 'Pick an element' });
    await pick.click();
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    const button = await onPage(canvas, 100, 60);
    await popup.mouse.move(button.x, button.y);
    await popup.mouse.click(button.x, button.y);
    await expect(popup.getByRole('status').filter({ hasText: 'Added to the message box in the console.' })).toBeVisible(
      {
        timeout: 15_000,
      },
    );
    // The window's pick mode stays on until the arrow, Escape, or the console's message box takes the focus.
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('list', { name: 'Picked elements' }).getByText('button#sign-in: Sign in')).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole('textbox', { name: 'Message' }).click();
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    // The window has the icons and no menu.
    await expect(popup.getByRole('button', { name: 'Open in your browser' })).toBeVisible();
    await expect(popup.getByRole('button', { name: 'Browser menu' })).toHaveCount(0);
  });
});

// Every size the page canvas takes, kept by the page itself: a frame that is not the page's own, drawn for a moment,
// shows here whether or not anything was on screen long enough to see.
type Sized = { __canvasSizes: string[] };
async function watchCanvasSizes(page: Page) {
  await page.context().addInitScript(() => {
    const sizes: string[] = [];
    (window as unknown as Sized).__canvasSizes = sizes;
    for (const side of ['width', 'height'] as const) {
      const own = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, side);
      if (!own?.set) continue;
      const set = own.set;
      Object.defineProperty(HTMLCanvasElement.prototype, side, {
        ...own,
        set(this: HTMLCanvasElement, value: number) {
          set.call(this, value);
          // The painter sets the width, then the height: the size is whole after the height.
          if (side === 'height') sizes.push(`${this.width}x${this.height}`);
        },
      });
    }
  });
}
const forgetSizes = (page: Page) => page.evaluate(() => ((window as unknown as Sized).__canvasSizes.length = 0));
const sizesSince = (page: Page) => page.evaluate(() => [...new Set((window as unknown as Sized).__canvasSizes)]);
/**
 * The sizes the canvas took that are not `steady`: none, when only the page's own frames were drawn. Chrome rounds a
 * frame a pixel or two short of the stage now and then (1106 for 1108); a crop or a stale frame is far from it.
 */
const strays = async (page: Page, steady: string) => {
  const [w = 0, h = 0] = steady.split('x').map(Number);
  const near = (got: number, want: number) => Math.abs(got - want) <= Math.max(3, want * 0.01);
  return (await sizesSince(page)).filter((size) => {
    const [gw = 0, gh = 0] = size.split('x').map(Number);
    return !(near(gw, w) && near(gh, h));
  });
};

function needsDevtools(): void {
  if (existsSync(path.join(import.meta.dirname, '../public/devtools-frontend/PIN'))) return;
  // On Windows CI the build is restored from the Linux job's cache when there is one; the global setup says when not.
  if (process.env.CI && !process.env.OC_E2E_NO_DEVTOOLS)
    throw new Error('DevTools are not built: run pnpm devtools-frontend.');
  test.skip(true, 'needs pnpm devtools-frontend');
}

/** The canvas holds the frame's own pixels: the stage's CSS size times the screen's pixel ratio. */
const steadySize = (canvas: Locator) =>
  canvas.evaluate((node: HTMLCanvasElement) => `${node.clientWidth * 2}x${node.clientHeight * 2}`);

test.describe('the streamed page after picks, on a Retina screen', () => {
  test.use({ deviceScaleFactor: 2 });

  test('eight picks in a row leave the page at its own size, and Escape takes the outline away (pick)', async ({
    page,
    request,
  }) => {
    needsChrome();
    await watchCanvasSizes(page);
    const { panel } = await openPanel(page, request);
    const canvas = panel.locator('canvas');
    // The settled page, before any pick.
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);
    const steady = await steadySize(canvas);
    const baseline = await canvas.screenshot();
    await forgetSizes(page);

    const points: [number, number][] = [
      [100, 60],
      [100, 150],
      [40, 210],
      [100, 60],
      [100, 150],
      [40, 210],
      [100, 60],
      [100, 150],
    ];
    let first = true;
    for (const [x, y] of points) {
      await (await pickAt(page, panel, x, y, first))();
      first = false;
    }
    await expect(page.getByRole('list', { name: 'Picked elements' }).getByRole('listitem')).toHaveCount(8, {
      timeout: 15_000,
    });
    await shoot(panel, 'eight-picks-page');
    // Only the page's own size was ever drawn.
    expect(await strays(page, steady)).toEqual([]);

    // The outline is under the pointer; Escape takes it, and the page is what it was.
    const over = await onPage(canvas, 100, 60);
    await page.mouse.move(over.x + 2, over.y);
    await page.mouse.move(over.x, over.y);
    await expect.poll(async () => (await canvas.screenshot()).equals(baseline), { timeout: 15_000 }).toBe(false);
    await page.keyboard.press('Escape');
    await expect(panel.getByRole('button', { name: 'Pick an element' })).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await canvas.screenshot()).equals(baseline), { timeout: 15_000 }).toBe(true);
    expect(await strays(page, steady)).toEqual([]);
  });

  test('turning pick mode on and off ten times leaves nothing on the page (pick)', async ({ page, request }) => {
    needsChrome();
    await watchCanvasSizes(page);
    const { panel } = await openPanel(page, request);
    const canvas = panel.locator('canvas');
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);
    const baseline = await canvas.screenshot();
    const steady = await steadySize(canvas);
    await forgetSizes(page);
    const pick = panel.getByRole('button', { name: 'Pick an element' });
    const over = await onPage(canvas, 100, 60);
    for (let n = 0; n < 10; n++) {
      await pick.click();
      await page.mouse.move(over.x + (n % 2), over.y);
      await pick.click();
    }
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(async () => (await canvas.screenshot()).equals(baseline), { timeout: 15_000 }).toBe(true);
    expect(await strays(page, steady)).toEqual([]);
    // A click reaches the page again.
    await expect(async () => {
      await page.mouse.click(over.x, over.y);
      await expect(panel.getByRole('tab', { name: 'clicked' })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
  });

  test('switching tabs right after picks draws each tab at its own size, and the mode belongs to the tab (pick)', async ({
    page,
    request,
  }) => {
    needsChrome();
    await watchCanvasSizes(page);
    const { panel } = await openPanel(page, request);
    await panel.getByRole('button', { name: 'New tab' }).click();
    // The address goes to the new tab once it is the one shown: typed sooner, a slow machine sends it to the old one.
    await expect(panel.getByRole('tab', { name: /New tab/ })).toHaveAttribute('aria-selected', 'true');
    await panel.getByRole('combobox', { name: 'Address' }).fill(`${origin}/dash`);
    await panel.getByRole('combobox', { name: 'Address' }).press('Enter');
    await expect(panel.getByRole('tab', { name: /Dashboard/ })).toBeVisible({ timeout: 30_000 });
    const canvas = panel.locator('canvas');
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);
    const steady = await steadySize(canvas);

    await panel.getByRole('tab', { name: /Pick page/ }).click();
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);
    await forgetSizes(page);
    await (await pickAt(page, panel, 100, 60))();
    await (await pickAt(page, panel, 100, 150, false))();
    // Straight to the other tab, with a crop just taken.
    await panel.getByRole('tab', { name: /Dashboard/ }).click();
    const pick = panel.getByRole('button', { name: 'Pick an element' });
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);
    // The Dashboard picks too, and its chip comes after the first tab's two.
    await (await pickAt(page, panel, 40, 210))();
    await expect(page.getByRole('list', { name: 'Picked elements' }).getByRole('listitem')).toHaveCount(3, {
      timeout: 15_000,
    });
    await panel.getByRole('tab', { name: /Pick page/ }).click();
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    expect(await strays(page, steady)).toEqual([]);
  });

  test('a reload while picking keeps the mode on and keeps picking on the reloaded page (pick)', async ({
    page,
    request,
  }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    const canvas = panel.locator('canvas');
    await (await pickAt(page, panel, 100, 60))();
    await panel.getByRole('button', { name: 'Reload' }).click();
    await expect(panel.getByRole('button', { name: 'Pick an element' })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);
    await (await pickAt(page, panel, 40, 210, false))();
    await expect(page.getByRole('list', { name: 'Picked elements' }).getByRole('listitem')).toHaveCount(2, {
      timeout: 15_000,
    });
  });

  test('DevTools docked and closed while picking, and the panel resized, keep the page at its size (pick)', async ({
    page,
    request,
  }) => {
    needsChrome();
    needsDevtools();
    // Tall enough that the page above docked DevTools still shows the password field the second pick takes.
    await page.setViewportSize({ width: 1280, height: 900 });
    await watchCanvasSizes(page);
    const { panel } = await openPanel(page, request);
    const canvas = panel.locator('canvas');
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);
    await (await pickAt(page, panel, 100, 60))();

    await panel.getByRole('button', { name: 'Inspect' }).click();
    await expect(
      panel.getByRole('region', { name: 'DevTools' }).or(panel.getByLabel('DevTools')).first(),
    ).toBeVisible();
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);
    await forgetSizes(page);
    await (await pickAt(page, panel, 100, 150, false))();
    await panel.getByRole('button', { name: 'Close DevTools' }).click();
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);

    // The splitter between the conversation and the panel, by keyboard, with the mode still on.
    await page.getByRole('separator', { name: 'Resize the browser' }).focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => drawnAtStageSize(canvas)).toBe(true);
    await expect(panel.getByRole('button', { name: 'Pick an element' })).toHaveAttribute('aria-pressed', 'true');
    await forgetSizes(page);
    await (await pickAt(page, panel, 40, 210, false))();
    const settled = await steadySize(canvas);
    expect(await strays(page, settled)).toEqual([]);
    await expect(page.getByRole('list', { name: 'Picked elements' }).getByRole('listitem')).toHaveCount(3, {
      timeout: 15_000,
    });
  });
});
