import { mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, type Page, type Route, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = new Date().toISOString();
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const REPO = {
  id: 'r1',
  name: 'apis',
  path: '/work/apis',
  host: 'github',
  remote_slug: 'example/apis',
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 0,
};

const session = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: 'repo',
  title: `task ${id}`,
  model: 'claude-sonnet-5-5',
  effort: 'high',
  access_mode: 'supervised',
  agent: 'claude',
  supports: { edit: true, warm: true },
  account_id: null,
  repo_id: 'r1',
  branch: `feat/${id}`,
  pr_number: null,
  pr_action: null,
  extra_repo_ids: [],
  pull_request: null,
  pull_requests: [],
  alert_id: null,
  state: 'working',
  last_message_preview: null,
  last_error: null,
  created_at: NOW,
  last_active_at: NOW,
  queued_message: null,
  spawned_by: null,
  spawned: [],
  subagents: [],
  ...extra,
});

const split = (commands: number) => [
  { phase: 'thinking', ms: 60_000 },
  { phase: 'reading', ms: 90_000 },
  { phase: 'editing', ms: 60_000 },
  { phase: 'commands', ms: commands },
  { phase: 'waiting_you', ms: 0 },
];

const run = (id: string, extra: Record<string, unknown> = {}, sessionExtra: Record<string, unknown> = {}) => ({
  session: session(id, sessionExtra),
  running: true,
  outcome: null,
  started_at: ago(12),
  finished_at: null,
  can_resume: true,
  can_retry: true,
  subagents: [],
  health: 'on_track',
  health_reason: 'On track: Running pnpm lint',
  activity: 'Running pnpm lint',
  cost_usd: null,
  tokens: null,
  usage: null,
  limit: null,
  split: split(60_000),
  ...extra,
});

const RUNS = [
  run('slow', {
    health: 'slow',
    health_reason: 'Slow: pnpm test backend running 6m 10s, usual 40s',
    split: split(480_000),
    subagents: [
      {
        id: 't1',
        parent_id: null,
        description: 'Explore the writers',
        type: 'Explore',
        status: 'working',
        started_at: ago(10),
        finished_at: null,
      },
    ],
  }),
  run(
    'need',
    { health: 'needs_you', health_reason: 'Waiting on you for 4m: "Apply the fix to prod config too?"' },
    { state: 'waiting_input' },
  ),
  run('ok'),
  run(
    'bad',
    {
      running: false,
      outcome: 'failed',
      finished_at: ago(1),
      health: 'failed',
      health_reason: 'Failed: The agent ran `pnpm install` and it failed.',
    },
    { state: 'failed' },
  ),
  run(
    'stopped',
    {
      running: false,
      outcome: 'stopped',
      finished_at: ago(2),
      health: 'stopped',
      health_reason: 'Stopped by you. Play carries on.',
    },
    { state: 'idle' },
  ),
];

const STAGES = [
  ['read_task', 'Read task'],
  ['explore', 'Explore'],
  ['edit', 'Edit'],
  ['run_tests', 'Run tests'],
  ['fix', 'Fix'],
  ['commit', 'Commit + hooks'],
  ['open_pr', 'Open PR'],
].map(([id, label], index) => ({
  id,
  label,
  state: index < 3 ? 'done' : index === 3 ? 'now' : 'todo',
  stopped: null,
}));

const step = (id: string, summary: string, phase: string, startedMinutesAgo: number, tookMinutes: number | null) => ({
  id,
  agent_id: null,
  tool: summary.startsWith('$ ') ? 'Bash' : 'Read',
  summary,
  phase,
  started_at: ago(startedMinutesAgo),
  finished_at: tookMinutes === null ? null : ago(startedMinutesAgo - tookMinutes),
  waited_ms: 0,
  ok: tookMinutes === null ? null : true,
  error: null,
});

const detailOf = (id: string, extra: Record<string, unknown> = {}) => ({
  run: RUNS.find((one) => one.session.id === id),
  steps: [step('a', 'Read billing/writer.ts', 'reading', 11, 1), step('b', '$ pnpm test backend', 'commands', 8, null)],
  stages: STAGES,
  slow: null,
  failure: null,
  ...extra,
});

type Calls = { method: string; path: string; body: unknown }[];

/** A daemon with these runs; every control the page uses answers, and each call is kept in order. */
async function routeRuns(page: Page, runs: unknown[] = RUNS): Promise<Calls> {
  const calls: Calls = [];
  const answer = (route: Route, status: number, json?: unknown) => {
    const request = route.request();
    calls.push({
      method: request.method(),
      path: new URL(request.url()).pathname,
      body: request.postData() ? request.postDataJSON() : null,
    });
    return route.fulfill(json === undefined ? { status } : { status, json });
  };
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route('**/api/agent-runs', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { data: runs, meta: { next_cursor: null } } })
      : answer(route, 200, { data: { dismissed: 1 } }),
  );
  await page.route('**/api/agent-runs/usage', (route) =>
    route.fulfill({ json: { data: { cost_usd: 0.31, tokens: 48_000, runs: 4 } } }),
  );
  await page.route('**/api/agent-runs/stop-all', (route) => answer(route, 200, { data: { stopped: 3 } }));
  await page.route('**/api/agent-runs/slow', (route) =>
    route.fulfill({
      json: {
        data: detailOf('slow', {
          slow: {
            right_now: 'pnpm test backend has run 6m 10s. It usually takes 40s.',
            likely_cause: 'The command reaches the network.',
            also: 'A message is queued behind this run. It sends when the run ends.',
            suggestion: 'Stop the run and tell the agent to mock the call, or check the service it calls is up.',
          },
        }),
      },
    }),
  );
  await page.route('**/api/agent-runs/bad', (route) =>
    route.fulfill({
      json: {
        data: detailOf('bad', {
          failure: {
            kind: 'network_blocked',
            what_happened: 'The agent ran `pnpm install` and it failed.',
            likely_cause:
              'The command could not reach a host: no connection, a name that does not resolve, or a host that refused it.',
            what_to_do: 'Check the host is up and the Mac is online, then Retry.',
            raw: 'getaddrinfo ENOTFOUND registry.example.com',
            resets_at: null,
            resume_point: null,
          },
        }),
      },
    }),
  );
  await page.route(/\/api\/agent-runs\/(ok|need|stopped)$/, (route) =>
    route.fulfill({ json: { data: detailOf(route.request().url().split('/').pop() ?? 'ok') } }),
  );
  await page.route(/\/api\/agent-runs\/[^/]+$/, (route) => {
    if (route.request().method() === 'DELETE') return answer(route, 204);
    return route.fallback();
  });
  await page.route(/\/api\/sessions\/[^/]+\/(pause|stop)$/, (route) => answer(route, 204));
  await page.route(/\/api\/sessions\/[^/]+\/resume$/, (route) => answer(route, 202, { data: { message_id: 'm1' } }));
  await page.route(/\/api\/sessions\/[^/]+\/queue$/, (route) =>
    route.request().method() === 'PUT' ? answer(route, 200, { data: { queued: true } }) : answer(route, 204),
  );
  await page.route(/\/api\/sessions\/[^/]+\/queue\/send$/, (route) => answer(route, 204));
  return calls;
}

const calledPaths = (calls: Calls, method: string) =>
  calls.filter((call) => call.method === method).map((call) => call.path);

test('the page says which runs to look at and why, and the sidebar counts those that need you', async ({ page }) => {
  await routeRuns(page);
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);

  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: /^Runs/ }),
  ).toHaveAttribute('aria-current', 'page');
  const overview = page.getByRole('region', { name: 'Overview' });
  await expect(overview.getByTitle(/Going as usual/)).toContainText('1');
  await expect(overview.getByTitle(/much longer than the same step/)).toContainText('1');
  await expect(overview.getByTitle(/waits for your yes or no/)).toContainText('1');
  await expect(overview.getByTitle(/ended with an error/)).toContainText('1');
  await expect(overview).toContainText('5 runs · 48k tokens · about $0.31 today');
  await expect(overview).toContainText('1 run is slower than usual');
  await expect(overview).toContainText('1 run ended with an error');

  // Needs you first, then slow, then failed.
  const cards = page.locator('ul > li').filter({ has: page.getByRole('link', { name: /^Session · / }) });
  await expect(cards.nth(0)).toContainText('Session · task need');
  await expect(cards.nth(1)).toContainText('Session · task slow');
  await expect(cards.nth(1)).toContainText('Slow: pnpm test backend running 6m 10s, usual 40s');
  await expect(cards.nth(1)).toContainText('1 subagent (1 working)');
  await expect(cards.nth(2)).toContainText('Session · task bad');

  await expect(page.getByRole('link', { name: /^Settings, 1 agent runs wait on you/ })).toContainText('1');

  await page.getByRole('tab', { name: /Slow/ }).click();
  await expect(cards).toHaveCount(1);
  await page.getByRole('tab', { name: /Ended/ }).click();
  await expect(cards).toHaveCount(2);

  // The Sessions page drops a session id its list lacks, so the link's address is the stable thing to check.
  const failed = page.getByRole('link', { name: 'Session · task bad' });
  await expect(failed).toHaveAttribute('href', '/sessions?session=bad');
  await failed.click();
  await expect(page).toHaveURL(/\/sessions/);
});

test('a slow run opens to its stage, where the time went and why, and offers a way out', async ({ page }) => {
  const calls = await routeRuns(page);
  await page.goto(`${daemon.url}/agent-runs?run=slow#token=${daemon.token}`);

  await expect(page.getByText('Why this run is slow')).toBeVisible();
  await expect(page.getByText('The command reaches the network.')).toBeVisible();
  await expect(page.locator('[aria-current="step"]')).toHaveText(/Run tests/);
  await expect(page.getByText(/^Where the .* went/)).toBeVisible();
  await expect(page.getByText(/^Commands and tools/)).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Timeline/ })).toBeVisible();
  await expect(page.getByTitle('Explore the writers').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: /^Steps/ })).toBeVisible();
  await expect(page.getByText('pnpm test backend', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Stop and tell the agent to skip it' }).click();
  await expect
    .poll(() => calls.filter((call) => call.path.includes('/queue')).map((call) => `${call.method} ${call.path}`))
    .toEqual(['PUT /api/sessions/slow/queue', 'POST /api/sessions/slow/queue/send']);
});

test('a failed run says what happened, why and what to do, and Retry carries on', async ({ page }) => {
  const calls = await routeRuns(page);
  await page.goto(`${daemon.url}/agent-runs?run=bad#token=${daemon.token}`);

  await expect(page.getByText('Why this run ended')).toBeVisible();
  await expect(page.getByText('Network blocked', { exact: true })).toBeVisible();
  await expect(page.getByText(/could not reach a host/)).toBeVisible();
  await expect(page.getByText('ENOTFOUND registry.example.com')).toBeVisible();

  await page
    .locator('section', { hasText: 'Why this run ended' })
    .last()
    .getByRole('button', { name: 'Retry', exact: true })
    .click();
  await expect.poll(() => calledPaths(calls, 'POST')).toEqual(['/api/sessions/bad/resume']);
});

test('each run pauses, stops, plays, retries and dismisses, and Stop all asks first', async ({ page }) => {
  const calls = await routeRuns(page);
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);

  const card = (title: string) =>
    page.locator('ul > li').filter({ has: page.getByRole('link', { name: title, exact: true }) });
  await card('Session · task ok')
    .getByRole('button', { name: /^Pause/ })
    .click();
  await card('Session · task ok').getByRole('button', { name: 'Stop the run where it is' }).click();
  await card('Session · task stopped').getByRole('button', { name: /^Play/ }).click();
  await card('Session · task bad')
    .getByRole('button', { name: /^Retry/ })
    .click();
  await card('Session · task bad')
    .getByRole('button', { name: /^Dismiss/ })
    .click();
  await expect
    .poll(() => calls.map((call) => `${call.method} ${call.path}`))
    .toEqual([
      'POST /api/sessions/ok/pause',
      'POST /api/sessions/ok/stop',
      'POST /api/sessions/stopped/resume',
      'POST /api/sessions/bad/resume',
      'DELETE /api/agent-runs/bad',
    ]);

  await page.getByRole('button', { name: 'Stop all' }).click();
  await expect(page.getByRole('alertdialog', { name: 'Stop 3 runs?' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  expect(calls.some((call) => call.path.endsWith('/stop-all'))).toBe(false);
  await page.getByRole('button', { name: 'Stop all' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Stop all' }).click();
  await expect.poll(() => calls.some((call) => call.path.endsWith('/stop-all'))).toBe(true);

  await page.getByRole('button', { name: 'Dismiss ended' }).click();
  await expect.poll(() => calls.some((call) => call.method === 'DELETE' && call.path === '/api/agent-runs')).toBe(true);
});

test('with nothing running the page says so, and the tray links to it', async ({ page }) => {
  await routeRuns(page, []);
  await page.goto(`${daemon.url}/repos#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Running agents' }).click();
  await page.getByRole('link', { name: 'Open Agent runs' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=runs$/);
  await expect(page.getByRole('region', { name: 'Overview' })).toContainText('Nothing running');
  await expect(page.getByRole('dialog', { name: 'Agent runs' })).toHaveCount(0);
});

test('the tray closes after its link to the page already open, and on a click outside or Escape', async ({ page }) => {
  await routeRuns(page, []);
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);
  const tray = page.getByRole('dialog', { name: 'Agent runs' });
  const button = page.getByRole('button', { name: 'Running agents' });

  await button.click();
  await expect(tray).toBeVisible();
  await tray.getByRole('link', { name: 'Open Agent runs' }).click();
  await expect(page).toHaveURL(/\/settings\?tab=runs$/);
  await expect(tray).toHaveCount(0);

  await button.click();
  await expect(tray).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tray).toHaveCount(0);

  await button.click();
  await page.locator('main').click({ position: { x: 5, y: 5 } });
  await expect(tray).toHaveCount(0);
});

test('the tray header holds Dismiss all ended and an Open Agent runs icon, with no counts line or footer, and the chips count', async ({
  page,
}) => {
  const calls = await routeRuns(page);
  await page.goto(`${daemon.url}/repos#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Running agents' }).click();
  const tray = page.getByRole('dialog', { name: 'Agent runs' });

  await expect(tray.getByRole('tab', { name: /^All 5/ })).toBeVisible();
  await expect(tray.getByRole('tab', { name: /^Going 3/ })).toBeVisible();
  await expect(tray.getByRole('tab', { name: /^Needs you 1/ })).toBeVisible();
  await expect(tray.getByRole('tab', { name: /^Ended 2/ })).toBeVisible();
  await expect(tray).not.toContainText(/\d going ·/);
  await expect(tray).not.toContainText('Click a title to open that Session');
  await expect(tray.getByText('Open Agent runs →')).toHaveCount(0);

  // One header row: the title, the buttons and the icon link sit on the same line.
  const middle = async (locator: ReturnType<typeof tray.locator>) => {
    const box = await locator.boundingBox();
    return (box?.y ?? 0) + (box?.height ?? 0) / 2;
  };
  const dismiss = tray.getByRole('button', { name: 'Dismiss all ended' });
  const open = tray.getByRole('link', { name: 'Open Agent runs' });
  expect(Math.abs((await middle(dismiss)) - (await middle(open)))).toBeLessThan(4);
  expect(Math.abs((await middle(tray.getByText('5 agent runs'))) - (await middle(open)))).toBeLessThan(4);
  await expect(open).toHaveAttribute('href', '/settings?tab=runs');
  await expect(open).toHaveAttribute('title', /health, time, errors/);

  // Wider and taller than before, and never taller than 70% of the window.
  const box = await tray.boundingBox();
  const height = page.viewportSize()?.height ?? 720;
  expect(box?.width ?? 0).toBeGreaterThanOrEqual(720);
  expect(box?.height ?? 0).toBeLessThanOrEqual(height * 0.7 + 1);

  await dismiss.click();
  await expect.poll(() => calls.some((call) => call.method === 'DELETE' && call.path === '/api/agent-runs')).toBe(true);
});

test('the tray lists three going runs, Show all and Show less fold the rest, and an opened run shows why it is slow', async ({
  page,
}) => {
  await routeRuns(page, [...RUNS, run('ok2'), run('ok3'), run('ok4')]);
  await page.goto(`${daemon.url}/repos#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Running agents' }).click();
  const tray = page.getByRole('dialog', { name: 'Agent runs' });
  const going = tray.getByRole('link', { name: /^Session · task (slow|ok\d?)$/ });

  await expect(going).toHaveCount(3);
  await tray.getByRole('button', { name: 'Show all' }).click();
  await expect(going).toHaveCount(5);
  await tray.getByRole('button', { name: 'Show less' }).click();
  await expect(going).toHaveCount(3);

  // The header stays inside the window however many runs there are.
  const top = await tray.evaluate((node) => node.getBoundingClientRect().top);
  expect(top).toBeGreaterThanOrEqual(0);

  await tray.getByRole('button', { name: 'Show details of task slow' }).click();
  await expect(tray.getByText('Why this run is slow')).toBeVisible();
  await expect(tray.getByText('The command reaches the network.')).toBeVisible();
  await expect(tray.getByRole('heading', { name: /^Timeline/ })).toBeVisible();

  // The narrow popover hides nothing: each lane says its calls, each tick its time since the start, and the last tick
  // shows whole inside the box.
  const lane = tray.locator('[data-lane="main"]');
  await expect(lane).toBeVisible();
  expect((await lane.boundingBox())?.height).toBeGreaterThanOrEqual(40);
  await expect(tray.locator('[data-lane-label="main"]')).toContainText('Main agent');
  await expect(tray.locator('[data-lane-label="main"]')).toContainText(/\d+ calls?/);
  const ticks = tray.getByTestId('timeline-axis').locator('[data-tick]');
  await expect(ticks.first()).toContainText(/\+\d/);
  const box = await tray.getByTestId('timeline').locator('div.overflow-auto').first().boundingBox();
  const end = await ticks.last().evaluate((node) => {
    const label = node.getBoundingClientRect();
    const text = [...node.children].map((child) => child.getBoundingClientRect().right);
    return Math.max(label.right, ...text);
  });
  expect(end).toBeLessThanOrEqual((box?.x ?? 0) + (box?.width ?? 0));
});

// ---- A Session that ended on a usage limit after fanning out to 12 subagents, with a long quiet stretch. ----

const T0 = Date.now() - 25 * 60_000;
/** Minutes after the run began, as an ISO time; every instant here is a whole number of seconds. */
const at = (minutes: number) => new Date(T0 + Math.round(minutes * 60_000)).toISOString();

const FINDINGS = [
  'fraud prevention A',
  'fraud prevention B',
  'cart check',
  'collection page',
  'HTML injection',
  'XSS short',
  'XSS long description',
  'XSS keyword',
  'product search',
  'general search',
  'highlight',
  'FB DM template',
];
const FAILED = new Set([2, 12]);

const findings = FINDINGS.map((name, index) => {
  const n = index + 1;
  const started = 1.2 + 0.2 * n;
  return {
    id: `f${n}`,
    // Finding 6 runs under 5, and 8 under 7.
    parent_id: n === 6 ? 'f5' : n === 8 ? 'f7' : null,
    description: `Finding ${n} ${name}`,
    type: 'general-purpose',
    status: FAILED.has(n) ? 'failed' : 'done',
    started_at: at(started),
    finished_at: at(started + 4),
  };
});

const lanestep = (
  id: string,
  agent: string | null,
  tool: string,
  summary: string,
  phase: string,
  from: number,
  to: number,
  extra: Record<string, unknown> = {},
) => ({
  id,
  agent_id: agent,
  tool,
  summary,
  phase,
  started_at: at(from),
  finished_at: at(to),
  waited_ms: 0,
  ok: true,
  error: null,
  ...extra,
});

const LIMIT_STEPS = [
  lanestep('m1', null, 'Read', 'Read src/orders/service.ts', 'reading', 0, 0.2),
  lanestep('m2', null, 'Read', 'Read src/orders/writer.ts', 'reading', 0.3, 0.5),
  lanestep('m3', null, 'Read', 'Read src/billing/schema.ts', 'reading', 0.6, 0.8),
  lanestep('mt', null, 'Task', 'Task Fan out the findings', 'commands', 1, 9),
  lanestep('mc', null, 'Bash', '$ pnpm test backend', 'commands', 12, 12.5),
  ...findings.flatMap((one, index) => {
    const n = index + 1;
    const start = 1.2 + 0.2 * n;
    const bad = FAILED.has(n);
    return [
      lanestep(`f${n}a`, one.id, 'Read', `Read src/finding${n}/index.ts`, 'reading', start + 0.2, start + 0.8),
      lanestep(`f${n}b`, one.id, 'Grep', `Grep finding${n}`, 'reading', start + 1, start + 1.6),
      lanestep(
        `f${n}c`,
        one.id,
        'Bash',
        `$ rg -n "finding${n}" src; git diff --name-only origin/main...HEAD; cat src/finding${n}/index.ts`,
        'commands',
        start + 2,
        start + 3,
        bad ? { ok: false, error: n === 2 ? 'could not read the base branch' : 'rate_limit_error' } : {},
      ),
    ];
  }),
];

const tok = (input: number, output: number, cache_read: number, cache_write: number) => ({
  input,
  output,
  cache_read,
  cache_write,
});
const MAIN_TOKENS = tok(30_000, 10_000, 200_000, 44_000);
const SUB_TOKENS = tok(7_500, 2_500, 58_000, 8_000);
const ALL_TOKENS = tok(30_000 + 12 * 7_500, 10_000 + 12 * 2_500, 200_000 + 12 * 58_000, 44_000 + 12 * 8_000);
const sumTokens = (t: ReturnType<typeof tok>) => t.input + t.output + t.cache_read + t.cache_write;
/** The fixture's own cost: $0.24 for the main agent and $0.05 for each subagent. */
const COST = { main: 0.24, each: 0.05, all: 0.84 };

const RESETS = new Date(Date.now() + (2 * 60 + 38) * 60_000).toISOString();

const limitRun = run(
  'limit',
  {
    running: false,
    outcome: 'rate_limited',
    started_at: at(0),
    finished_at: at(14),
    health: 'failed',
    health_reason: 'Failed: The Claude account hit its usage limit.',
    activity: null,
    subagents: findings,
    cost_usd: COST.all,
    tokens: sumTokens(ALL_TOKENS),
    usage: {
      total: { tokens: ALL_TOKENS, cost_usd: COST.all },
      main: { tokens: MAIN_TOKENS, cost_usd: COST.main },
      subagents: {
        tokens: tok(12 * 7_500, 12 * 2_500, 12 * 58_000, 12 * 8_000),
        cost_usd: COST.all - COST.main,
      },
      by_agent: [
        { agent_id: null, tokens: MAIN_TOKENS, cost_usd: COST.main },
        ...findings.map((one) => ({ agent_id: one.id, tokens: SUB_TOKENS, cost_usd: COST.each })),
      ],
      reported_cost_usd: 58.7,
      models: ['claude-sonnet-5-5'],
    },
    limit: { since: at(13), resets_at: RESETS },
    split: [],
  },
  { account_id: 'acc1', state: 'failed', title: 'security findings' },
);

const LIMIT_STAGES = [
  ['read_task', 'Read task', 'done', null],
  ['explore', 'Explore', 'done', null],
  ['analyze', 'Analyze', 'now', { tone: 'limit', label: 'Stopped here: usage limit' }],
  ['report', 'Report', 'todo', null],
].map(([id, label, state, stopped]) => ({ id, label, state, stopped }));

const LIMIT_DETAIL = {
  run: limitRun,
  steps: LIMIT_STEPS,
  stages: LIMIT_STAGES,
  slow: null,
  failure: {
    kind: 'rate_limited',
    what_happened: 'The Claude account hit its usage limit.',
    likely_cause: 'The account used up its usage window. Longer runs and larger models use it fastest.',
    what_to_do: 'Switch to another account in Settings › Accounts, or Retry after the limit resets.',
    raw: 'rate_limit_error: usage limit reached for this account',
    blocked_host: null,
    resets_at: RESETS,
    resume_point: 'Finding 12 (11 of 12 subagents finished)',
  },
};

const ACCOUNT = (id: string, email: string, extra: Record<string, unknown> = {}) => ({
  id,
  label: email,
  position: 0,
  signed_in: true,
  agent: 'claude',
  signing_in: false,
  enabled: true,
  email,
  plan: 'max',
  five_hour_pct: 100,
  five_hour_resets_at: null,
  weekly_pct: 40,
  weekly_resets_at: null,
  usage_seen_at: null,
  last_checked_at: null,
  created_at: NOW,
  is_active: false,
  sign_in_link: null,
  ...extra,
});

async function routeLimitRun(page: Page) {
  await routeRuns(page, [limitRun]);
  await page.route('**/api/agent-runs/limit', (route) => route.fulfill({ json: { data: LIMIT_DETAIL } }));
  await page.route('**/api/agent-accounts', (route) =>
    route.fulfill({
      json: {
        data: [
          ACCOUNT('acc1', 'dev@example.com', { is_active: true }),
          ACCOUNT('acc2', 'other@example.com', { five_hour_pct: 5 }),
        ],
        meta: {
          next_cursor: null,
          active_account_id: 'acc1',
          smart_pick: null,
          active_by_agent: {
            claude: 'acc1',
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
}

const seconds = (text: string) => {
  const hours = /(\d+)h/.exec(text);
  const minutes = /(\d+)m/.exec(text);
  const secs = /(\d+)s/.exec(text);
  return Number(hours?.[1] ?? 0) * 3600 + Number(minutes?.[1] ?? 0) * 60 + Number(secs?.[1] ?? 0);
};

for (const size of [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
]) {
  test(`a run that ended on a usage limit with 12 subagents reads whole at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await routeLimitRun(page);
    await page.goto(`${daemon.url}/agent-runs?run=limit#token=${daemon.token}`);
    const card = page
      .locator('ul > li')
      .filter({ has: page.getByRole('link', { name: 'Session · security findings' }) });

    // The phases are the run's own, the one it stopped in says why.
    await expect(page.getByText('Stopped here: usage limit')).toBeVisible();
    await expect(page.locator('[aria-current="step"]')).toHaveText(/Analyze/);

    // Nothing in the facts is cut short, and the usage reads as the fixture's own counts and prices.
    const facts = page.getByTestId('run-facts');
    await expect(facts).toContainText('dev@example.com');
    await expect(facts).toContainText('Session');
    const usage = facts
      .locator('div')
      .filter({ hasText: /^Usage/ })
      .locator('dd');
    await expect(usage).toHaveText(`1.2M tok · $${COST.all.toFixed(2)}`);
    await expect(usage).toHaveAttribute(
      'title',
      /input 120,000 · output 40,000 · cache read 896,000 · cache write 140,000/,
    );
    await expect(usage).toHaveAttribute('title', /The SDK reported \$58\.70/);
    for (const dd of await facts.locator('dd').all()) {
      const [scroll, client] = await dd.evaluate((node) => [node.scrollWidth, node.clientWidth]);
      expect(scroll, (await dd.textContent()) ?? '').toBeLessThanOrEqual(client + 1);
    }

    // The breakdown adds up to the run's time, which is the header's.
    const heading = page.getByRole('heading', { name: /^Where the .* went/ });
    await expect(heading).toContainText('waiting on 12 subagents');
    const total = seconds(((await heading.textContent()) ?? '').replace(/^Where the /, '').replace(/ went.*/s, ''));
    const header = (await card.locator('time').first().textContent()) ?? '';
    expect(total).toBe(seconds(header));
    expect(total).toBe(14 * 60);
    const legend = page.getByTestId('legend');
    const parts = await legend.locator('li').evaluateAll((nodes) =>
      nodes.map((node) => {
        const value = node.querySelector('span:last-child')?.textContent ?? '';
        return [(node.textContent ?? '').replace(value, '').trim(), value];
      }),
    );
    expect(parts.map(([name]) => name)).toEqual([
      'Thinking',
      'Reading',
      'Editing',
      'Commands and tools',
      'Subagents',
      'Waiting on you',
      'Waiting on limit',
    ]);
    expect(parts.reduce((sum, [, value]) => sum + seconds(value as string), 0)).toBe(total);
    expect(Object.fromEntries(parts as [string, string][])['Waiting on limit']).toBe('1m 00s');

    // Subagent table: longest first, a click lists only that subagent's steps.
    const table = page.getByRole('table');
    await expect(table.getByRole('row')).toHaveCount(1 + 8);
    await table.getByRole('button', { name: /Finding 2 / }).click();
    await expect(page.getByRole('button', { name: /^Only Finding 2/ })).toBeVisible();
    await expect(page.getByText('Finding 2 fraud prevention B (3 steps)')).toBeVisible();
    await page.getByRole('button', { name: /^Only Finding 2/ }).click();

    // The timeline draws thinking, folds the long quiet stretch into an idle band, and counts its lanes.
    await expect(page.getByText('12 subagents · 10 done · 2 failed')).toBeVisible();
    await expect(page.locator('[data-lane="main"] [data-phase="thinking"]').first()).toBeVisible();
    await expect(page.locator('[data-lane="f3"] [data-phase="thinking"]').first()).toBeAttached();
    await expect(page.getByTestId('idle-gap')).toContainText('3m 00s idle');
    await expect(page.getByRole('button', { name: 'Show 4 more' })).toBeVisible();
    await expect(page.locator('[data-lane^="f"]')).toHaveCount(8);
    await page.getByRole('button', { name: 'Show 4 more' }).click();
    await expect(page.locator('[data-lane^="f"]')).toHaveCount(12);
    await page.getByRole('tab', { name: 'Failed', exact: true }).click();
    await expect(page.locator('[data-lane^="f"]')).toHaveCount(2);
    await page.getByRole('tab', { name: 'All', exact: true }).click();

    // A failure marker names the error and jumps to its step.
    const marker = page.getByRole('button', { name: /^Finding 2 fraud prevention B failed/ });
    await expect(marker).toHaveAttribute('title', /could not read the base branch/);
    await marker.click();
    await expect(page.locator('#step-f2c')).toBeVisible();
    await expect(page.locator('#step-f2c')).toContainText('could not read the base branch');

    // The ended panel names the account, the reset and where a retry resumes.
    await expect(page.getByText('dev@example.com used up its usage window.')).toBeVisible();
    await expect(page.getByText(/^Resets at .* \(in 2h 3\dm/)).toBeVisible();
    await expect(page.getByText('Finding 12 (11 of 12 subagents finished)')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Switch account and Retry' })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Retry after reset' })).toBeDisabled();

    // The run header stays in view while the detail scrolls.
    const head = card.locator('> div').first();
    await page.getByRole('heading', { name: /^Steps/ }).scrollIntoViewIfNeeded();
    await expect(head).toBeInViewport();

    mkdirSync(path.join(tmpdir(), 'ops-console-shots'), { recursive: true });
    // A window tall enough for the whole card, so the sticky header does not cover the rest in the picture.
    await page.setViewportSize({ width: size.width, height: 3400 });
    await page.screenshot({ path: path.join(tmpdir(), 'ops-console-shots', `limit-${size.width}.png`) });
  });
}

test('a queued message on the Agent runs page can be deleted from the opened run, after asking', async ({ page }) => {
  const queued = run('ok', {}, { queued_message: 'later, add a test' });
  const calls = await routeRuns(page, [queued]);
  await page.goto(`${daemon.url}/agent-runs?run=ok#token=${daemon.token}`);

  // The card only reads the queued message; the opened run has Delete beside Send now and Take back.
  await expect(page.getByText('“later, add a test”')).toHaveCount(2);
  const remove = page.getByRole('button', { name: 'Delete', exact: true });
  await expect(remove).toHaveCount(1);
  const cleared = () => calledPaths(calls, 'DELETE').filter((path) => path.endsWith('/queue'));

  await remove.click();
  const ask = page.getByRole('alertdialog', { name: 'Delete the queued message?' });
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toHaveCount(0);
  expect(cleared()).toEqual([]);

  await remove.click();
  await ask.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(cleared).toEqual(['/api/sessions/ok/queue']);
});

/** The button of one of the console's own dropdown filters. */
const filterButton = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });

/** Opens a dropdown filter and picks one option from its list. */
async function pickFilter(page: Page, label: string, option: string) {
  await filterButton(page, label).click();
  const list = page.getByRole('listbox', { name: label });
  await list.getByRole('option', { name: option, exact: true }).click();
  await expect(list).toHaveCount(0);
}

const routeAccounts = (page: Page) =>
  page.route('**/api/agent-accounts', (route) =>
    route.fulfill({
      json: {
        data: [ACCOUNT('acc1', 'dev@example.com', { is_active: true }), ACCOUNT('acc2', 'other@example.com')],
        meta: {
          next_cursor: null,
          active_account_id: 'acc1',
          smart_pick: null,
          active_by_agent: {
            claude: 'acc1',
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
          removed: [
            {
              id: 'gone',
              email: 'left@example.com',
              label: 'left@example.com',
              removed_at: '2026-12-01T10:00:00.000Z',
            },
          ],
        },
      },
    }),
  );

const REASON = {
  failure_class: 'provider_error',
  message: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}\nrequest id req_0123',
  code: 'overloaded',
  retryable: true,
  resets_at: null,
  failed_tool: null,
  agent_type: null,
};

const FACTS = {
  account_id: 'acc2',
  purpose: 'chat',
  models: [
    { model: 'claude-sonnet-5-5', tokens: 900_000, cost_usd: 2 },
    { model: 'claude-haiku-5-5', tokens: 300_000, cost_usd: 0.5 },
  ],
  skill: { kind: 'project', name: 'debugging-routes' },
  approvals: 3,
  subagent_errors: [
    {
      agent_id: 't1',
      failure_class: 'transport_error',
      message: 'ECONNRESET reading https://logs.example.com',
      retryable: true,
    },
  ],
};

test('a failed run says why up front, its failed subagent too, and the opened run lists what it ran on', async ({
  page,
}) => {
  const reasoned = run(
    'reasoned',
    {
      running: false,
      outcome: 'failed',
      finished_at: ago(1),
      health: 'failed',
      health_reason: 'Failed: The agent ran `pnpm build` and it failed.',
      reason: REASON,
      subagents: [
        {
          id: 't1',
          parent_id: null,
          description: 'Read the logs',
          type: 'Explore',
          status: 'failed',
          started_at: ago(5),
          finished_at: ago(4),
        },
      ],
    },
    {
      state: 'failed',
      account_id: 'acc1',
      spawned: [
        {
          id: 'kid',
          title: 'Follow-up Session',
          call_id: null,
          repo_name: 'apis',
          branch: null,
          state: 'idle',
          run_outcome: null,
          pull_request: null,
        },
      ],
    },
  );
  await routeRuns(page, [reasoned]);
  await routeAccounts(page);
  await page.route('**/api/agent-runs/reasoned', (route) =>
    route.fulfill({
      json: { data: { run: reasoned, steps: [], stages: [], slow: null, failure: null, facts: FACTS } },
    }),
  );
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);

  // The card says the class and the exact error without opening: the first line, and the rest on request.
  const card = page.locator('ul > li').filter({ has: page.getByRole('link', { name: 'Session · task reasoned' }) });
  const reason = card.getByTestId('run-reason');
  await expect(reason).toContainText('Provider error');
  await expect(reason).toContainText('API Error: 529');
  await expect(reason).toContainText('Retry may work');
  await expect(reason).not.toContainText('req_0123');
  await reason.getByRole('button', { name: 'Full error' }).click();
  await expect(reason).toContainText('req_0123');

  await card
    .getByRole('button', { name: /Show details/ })
    .first()
    .click();
  const facts = page.getByTestId('run-facts');
  const value = (name: string) =>
    facts
      .locator('div')
      .filter({ hasText: new RegExp(`^${name}`) })
      .locator('dd');
  // The run ran on the second account; the Session uses the first now.
  await expect(value('Ran on')).toHaveText('other@example.comClaude Code');
  await expect(value('Ran on').getByTitle('Claude Code')).toBeVisible();
  await expect(value('Ran on')).toHaveAttribute('title', 'The Session uses dev@example.com now.');
  await expect(value('Purpose')).toHaveText('Your message');
  await expect(value('Models used')).toHaveText('Sonnet 80% · Haiku 20%');
  await expect(value('Skill')).toHaveText('debugging-routes');
  // A Session follows no Playbook: its run names only the skill its message ran.
  await expect(value('Playbook')).toHaveCount(0);
  await expect(value('Approvals')).toHaveText('3');
  await expect(value('Effort')).toHaveText('High');
  await expect(page.getByTestId('spawned').getByRole('link', { name: 'Follow-up Session' })).toHaveAttribute(
    'href',
    '/sessions?session=kid',
  );

  // The failed subagent's row carries why it failed.
  const why = page.getByTestId('subagent-reason');
  await expect(why).toContainText('Transport error');
  await expect(why).toContainText('ECONNRESET reading https://logs.example.com');
});

const failure = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  source: 'run',
  session_id: `s-${id}`,
  session_title: `Fix ${id}`,
  session_exists: true,
  run_started_at: ago(30),
  at: ago(5),
  account_id: 'acc1',
  purpose: 'chat',
  outcome: 'failed',
  failure_class: 'provider_error',
  message: 'API Error: 529 overloaded',
  code: 'overloaded',
  retryable: true,
  resets_at: null,
  failed_tool: null,
  agent_id: null,
  agent_type: null,
  ...extra,
});

const FAILURES = [
  failure('cart', { failed_tool: 'Bash', message: 'API Error: 529 overloaded\nrequest id req_0123' }),
  failure('limit', {
    outcome: 'rate_limited',
    failure_class: 'usage_limit',
    message: "You've hit your limit",
    code: 'rate_limit',
    resets_at: new Date(Date.now() + 3_600_000).toISOString(),
    account_id: 'acc2',
  }),
  failure('logs', {
    source: 'subagent',
    outcome: null,
    failure_class: 'transport_error',
    message: 'ECONNRESET reading https://logs.example.com',
    code: null,
    agent_id: 't1',
    agent_type: 'Explore',
    at: ago(90),
    account_id: 'gone',
  }),
  failure('gone', {
    session_exists: false,
    session_title: 'Index the order logs',
    account_id: null,
    outcome: 'interrupted',
    failure_class: 'interrupted',
    message: 'The console restarted while the run went.',
    code: null,
    at: ago(60 * 24 * 3),
  }),
];

/** A daemon whose failures list answers from `FAILURES`, narrowed and paged as the daemon does; each request is kept. */
async function routeFailures(page: Page, pageSize = 3) {
  const requests: URL[] = [];
  await page.route(/\/api\/agent-runs\/failures\?/, (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const classes = url.searchParams.get('class')?.split(',');
    const account = url.searchParams.get('account');
    const type = url.searchParams.get('agent_type');
    const source = url.searchParams.get('source');
    const rows = FAILURES.filter(
      (one) =>
        (!classes || classes.includes(one.failure_class)) &&
        (account === null || (account === 'none' ? one.account_id === null : one.account_id === account)) &&
        (type === null || one.agent_type === type) &&
        (source === null || one.source === source),
    );
    const from = Number(url.searchParams.get('cursor') ?? 0);
    const next = from + pageSize < rows.length ? String(from + pageSize) : null;
    return route.fulfill({ json: { data: rows.slice(from, from + pageSize), meta: { next_cursor: next } } });
  });
  return requests;
}

test('the Failed tile splits by how the runs failed, and a part opens the table on those classes', async ({ page }) => {
  const limited = run(
    'limited',
    {
      running: false,
      outcome: 'rate_limited',
      finished_at: ago(2),
      health: 'failed',
      health_reason: 'Failed: The Claude account hit its usage limit.',
    },
    { state: 'failed' },
  );
  await routeRuns(page, [RUNS[3], limited]);
  await routeAccounts(page);
  const requests = await routeFailures(page);
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);

  const parts = page.getByTestId('failed-parts');
  await expect(parts.getByRole('button', { name: 'Limit 1' })).toBeVisible();
  await expect(parts.getByRole('button', { name: 'Signed out 0' })).toBeVisible();
  await expect(parts.getByRole('button', { name: 'Error 1' })).toBeVisible();
  await expect(parts.getByRole('button', { name: 'Interrupted 0' })).toBeVisible();

  await parts.getByRole('button', { name: 'Limit 1' }).click();
  await expect(page).toHaveURL(/view=failures/);
  await expect(filterButton(page, 'Class')).toHaveText('Usage limit');
  await expect(page.getByTestId('failure-row')).toHaveCount(1);
  await expect(page.getByTestId('failure-row')).toContainText("You've hit your limit");
  expect(requests.at(-1)?.searchParams.get('class')).toBe('usage_limit');

  // Every class that is not a limit, a sign-in or a restart is an error.
  await page.getByRole('navigation', { name: 'Settings' }).getByRole('button', { name: /^Runs/ }).click();
  await parts.getByRole('button', { name: 'Error 1' }).click();
  await expect(filterButton(page, 'Class')).toHaveText('Any error');
  expect(requests.at(-1)?.searchParams.get('class')?.split(',').sort()).toEqual(
    ['permission_error', 'provider_error', 'tool_error', 'transport_error', 'unknown'].sort(),
  );
  await expect(page.getByTestId('failure-row')).toHaveCount(2);
});

test('the failures table links each row to its Session, filters, pages, and shows the whole error on request', async ({
  page,
}) => {
  await routeRuns(page, []);
  await routeAccounts(page);
  const requests = await routeFailures(page);
  await page.goto(`${daemon.url}/agent-runs?view=failures#token=${daemon.token}`);

  const rows = page.getByTestId('failure-row');
  await expect(rows).toHaveCount(3);
  expect(requests[0]?.searchParams.get('range')).toBe('7d');
  const cart = rows.filter({ hasText: 'Fix cart' });
  await expect(cart.getByRole('link', { name: 'Fix cart' })).toHaveAttribute('href', '/sessions?session=s-cart');
  await expect(cart).toContainText('dev@example.com');
  await expect(cart).toContainText('Provider error');
  await expect(cart).toContainText('Bash');
  await expect(cart).toContainText('May work');
  const limit = rows.filter({ hasText: 'Fix limit' });
  await expect(limit).toContainText('other@example.com');
  await expect(limit).toContainText('Usage limit');
  const logs = rows.filter({ hasText: 'Fix logs' });
  await expect(logs).toContainText('a subagent failed');
  await expect(logs).toContainText('Explore · t1');
  // An account removed since reads by its kept email, with the chip.
  await expect(logs).toContainText('left@example.com');
  await expect(logs).toContainText('Removed');
  await expect(cart).not.toContainText('Removed');

  // The first line shows; the rest opens on request.
  await expect(cart).not.toContainText('req_0123');
  await cart.getByRole('button', { name: 'Full error' }).click();
  await expect(cart).toContainText('req_0123');

  // A Session that was deleted has no link, and the row stays.
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(rows).toHaveCount(4);
  const gone = rows.filter({ hasText: 'Deleted Session' });
  await expect(gone.getByRole('link')).toHaveCount(0);
  await expect(gone).toContainText('Interrupted');
  await expect(gone).toContainText('Not attributed');
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);

  // The filters are the console's own dropdowns, never the OS menu: the arrow keys open one on the ticked option.
  await expect(page.locator('select')).toHaveCount(0);
  await filterButton(page, 'Class').focus();
  await page.keyboard.press('ArrowDown');
  const list = page.getByRole('listbox', { name: 'Class' });
  await expect(list.getByRole('option', { name: 'All classes', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(list.getByRole('option', { name: 'All classes', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('option', { name: 'Usage limit', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(filterButton(page, 'Class')).toBeFocused();

  await pickFilter(page, 'Class', 'Usage limit');
  await expect(rows).toHaveCount(1);
  await expect(page).toHaveURL(/class=usage_limit/);
  expect(requests.at(-1)?.searchParams.get('class')).toBe('usage_limit');
  await filterButton(page, 'Class').click();
  await expect(
    page.getByRole('listbox', { name: 'Class' }).getByRole('option', { name: 'Usage limit', exact: true }),
  ).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');

  await pickFilter(page, 'Class', 'Tool error');
  await expect(page.getByText(/No failures match these filters in the last 7 days/)).toBeVisible();
  await pickFilter(page, 'Class', 'All classes');
  await expect(filterButton(page, 'Account')).toHaveText('All accounts');
  await pickFilter(page, 'Account', 'Not attributed');
  await expect(rows).toHaveCount(1);
  expect(requests.at(-1)?.searchParams.get('account')).toBe('none');

  await pickFilter(page, 'Account', 'All accounts');
  await page.getByRole('group', { name: 'Range' }).getByRole('button', { name: '30 days' }).click();
  await expect.poll(() => requests.at(-1)?.searchParams.get('range')).toBe('30d');
});

test('the Usage page can open the table for one subagent type', async ({ page }) => {
  await routeRuns(page, []);
  await routeAccounts(page);
  const requests = await routeFailures(page);
  await page.goto(`${daemon.url}/agent-runs?view=failures&type=Explore&source=subagent#token=${daemon.token}`);

  await expect(page.getByTestId('failure-row')).toHaveCount(1);
  expect(requests.at(-1)?.searchParams.get('agent_type')).toBe('Explore');
  expect(requests.at(-1)?.searchParams.get('source')).toBe('subagent');
  await page.getByRole('button', { name: /Subagent type Explore, remove this filter/ }).click();
  await expect(page.getByTestId('failure-row')).toHaveCount(3);
  expect(requests.at(-1)?.searchParams.get('agent_type')).toBeNull();
});

const SUBAGENT = (id: string, type: string, status: string, started: string, finished: string, cost: number) => ({
  agent_id: id,
  parent_id: null,
  type,
  description: `${type} work`,
  status,
  started_at: `2026-12-09T10:${started}:00.000Z`,
  finished_at: `2026-12-09T10:${finished}:00.000Z`,
  tokens: 100_000,
  cost_usd: cost,
});

const INSIGHTS = {
  range: '7d',
  from: '2026-12-03',
  to: '2026-12-09',
  totals: {
    runs: 51,
    done: 43,
    failed: 6,
    stopped: 2,
    success_rate: 43 / 49,
    tokens: 3_400_000,
    cost_usd: 14.2,
    timed_runs: 49,
    median_ms: 161_000,
    p90_ms: 665_000,
    subagents: 81,
  },
  from_detail: false,
  days: ['03', '04', '05', '06', '07', '08', '09'].map((day, index) => ({
    date: `2026-12-${day}`,
    done: 6 + index,
    failed: index % 3,
    stopped: index === 2 ? 2 : 0,
    other: 0,
    tokens: 400_000 + index * 10_000,
    cost_usd: 1.5 + index * 0.2,
    median_ms: 150_000 + index * 1000,
  })),
  previous: {
    from: '2026-11-26',
    to: '2026-12-02',
    runs: 40,
    done: 30,
    failed: 10,
    success_rate: 0.75,
    tokens: 3_400_000,
    cost_usd: 10,
    median_ms: 200_000,
  },
  by_model: [
    { model: 'claude-sonnet-5-5', tokens: 2_100_000, cost_usd: 8.1 },
    { model: 'claude-haiku-5-5', tokens: 1_000_000, cost_usd: 0.9 },
  ],
  by_repo: [
    { repo_id: 'r1', repo_name: 'apis', session_exists: true, runs: 36, failed: 5, tokens: 2_600_000, cost_usd: 11.2 },
    { repo_id: null, repo_name: null, session_exists: false, runs: 1, failed: 0, tokens: 90_000, cost_usd: 0.3 },
  ],
  by_work: [
    { work: 'chat', runs: 40, failed: 5, tokens: 2_800_000, cost_usd: 11.4, subagents: 70 },
    { work: 'agent_review', runs: 11, failed: 1, tokens: 600_000, cost_usd: 2.8, subagents: 11 },
  ],
  agents: [
    {
      type: null,
      agents: 51,
      failed: 0,
      avg_ms: null,
      tokens: 2_500_000,
      cost_usd: 9.5,
      days: [],
      previous_agents: 40,
      previous_failed: 0,
    },
    {
      type: 'general-purpose',
      agents: 37,
      failed: 5,
      avg_ms: 72_000,
      tokens: 600_000,
      cost_usd: 3.6,
      days: [{ date: '2026-12-09', agents: 37, failed: 5 }],
      previous_agents: 30,
      previous_failed: 2,
    },
    {
      type: 'Explore',
      agents: 44,
      failed: 3,
      avg_ms: 38_000,
      tokens: 300_000,
      cost_usd: 1.1,
      days: [{ date: '2026-12-09', agents: 44, failed: 3 }],
      previous_agents: 20,
      previous_failed: 1,
    },
    {
      type: 'fork',
      agents: 4,
      failed: 2,
      avg_ms: 30_000,
      tokens: 20_000,
      cost_usd: 0.4,
      days: [],
      previous_agents: 0,
      previous_failed: 0,
    },
  ],
  tool_agents: [
    {
      tool: 'Read',
      agent_type: null,
      calls: 1204,
      failed: 0,
      total_ms: 510_000,
      waited_calls: 0,
      avg_wait_ms: null,
    },
    {
      tool: 'Bash',
      agent_type: null,
      calls: 400,
      failed: 12,
      total_ms: 4_000_000,
      waited_calls: 12,
      avg_wait_ms: 48_000,
    },
    { tool: 'Bash', agent_type: 'fork', calls: 12, failed: 7, total_ms: 320_000, waited_calls: 0, avg_wait_ms: null },
  ],
  run_costs: {
    runs: [
      {
        session_id: 's-cart',
        run_started_at: '2026-12-09T10:00:00.000Z',
        title: 'Fix cart',
        outcome: 'failed',
        cost_usd: 4.2,
        took_ms: 600_000,
        subagents: 2,
        work: 'chat',
        repo_name: 'apis',
      },
      {
        session_id: 's-review',
        run_started_at: '2026-12-08T10:00:00.000Z',
        title: 'Review PR 412',
        outcome: 'done',
        cost_usd: 0.8,
        took_ms: 120_000,
        subagents: 0,
        work: 'agent_review',
        repo_name: 'apis',
      },
    ],
    left_out: 0,
  },
  latest_failures: [
    {
      session_id: 's-cart',
      session_title: 'Fix cart',
      session_exists: true,
      at: '2026-12-09T10:10:00.000Z',
      failure_class: 'tool_error',
      message: 'exit 1',
      failed_tool: 'Bash',
      agent_type: 'fork',
      agent_id: 'abcdef123456',
      repo_name: 'apis',
    },
  ],
  top_runs: [
    {
      session_id: 's-cart',
      run_started_at: '2026-12-09T10:00:00.000Z',
      title: 'Fix cart',
      session_exists: true,
      work: 'chat',
      repo_name: 'apis',
      model: 'claude-sonnet-5-5',
      outcome: 'failed',
      finished_at: '2026-12-09T10:10:00.000Z',
      took_ms: 600_000,
      tokens: 900_000,
      cost_usd: 4.2,
      agents: [
        { ...SUBAGENT('main', 'x', 'done', '00', '10', 2.1), agent_id: null, type: null, status: null },
        SUBAGENT('abcdef123456', 'fork', 'failed', '01', '04', 0.9),
        SUBAGENT('ffff00001111', 'Explore', 'done', '02', '06', 1.2),
      ],
    },
  ],
};

test('Insights adds up the range, every mark filters every panel, and a failed count opens its failures', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await routeRuns(page, []);
  await routeAccounts(page);
  const failures = await routeFailures(page);
  const insights: URL[] = [];
  await page.route(/\/api\/agent-runs\/insights\?/, (route) => {
    insights.push(new URL(route.request().url()));
    return route.fulfill({ json: { data: INSIGHTS } });
  });
  await page.goto(`${daemon.url}/agent-runs?view=insights#token=${daemon.token}`);

  await expect.poll(() => insights[0]?.searchParams.get('range')).toBe('7d');
  const region = (name: string) => page.getByRole('region', { name, exact: true });
  await expect(region('Runs')).toContainText('51');
  await expect(region('Success rate')).toContainText('88%');
  await expect(region('Failures')).toContainText('6');
  await expect(region('Median run')).toContainText('2m 41s');
  await expect(region('Median run')).toContainText('slowest 10% over 11m 05s');
  await expect(region('Cost')).toContainText('$14.20');
  await expect(region('Cost')).toContainText('3.4M tokens');
  // The figure comes first; the panel of dots shares its name.
  await expect(region('Cost per run').first()).toContainText('1.6 subagents per run');

  // Each figure against the range before: success up 13 points, failures down 40%, cost up 42%.
  await expect(region('Success rate')).toContainText('↑13 pts');
  await expect(region('Failures')).toContainText('↓40%');
  await expect(region('Cost')).toContainText('↑42%');
  await expect(region('Runs').getByRole('img')).toHaveAttribute('aria-label', /^Per day: Thu 3 6 runs/);

  // The agent panels.
  await expect(region('Who did the work')).toContainText('Main 65%');
  const scorecard = page.getByTestId('scorecard-row');
  await expect(scorecard.first()).toContainText('fork');
  await expect(scorecard.first()).toContainText('fails often');
  await expect(
    region('Where tool calls fail').getByRole('button', { name: /^Bash in fork: 7 of 12 calls failed/ }),
  ).toHaveText('58');
  await expect(region('By work')).toContainText('Your messages (chat)');
  await expect(region('Latest failures')).toContainText('in fork abcdef1');
  await expect(region('Repos')).toContainText('Deleted Sessions');
  await expect(region('Models')).toContainText('Claude Sonnet 5.5');
  await expect(region('Every split')).toHaveCount(0);

  // A subagent row filters every panel; its chip removes it, and Esc clears them all.
  await scorecard.filter({ hasText: 'Explore' }).click();
  await expect.poll(() => insights.at(-1)?.searchParams.get('agent_type')).toBe('Explore');
  await expect(page).toHaveURL(/agent=Explore/);
  await region('Where tool calls fail')
    .getByRole('button', { name: /^Bash in fork/ })
    .click();
  await expect.poll(() => insights.at(-1)?.searchParams.get('tool_agent')).toBe('fork');
  expect(insights.at(-1)?.searchParams.get('tool')).toBe('Bash');
  await expect(page.getByRole('button', { name: 'Tool: Bash in fork, remove this filter' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Clear all' })).toBeVisible();
  await page.getByRole('button', { name: 'Subagent: Explore, remove this filter' }).click();
  await expect.poll(() => insights.at(-1)?.searchParams.get('agent_type')).toBeNull();
  await page.keyboard.press('Escape');
  await expect(page).not.toHaveURL(/tool=/);
  await expect(page.getByRole('button', { name: 'Clear all' })).toHaveCount(0);

  // A day filters, and a new range drops it.
  await page.getByRole('button', { name: /^Wed 9 · today: 12,/ }).click();
  await expect.poll(() => insights.at(-1)?.searchParams.get('day')).toBe('2026-12-09');
  await page.getByRole('group', { name: 'Range' }).getByRole('button', { name: '30 days' }).click();
  await expect.poll(() => insights.at(-1)?.searchParams.get('range')).toBe('30d');
  expect(insights.at(-1)?.searchParams.get('day')).toBeNull();

  // A chart reads as a table too.
  await region('Runs per day').getByRole('button', { name: 'Table' }).click();
  await expect(region('Runs per day').getByRole('table')).toContainText('Wed 9');

  // A dot opens its run in Top spenders, on one time axis with each agent.
  await region('Cost per run')
    .last()
    .getByRole('button', { name: /^Fix cart: \$4\.20/ })
    .click();
  const top = page.getByTestId('top-run').filter({ hasText: 'Fix cart' });
  await expect(top.getByRole('button', { name: /Hide the agents of Fix cart/ })).toBeVisible();
  await expect(top).toContainText('Main agent');
  await expect(top).toContainText('fork · abcdef1');
  await expect(top).toContainText('Failed');
  await expect(top.getByRole('link', { name: 'Open the run' })).toBeVisible();

  // A subagent type's failed count opens the failures of that type, in the range being read.
  await page.getByRole('button', { name: '3 failed' }).click();
  await expect(page).toHaveURL(/view=failures/);
  await expect(page.getByRole('button', { name: /Subagent type Explore, remove this filter/ })).toBeVisible();
  expect(failures.at(-1)?.searchParams.get('agent_type')).toBe('Explore');
  expect(failures.at(-1)?.searchParams.get('range')).toBe('30d');
});

test('Insights reads whole on a phone: two figures a row, cards for the tables, the grid scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await routeRuns(page, []);
  await routeAccounts(page);
  await page.route(/\/api\/agent-runs\/insights\?/, (route) => route.fulfill({ json: { data: INSIGHTS } }));
  await page.goto(`${daemon.url}/agent-runs?view=insights#token=${daemon.token}`);
  // The sidebar shows icons only and the Settings list folds to its strip on its own.
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Settings', exact: true })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Settings list' })).toBeVisible();
  const runs = page.getByRole('region', { name: 'Runs', exact: true });
  const rate = page.getByRole('region', { name: 'Success rate', exact: true });
  await expect(runs).toBeVisible();
  const [one, two] = [await runs.boundingBox(), await rate.boundingBox()];
  expect(one && two && Math.abs(one.y - two.y) < 2).toBe(true);
  // Day labels shorten to the weekday, with Today last.
  const today = page.getByRole('button', { name: /^Wed 9 · today: 12,/ });
  await expect(today.getByText('Today', { exact: true })).toBeVisible();
  await expect(today.getByText('Wed 9 · today')).toBeHidden();
  // The page itself never scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByText('Scroll sideways for every agent →')).toBeVisible();
  const cost = page.getByTestId('top-run').first().getByText('$4.20');
  await expect(cost).toBeVisible();

  // The list opens over the page, which keeps its width, and folds again once a tab is picked.
  const before = await runs.boundingBox();
  await page.getByRole('button', { name: 'Open the side panel' }).click();
  const list = page.getByRole('navigation', { name: 'Settings', exact: true });
  await expect(list).toBeVisible();
  expect((await runs.boundingBox())?.width).toBe(before?.width);
  // The arrow keys move through the tabs and leave the list open; a click picks and folds it.
  await list.getByRole('button', { name: /^Insights/ }).press('ArrowDown');
  await expect(page).toHaveURL(/tab=failures/);
  await expect(list.getByRole('button', { name: /^Failures/ })).toBeFocused();
  await list.getByRole('button', { name: /^Usage/ }).click();
  await expect(page).toHaveURL(/tab=usage/);
  await expect(list).toHaveCount(0);
});

test('Insights and Failures say so when nothing is in the range, and when the read fails', async ({ page }) => {
  await routeRuns(page, []);
  await routeAccounts(page);
  await page.route(/\/api\/agent-runs\/insights\?/, (route) =>
    route.fulfill({
      json: { data: { ...INSIGHTS, totals: { ...INSIGHTS.totals, runs: 0, failed: 0 }, days: [] } },
    }),
  );
  await page.route(/\/api\/agent-runs\/failures\?/, (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'the failures could not be read' } } }),
  );
  await page.goto(`${daemon.url}/settings?tab=insights#token=${daemon.token}`);
  await expect(page.getByText('No agent runs ended in the last 7 days.')).toBeVisible();

  await page.goto(`${daemon.url}/agent-runs?view=failures#token=${daemon.token}`);
  await expect(page.getByRole('alert')).toContainText('the failures could not be read');
});

// ---- The timeline: a sticky axis, a lane per agent, bars in the phase colours, an idle band, zoom and a tooltip. ----

async function openLimitTimeline(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await routeLimitRun(page);
  await page.goto(`${daemon.url}/agent-runs?run=limit#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Collapse the side panel' }).click();
  const timeline = page.getByTestId('timeline');
  await expect(timeline.getByRole('heading', { name: /^Timeline/ })).toBeVisible();
  await expect(timeline.locator('[data-lane="main"] [data-phase]').first()).toBeVisible();
  return timeline;
}

test('the timeline names each lane with its type and short id, and keeps the names while the lanes scroll', async ({
  page,
}) => {
  const timeline = await openLimitTimeline(page);

  const main = timeline.locator('[data-lane-label="main"]');
  await expect(main).toContainText('Main agent');
  await expect(main).toContainText('5 calls');
  const sub = timeline.locator('[data-lane-label="f3"]');
  await expect(sub).toContainText('general-purpose');
  await expect(sub).toContainText('f3');
  await expect(sub).toContainText('Finding 3 cart check');
  await expect(sub).toHaveAttribute('title', 'Finding 3 cart check (general-purpose)');

  // A bar takes its phase's colour, the one "Where the time went" uses.
  const colour = (phase: string) =>
    timeline
      .locator(`[data-lane="main"] [data-phase="${phase}"]`)
      .first()
      .evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(await colour('reading')).toBe('rgb(120, 184, 234)');
  expect(await colour('thinking')).toBe('rgb(168, 155, 224)');
  const legend = page.getByTestId('legend');
  await expect(legend).toContainText('Reading');

  // Zoomed in to a minute, the lanes scroll sideways and the name column stays where it is.
  const scroller = timeline.locator('div.overflow-auto').first();
  const before = (await main.boundingBox())?.x ?? 0;
  await timeline.getByRole('button', { name: '1m', exact: true }).click();
  await expect(timeline.getByRole('button', { name: '1m', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => scroller.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
  await scroller.evaluate((node) => {
    node.scrollLeft = 0;
  });
  const left = (await main.boundingBox())?.x ?? 0;
  await scroller.evaluate((node) => {
    node.scrollLeft = node.scrollWidth;
  });
  expect((await main.boundingBox())?.x).toBeCloseTo(left, 0);
  expect(left).toBeCloseTo(before, 0);
});

test('the timeline passes under the run card header when the page scrolls, axis and names included', async ({
  page,
}) => {
  const timeline = await openLimitTimeline(page);
  await timeline.getByRole('button', { name: 'Show 4 more' }).click();
  await page.setViewportSize({ width: 1440, height: 600 });
  const header = page.getByRole('button', { name: /^Hide details of / }).locator('xpath=..');
  // Scroll the page a little at a time until the axis is under the stuck header, then ask what is drawn on top there.
  const result = await header.evaluate((node) => {
    let box = node.parentElement;
    while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
    const axis = document.querySelector('[data-testid="timeline-axis"]');
    if (!box || !axis) return 'nothing to scroll';
    box.scrollTop = 0;
    for (let step = 0; step < 600; step++) {
      const top = node.getBoundingClientRect();
      const under = axis.getBoundingClientRect();
      if (under.top > top.top + 4 && under.top < top.bottom - 12) {
        const y = under.top + 6;
        const hits = [under.left + 20, under.left + 300].map((x) => node.contains(document.elementFromPoint(x, y)));
        return hits.every(Boolean) ? 'header on top' : `timeline on top: ${hits.join(', ')}`;
      }
      box.scrollTop += 6;
    }
    return 'never under the header';
  });
  expect(result).toBe('header on top');
});

test('the timeline axis has regular ticks and stays in view while the lanes scroll', async ({ page }) => {
  const timeline = await openLimitTimeline(page);
  await timeline.getByRole('button', { name: 'Show 4 more' }).click();

  const axis = timeline.getByTestId('timeline-axis');
  const ticks = axis.locator('[data-tick]');
  expect(await ticks.count()).toBeGreaterThanOrEqual(4);
  await expect(ticks.first()).toContainText(/\d{1,2}:\d{2}\s?(AM|PM)/);
  await expect(ticks.first()).toContainText(/\+\d/);
  // Neighbouring ticks keep one spacing wherever no idle band sits between them.
  const lefts = await ticks.evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).offsetLeft));
  const steps = lefts.slice(1).map((value, index) => value - (lefts[index] ?? 0));
  const common = steps.sort((a, b) => a - b)[Math.floor(steps.length / 2)] ?? 0;
  expect(steps.filter((gap) => Math.abs(gap - common) <= 2).length).toBeGreaterThanOrEqual(steps.length - 1);
  // A gridline sits under each tick.
  const lines = await timeline.locator('[data-lane="main"]').evaluate((node) => {
    const area = node.parentElement?.parentElement;
    return area?.querySelectorAll('span.border-l.border-line').length ?? 0;
  });
  expect(lines).toBe(await ticks.count());

  // Thirteen lanes are taller than the box: the lanes scroll, the axis does not.
  const scroller = timeline.locator('div.overflow-auto').first();
  expect(await scroller.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
  const top = (await scroller.boundingBox())?.y ?? 0;
  await scroller.evaluate((node) => {
    node.scrollTop = 200;
  });
  await expect.poll(async () => (await axis.boundingBox())?.y ?? -1).toBeCloseTo(top, 0);
});

test('the timeline says what a bar is when it is hovered, and folds a stretch of idle into a band that reads its length', async ({
  page,
}) => {
  const timeline = await openLimitTimeline(page);

  const command = timeline.locator('[data-lane="main"] [data-phase="commands"]').first();
  await command.hover();
  const tip = page.getByRole('tooltip');
  await expect(tip).toContainText('Commands and tools');
  await expect(tip).toContainText('pnpm test backend');
  await expect(tip).toContainText(/Starts \d{1,2}:\d{2}:\d{2}\s?(AM|PM) · 30s/);
  await page.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);
  await timeline.locator('[data-lane="main"] [data-phase="subagents"]').first().hover();
  await expect(tip).toContainText('Waiting on subagents');
  await expect(tip).toContainText('Task Fan out the findings');
  await timeline.locator('[data-lane="f2"] [data-phase="commands"]').first().hover();
  await expect(tip).toContainText('could not read the base branch');
  await page.mouse.move(0, 0);

  // The band lies across every lane, reads horizontally, and opens and folds again on a click.
  const gap = timeline.getByTestId('idle-gap');
  await expect(gap).toHaveCount(1);
  await expect(gap).toContainText('3m 00s idle');
  await expect(gap.locator('span')).toHaveCSS('writing-mode', 'horizontal-tb');
  const band = await gap.boundingBox();
  const lanes = await timeline.locator('[data-lane]').first().boundingBox();
  expect(band?.width).toBeGreaterThan(40);
  expect(band?.height).toBeGreaterThan((lanes?.height ?? 0) * 5);
  // The badge sits whole inside the band and inside the first lane.
  const badge = await gap.locator('span').boundingBox();
  expect(badge?.x ?? 0).toBeGreaterThanOrEqual(band?.x ?? 0);
  expect((badge?.x ?? 0) + (badge?.width ?? 0)).toBeLessThanOrEqual((band?.x ?? 0) + (band?.width ?? 0) + 0.5);
  expect((badge?.y ?? 0) + (badge?.height ?? 0)).toBeLessThanOrEqual((lanes?.y ?? 0) + (lanes?.height ?? 0) + 0.5);
  await gap.click();
  await expect(gap).toHaveCount(0);
  await timeline.getByRole('button', { name: 'Fold 3m 00s idle' }).click();
  await expect(gap).toHaveCount(1);
});

test('the timeline zooms with Fit, 1m, 5m, the buttons and a trackpad pinch, and moves sideways', async ({ page }) => {
  const timeline = await openLimitTimeline(page);
  const lane = timeline.locator('[data-lane="main"]');
  const widthOf = async () => (await lane.boundingBox())?.width ?? 0;
  const scroller = timeline.locator('div.overflow-auto').first();

  const fit = await widthOf();
  await expect(timeline.getByRole('button', { name: 'Fit', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(timeline.getByRole('button', { name: 'Zoom out' })).toBeDisabled();
  await timeline.getByRole('button', { name: '5m', exact: true }).click();
  await expect.poll(widthOf).toBeGreaterThan(fit * 1.5);
  await timeline.getByRole('button', { name: 'Fit', exact: true }).click();
  await expect.poll(widthOf).toBeCloseTo(fit, 0);

  await timeline.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(widthOf).toBeGreaterThan(fit * 1.4);
  await expect(timeline.getByRole('button', { name: 'Fit', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await timeline.getByRole('button', { name: 'Zoom out' }).click();
  await expect.poll(widthOf).toBeCloseTo(fit, 0);

  // A pinch is a wheel with ctrl held, and the page must not zoom with it.
  const pinch = (deltaY: number) =>
    scroller.evaluate((node, delta) => {
      const box = node.getBoundingClientRect();
      const event = new WheelEvent('wheel', {
        deltaY: delta,
        ctrlKey: true,
        clientX: box.left + box.width * 0.6,
        clientY: box.top + 40,
        bubbles: true,
        cancelable: true,
      });
      return !node.dispatchEvent(event);
    }, deltaY);
  expect(await pinch(-60)).toBe(true);
  await expect.poll(widthOf).toBeGreaterThan(fit);
  const zoomed = await widthOf();
  expect(await pinch(-60)).toBe(true);
  await expect.poll(widthOf).toBeGreaterThan(zoomed);
  // Pinching back out stops at Fit.
  for (let again = 0; again < 3; again++) expect(await pinch(300)).toBe(true);
  await expect.poll(widthOf).toBeCloseTo(fit, 0);

  // A plain wheel is not a pinch.
  expect(
    await scroller.evaluate((node) => !node.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, cancelable: true }))),
  ).toBe(false);

  // Zoomed in, a sideways scroll and a drag move along the run.
  await timeline.getByRole('button', { name: '1m', exact: true }).click();
  await expect.poll(() => scroller.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
  await scroller.evaluate((node) => {
    node.scrollLeft = 0;
  });
  // The axis is no button, so a drag there pans the lanes.
  await timeline.getByTestId('timeline-axis').scrollIntoViewIfNeeded();
  const axis = await timeline.getByTestId('timeline-axis').boundingBox();
  const row = (axis?.y ?? 0) + (axis?.height ?? 0) - 4;
  await page.mouse.move((axis?.x ?? 0) + 500, row);
  await page.mouse.down();
  await page.mouse.move((axis?.x ?? 0) + 250, row, { steps: 4 });
  await page.mouse.up();
  expect(await scroller.evaluate((node) => node.scrollLeft)).toBeGreaterThan(100);
});

test('a run going draws a now line, and a run with no calls says so', async ({ page }) => {
  await routeRuns(page);
  await page.goto(`${daemon.url}/agent-runs?run=ok#token=${daemon.token}`);
  const timeline = page.getByTestId('timeline');
  await expect(timeline.getByTestId('now-line')).toHaveCount(1);
  await expect(timeline.getByTestId('now-label')).toHaveText('now');

  const fresh = run('fresh');
  await routeRuns(page, [fresh]);
  await page.route('**/api/agent-runs/fresh', (route) =>
    route.fulfill({
      json: { data: { run: fresh, steps: [], stages: [], slow: null, failure: null } },
    }),
  );
  await page.goto(`${daemon.url}/agent-runs?run=fresh#token=${daemon.token}`);
  await expect(page.getByTestId('timeline')).toContainText('The run has made no calls yet.');
  await expect(page.getByTestId('now-line')).toHaveCount(0);
});

test('an ended run has no now line', async ({ page }) => {
  await routeLimitRun(page);
  await page.goto(`${daemon.url}/agent-runs?run=limit#token=${daemon.token}`);
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.getByTestId('now-line')).toHaveCount(0);
});

test('a Codex run reads its cost as "—", as Codex runs are not priced, and a Claude run still in dollars', async ({
  page,
}) => {
  await routeRuns(page, [
    run('codex', { cost_usd: 0, tokens: 12_000 }, { agent: 'codex', model: 'gpt-6-luna' }),
    run('claude', { cost_usd: 0.42, tokens: 30_000 }),
  ]);
  await page.goto(`${daemon.url}/agent-runs#token=${daemon.token}`);

  const card = (name: string) =>
    page.locator('ul > li').filter({ has: page.getByRole('link', { name: `Session · task ${name}` }) });
  await expect(card('codex')).toContainText('12k tok · —');
  await expect(card('codex')).not.toContainText('$0.00');
  await expect(card('claude')).toContainText('30k tok · $0.42');
});
