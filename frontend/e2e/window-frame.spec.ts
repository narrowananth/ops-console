import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

/**
 * The page as the Desktop app's main window shows it on `os`, or in a browser tab for null. `setFullScreen(true)` in the
 * page is the window going to full screen.
 */
async function open(page: Page, os: 'darwin' | 'win32' | null, path = '/activity') {
  if (os)
    await page.addInitScript((windowBar) => {
      const listeners = new Set<(on: boolean) => void>();
      Object.assign(window, {
        setFullScreen: (on: boolean) => {
          for (const listener of listeners) listener(on);
        },
        opsConsoleDesktop: {
          onOpen: () => () => undefined,
          signIn: () => undefined,
          windowBar,
          setWindowBarTheme: () => undefined,
          onFullScreen: (listener: (on: boolean) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
      });
    }, os);
  await page.goto(`${daemon.url}${path}#token=${daemon.token}`);
  await expect(page.locator('[data-slot="sidebar"]')).toBeVisible();
}

const dragged = (page: Page, x: number, y: number) =>
  page.evaluate(
    ([left, top]) => {
      for (let at = document.elementFromPoint(left ?? 0, top ?? 0); at; at = at.parentElement) {
        const region =
          getComputedStyle(at).getPropertyValue('-webkit-app-region') ||
          getComputedStyle(at).getPropertyValue('app-region');
        if (region === 'drag' || region === 'no-drag') return region;
      }
      return 'none';
    },
    [x, y],
  );

test('the desktop window has no title strip: the sidebar and the page start at its top', async ({ page }) => {
  await open(page, 'darwin');
  const sidebar = await page.locator('[data-slot="sidebar"]').boundingBox();
  const main = await page.getByRole('main').boundingBox();
  expect(sidebar?.y).toBe(0);
  expect(main?.y).toBe(0);
  await expect(page.locator('html')).toHaveAttribute('data-window-bar', 'darwin');
});

test('on a Mac nothing sits under the traffic lights, with the sidebar open or as icons', async ({ page }) => {
  await open(page, 'darwin');
  const underLights = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('a, button')]
        .filter((one) => {
          const box = one.getBoundingClientRect();
          return (
            box.width > 0 &&
            box.left < 76 &&
            box.top < 34 &&
            box.bottom > 6 &&
            getComputedStyle(one).visibility !== 'hidden'
          );
        })
        .map((one) => one.getAttribute('aria-label') ?? one.textContent),
    );
  expect(await underLights()).toEqual([]);
  expect(await dragged(page, 100, 6)).toBe('drag');
  await page.keyboard.press('ControlOrMeta+b');
  await page.waitForTimeout(400);
  expect(await underLights()).toEqual([]);
});

/** Where the sidebar's logo, icons and names sit: each icon's centre and size, each name's left edge, each row's box. */
const sidebarRows = (page: Page) =>
  page.evaluate(() => {
    const sidebar = document.querySelector('[data-slot="sidebar"]');
    if (!sidebar) throw new Error('no sidebar');
    const left = sidebar.getBoundingClientRect().left;
    const logo = sidebar.querySelector('[aria-label="Ops Console logo"]')?.getBoundingClientRect();
    if (!logo) throw new Error('no logo');
    const rows = [
      ...sidebar.querySelectorAll('[data-slot="sidebar-row"], [aria-label="New Session"], [aria-label="Search"]'),
    ];
    return {
      width: sidebar.getBoundingClientRect().width,
      logo: { centre: logo.left + logo.width / 2 - left, top: logo.top, width: logo.width, height: logo.height },
      name: sidebar.querySelector('[data-slot="sidebar-name"]')?.getBoundingClientRect().left ?? null,
      rows: rows.map((row) => {
        const box = row.getBoundingClientRect();
        const icon = row.querySelector('svg')?.getBoundingClientRect();
        const label = [...row.querySelectorAll('span')].find(
          (one) => one.children.length === 0 && (one.textContent ?? '').length > 2 && !one.ariaHidden,
        );
        return {
          row: row.getAttribute('aria-label') ?? row.textContent,
          width: box.width,
          height: box.height,
          centre: box.left + box.width / 2 - left,
          icon: icon ? { centre: icon.left + icon.width / 2 - left, width: icon.width } : null,
          label: label ? label.getBoundingClientRect().left - left : null,
        };
      }),
    };
  });

for (const os of ['darwin', 'win32', null] as const)
  test(`the sidebar's logo, icons and names share two columns, and as icons every tile is one size (${os ?? 'browser'})`, async ({
    page,
  }) => {
    await open(page, os);
    const wide = await sidebarRows(page);
    expect(wide.rows.length).toBeGreaterThanOrEqual(9);
    for (const row of wide.rows) {
      expect(row.height, `${row.row} height`).toBe(36);
      expect(row.icon?.width, `${row.row} icon`).toBe(18);
      expect(Math.abs((row.icon?.centre ?? 0) - wide.logo.centre), `${row.row} icon column`).toBeLessThanOrEqual(0.5);
      expect(Math.abs((row.label ?? 0) - (wide.name ?? 0)), `${row.row} name column`).toBeLessThanOrEqual(0.5);
    }

    await page.keyboard.press('ControlOrMeta+b');
    await expect.poll(async () => (await sidebarRows(page)).width).toBeLessThan(100);
    const narrow = await sidebarRows(page);
    expect([narrow.logo.width, narrow.logo.height]).toEqual([36, 36]);
    for (const row of narrow.rows) {
      expect([row.width, row.height], `${row.row} tile`).toEqual([36, 36]);
      expect(row.icon?.width, `${row.row} icon`).toBe(18);
      expect(Math.abs(row.centre - narrow.logo.centre), `${row.row} centre`).toBeLessThanOrEqual(0.5);
    }
  });

test('on a Mac the logo sits under the traffic lights, and moves up to the browser’s place in full screen', async ({
  page,
}) => {
  await open(page, 'darwin');
  const fullScreen = (on: boolean) =>
    page.evaluate((to) => (window as unknown as { setFullScreen: (on: boolean) => void }).setFullScreen(to), on);
  const before = await sidebarRows(page);
  expect(before.logo.top).toBeGreaterThanOrEqual(40);

  await fullScreen(true);
  await expect.poll(async () => (await sidebarRows(page)).logo.top).toBeLessThan(40);
  const full = await sidebarRows(page);
  expect(full.logo.centre).toBe(before.logo.centre);
  expect(full.name).toBe(before.name);

  await fullScreen(false);
  await expect.poll(async () => (await sidebarRows(page)).logo.top).toBe(before.logo.top);
});

test('on Windows the page keeps its buttons clear of the window buttons', async ({ page }) => {
  await open(page, 'win32');
  const width = page.viewportSize()?.width ?? 0;
  const under = await page.evaluate(
    (right) =>
      [...document.querySelectorAll('a, button')]
        .filter((one) => {
          const box = one.getBoundingClientRect();
          return box.width > 0 && box.right > right - 138 && box.top < 34;
        })
        .map((one) => one.getAttribute('aria-label') ?? one.textContent),
    width,
  );
  expect(under).toEqual([]);
});

/** The page's top row: its box, the line under it, where its title starts and how far its last button ends from the right. */
const topRow = (page: Page) =>
  page.getByRole('main').evaluate((main) => {
    const row = main.querySelector('header');
    const title = row?.querySelector('h1, h2')?.getBoundingClientRect();
    const button = [...(row?.querySelectorAll('button') ?? [])].at(-1)?.getBoundingClientRect();
    if (!row || !title) throw new Error('no top row');
    const box = row.getBoundingClientRect();
    return {
      top: box.top,
      height: box.height,
      line: getComputedStyle(row).borderBottomWidth,
      title: title.left - main.getBoundingClientRect().left,
      titleCentre: title.top + title.height / 2,
      buttonEnd: button ? window.innerWidth - button.right : null,
    };
  });

test('on Windows every page has the same top row, its line under the window buttons and not behind them', async ({
  page,
}) => {
  for (const path of ['/monitor', '/integrations', '/servers', '/repos', '/skills', '/activity', '/settings']) {
    await open(page, 'win32', path);
    const row = await topRow(page);
    expect({ path, ...row }).toMatchObject({ path, top: 0, height: 41, line: '1px', title: 24 });
  }
});

/** The window's own answer to where its title bar area ends, `buttons` px from the right. */
const windowButtons = (page: Page, buttons: number) =>
  page.addInitScript((width) => {
    Object.defineProperty(navigator, 'windowControlsOverlay', {
      value: {
        getTitlebarAreaRect: () => new DOMRect(0, 0, window.innerWidth - width, 40),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
    });
  }, buttons);

for (const [says, room] of [
  [103, 140],
  [180, 180],
] as const)
  test(`on Windows a Session's buttons end before the window buttons when the window says ${says} px`, async ({
    page,
    request,
  }) => {
    const headers = { authorization: `Bearer ${daemon.token}` };
    const made = await request.post(`${daemon.url}/api/sessions`, { headers, data: { kind: 'anonymous' } });
    const { id } = (await made.json()).data as { id: string };
    await windowButtons(page, says);
    await open(page, 'win32', `/sessions?session=${id}`);
    await expect(page.getByRole('button', { name: 'Session', exact: true })).toBeVisible();
    const row = await topRow(page);
    expect(row).toMatchObject({ top: 0, height: 41, line: '1px' });
    expect(row.buttonEnd).toBeGreaterThanOrEqual(room);
    const list = await page.getByRole('heading', { name: 'Sessions', exact: true }).last().boundingBox();
    expect(Math.abs((list?.y ?? 0) + (list?.height ?? 0) / 2 - row.titleCentre)).toBeLessThanOrEqual(1);
    await request.delete(`${daemon.url}/api/sessions/${id}`, { headers });
  });

test('a browser tab keeps the page as it was', async ({ page }) => {
  await open(page, null);
  await expect(page.locator('html')).not.toHaveAttribute('data-window-bar', /./);
});
