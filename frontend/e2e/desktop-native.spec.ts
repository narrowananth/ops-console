import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-03T09:00:00.000Z';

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
const SESSION = fakeSession({ title: 'Fix the tax rounding', created_at: NOW, last_active_at: NOW });

type Fire = { textMenu: (facts: unknown) => void; snapshot: (event: unknown) => void };

/** The Desktop app's bridge with its SnapShot, text-field menu and language parts, recording each call. */
async function desktop(page: Page, registered = true) {
  await page.addInitScript((registered) => {
    const calls: string[] = [];
    let textMenu: ((facts: unknown) => void) | null = null;
    let snapshot: ((event: unknown) => void) | null = null;
    let state = { enabled: true, shortcut: 'Cmd+Shift+Option+S', registered };
    const w = window as unknown as { desktopCalls: string[]; fire: Fire; opsConsoleDesktop: unknown };
    w.desktopCalls = calls;
    w.fire = { textMenu: (facts) => textMenu?.(facts), snapshot: (event) => snapshot?.(event) };
    w.opsConsoleDesktop = {
      onOpen: () => () => undefined,
      signIn: () => undefined,
      snapshot: {
        state: async () => state,
        setEnabled: async (enabled: boolean) => {
          calls.push(`snapshot ${enabled}`);
          state = { ...state, enabled };
          return state;
        },
        take: async (withText: boolean) => {
          calls.push(`take ${withText ? 'with text' : 'without text'}`);
          return state;
        },
        openSettings: async (pane: string) => {
          calls.push(`settings ${pane}`);
          return state;
        },
        onEvent: (listener: (event: unknown) => void) => {
          snapshot = listener;
          return () => {
            snapshot = null;
          };
        },
      },
      onTextMenu: (listener: (facts: unknown) => void) => {
        textMenu = listener;
        return () => {
          textMenu = null;
        };
      },
      textMenuAction: (action: { action: string; word?: string; url?: string }) =>
        calls.push(['menu', action.action, action.word ?? action.url].filter(Boolean).join(' ')),
      setLanguage: (locale: string) => calls.push(`language ${locale}`),
    };
  }, registered);
}

const calls = (page: Page) => page.evaluate(() => (window as unknown as { desktopCalls: string[] }).desktopCalls);
const fire = (page: Page, kind: keyof Fire, value: unknown) =>
  page.evaluate(([kind, value]) => (window as unknown as { fire: Fire }).fire[kind as keyof Fire](value), [
    kind,
    value,
  ] as const);

const facts = {
  x: 120,
  y: 80,
  editable: true,
  misspelled: 'teh',
  suggestions: ['the', 'tea'],
  canCut: false,
  canCopy: false,
  canPaste: true,
  canSelectAll: true,
  link: '',
  selection: '',
};

async function sessions(page: Page) {
  const uploads: string[] = [];
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [SESSION] } }));
  await page.route(/\/api\/sessions\/s1\/messages$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s1\/questions$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s1\/attachments\?/, (route) => {
    const name = new URL(route.request().url()).searchParams.get('name') ?? '';
    uploads.push(name);
    return route.fulfill({ json: { data: { name, path: `/data/attachments/${name}`, type: 'image/png', size: 5 } } });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  return uploads;
}

test('a right click in a text field draws the console’s menu: suggestions, Add to Dictionary and the edits', async ({
  page,
}) => {
  await desktop(page);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'SnapShot' })).toBeVisible();
  await expect.poll(() => calls(page)).toContain('language en');
  await fire(page, 'textMenu', facts);
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'Cut' })).toBeDisabled();
  await expect(menu.getByRole('menuitem', { name: 'Paste' })).toBeEnabled();
  await menu.getByRole('menuitem', { name: 'the' }).click();
  await fire(page, 'textMenu', facts);
  await page.getByRole('menu').getByRole('menuitem', { name: 'Add to Dictionary' }).click();
  await fire(page, 'textMenu', { ...facts, editable: false, misspelled: '', link: 'https://example.com/docs' });
  await page.getByRole('menu').getByRole('menuitem', { name: 'Copy Link' }).click();
  await expect
    .poll(() => calls(page))
    .toEqual(['language en', 'menu replace the', 'menu learn teh', 'menu copyLink https://example.com/docs']);
});

test('a SnapShot goes into the open Session’s Draft as the image and the window’s text', async ({ page }) => {
  await desktop(page);
  const uploads = await sessions(page);
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await fire(page, 'snapshot', { kind: 'captured', image: btoa('png'), text: 'Inbox\nHello' });
  await expect.poll(() => uploads.sort()).toEqual(['snapshot-text.txt', 'snapshot.png']);
  await expect(page.getByRole('textbox', { name: 'Message' })).toContainText('snapshot.png');
});

test('with no Session open a SnapShot says to open one; a missing permission offers Take without text', async ({
  page,
}) => {
  await desktop(page);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'SnapShot' })).toBeVisible();
  await fire(page, 'snapshot', { kind: 'captured', image: btoa('png'), text: null });
  const nowhere = page.getByRole('alertdialog', { name: 'Open a Session for the SnapShot' });
  await expect(nowhere).toBeVisible();
  await nowhere.getByRole('button', { name: 'Close' }).click();
  await fire(page, 'snapshot', { kind: 'permission', screen: true, accessibility: false });
  const permission = page.getByRole('alertdialog', { name: 'SnapShot needs a permission' });
  await expect(permission).toContainText('Accessibility');
  await permission.getByRole('button', { name: 'Take without text' }).click();
  await fire(page, 'snapshot', { kind: 'permission', screen: false, accessibility: false });
  await expect(page.getByRole('button', { name: 'Take without text' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open System Settings' }).click();
  await expect.poll(() => calls(page)).toEqual(['language en', 'take without text', 'settings screen']);
});

test('Settings › General › SnapShot switches the shortcut and says when another app owns it', async ({ page }) => {
  await desktop(page, false);
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  const section = page.locator('#snapshot');
  await expect(section).toContainText('Another app owns Cmd+Shift+Option+S');
  await section.getByRole('switch', { name: 'SnapShot shortcut' }).click();
  await expect(section.getByRole('switch', { name: 'SnapShot shortcut' })).toHaveAttribute('aria-checked', 'false');
  await expect(section).not.toContainText('Another app owns');
  await expect.poll(() => calls(page)).toContain('snapshot false');
});

test('a browser tab has no SnapShot section', async ({ page }) => {
  await page.goto(`${daemon.url}/settings?tab=general#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Confirmations' })).toHaveCount(0);
  await expect(page.locator('#snapshot')).toHaveCount(0);
});
