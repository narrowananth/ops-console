import { readFileSync } from 'node:fs';
import {
  BACKGROUND_ACTIVITY_DEFAULT,
  type BackgroundActivity,
  type BackgroundActivitySetting,
  BackgroundProfile,
  PauseReason,
  STORAGE_CLEANUP_DEFAULT,
  type StorageCleanupSetting,
} from '@ops-console/shared';
import { expect, type Page, test } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-21T10:00:00.000Z';

const repo = (id: string, name: string) => ({
  id,
  name,
  path: `/work/${name}`,
  host: 'github',
  remote_slug: `example/${name}`,
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 1,
});

type Settings = {
  storage_cleanup: StorageCleanupSetting;
  background_activity: BackgroundActivitySetting;
};

const activityOf = (
  setting: BackgroundActivitySetting,
  patch: Partial<BackgroundActivity> = {},
): BackgroundActivity => ({
  setting,
  knobs: {
    pause_when_locked: true,
    pause_on_low_power: true,
    pause_on_battery: false,
    pause_on_client_low_power: true,
    git_fetch_interval_seconds: 30,
    provider_check_minutes: 5,
    power_active_seconds: 30,
    power_idle_seconds: 300,
    ...setting.overrides,
  },
  custom: Object.keys(setting.overrides).length > 0,
  power: { locked: false, low_power: false, on_battery: false, read_at: NOW },
  detects: { locked: true, low_power: true, on_battery: true },
  paused: [],
  fetching_repo_ids: ['r1'],
  ...patch,
});

/**
 * Answers `/settings`, `/repos` and `/background-activity` from `state`, and records each write.
 * PATCH /settings merges into the state, so the page reads back what it saved.
 */
async function mock(page: Page, start: Partial<Settings> = {}, repos = [repo('r1', 'checkout-api')]) {
  const state = {
    settings: {
      storage_cleanup: STORAGE_CLEANUP_DEFAULT,
      background_activity: BACKGROUND_ACTIVITY_DEFAULT,
      ...start,
    } as Settings,
    repos,
    activity: null as BackgroundActivity | null,
    patches: [] as Record<string, unknown>[],
  };
  // The daemon's own settings, with these two keys from the state: the rest of the page reads the others.
  await page.route('**/api/settings', async (route) => {
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.patches.push(body);
      state.settings = { ...state.settings, ...body } as Settings;
    }
    const real = await route.fetch({ method: 'GET', postData: undefined });
    const body = (await real.json()) as { data: Record<string, unknown> };
    return route.fulfill({ json: { data: { ...body.data, ...state.settings } } });
  });
  await page.route('**/api/repos', (route) =>
    route.fulfill({ json: { data: state.repos, meta: { next_cursor: null } } }),
  );
  await page.route('**/api/background-activity', (route) =>
    route.fulfill({ json: { data: state.activity ?? activityOf(state.settings.background_activity) } }),
  );
  await page.route('**/api/background-activity/leases/*', (route) => route.fulfill({ status: 204 }));
  return state;
}

const open = (page: Page, at: string) => page.goto(`${daemon.url}${at}#token=${daemon.token}`);

test('Storage & privacy saves log and browser data retention side by side', async ({ page }) => {
  const state = await mock(page);
  await open(page, '/settings?tab=storage');
  const section = page.getByRole('region', { name: 'Cleanup rules' });
  await section.getByRole('switch', { name: 'Delete old rotated logs' }).click();
  await section.getByRole('spinbutton', { name: 'Delete old rotated logs, days' }).press('Enter');
  await expect.poll(() => state.settings.storage_cleanup.logs_after_days).toBe(8);
  await section.getByRole('switch', { name: 'Delete old browser data' }).click();
  await section.getByRole('spinbutton', { name: 'Delete old browser data, days' }).press('Enter');
  await expect
    .poll(() => state.settings.storage_cleanup)
    .toEqual({ ...STORAGE_CLEANUP_DEFAULT, logs_after_days: 8, browser_after_days: 8 });
});

test('the worktree rules start off and each one saves storage_cleanup', async ({ page }) => {
  const state = await mock(page);
  await open(page, '/settings?tab=storage');
  const section = page.getByRole('region', { name: 'Cleanup rules' });
  const rules = [
    'Remove worktrees production holds',
    'Remove worktrees of merged pull requests',
    "Remove a Session's worktree when it is deleted",
    'Remove idle worktrees',
  ];
  for (const rule of rules)
    await expect(section.getByRole('switch', { name: rule })).toHaveAttribute('aria-checked', 'false');
  await expect(section).toContainText('Its branch and commits stay.');

  await section.getByRole('switch', { name: 'Remove worktrees production holds' }).click();
  await expect.poll(() => state.settings.storage_cleanup.worktree_unchanged).toBe(true);
  await section.getByRole('switch', { name: 'Remove worktrees of merged pull requests' }).click();
  await section.getByRole('switch', { name: "Remove a Session's worktree when it is deleted" }).click();
  await section.getByRole('switch', { name: 'Remove idle worktrees' }).click();
  await section.getByRole('spinbutton', { name: 'Remove idle worktrees, days' }).fill('30');
  await section.getByRole('spinbutton', { name: 'Remove idle worktrees, days' }).press('Enter');
  await expect
    .poll(() => state.settings.storage_cleanup)
    .toEqual({
      ...STORAGE_CLEANUP_DEFAULT,
      worktree_unchanged: true,
      worktree_on_merge: true,
      worktree_on_delete: true,
      worktree_after_days: 30,
    });

  await section.getByRole('switch', { name: 'Remove worktrees production holds' }).click();
  await section.getByRole('switch', { name: 'Remove idle worktrees' }).click();
  await expect
    .poll(() => state.settings.storage_cleanup)
    .toMatchObject({ worktree_unchanged: false, worktree_on_merge: true, worktree_after_days: null });
});

test('Background activity picks a profile, overrides it under Advanced, and says why it is paused', async ({
  page,
}) => {
  const state = await mock(page);
  await open(page, '/settings?tab=general');
  const section = page.getByRole('region', { name: 'Background work' });
  await expect(section.getByTestId('background-status')).toHaveText('Running. Fetching 1 Repo open in a visible tab.');

  await section.getByText('Battery saver', { exact: true }).click();
  await expect
    .poll(() => state.settings.background_activity)
    .toEqual({ profile: BackgroundProfile.BatterySaver, overrides: {} });

  await section.getByRole('button', { name: 'Fold Background activity advanced' }).click();
  await pick(dropdown(section, 'Git fetch interval'), '1 min');
  await expect
    .poll(() => state.settings.background_activity)
    .toEqual({ profile: BackgroundProfile.BatterySaver, overrides: { git_fetch_interval_seconds: 60 } });
  await section.getByRole('button', { name: 'Reset to Battery saver' }).click();
  await expect
    .poll(() => state.settings.background_activity)
    .toEqual({ profile: BackgroundProfile.BatterySaver, overrides: {} });

  // Agent checks off, the power readings slower, and a low browser battery no longer pausing its tabs.
  await pick(dropdown(section, 'Agent check interval'), 'Off');
  await expect.poll(() => state.settings.background_activity.overrides).toEqual({ provider_check_minutes: 0 });
  await pick(dropdown(section, 'Power reading interval'), '5 min');
  await pick(dropdown(section, 'Power reading interval while locked'), '30 min');
  await section.getByRole('switch', { name: 'Pause for a browser low on battery' }).click();
  await expect
    .poll(() => state.settings.background_activity.overrides)
    .toEqual({
      provider_check_minutes: 0,
      power_active_seconds: 300,
      power_idle_seconds: 1800,
      pause_on_client_low_power: false,
    });
  await section.getByRole('button', { name: 'Reset to Battery saver' }).click();
  await expect.poll(() => state.settings.background_activity.overrides).toEqual({});

  // A paused machine, on an OS that cannot tell Low Power Mode.
  state.activity = activityOf(BACKGROUND_ACTIVITY_DEFAULT, {
    paused: [PauseReason.Locked, PauseReason.OnBattery],
    detects: { locked: true, low_power: false, on_battery: true },
  });
  await page.reload();
  await expect(section.getByTestId('background-status')).toHaveText(
    'Paused: this machine is locked, and it is on battery.',
  );
  await section.getByRole('button', { name: 'Fold Background activity advanced' }).click();
  await expect(section.getByRole('switch', { name: 'Pause in Low Power Mode' })).toBeDisabled();
});

const ARCHIVED = {
  id: 's1',
  kind: 'repo',
  title: 'Fix the empty cart',
  model: 'claude-opus-5-5',
  effort: 'medium',
  access_mode: 'auto',
  agent: 'claude',
  supports: { edit: true, warm: true, steer: 'native' },
  account_id: null,
  repo_id: 'r1',
  branch: 'fix/empty-cart',
  pr_number: null,
  pr_action: null,
  extra_repo_ids: [],
  pull_request: null,
  pull_requests: [],
  alert_id: null,
  state: 'idle',
  last_message_preview: null,
  last_error: null,
  created_at: NOW,
  last_active_at: NOW,
  queued_message: null,
  spawned_by: null,
  spawned: [],
  subagents: [],
  queued_messages: [],
  pinned_at: null,
  pin_order: null,
  active_order: null,
  settled_at: null,
  settled_by: null,
  reopened_at: null,
  auto_settle: true,
  archived_at: NOW,
};

/** The archived Session, and the DELETE calls the page sends for it. */
async function archived(page: Page) {
  const deletes: string[] = [];
  await page.route(/\/api\/sessions\?/, (route) =>
    route.fulfill({
      json: { data: route.request().url().includes('archived=true') ? [ARCHIVED] : [], meta: { next_cursor: null } },
    }),
  );
  await page.route(/\/api\/sessions\/s1(\?.*)?$/, (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    deletes.push(new URL(route.request().url()).search);
    return route.fulfill({ status: 204 });
  });
  return deletes;
}

test('deleting a repo Session asks whether to keep its worktree', async ({ page }) => {
  await mock(page);
  const deletes = await archived(page);
  await open(page, '/settings?tab=archive');
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('This Session is the only one using its worktree. Delete the worktree too?');
  await dialog.getByRole('button', { name: 'Keep worktree' }).click();
  await expect.poll(() => deletes).toEqual(['?worktree=keep']);

  await page.reload();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete worktree' }).click();
  await expect.poll(() => deletes).toEqual(['?worktree=keep', '?worktree=remove']);
});

test("with Remove a Session's worktree when it is deleted on, Delete asks no worktree question and sends none", async ({
  page,
}) => {
  await mock(page, { storage_cleanup: { ...STORAGE_CLEANUP_DEFAULT, worktree_on_delete: true } });
  const deletes = await archived(page);
  await open(page, '/settings?tab=archive');
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
  await expect(dialog).not.toContainText('Delete the worktree too?');
  await expect(dialog.getByRole('button', { name: 'Keep worktree' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => deletes).toEqual(['']);
});

test('a visible Session view leases its Repo for the background fetch, and a hidden tab releases it', async ({
  page,
}) => {
  await mock(page);
  const leases: { repo_ids: string[]; foreground: boolean }[] = [];
  await page.route('**/api/background-activity/leases/*', (route) => {
    leases.push(route.request().postDataJSON() as { repo_ids: string[]; foreground: boolean });
    return route.fulfill({ status: 204 });
  });
  const shown = { ...ARCHIVED, archived_at: null };
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [shown] } }));
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await expect.poll(() => leases.at(-1)?.repo_ids).toEqual(['r1']);

  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => leases.at(-1)).toMatchObject({ repo_ids: [], foreground: false });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});
