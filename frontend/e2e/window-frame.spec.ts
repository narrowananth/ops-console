import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

/** The page as the Desktop app's main window shows it on `os`, or in a browser tab for null. */
async function open(page: Page, os: 'darwin' | 'win32' | null, path = '/activity') {
  if (os)
    await page.addInitScript((windowBar) => {
      (window as unknown as { opsConsoleDesktop: unknown }).opsConsoleDesktop = {
        onOpen: () => () => undefined,
        signIn: () => undefined,
        windowBar,
        setWindowBarTheme: () => undefined,
      };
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

test('a browser tab keeps the page as it was', async ({ page }) => {
  await open(page, null);
  await expect(page.locator('html')).not.toHaveAttribute('data-window-bar', /./);
});
