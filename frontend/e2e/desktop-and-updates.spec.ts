import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const release = (version: string) => ({
  version,
  published_at: null,
  url: `https://example.com/v${version}`,
  notes: null,
});
const updatesState = {
  current: '2.2.0',
  channel: 'stable',
  latest: release('2.3.0'),
  tracks: { stable: release('2.3.0'), nightly: release('2.3.1-nightly.20261221.4') },
  status: 'available',
  checked_at: new Date().toISOString(),
  error: null,
  auto_update: false,
  runs_going: 2,
  continue_after_restart: true,
  updated: null,
  rolled_back: null,
  policy: {
    managed: false,
    mode: 'auto',
    allow_nightly: true,
    feed_url: null,
    message: null,
    organization: null,
    support_url: null,
  },
};
const clis = {
  clis: [
    {
      id: 'claude',
      name: 'Claude Code',
      agent: 'claude',
      path: '/Users/ada/.local/share/claude/versions/2.1.0',
      version: '2.1.0',
      latest: '2.1.4',
      status: 'behind',
      install: 'own',
      command: 'claude update',
      manual: null,
      remove_command: null,
      updating: false,
      last: null,
      runs_going: 0,
    },
    {
      id: 'cursor-agent',
      name: 'Cursor',
      agent: 'cursor',
      path: '/nix/store/x/bin/cursor-agent',
      version: '2026.01.10-aaa',
      latest: '2026.01.15-bbb',
      status: 'behind',
      install: 'manual',
      command: null,
      manual: 'Update it through Nix.',
      remove_command: null,
      updating: false,
      last: null,
      runs_going: 0,
    },
  ],
  auto_update: false,
  update_checks: true,
  checked_at: new Date().toISOString(),
};

/** Answers the update endpoints from `state`, and records what the page sends. */
async function mock(page: Page, state = updatesState) {
  const sent: { method: string; path: string; body: unknown }[] = [];
  await page.route(/\/api\/updates(\/.*)?(\?.*)?$/, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET') sent.push({ method: request.method(), path, body: request.postDataJSON() });
    if (path.startsWith('/api/updates/agent-clis')) return route.fulfill({ status: 200, json: { data: clis } });
    return route.fulfill({ status: request.method() === 'GET' ? 200 : 202, json: { data: state } });
  });
  await page.route('**/api/settings', (route) => {
    if (route.request().method() === 'PATCH') {
      sent.push({ method: 'PATCH', path: '/api/settings', body: route.request().postDataJSON() });
      return route.fulfill({ json: { data: {} } });
    }
    return route.fallback();
  });
  return sent;
}

/**
 * The Desktop app's bridge, as its preload adds it, recording each call on `window.desktopCalls`. `installError` is what
 * the last Restart failed with.
 */
async function desktop(page: Page, installError: string | null = null) {
  await page.addInitScript((failed) => {
    const calls: string[] = [];
    (window as unknown as { desktopCalls: string[] }).desktopCalls = calls;
    const update = {
      version: '2.2.0',
      channel: 'stable',
      status: 'downloaded',
      available_version: '2.3.0',
      progress: 100,
      blocker: null,
      error: failed,
      error_context: failed === null ? null : 'install',
      managed: null,
      allow_nightly: true,
      not_applied_version: null,
      release_notes: null,
    };
    const cli = {
      command: '/Users/ada/.ops-console/current/bin/ops-console',
      link: '/Users/ada/.local/bin/ops-console',
      on_path: false,
      shadowed_by: null,
      path_setup: { file: '/Users/ada/.zshrc', added: false },
      problem: null,
    };
    let webLink: ((url: string) => void) | null = null;
    (window as unknown as { sendWebLink: (url: string) => boolean }).sendWebLink = (url) => {
      webLink?.(url);
      return webLink !== null;
    };
    (window as unknown as { opsConsoleDesktop: unknown }).opsConsoleDesktop = {
      onOpen: () => () => undefined,
      signIn: () => undefined,
      onWebLink: (listener: (url: string) => void) => {
        webLink = listener;
        return () => {
          webLink = null;
        };
      },
      updates: {
        state: async () => update,
        onState: () => () => undefined,
        check: async () => update,
        download: async () => update,
        install: () => calls.push('install'),
        setChannel: async (channel: string) => {
          calls.push(`channel ${channel}`);
          return { ...update, channel };
        },
      },
      cli: {
        state: async () => cli,
        install: async () => cli,
        remove: async () => ({ ...cli, link: null, path_setup: null }),
        addToPath: async () => {
          calls.push('path');
          return { ...cli, path_setup: { file: '/Users/ada/.zshrc', added: true } };
        },
      },
      frontend: {
        state: async () => ({ active: { kind: 'bundled' }, saved: { kind: 'server', url: 'http://127.0.0.1:4555' } }),
        restoreBundled: () => calls.push('bundled'),
        choose: () => calls.push('choose'),
      },
      revealWindow: (name: string) => calls.push(`reveal ${name}`),
      restartDaemon: async () => {
        calls.push('restart');
      },
    };
  }, installError);
}

const open = (page: Page, path = '/') => page.goto(`${daemon.url}${path}#token=${daemon.token}`);
const calls = (page: Page) => page.evaluate(() => (window as unknown as { desktopCalls: string[] }).desktopCalls);

test('Accounts shows the agent CLIs by how each updates, and their automatic option', async ({ page }) => {
  const sent = await mock(page);
  await open(page, '/settings?tab=accounts');
  const clis = page.getByRole('region', { name: 'Agent CLIs' });
  await expect(clis).toContainText('Claude Code CLI');
  await expect(clis).toContainText('Installed with its own updater: claude update.');
  await expect(clis).toContainText('Update it with Update it through Nix.');
  await clis.getByRole('button', { name: 'Update now' }).click();
  await clis.getByRole('switch', { name: 'Update agent CLIs automatically' }).click();
  await expect
    .poll(() => sent.map((one) => `${one.method} ${one.path}`))
    .toEqual(expect.arrayContaining(['POST /api/updates/agent-clis/claude', 'PATCH /api/settings']));
  await clis.getByRole('switch', { name: 'Check for newer agent CLIs' }).click();
  await expect
    .poll(() => sent.map((one) => one.body))
    .toEqual(expect.arrayContaining([{ agent_cli_update_checks: false }]));
});

test('About shows the version and the Update track, and no agent CLI', async ({ page }) => {
  const sent = await mock(page);
  await open(page, '/settings?tab=about');
  const about = page.getByRole('region', { name: 'Ops Console' });
  await expect(about).toContainText('Version 2.2.0');
  await expect(about).toContainText('2.3.0 is available.');
  await expect(page.getByRole('region', { name: 'Agent CLIs' })).toHaveCount(0);

  await about.getByText('Nightly', { exact: true }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Switch to Nightly?' });
  await expect(confirm).toContainText('The newest Nightly build is 2.3.1-nightly.20261221.4.');
  await confirm.getByRole('button', { name: 'Switch to Nightly' }).click();
  await expect
    .poll(() => sent.find((one) => one.path === '/api/updates' && one.method === 'POST')?.body)
    .toEqual({ when: 'idle', channel: 'nightly', allow_downgrade: true });
});

test('Update everything lists each part, what is skipped and the runs a restart interrupts', async ({ page }) => {
  await mock(page);
  await open(page, '/settings?tab=about');
  await page.getByRole('region', { name: 'Ops Console' }).getByRole('button', { name: 'Update', exact: true }).click();
  const dialog = page.getByRole('alertdialog', { name: /^Update 2 parts\?/ });
  await expect(dialog).toContainText('Claude Code CLI');
  await expect(dialog).toContainText('Ops Console daemon');
  await expect(dialog).toContainText('1 skipped');
  await expect(dialog).toContainText('2 running agent runs will be interrupted and can resume after the restart.');
});

test('Carry on runs after a restart is a switch in General › Background work', async ({ page }) => {
  const sent = await mock(page);
  await open(page, '/settings?tab=general');
  await page.getByRole('switch', { name: 'Carry on runs after a restart' }).click();
  await expect.poll(() => sent.find((one) => one.method === 'PATCH')?.body).toEqual({ continue_after_restart: false });
});

test('in the Desktop app, About has its update, the ops-console command and the Custom frontend', async ({ page }) => {
  await desktop(page);
  await mock(page);
  await open(page, '/settings?tab=about');
  const app = page.getByRole('region', { name: 'Desktop app' });
  await expect(app).toContainText('2.3.0 is ready. Restart to install it.');
  await app.getByRole('button', { name: 'Restart', exact: true }).click();
  await expect(app).toContainText('which is not on your PATH yet');
  await app.getByRole('button', { name: 'Add to PATH' }).click();
  await expect(app).toContainText('Added to /Users/ada/.zshrc. Open a new terminal to use it.');
  await expect(app).toContainText('the saved Custom frontend (http://127.0.0.1:4555) is unavailable');
  await app.getByRole('button', { name: 'Use Custom Frontend…' }).click();
  await app.getByRole('button', { name: 'Restore Bundled Frontend' }).click();
  await app.getByRole('button', { name: 'Restart the Daemon' }).click();
  await expect.poll(() => calls(page)).toEqual(['install', 'path', 'choose', 'bundled', 'restart']);
});

test('in the Desktop app, About says why an install failed and still offers Restart', async ({ page }) => {
  await desktop(page, 'Command pkexec exited with code 126');
  await mock(page);
  await open(page, '/settings?tab=about');
  const app = page.getByRole('region', { name: 'Desktop app' });
  await expect(app).toContainText('2.3.0 is ready, but installing it failed: Command pkexec exited with code 126');
  await expect(app.getByRole('button', { name: 'Restart', exact: true })).toBeVisible();
});

test('a web page the Desktop app gets as the default browser opens a Session with its Browser panel', async ({
  page,
}) => {
  await desktop(page);
  await open(page, '/sessions');
  await expect(page.getByRole('heading', { name: 'Sessions' })).toBeVisible();
  // The page takes links once it knows the Repos.
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { sendWebLink: (url: string) => boolean }).sendWebLink('https://example.com/docs'),
      ),
    )
    .toBe(true);
  await expect(page).toHaveURL(/\/sessions\?session=/);
  await expect(page.getByText('example.com').first()).toBeVisible();
});

test('outside the Desktop app, About shows the app and asks it to download', async ({ page }) => {
  await mock(page);
  const asked: unknown[] = [];
  const app = {
    state: {
      version: '2.2.0',
      channel: 'stable',
      status: 'available',
      available_version: '2.3.0',
      progress: null,
      blocker: null,
      error: 'Paused on a metered connection: Download fetches it now.',
      error_context: null,
      managed: null,
      allow_nightly: true,
      not_applied_version: null,
      release_notes: null,
    },
    seen_at: new Date().toISOString(),
  };
  await page.route('**/api/desktop-app', (route) => route.fulfill({ json: { data: app } }));
  await page.route('**/api/desktop-app/requests', (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { data: { action: 'download' } } });
  });
  await open(page, '/settings?tab=about');
  const card = page.getByRole('region', { name: 'Desktop app' });
  await expect(card).toContainText('Version 2.2.0 (stable)');
  await expect(card).toContainText('Paused on a metered connection');
  await card.getByRole('button', { name: 'Download' }).click();
  await expect.poll(() => asked).toEqual([{ action: 'download' }]);
});

test('outside the Desktop app, About has no Desktop app card while none reports', async ({ page }) => {
  await mock(page);
  await page.route('**/api/desktop-app', (route) => route.fulfill({ json: { data: null } }));
  await open(page, '/settings?tab=about');
  await expect(page.getByRole('region', { name: 'Ops Console' })).toBeVisible();
  await expect(page.getByRole('region', { name: /^Desktop app/ })).toHaveCount(0);
});
