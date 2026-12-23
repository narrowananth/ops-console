import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type APIRequestContext, expect, type Locator, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string; chrome: boolean } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const auth = { Authorization: `Bearer ${daemon.token}` };
const api = (path: string) => `${daemon.url}/api${path}`;

// Each test drives a real headless Chrome, which takes its time to start on a slow runner.
test.beforeEach(() => {
  test.slow();
});

function needsChrome(): void {
  if (daemon.chrome) return;
  if (process.env.CI) throw new Error('No Google Chrome found: set OPS_CONSOLE_CHROME_PATH or install it.');
  test.skip(true, 'needs Google Chrome');
}

/**
 * A page with words to find, a select, and buttons that raise a prompt, a confirm and an alert. Each answer lands in the
 * title, which the tab strip shows. Everything sits at a fixed place, so a click on the drawn page hits it.
 */
const PAGE = `<!doctype html><title>Preview page</title><style>
body { margin: 0; font: 16px sans-serif; background: rgb(250, 250, 252) }
button, select { position: fixed; left: 20px; width: 200px; height: 40px; font-size: 16px }
#ask { top: 20px } #check { top: 70px } #say { top: 120px } #fruit { top: 170px }
#words { position: fixed; left: 20px; top: 240px }
</style>
<button id="ask" onclick="document.title = 'name ' + prompt('Your name?', 'Ann')">Ask</button>
<button id="check" onclick="document.title = 'sure ' + confirm('Sure?')">Check</button>
<button id="say" onclick="alert('Saved'); document.title = 'said'">Say</button>
<select id="fruit" onchange="document.title = 'fruit ' + this.value">
  <option value="apple">Apple</option>
  <optgroup label="Stone fruit"><option value="cherry">Cherry</option><option value="plum">Plum</option></optgroup>
</select>
<p id="words">apple Apple apple banana</p>`;

let dev: Server;
let origin: string;
test.beforeAll(async () => {
  dev = createServer((req, res) => {
    const title = req.url === '/dash' ? 'Dashboard' : 'Preview page';
    res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE.replace('Preview page', title));
  });
  await new Promise<void>((resolve) => dev.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(dev.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  dev.closeAllConnections();
  await new Promise((resolve) => dev.close(resolve));
});

// Other specs count the daemon's Sessions and profiles, so each one made here is deleted.
const made: string[] = [];
const profiles: string[] = [];
test.afterEach(async ({ request }) => {
  for (const id of made.splice(0)) await request.delete(api(`/sessions/${id}`), { headers: auth });
  for (const id of profiles.splice(0)) await request.delete(api(`/browser/profiles/${id}`), { headers: auth });
});

async function newSession(request: APIRequestContext): Promise<string> {
  const response = await request.post(api('/sessions'), { headers: auth, data: { kind: 'anonymous' } });
  const id = ((await response.json()) as { data: { id: string } }).data.id;
  made.push(id);
  return id;
}

type TabState = { id: string; title: string; zoom: number; viewport: { width: number | null; height: number | null } };
async function tabs(request: APIRequestContext, id: string): Promise<{ tabs: TabState[]; profile: string }> {
  const response = await request.get(api(`/sessions/${id}/browser`), { headers: auth });
  return ((await response.json()) as { data: { tabs: TabState[]; profile: string } }).data;
}

const browserButton = (page: Page) => page.getByRole('button', { name: /^Browser( :\d+)?$/ });

/** The canvas holds its stage's pixels: the page was drawn at the viewer's size, so a click maps to the right place. */
const drawnAtStageSize = (canvas: Locator) =>
  canvas.evaluate((node: HTMLCanvasElement) => {
    const near = (got: number, want: number) => Math.abs(got - want) <= Math.max(2, want * 0.01);
    return (
      near(node.width, node.clientWidth * devicePixelRatio) && near(node.height, node.clientHeight * devicePixelRatio)
    );
  });

async function openPanel(page: Page, request: APIRequestContext, address = origin) {
  const id = await newSession(request);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);
  await browserButton(page).click();
  const panel = page.getByRole('complementary', { name: 'Browser' });
  await go(panel, address);
  await expect(panel.locator('canvas')).toBeVisible();
  await expect.poll(() => drawnAtStageSize(panel.locator('canvas')), { timeout: 30_000 }).toBe(true);
  return { id, panel };
}

async function go(panel: Locator, address: string) {
  const field = panel.getByRole('combobox', { name: 'Address' });
  await field.fill(address);
  await field.press('Enter');
  await expect(panel.getByRole('tab', { name: address.endsWith('/dash') ? /Dashboard/ : /Preview page/ })).toBeVisible({
    timeout: 30_000,
  });
}

/** Clicks the drawn page at a point in the page's own coordinates (Fill draws it 1:1). */
async function clickPage(page: Page, panel: Locator, x: number, y: number) {
  const box = await panel.locator('canvas').boundingBox();
  if (!box) throw new Error('the page is not drawn');
  await page.mouse.click(box.x + x, box.y + y);
}

/** Puts the keyboard on the page, as a click there does, without clicking anything on it. */
async function focusPage(page: Page, panel: Locator) {
  await clickPage(page, panel, 500, 400);
  await expect(panel.getByRole('textbox', { name: /\(keyboard input\)$/ })).toBeFocused();
}

const titled = (panel: Locator, title: string | RegExp) =>
  expect(panel.getByRole('tab', { name: title })).toBeVisible();

test.describe('zoom', () => {
  test('the keys zoom the page, the indicator and the toolbar show it, and the Device menu steps it', async ({
    page,
    request,
  }) => {
    needsChrome();
    const { id, panel } = await openPanel(page, request);
    await focusPage(page, panel);

    await page.keyboard.press('ControlOrMeta+=');
    const reset = panel.getByRole('button', { name: 'Zoom 110%: reset to 100%' });
    await expect(reset).toBeVisible();
    await expect(panel.getByRole('status', { name: 'Zoom' })).toHaveText('110%');
    await expect.poll(async () => (await tabs(request, id)).tabs[0]?.zoom).toBe(1.1);

    await page.keyboard.press('ControlOrMeta+-');
    await page.keyboard.press('ControlOrMeta+-');
    await expect(panel.getByRole('button', { name: 'Zoom 90%: reset to 100%' })).toBeVisible();

    await panel.getByRole('button', { name: 'Device' }).click();
    const menu = page.getByRole('menu', { name: 'Device' });
    await menu.getByRole('menuitem', { name: 'Zoom in' }).click();
    await expect(menu.getByRole('menuitem', { name: 'Zoom 100%: reset to 100%' })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Zoom in' }).click();
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Zoom 110%: reset to 100%' }).click();
    await expect(panel.getByRole('button', { name: /^Zoom \d+%: reset/ })).toHaveCount(0);
    await expect.poll(async () => (await tabs(request, id)).tabs[0]?.zoom).toBe(1);
  });
});

test.describe('find in the page', () => {
  test('counts the matches, steps through them, matches case and closes', async ({ page, request }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    await focusPage(page, panel);
    await page.keyboard.press('ControlOrMeta+f');
    const bar = panel.getByRole('search', { name: 'Find in the page' });
    const field = bar.getByRole('searchbox', { name: 'Find in the page' });
    await expect(field).toBeFocused();
    await field.fill('apple');
    await expect(bar.getByText('1/3')).toBeVisible();
    await field.press('Enter');
    await expect(bar.getByText('2/3')).toBeVisible();
    await field.press('Shift+Enter');
    await expect(bar.getByText('1/3')).toBeVisible();
    await bar.getByRole('button', { name: 'Match case' }).click();
    await expect(bar.getByText('1/2')).toBeVisible();
    await field.fill('kiwi');
    await expect(bar.getByText('0/0')).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Next match' })).toBeDisabled();
    await field.press('Escape');
    await expect(bar).toHaveCount(0);
  });
});

test.describe('address history', () => {
  test('suggests pages seen before, with the search row for words, and a blank tab lists them', async ({
    page,
    request,
  }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    await go(panel, `${origin}/dash`);

    const field = panel.getByRole('combobox', { name: 'Address' });
    await field.fill('127.0.0.1');
    const list = panel.getByRole('listbox', { name: 'Suggestions' });
    await expect(list.getByRole('option', { name: /Preview page/ })).toBeVisible();
    await field.press('ArrowDown');
    await expect(list.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await list.getByRole('option', { name: /Preview page/ }).click();
    // The page opens in a new tab, whose address field starts from its own address.
    await expect(panel.getByRole('tab')).toHaveCount(3);
    await expect(panel.getByRole('tab', { name: /Preview page/, selected: true })).toBeVisible();

    await field.fill('release notes');
    await expect(list.getByRole('option', { name: 'Search for release notes' })).toBeVisible();
    await field.press('Escape');
    await expect(list).toHaveCount(0);

    // A blank tab shows the pages seen, newest first; × takes one out of the history.
    await panel.getByRole('button', { name: 'New tab' }).click();
    const recent = panel.getByRole('list', { name: 'Recent pages' });
    await expect(recent.getByText('Dashboard')).toBeVisible();
    await recent.getByRole('button', { name: /^Remove Dashboard from the history$/ }).click();
    await expect(recent.getByText('Dashboard')).toHaveCount(0);
  });
});

test.describe('screenshot markup', () => {
  test('draws a box, undoes it, and adds the marked-up picture to the message', async ({ page, request }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    await panel.getByRole('button', { name: 'Screenshot' }).click();
    const markup = page.getByRole('dialog', { name: 'Mark up the screenshot' });
    const surface = markup.getByRole('img', { name: 'Marks' });
    await expect(surface).toBeVisible({ timeout: 15_000 });

    await markup.getByRole('radio', { name: 'Box' }).click();
    await expect(markup.getByRole('radio', { name: 'Box' })).toHaveAttribute('aria-checked', 'true');
    await markup.getByRole('radio', { name: 'Blue' }).click();
    const box = await surface.boundingBox();
    if (!box) throw new Error('no drawing surface');
    const drag = async () => {
      await page.mouse.move(box.x + 40, box.y + 40);
      await page.mouse.down();
      await page.mouse.move(box.x + 160, box.y + 120, { steps: 5 });
      await page.mouse.up();
    };
    await drag();
    await expect(surface.locator('rect')).toHaveCount(1);
    await markup.getByRole('button', { name: 'Undo' }).click();
    await expect(surface.locator('rect')).toHaveCount(0);
    await drag();
    await expect(surface.locator('rect')).toHaveAttribute('stroke', '#3b82f6');

    await markup.getByRole('button', { name: 'Add to message' }).click();
    await expect(markup).toHaveCount(0);
    await expect(page.getByRole('group', { name: /^Attached file screenshot-.*\.png$/ })).toBeVisible();
  });
});

test.describe('recording', () => {
  test('records the tab from the toolbar and saves the video to the Output files', async ({ page, request }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    await panel.getByRole('button', { name: 'Record', exact: true }).click();
    const stop = panel.getByRole('button', { name: 'Stop recording' });
    await expect(stop).toBeVisible({ timeout: 15_000 });
    await expect(stop).toHaveText(/^[1-9]\d*s$/, { timeout: 15_000 });
    await stop.click();
    await expect(panel.getByText(/^Saved recording-.*\.webm to the Output files\.$/)).toBeVisible({ timeout: 30_000 });
    await expect(panel.getByRole('button', { name: 'Record', exact: true })).toBeVisible();
  });
});

test.describe('the agent on the page', () => {
  for (const [size, zoom] of [
    ['medium', 0.9],
    ['large', 1],
  ] as const)
    test(`shows the agent's pointer where it acts at display size ${size}`, async ({ page, request }) => {
      needsChrome();
      await page.addInitScript((value) => localStorage.setItem('ops-console-ui-scale', value), size);
      // The page stream passes through, and one agent_cursor message is put in, as the daemon sends for a tool's click.
      const stream: { inject?: () => void } = {};
      await page.routeWebSocket(/\/browser\/[^/?]+(\?|$)/, (socket) => {
        socket.connectToServer();
        stream.inject = () => socket.send(JSON.stringify({ type: 'agent_cursor', x: 120, y: 40, action: 'click' }));
      });
      const { panel } = await openPanel(page, request);
      await expect.poll(() => stream.inject !== undefined).toBe(true);
      stream.inject?.();
      const cursor = panel.locator('[data-agent-cursor="click"]');
      await expect(cursor).toBeVisible();
      await expect(cursor).toContainText('Agent · click');
      const stage = await panel.locator('canvas').boundingBox();
      const at = await cursor.boundingBox();
      if (!stage || !at) throw new Error('nothing drawn');
      expect(Math.abs(at.x - (stage.x + 120 * zoom))).toBeLessThan(4);
      expect(Math.abs(at.y - (stage.y + 40 * zoom))).toBeLessThan(4);
      // It fades once the agent stops.
      await expect(cursor).toHaveCount(0, { timeout: 10_000 });
    });

  test('the mini player shows the tab the agent drives while the panel is closed, and floats it', async ({
    page,
    request,
  }) => {
    needsChrome();
    const id = await newSession(request);
    await request.post(api(`/sessions/${id}/browser/tabs`), { headers: auth, data: { url: origin } });
    await expect.poll(async () => (await tabs(request, id)).tabs[0]?.title, { timeout: 30_000 }).toBe('Preview page');
    // The agent holds the tab: the daemon's list says so, as it does while a browser tool runs.
    await page.route(new RegExp(`/api/sessions/${id}/browser$`), async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { data?: { tabs: { agent_active: boolean }[] } };
      for (const tab of body.data?.tabs ?? []) tab.agent_active = true;
      await route.fulfill({ response, json: body });
    });
    // Picture in picture, as Chrome's Document Picture-in-Picture gives it: a window of its own.
    await page.addInitScript(() => {
      // Chrome has its own, behind a getter on the prototype: a property on the window itself comes first.
      Object.defineProperty(window, 'documentPictureInPicture', {
        configurable: true,
        value: {
          requestWindow: async () => {
            const opened = window.open('about:blank', '_blank', 'popup,width=480,height=320');
            if (!opened) throw new Error('no window');
            return opened;
          },
        },
      });
    });
    // The page stream's tab updates say so too, or they would take the mark away.
    await page.routeWebSocket(/\/browser\/[^/?]+(\?|$)/, (socket) => {
      const server = socket.connectToServer();
      server.onMessage((message) => {
        if (typeof message !== 'string') return socket.send(message);
        const parsed = JSON.parse(message) as { type: string; tab?: { agent_active: boolean } };
        if (parsed.type === 'tab' && parsed.tab) parsed.tab.agent_active = true;
        socket.send(JSON.stringify(parsed));
      });
    });
    await page.goto(`${daemon.url}/sessions?session=${id}#token=${daemon.token}`);

    const player = page.getByRole('region', { name: 'Mini player' });
    await expect(player).toBeVisible({ timeout: 15_000 });
    await expect(player.getByRole('status')).toHaveText('Agent is using this tab');
    await expect(player.getByRole('img', { name: 'Preview page (picture)' })).toBeVisible();

    await player.getByRole('button', { name: 'Hide the mini player' }).click();
    await expect(player).toHaveCount(0);
    await page.reload();
    await expect(player).toBeVisible({ timeout: 15_000 });

    const popup = page.waitForEvent('popup');
    await player.getByRole('button', { name: 'Picture in picture' }).click();
    const pip = await popup;
    await expect(pip.getByRole('img', { name: 'Preview page (picture)' })).toBeVisible();
    // The corner player gives way to the floating window.
    await expect(player).toHaveCount(0);
    await pip.close();
    await expect(player).toBeVisible();

    await player.getByRole('button', { name: 'Open in the Browser panel' }).click();
    await expect(page.getByRole('complementary', { name: 'Browser' })).toBeVisible();
    await expect(player).toHaveCount(0);
    // A list fetch still under way when the test ends would fail on the closed page.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});

test.describe('device size', () => {
  for (const size of ['medium', 'large'])
    test(`a device page's edges resize it, by drag and by the arrow keys, at display size ${size}`, async ({
      page,
      request,
    }) => {
      needsChrome();
      await page.addInitScript((value) => localStorage.setItem('ops-console-ui-scale', value), size);
      const { id, panel } = await openPanel(page, request);
      // Fill has no handles: the panel sets the size.
      await expect(panel.getByRole('separator', { name: "Resize the page's width" })).toHaveCount(0);
      await panel.getByRole('button', { name: 'Device' }).click();
      await page.getByRole('menu', { name: 'Device' }).getByRole('menuitemradio', { name: 'Custom size…' }).click();
      await page.getByRole('spinbutton', { name: 'Width' }).fill('400');
      await page.getByRole('spinbutton', { name: 'Height' }).fill('500');
      await page.getByRole('button', { name: 'Set', exact: true }).click();

      const width = panel.getByRole('separator', { name: "Resize the page's width" });
      await expect(width).toHaveAttribute('aria-valuenow', '400');
      await width.focus();
      await page.keyboard.press('ArrowRight');
      await expect(width).toHaveAttribute('aria-valuenow', '410');
      await page.keyboard.press('Shift+ArrowLeft');
      await expect(width).toHaveAttribute('aria-valuenow', '360');

      const corner = panel.getByRole('separator', { name: 'Resize the page', exact: true });
      const at = await corner.boundingBox();
      const drawn = await panel.locator('canvas').boundingBox();
      if (!at || !drawn) throw new Error('no corner');
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
      await page.mouse.down();
      await page.mouse.move(at.x + at.width / 2 + 30, at.y + at.height / 2 + 20, { steps: 4 });
      // The size shows while the drag goes on.
      await expect(panel.getByRole('status').filter({ hasText: /^\d+×\d+$/ })).toBeVisible();
      await page.mouse.up();
      await expect
        .poll(async () => (await tabs(request, id)).tabs[0]?.viewport.height ?? 0, { timeout: 15_000 })
        .toBeGreaterThan(500);
      // The page is centred, so its edge follows the pointer when it grows twice as far as the drag.
      const height = (await tabs(request, id)).tabs[0]?.viewport.height ?? 0;
      expect(Math.abs(height - (500 + (2 * 20 * 500) / drawn.height))).toBeLessThan(2);
      await expect(width).not.toHaveAttribute('aria-valuenow', '360');
    });
});

test.describe('page dialogs and select menus', () => {
  test("the page's prompt, confirm and alert wait for the panel's answer", async ({ page, request }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);

    await clickPage(page, panel, 120, 40);
    const asks = panel.getByRole('alertdialog', { name: 'The page asks' });
    await expect(asks).toBeVisible({ timeout: 15_000 });
    await expect(asks.getByText('Your name?')).toBeVisible();
    const answer = asks.getByRole('textbox', { name: 'Answer' });
    await expect(answer).toHaveValue('Ann');
    await answer.fill('Bea');
    await asks.getByRole('button', { name: 'OK' }).click();
    await titled(panel, /name Bea/);

    await clickPage(page, panel, 120, 90);
    await expect(asks.getByText('Sure?')).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await titled(panel, /sure false/);

    await clickPage(page, panel, 120, 140);
    const says = panel.getByRole('alertdialog', { name: 'The page says' });
    await expect(says.getByText('Saved')).toBeVisible({ timeout: 15_000 });
    await expect(says.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
    await says.getByRole('button', { name: 'OK' }).click();
    await titled(panel, /said/);
  });

  test("the page's select opens its options in the panel, by click and by keys", async ({ page, request }) => {
    needsChrome();
    const { panel } = await openPanel(page, request);
    await clickPage(page, panel, 120, 190);
    const options = panel.getByRole('listbox', { name: 'Options' });
    await expect(options).toBeVisible({ timeout: 15_000 });
    await expect(options.getByText('Stone fruit')).toBeVisible();
    await expect(options.getByRole('option', { name: 'Apple' })).toHaveAttribute('aria-selected', 'true');
    await options.getByRole('option', { name: 'Plum' }).click();
    await expect(options).toHaveCount(0);
    await titled(panel, /fruit plum/);

    await clickPage(page, panel, 120, 190);
    await expect(options).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await titled(panel, /fruit cherry/);

    // Escape closes it with the choice unchanged.
    await clickPage(page, panel, 120, 190);
    await expect(options).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press('Escape');
    await expect(options).toHaveCount(0);
    await titled(panel, /fruit cherry/);
  });
});

test.describe('cookie profiles', () => {
  test('a Session switches to a new named profile from the toolbar, and Settings › Browser lists it', async ({
    page,
    request,
  }) => {
    needsChrome();
    const { id, panel } = await openPanel(page, request);
    await panel.getByRole('button', { name: 'Cookie profile' }).click();
    const menu = page.getByRole('menu', { name: 'Cookie profile' });
    await expect(menu.getByRole('menuitemradio', { name: "This Session's own" })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await menu.getByRole('menuitem', { name: 'New profile…' }).click();
    await menu.getByRole('textbox', { name: 'Profile name' }).fill('Staging');
    await menu.getByRole('button', { name: 'Add' }).click();
    await expect
      .poll(async () => {
        const listed = (await (await request.get(api('/browser/profiles'), { headers: auth })).json()) as {
          data: { id: string; name: string }[];
        };
        const staging = listed.data.find((one) => one.name === 'Staging');
        if (staging) profiles.push(staging.id);
        return staging !== undefined;
      })
      .toBe(true);

    const confirm = page.getByRole('alertdialog', { name: 'Use Staging?' });
    await expect(confirm).toContainText('shared with every Session that uses it');
    await confirm.getByRole('button', { name: 'Switch' }).click();
    await expect(confirm).toHaveCount(0);
    const state = await tabs(request, id);
    expect(state.profile).toBe(profiles[0]);
    // Switching closed the tabs.
    expect(state.tabs).toHaveLength(0);

    await panel.getByRole('button', { name: 'Cookie profile' }).click();
    await expect(menu.getByRole('menuitemradio', { name: /^Staging/ })).toHaveAttribute('aria-checked', 'true');
    await menu.getByRole('menuitem', { name: 'Manage profiles…' }).click();
    await expect(page).toHaveURL(/\/settings\?tab=browser/);
    await expect(page.getByText('used by 1 Session')).toBeVisible();
  });
});

test.describe('Settings › Browser', () => {
  test('keeps its choices, and adds, renames and deletes a profile', async ({ page, request }) => {
    await page.goto(`${daemon.url}/settings?tab=browser#token=${daemon.token}`);
    const mini = page.getByRole('switch', { name: 'Show the mini player' });
    await expect(mini).toBeVisible();
    const was = await mini.getAttribute('aria-checked');
    await mini.click();
    await expect(mini).not.toHaveAttribute('aria-checked', was ?? '');
    await page.reload();
    await expect(mini).not.toHaveAttribute('aria-checked', was ?? '');
    await mini.click();
    await expect(mini).toHaveAttribute('aria-checked', was ?? '');

    await page.getByRole('textbox', { name: 'New profile name' }).fill('Work');
    await page.getByRole('button', { name: 'Add profile' }).click();
    await expect(page.getByText('0 cookies · used by 0 Sessions')).toBeVisible();
    const listed = (await (await request.get(api('/browser/profiles'), { headers: auth })).json()) as {
      data: { id: string; name: string }[];
    };
    for (const one of listed.data) if (one.name === 'Work') profiles.push(one.id);

    await page.getByRole('button', { name: 'Rename' }).click();
    const rename = page.getByRole('textbox', { name: 'Rename Work' });
    await rename.fill('Work team');
    await rename.press('Enter');
    await expect(page.getByText('Work team', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete Work team?' });
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('Work team', { exact: true })).toHaveCount(0);
  });
});
