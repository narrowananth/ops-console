import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const MB = 1024 * 1024;
const item = (id: string, label: string, bytes: number, leftover: number | null) => ({
  id,
  label,
  bytes,
  leftover_bytes: leftover,
});

const REPORT = {
  items: [
    item('session_worktrees', 'Session worktrees', 3300 * MB, null),
    item('subagent_worktrees', 'Subagent worktrees', 2200 * MB, null),
    item('transcripts', 'Agent transcripts', 1500 * MB, null),
    item('attachments', 'Attached files', 388 * MB, 339 * MB),
    item('anonymous', 'Sessions without a Repo', 46 * MB, 42 * MB),
    item('outputs', 'Files the agent made', 21 * MB, 2 * MB),
    item('database', 'Database', 212 * MB, null),
    item('browser', 'Browser data', 31 * MB, null),
    item('packages', 'MCP packages', 622 * MB, null),
  ],
  total_bytes: 8320 * MB,
  sessions: { total: 34, running: 2 },
  alerts: { resolved_with_samples: 4642, resolved_sample_bytes: 33 * MB },
};

const worktree = (name: string, patch: Record<string, unknown>) => ({
  path: `/Users/example/repo/.claude/worktrees/${name}`,
  kind: 'subagent',
  repo_id: 'r1',
  branch: `worktree-${name}`,
  action: 'keep',
  reason: 'rule_unmet',
  processes: 0,
  bytes: null,
  detail: null,
  ...patch,
});

const WORKTREES = {
  worktrees: [
    worktree('agent-a1', { action: 'remove', reason: 'unchanged', bytes: 2200 * MB }),
    worktree('agent-a2', { action: 'remove', reason: 'merged', bytes: 1100 * MB }),
    worktree('agent-b1', { reason: 'in_use', processes: 2 }),
    worktree('agent-b2', { reason: 'uncommitted_changes', branch: null }),
    {
      ...worktree('s-live', { reason: 'session_exists', kind: 'session' }),
      path: '/Users/example/ops-console/session-worktrees/s-live',
    },
  ],
};

const account = {
  id: 'a1',
  label: 'ops@example.com',
  position: 1,
  signed_in: true,
  agent: 'claude',
  signing_in: false,
  enabled: true,
  email: 'ops@example.com',
  plan: 'pro',
  five_hour_pct: 10,
  five_hour_resets_at: null,
  weekly_pct: 10,
  weekly_resets_at: null,
  usage_seen_at: null,
  last_checked_at: null,
  created_at: '2026-11-06T10:00:00.000Z',
  is_active: true,
  sign_in_link: null,
};

/** Settings › Storage & privacy with its daemon calls faked; every write the tab makes is kept. */
async function open(page: Page, report: unknown = REPORT, worktrees: unknown = WORKTREES) {
  const state = {
    worktreeCleans: 0,
    stops: [] as unknown[],
    deletes: [] as unknown[],
    cleans: 0,
    compacts: [] as unknown[],
    patches: [] as unknown[],
    privacy: {
      delete_ended_sessions_after_days: null as number | null,
      clear_resolved_alert_samples_after_days: null as number | null,
    },
  };
  await page.route('**/api/agent-accounts', (route) =>
    route.fulfill({
      json: {
        data: [account],
        meta: {
          next_cursor: null,
          active_account_id: 'a1',
          smart_pick: null,
          active_by_agent: {
            claude: 'a1',
            codex: null,
            gemini: null,
            grok: null,
            deepseek: null,
            antigravity: null,
            cursor: null,
          },
          smart_pick_by_agent: {
            claude: null,
            codex: null,
            gemini: null,
            grok: null,
            deepseek: null,
            antigravity: null,
            cursor: null,
          },
          removed: [],
        },
      },
    }),
  );
  await page.route('**/api/settings', (route) => {
    if (route.request().method() === 'PATCH') {
      const patch = route.request().postDataJSON() as { privacy?: typeof state.privacy };
      state.patches.push(patch);
      if (patch.privacy) state.privacy = patch.privacy;
    }
    return route.fulfill({
      json: {
        data: {
          session_defaults: { model: 'claude-sonnet-5-5', effort: 'high', access_mode: 'supervised' },
          agent_accounts: { active_account_id: null, auto_switch: true, threshold: 95, smart_usage: true },
          privacy: state.privacy,
        },
      },
    });
  });
  await page.route('**/api/privacy/storage', (route) => route.fulfill({ json: { data: report } }));
  await page.route('**/api/privacy/worktrees', (route) => route.fulfill({ json: { data: worktrees } }));
  await page.route('**/api/privacy/worktrees/clean', (route) => {
    state.worktreeCleans++;
    return route.fulfill({ json: { data: { removed: 2, freed_bytes: 3300 * MB, kept: [] } } });
  });
  await page.route('**/api/privacy/worktrees/stop-processes', (route) => {
    state.stops.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { stopped: 2 } } });
  });
  await page.route('**/api/privacy/sessions/delete', (route) => {
    state.deletes.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { deleted: 32, skipped: 0, freed_bytes: 1200 * MB } } });
  });
  await page.route('**/api/privacy/leftovers/clean', (route) => {
    state.cleans++;
    return route.fulfill({ json: { data: { folders: 81, freed_bytes: 383 * MB } } });
  });
  await page.route('**/api/privacy/monitor/compact', (route) => {
    state.compacts.push(route.request().postDataJSON());
    return route.fulfill({ json: { data: { alerts: 4642, freed_bytes: 43 * MB } } });
  });
  await page.goto(`${daemon.url}/settings?tab=storage#token=${daemon.token}`);
  return state;
}

const panel = (page: Page) => page.getByRole('region', { name: 'Storage & privacy', exact: true });
const tab = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: new RegExp(`^${name}\\b`) });

test('Storage & privacy opens More after Browser, is reached by the arrow keys, and shows what the Mac keeps', async ({
  page,
}) => {
  await open(page);
  const storage = tab(page, 'Storage & privacy');
  await expect(storage).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(/tab=storage/);
  // The arrow keys move from the open tab; Home and End go to the first and last, and the ends wrap.
  const browser = tab(page, 'Browser');
  await browser.click();
  // The keys move from the open tab, so wait until the click has opened this one.
  await expect(browser).toHaveAttribute('aria-current', 'page');
  await browser.press('ArrowDown');
  await expect(storage).toHaveAttribute('aria-current', 'page');
  await storage.press('ArrowDown');
  await expect(tab(page, 'Diagnostics')).toHaveAttribute('aria-current', 'page');
  await tab(page, 'Diagnostics').press('Home');
  await expect(tab(page, 'General')).toHaveAttribute('aria-current', 'page');
  const about = tab(page, 'About');
  await tab(page, 'General').press('ArrowUp');
  await expect(about).toHaveAttribute('aria-current', 'page');
  await about.press('ArrowDown');
  await expect(tab(page, 'General')).toHaveAttribute('aria-current', 'page');
  await tab(page, 'General').press('End');
  await expect(about).toHaveAttribute('aria-current', 'page');
  await about.press('ArrowUp');
  await expect(tab(page, 'Archive')).toHaveAttribute('aria-current', 'page');
  await tab(page, 'Archive').press('ArrowUp');
  await expect(tab(page, 'Diagnostics')).toHaveAttribute('aria-current', 'page');
  await tab(page, 'Diagnostics').press('ArrowUp');
  await expect(storage).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(/tab=storage/);

  const list = panel(page).getByRole('list', { name: 'What the console keeps' });
  await expect(panel(page)).toContainText('8.13 GB in all, for 34 Sessions, 2 with a run going.');
  await expect(list.getByRole('listitem')).toHaveCount(9);
  await expect(list.getByRole('listitem', { name: 'Session worktrees' })).toContainText('3.22 GB');
  await expect(list.getByRole('listitem', { name: 'Subagent worktrees' })).toContainText('2.15 GB');
  await expect(list.getByRole('listitem', { name: 'Attached files' })).toContainText('388 MB');
  await expect(list.getByRole('listitem', { name: 'Attached files' })).toContainText('339 MB belong to no Session');
  await expect(list.getByRole('listitem', { name: 'Database' })).not.toContainText('belong to no Session');
  // The transcripts are any agent's: no generic Claude wording.
  await expect(list.getByRole('listitem', { name: 'Agent transcripts' })).toContainText('1.46 GB');
  await expect(panel(page)).not.toContainText(/claude/i);
});

test('Clear what no Session holds asks first, then clears and says what it freed', async ({ page }) => {
  const state = await open(page);
  // 339 + 42 + 2 MB.
  await panel(page).getByRole('button', { name: 'Clear 383 MB' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Deletes 383 MB of attached files');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(state.cleans).toBe(0);

  await panel(page).getByRole('button', { name: 'Clear 383 MB' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(panel(page).getByRole('status')).toHaveText('Cleared 81 folders, freed 383 MB.');
  expect(state.cleans).toBe(1);
});

test('with nothing left behind, that button is off and says so', async ({ page }) => {
  await open(page, {
    ...REPORT,
    items: REPORT.items.map((one) => ({ ...one, leftover_bytes: one.leftover_bytes === null ? null : 0 })),
  });
  await expect(panel(page)).toContainText('Nothing is left behind by a deleted Session.');
  await expect(
    panel(page)
      .getByRole('button', { name: /^Clear$/ })
      .first(),
  ).toBeDisabled();
});

test('Delete ended Sessions asks first and sends the scope ended', async ({ page }) => {
  const state = await open(page);
  await expect(
    panel(page).getByText('Usage history stays for good; run details go after 90 days.', { exact: false }),
  ).toBeVisible();
  await panel(page).getByRole('button', { name: 'Delete ended Sessions', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('A Session with a run going stays.');
  await expect(dialog).toContainText('Cursor’s own copy of a conversation stays in the Cursor account’s folder');
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(panel(page).getByRole('status')).toHaveText('Deleted 32 Sessions, freed 1.17 GB.');
  expect(state.deletes).toEqual([{ scope: 'ended' }]);
});

test('Delete all Sessions stops the runs, needs DELETE typed, and sends the scope all', async ({ page }) => {
  const state = await open(page);
  await panel(page).getByRole('button', { name: 'Delete all Sessions' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Stops the 2 runs going, then deletes all 34 Sessions');
  await expect(dialog).toContainText('Cursor’s own copy of a conversation stays in the Cursor account’s folder');
  const confirm = dialog.getByRole('button', { name: 'Delete everything' });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Type DELETE to confirm').fill('delete');
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Type DELETE to confirm').fill('DELETE');
  await expect(confirm).toBeEnabled();
  expect(state.deletes).toEqual([]);
  await confirm.click();
  await expect(panel(page).getByRole('status')).toContainText('Deleted 32 Sessions');
  expect(state.deletes).toEqual([{ scope: 'all' }]);
});

test('cancelling any cleanup sends nothing', async ({ page }) => {
  const state = await open(page);
  await panel(page).getByRole('button', { name: 'Delete all Sessions' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await panel(page).getByRole('button', { name: 'Delete ended Sessions', exact: true }).click();
  await page.keyboard.press('Escape');
  expect(state.deletes).toEqual([]);
  expect(state.compacts).toEqual([]);
  expect(state.cleans).toBe(0);
});

test('Shrink the Monitor’s log lines clears resolved Alerts by age, or all of them', async ({ page }) => {
  // A dropdown closes when the page scrolls, so the window is tall enough that no control needs scrolling to.
  await page.setViewportSize({ width: 1280, height: 1800 });
  const state = await open(page);
  await expect(panel(page)).toContainText('4642 resolved Alerts hold 33 MB of log lines.');
  await panel(page).getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(panel(page).getByRole('status')).toHaveText('Cleared the log lines of 4642 Alerts, freed 43 MB.');
  expect(state.compacts).toEqual([{ older_than_days: 30 }]);

  await panel(page).getByRole('button', { name: 'Resolved Alerts to clear' }).click();
  await page.getByRole('option', { name: 'Every resolved Alert' }).click();
  await panel(page).getByRole('button', { name: 'Clear', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Clear', exact: true }).click();
  await expect.poll(() => state.compacts).toEqual([{ older_than_days: 30 }, { older_than_days: 0 }]);
});

test('Deleting by itself starts off, and each choice is saved as the privacy setting', async ({ page }) => {
  // A dropdown closes when the page scrolls, so the window is tall enough that no control needs scrolling to.
  await page.setViewportSize({ width: 1280, height: 1800 });
  const state = await open(page);
  await expect(panel(page).getByRole('button', { name: 'Delete ended Sessions automatically' })).toContainText('Off');
  await expect(
    panel(page).getByRole('button', { name: 'Clear resolved Alerts’ log lines automatically' }),
  ).toContainText('Off');

  await panel(page).getByRole('button', { name: 'Delete ended Sessions automatically' }).click();
  await page.getByRole('option', { name: 'After 30 days' }).click();
  await expect
    .poll(() => state.patches)
    .toEqual([{ privacy: { delete_ended_sessions_after_days: 30, clear_resolved_alert_samples_after_days: null } }]);
  await panel(page).getByRole('button', { name: 'Clear resolved Alerts’ log lines automatically' }).click();
  await page.getByRole('option', { name: 'After 7 days' }).click();
  await expect
    .poll(() => state.patches.at(-1))
    .toEqual({
      privacy: { delete_ended_sessions_after_days: 30, clear_resolved_alert_samples_after_days: 7 },
    });
  await panel(page).getByRole('button', { name: 'Delete ended Sessions automatically' }).click();
  await page.getByRole('option', { name: 'Off' }).click();
  await expect
    .poll(() => state.patches.at(-1))
    .toEqual({
      privacy: { delete_ended_sessions_after_days: null, clear_resolved_alert_samples_after_days: 7 },
    });
});

const worktrees = (page: Page) => panel(page).getByRole('region', { name: 'Worktrees' });

test('Remove worktrees nothing needs names the count and size, asks first, then says what it removed', async ({
  page,
}) => {
  const state = await open(page);
  await expect(worktrees(page)).toContainText('2 worktrees hold 3.22 GB.');
  await expect(worktrees(page)).toContainText('Removing may free less, because copied packages share disk blocks.');
  await worktrees(page).getByRole('button', { name: 'Remove', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Their branches and commits stay in the Repo.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(state.worktreeCleans).toBe(0);

  await worktrees(page).getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(panel(page).getByRole('status')).toHaveText('Removed 2 worktrees, up to 3.22 GB.');
  expect(state.worktreeCleans).toBe(1);
});

test('the kept worktrees say why they stay, leave out live Sessions, and Stop processes asks first', async ({
  page,
}) => {
  const state = await open(page);
  const kept = worktrees(page).getByRole('list', { name: 'Kept worktrees' });
  await expect(kept.getByRole('listitem')).toHaveCount(2);
  await expect(kept.getByRole('listitem', { name: 'agent-b1' })).toContainText('worktree-agent-b1');
  await expect(kept.getByRole('listitem', { name: 'agent-b1' })).toContainText('Used by 2 processes.');
  await expect(kept.getByRole('listitem', { name: 'agent-b2' })).toContainText('detached');
  await expect(kept.getByRole('listitem', { name: 'agent-b2' })).toContainText('changes that are not committed');
  await expect(kept.getByRole('listitem', { name: 'agent-b2' }).getByRole('button')).toHaveCount(0);
  await expect(worktrees(page)).not.toContainText('s-live');

  await kept.getByRole('button', { name: 'Stop processes' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Stops the 2 processes working inside this worktree');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(state.stops).toEqual([]);

  await kept.getByRole('button', { name: 'Stop processes' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stop processes' }).click();
  await expect(panel(page).getByRole('status')).toHaveText('Stopped 2 processes in agent-b1.');
  expect(state.stops).toEqual([{ path: '/Users/example/repo/.claude/worktrees/agent-b1' }]);
});

test('with no worktree to remove, Remove is off and says so', async ({ page }) => {
  await open(page, REPORT, { worktrees: [] });
  await expect(worktrees(page)).toContainText('No worktree is ready to remove.');
  await expect(worktrees(page).getByRole('button', { name: 'Remove', exact: true })).toBeDisabled();
  await expect(worktrees(page).getByRole('list', { name: 'Kept worktrees' })).toHaveCount(0);
});

test('a worktree list the daemon cannot read shows its message', async ({ page }) => {
  await open(page);
  // Added last, so it answers before the list `open` serves.
  await page.route('**/api/privacy/worktrees', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'git worktree list failed' } } }),
  );
  await page.reload();
  await expect(worktrees(page).getByRole('alert')).toContainText('git worktree list failed');
});
