import { readFileSync } from 'node:fs';
import {
  BACKGROUND_ACTIVITY_DEFAULT,
  type BackgroundActivity,
  type BackgroundActivitySetting,
  BackgroundProfile,
  type CleanupEntry,
  CleanupEntryKind,
  CleanupOutcome,
  type CleanupReport,
  CleanupTrigger,
  KeepWhen,
  PauseReason,
  type RepoWorktreeCleanup,
  STORAGE_CLEANUP_DEFAULT,
  type StorageCleanupSetting,
  type StorageCleanupState,
  WORKTREE_CLEANUP_DEFAULT,
  type WorktreeCleanupRules,
} from '@ops-console/shared';
import { expect, type Page, test } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-12-21T10:00:00.000Z';

const repo = (id: string, name: string, worktree_cleanup: RepoWorktreeCleanup = null) => ({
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
  worktree_cleanup,
});

type Settings = {
  worktree_cleanup: WorktreeCleanupRules;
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
 * Answers `/settings`, `/repos`, `/storage-cleanup` and `/background-activity` from `state`, and records each write.
 * PATCH /settings merges into the state, so the page reads back what it saved.
 */
async function mock(page: Page, start: Partial<Settings> = {}, repos = [repo('r1', 'checkout-api')]) {
  const state = {
    settings: {
      worktree_cleanup: WORKTREE_CLEANUP_DEFAULT,
      storage_cleanup: STORAGE_CLEANUP_DEFAULT,
      background_activity: BACKGROUND_ACTIVITY_DEFAULT,
      ...start,
    } as Settings,
    repos,
    cleanup: { automatic: null, manual: null, running: false } as StorageCleanupState,
    activity: null as BackgroundActivity | null,
    patches: [] as Record<string, unknown>[],
    repoPatches: [] as { id: string; body: unknown }[],
    runs: 0,
    report: null as CleanupReport | null,
  };
  // The daemon's own settings, with these three keys from the state: the rest of the page reads the others.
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
  await page.route(/\/api\/repos\/[^/]+$/, (route) => {
    const id = route.request().url().split('/').at(-1) ?? '';
    const body = route.request().postDataJSON() as { worktree_cleanup: { mode: string; rules?: object } };
    state.repoPatches.push({ id, body });
    const mode = body.worktree_cleanup.mode;
    const value: RepoWorktreeCleanup =
      mode === 'inherit'
        ? null
        : mode === 'off'
          ? { mode: 'off' }
          : { mode: 'custom', rules: { ...state.settings.worktree_cleanup, ...body.worktree_cleanup.rules } };
    state.repos = state.repos.map((one) => (one.id === id ? { ...one, worktree_cleanup: value } : one));
    return route.fulfill({ json: { data: state.repos.find((one) => one.id === id) } });
  });
  await page.route('**/api/storage-cleanup', (route) => route.fulfill({ json: { data: state.cleanup } }));
  await page.route('**/api/storage-cleanup/runs', (route) => {
    state.runs += 1;
    if (state.report === null) {
      return route.fulfill({
        status: 409,
        json: { error: { code: 'invalid_state', message: 'Turn on a cleanup rule first.' } },
      });
    }
    state.cleanup = { ...state.cleanup, manual: state.report };
    return route.fulfill({ json: { data: state.report } });
  });
  await page.route('**/api/background-activity', (route) =>
    route.fulfill({ json: { data: state.activity ?? activityOf(state.settings.background_activity) } }),
  );
  await page.route('**/api/background-activity/leases/*', (route) => route.fulfill({ status: 204 }));
  return state;
}

const open = (page: Page, at: string) => page.goto(`${daemon.url}${at}#token=${daemon.token}`);

const entry = (patch: Partial<CleanupEntry>): CleanupEntry => ({
  kind: CleanupEntryKind.Worktree,
  outcome: CleanupOutcome.Kept,
  reason: 'local changes',
  path: '/data/session-worktrees/s1',
  repo_id: 'r1',
  repo_name: 'checkout-api',
  session_id: 's1',
  session_title: 'Fix the empty cart',
  branch: 'fix/empty-cart',
  bytes: 1024 * 1024,
  files: 12,
  ...patch,
});

test('Settings › Worktrees saves each cleanup rule, and Advanced holds settled, unchanged and what keeps a worktree', async ({
  page,
}) => {
  const state = await mock(page);
  await open(page, '/settings?tab=worktrees');
  const cleanup = page.getByRole('region', { name: 'Cleanup' });

  await cleanup.getByRole('switch', { name: 'Delete merged worktrees' }).click();
  await expect.poll(() => state.settings.worktree_cleanup.on_merge).toBe(true);
  await cleanup.getByRole('switch', { name: 'Delete worktrees with deleted Sessions' }).click();
  await expect.poll(() => state.settings.worktree_cleanup.on_delete).toBe(true);

  // Turning the day rule on opens a draft at 8 days; it saves when the field loses focus or on Enter.
  await expect(cleanup.getByText('Off', { exact: true }).filter({ visible: true })).toBeVisible();
  await cleanup.getByRole('switch', { name: 'Delete inactive worktrees' }).click();
  const days = cleanup.getByRole('spinbutton', { name: 'Delete inactive worktrees, days' });
  await expect(days).toHaveValue('8');
  await days.fill('14');
  await days.press('Enter');
  await expect.poll(() => state.settings.worktree_cleanup.inactive_after_days).toBe(14);
  // Out of range is clamped.
  await days.fill('99999');
  await days.blur();
  await expect.poll(() => state.settings.worktree_cleanup.inactive_after_days).toBe(3650);

  await expect(cleanup.getByRole('switch', { name: 'Delete settled worktrees' })).toHaveCount(0);
  await cleanup.getByRole('button', { name: 'Fold Advanced' }).click();
  await cleanup.getByRole('switch', { name: 'Delete settled worktrees' }).click();
  const settled = cleanup.getByRole('spinbutton', { name: 'Delete settled worktrees, days' });
  await settled.fill('0');
  await settled.press('Enter');
  await expect.poll(() => state.settings.worktree_cleanup.settled_after_days).toBe(0);
  await cleanup.getByRole('switch', { name: 'Delete unchanged worktrees' }).click();
  await expect.poll(() => state.settings.worktree_cleanup.unchanged).toBe(true);

  const keep = dropdown(cleanup, 'Keep worktrees with local changes');
  await expect(cleanup).toContainText('Keeps edits and untracked files. Deletes ignored files, including .env.');
  await pick(keep, /^Any local files/);
  await expect.poll(() => state.settings.worktree_cleanup.keep_when).toBe(KeepWhen.AnyLocalFiles);
  await expect(cleanup).toContainText('Includes ignored files, except node_modules.');

  // Turning a day rule off saves null.
  await cleanup.getByRole('switch', { name: 'Delete inactive worktrees' }).click();
  await expect.poll(() => state.settings.worktree_cleanup.inactive_after_days).toBe(null);
});

test('a Repo inherits, turns cleanup off, or keeps rules of its own that start as a copy', async ({ page }) => {
  const state = await mock(page, { worktree_cleanup: { ...WORKTREE_CLEANUP_DEFAULT, on_merge: true } }, [
    repo('r2', 'web-app'),
    repo('r1', 'checkout-api'),
  ]);
  await open(page, '/settings?tab=worktrees');
  const repos = page.getByRole('region', { name: 'Repos' });
  // A→Z.
  await expect(repos.getByRole('listitem').first()).toHaveAccessibleName('Worktree cleanup for checkout-api');
  const select = dropdown(repos, 'Automatic worktree cleanup for checkout-api');
  await expect(select).toHaveText('Inherit');

  await pick(select, /^Off/);
  await expect.poll(() => state.repoPatches.at(-1)).toEqual({ id: 'r1', body: { worktree_cleanup: { mode: 'off' } } });
  await expect(repos).toContainText("Keep this Repo's worktrees until you delete them manually.");

  await pick(select, /^Custom/);
  await expect
    .poll(() => state.repoPatches.at(-1))
    .toEqual({ id: 'r1', body: { worktree_cleanup: { mode: 'custom', rules: {} } } });
  const own = repos.getByRole('listitem', { name: 'Worktree cleanup for checkout-api' });
  // Custom starts from the console's rules.
  await expect(own.getByRole('switch', { name: 'Delete merged worktrees' })).toHaveAttribute('aria-checked', 'true');
  await own.getByRole('switch', { name: 'Delete worktrees with deleted Sessions' }).click();
  await expect
    .poll(() => state.repoPatches.at(-1)?.body as { worktree_cleanup: { rules: WorktreeCleanupRules } } | undefined)
    .toMatchObject({ worktree_cleanup: { mode: 'custom', rules: { on_delete: true, on_merge: true } } });
});

test('Delete now waits for a rule, then shows failed, removed, orphaned and kept rows in that order', async ({
  page,
}) => {
  const state = await mock(page);
  await open(page, '/settings?tab=storage');
  const section = page.getByRole('region', { name: 'Cleanup rules' });
  const deleteNow = section.getByRole('button', { name: 'Delete now' });
  await expect(deleteNow).toBeDisabled();
  await expect(deleteNow).toHaveAttribute('title', 'Turn on a cleanup rule to use this.');

  // Log retention alone is a rule.
  await section.getByRole('switch', { name: 'Delete old rotated logs' }).click();
  await section.getByRole('spinbutton', { name: 'Delete old rotated logs, days' }).press('Enter');
  await expect.poll(() => state.settings.storage_cleanup.logs_after_days).toBe(8);
  await expect(deleteNow).toBeEnabled();

  // Browser data retention saves beside it and keeps the log rule.
  await section.getByRole('switch', { name: 'Delete old browser data' }).click();
  await section.getByRole('spinbutton', { name: 'Delete old browser data, days' }).press('Enter');
  await expect.poll(() => state.settings.storage_cleanup).toEqual({ logs_after_days: 8, browser_after_days: 8 });

  // A sweep that found nothing.
  state.report = {
    trigger: CleanupTrigger.Manual,
    started_at: NOW,
    finished_at: NOW,
    counts: { removed: 0, kept: 0, failed: 0 },
    freed_bytes: 0,
    omitted: 0,
    entries: [],
  };
  await deleteNow.click();
  await expect(section.getByText('Nothing needed cleanup.')).toBeVisible();

  state.report = {
    ...state.report,
    counts: { removed: 1, kept: 2, failed: 1 },
    freed_bytes: 300 * 1024 * 1024,
    omitted: 4,
    entries: [
      entry({ outcome: CleanupOutcome.Failed, reason: 'fatal: could not remove', session_id: 's3' }),
      entry({ outcome: CleanupOutcome.Removed, reason: 'pull request merged', path: '/data/session-worktrees/s2' }),
      entry({
        outcome: CleanupOutcome.Kept,
        reason: 'No Session uses this worktree',
        path: '/data/session-worktrees/old-one',
        session_id: null,
        session_title: null,
        repo_id: null,
        repo_name: null,
        branch: null,
      }),
      entry({ outcome: CleanupOutcome.Kept, reason: 'local changes' }),
    ],
  };
  await deleteNow.click();
  await expect(section.getByTestId('cleanup-summary')).toContainText('300.0 MiB recovered. 1 failure.');
  const rows = section.getByRole('region', { name: 'Last run' }).getByRole('listitem');
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toHaveAttribute('data-outcome', 'failed');
  await expect(rows.nth(1)).toHaveAttribute('data-outcome', 'removed');
  // An orphan shows its whole path and no Session.
  await expect(rows.nth(2)).toContainText('/data/session-worktrees/old-one');
  await expect(rows.nth(2).getByRole('link')).toHaveCount(0);
  await expect(rows.nth(3).getByRole('link', { name: 'Session Fix the empty cart' })).toBeVisible();
  await expect(section.getByText('4 more results.')).toBeVisible();
  expect(state.runs).toBe(2);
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

test('deleting a repo Session asks about its worktree unless its Repo deletes worktrees with deleted Sessions', async ({
  page,
}) => {
  const state = await mock(page);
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

  // With the rule on, the cleanup takes the worktree when nothing keeps it: no second question.
  state.settings = { ...state.settings, worktree_cleanup: { ...WORKTREE_CLEANUP_DEFAULT, on_delete: true } };
  await page.reload();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('alertdialog')).not.toContainText('Delete the worktree too?');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => deletes).toEqual(['?worktree=keep', '?worktree=remove', '']);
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
