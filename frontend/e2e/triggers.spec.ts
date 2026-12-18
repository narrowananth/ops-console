import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-01T09:00:00.000Z';

// The Alert page. Monitor's jobs come from the Datadog fake, so these answer with fixtures.

/** The Trigger skill a job followed, as copied when it started. */
const followed = (name: string, source: 'builtin' | 'custom' = 'builtin') => ({ name, source });

const report = (alertId: string, status: string, extra: Record<string, unknown> = {}) => ({
  id: `rep-${alertId}`,
  alert_id: alertId,
  version: 1,
  status,
  kind: status === 'ready' ? 'bug' : null,
  slug: null,
  steps: [{ kind: 'step', text: 'Read src/orders/checkout.ts' }],
  replay: null,
  root_cause: status === 'ready' ? 'mergeCarts returns a cart with no shipping line.' : null,
  proposed_fix: status === 'ready' ? 'Skip the shipping tax line when there is none.' : null,
  diff: null,
  markdown: null,
  markdown_path: null,
  error_message: null,
  created_at: NOW,
  started_at: NOW,
  finished_at: status === 'running' ? null : NOW,
  skill: followed('monitor-log-verify'),
  ...extra,
});

const fix = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  review_id: `rv-${id}`,
  session_id: null,
  stage: 'steps',
  status: 'running',
  branch: 'fix/orders-empty-cart',
  pr_number: null,
  pr_url: null,
  error_message: null,
  started_at: NOW,
  finished_at: null,
  skill: followed('monitor-log-fix'),
  ...extra,
});

const alert = (id: string, status: string, latestReport: ReturnType<typeof report>, job: unknown = null) => ({
  id,
  route: { id: 'rt1', method: 'POST', path: '/v1/orders' },
  service: { id: 'sv1', name: 'checkout-api', env: 'prod', repo_id: 'r1', repo_url: null },
  connector: 'datadog',
  fingerprint: id,
  http_status: 500,
  source: 'scan',
  severity: 'high',
  status,
  title: `Orders fail (${id})`,
  log_line: "TypeError: Cannot read properties of null (reading 'amount')",
  event_count: 12,
  first_seen_at: NOW,
  last_seen_at: NOW,
  resolved_at: null,
  regression_count: 0,
  waiting_since: null,
  source_query: 'service:checkout-api env:prod',
  session_id: null as string | null,
  last_scanned_at: NOW as string | null,
  scan_overdue: false,
  awaiting_prod_check: false,
  samples: [],
  review: null,
  latest_report: latestReport,
  fix: job,
});

const ALERTS = {
  failed: alert(
    'a1',
    'open',
    report('a1', 'failed', { error_message: 'The scratch copy could not be made: the disk is full.' }),
  ),
  verifying: alert('a2', 'verifying', report('a2', 'running', { skill: followed('checkout-deep-check', 'custom') })),
  verified: alert('a3', 'verified', report('a3', 'ready')),
  fixing: alert(
    'a4',
    'fixing',
    report('a4', 'ready'),
    fix('fix4', {
      status: 'failed',
      finished_at: NOW,
      error_message: 'The agent made no change to the code, so there is nothing to push.',
    }),
  ),
};

/** Answers Monitor's reads with one Service, checkout-api, and these Alerts. */
async function routeAlerts(page: Page, all: ReturnType<typeof alert>[]) {
  await page.route('**/api/services', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: 'sv1',
            connector: 'datadog',
            name: 'checkout-api',
            env: 'prod',
            repo_id: 'r1',
            repo_url: null,
            check_interval: null,
            created_at: NOW,
            routes: [],
            open_alert_count: all.length,
            last_scan_at: null,
          },
        ],
      },
    }),
  );
  await page.route('**/api/alerts', (route) =>
    route.fulfill({ json: { data: all.map(({ samples, latest_report, review, fix, ...row }) => row) } }),
  );
  await page.route(/\/api\/alerts\/\w+(\/\w+)?$/, (route) => {
    const [, id, tail] = /\/alerts\/(\w+)(?:\/(\w+))?$/.exec(new URL(route.request().url()).pathname) ?? [];
    const found = all.find((row) => row.id === id);
    if (tail === 'events') return route.fulfill({ json: { data: [] } });
    if (tail === 'reports') return route.fulfill({ json: { data: [found?.latest_report] } });
    return route.fulfill({ json: { data: found } });
  });
}

const showAlert = (page: Page, id: string) =>
  page.goto(`${daemon.url}/monitor?service=checkout-api&alert=${id}#token=${daemon.token}`);

test('a Report shows Followed <skill> and no step list; Verify again runs it whole', async ({ page }) => {
  const verified: string[] = [];
  await routeAlerts(page, Object.values(ALERTS));
  // Registered last, so it answers before the Alert reads above.
  await page.route('**/api/alerts/*/verifications', (route) => {
    verified.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 202, json: { data: report('a1', 'running') } });
  });
  const reportPanel = page.getByRole('region', { name: 'Report', exact: true });
  const progress = reportPanel.getByRole('list', { name: 'Progress' }).getByRole('listitem');

  // A Verification that stopped short runs again whole: no step to retry from or skip.
  await showAlert(page, 'a1');
  await expect(reportPanel).toContainText('Followed monitor-log-verify Ops Console');
  await expect(reportPanel).toContainText(
    'The Verification did not finish (The scratch copy could not be made: the disk is full.). Verify again.',
  );
  await expect(progress).toHaveText([/Follow monitor-log-verify.*Failed/, /Write the Report.*to do/]);
  await expect(page.getByRole('button', { name: /Retry from step|Skip step/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Verify again', exact: true }).click();
  await expect.poll(() => verified).toEqual(['/api/alerts/a1/verifications']);

  await showAlert(page, 'a2');
  await expect(reportPanel).toContainText('Followed checkout-deep-check Yours');
  await expect(progress).toHaveText([/Follow checkout-deep-check.*In progress/, /Write the Report.*to do/]);
  await expect(page.getByRole('button', { name: 'Agent verifying…' })).toBeDisabled();

  await showAlert(page, 'a3');
  await expect(page.getByRole('button', { name: 'Verify again', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fix with agent', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Review', exact: true })).toContainText(
    "In a Session on the local Repo: a branch, the agent's run of the Fix Trigger skill, a push and a pull request.",
  );
  await expect(reportPanel).toContainText('Followed monitor-log-verify Ops Console');
  await expect(reportPanel).toContainText('mergeCarts returns a cart with no shipping line.');
  await expect(reportPanel).not.toContainText('No steps recorded');
});

test('a Fix shows Followed <skill> and its stages; a failed stage shows the reason and retries that stage', async ({
  page,
}) => {
  const retried: { path: string; body: string | null }[] = [];
  await routeAlerts(page, Object.values(ALERTS));
  await page.route('**/api/fixes/*/retry', (route) => {
    retried.push({ path: new URL(route.request().url()).pathname, body: route.request().postData() });
    return route.fulfill({ status: 202, json: { data: { ...(ALERTS.fixing.fix as object), status: 'running' } } });
  });

  await showAlert(page, 'a3');
  await expect(page.getByRole('button', { name: 'Fix with agent', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fix as improvement', exact: true })).toBeVisible();

  await showAlert(page, 'a4');
  const fixPanel = page.getByRole('region', { name: 'Fix', exact: true });
  await expect(fixPanel).toContainText('Followed monitor-log-fix Ops Console');
  await expect(fixPanel.getByRole('list', { name: 'Fix progress' }).getByRole('listitem')).toHaveText([
    /Branch.*done.*fix\/orders-empty-cart/,
    /Skill.*Failed.*The agent made no change to the code, so there is nothing to push\./,
    /Pull request.*to do/,
  ]);
  await expect(fixPanel.getByRole('button', { name: /Retry from step|Skip step/ })).toHaveCount(0);
  await fixPanel.getByRole('button', { name: 'Retry from Skill' }).click();
  await expect.poll(() => retried).toEqual([{ path: '/api/fixes/fix4/retry', body: null }]);
});

test('Cancel Fix asks first, then sends the cancel; Keep it sends nothing', async ({ page }) => {
  const cancelled: string[] = [];
  await routeAlerts(page, Object.values(ALERTS));
  await page.route('**/api/fixes/*/cancel', (route) => {
    cancelled.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: { data: { ...(ALERTS.fixing.fix as object), status: 'abandoned' } } });
  });
  await showAlert(page, 'a4');
  const fixPanel = page.getByRole('region', { name: 'Fix', exact: true });

  await fixPanel.getByRole('button', { name: 'Cancel Fix' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'Cancel this Fix?' });
  await expect(dialog).toContainText('branch fix/orders-empty-cart is deleted');
  await dialog.getByRole('button', { name: 'Keep it' }).click();
  await expect(dialog).toHaveCount(0);
  expect(cancelled).toEqual([]);

  await fixPanel.getByRole('button', { name: 'Cancel Fix' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel the Fix' }).click();
  await expect.poll(() => cancelled).toEqual(['/api/fixes/fix4/cancel']);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test("a running Report and Fix each stop their Session's run", async ({ page }) => {
  const stopped: string[] = [];
  const verifying = { ...alert('a7', 'verifying', report('a7', 'running')), session_id: 'sv7' };
  const fixing = alert('a8', 'fixing', report('a8', 'ready'), fix('fix8', { session_id: 'sf8' }));
  await routeAlerts(page, [verifying, fixing]);
  await page.route('**/api/sessions/*/stop', (route) => {
    stopped.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 204 });
  });

  await showAlert(page, 'a7');
  await page.getByRole('region', { name: 'Report', exact: true }).getByRole('button', { name: 'Stop' }).click();
  await expect.poll(() => stopped).toEqual(['/api/sessions/sv7/stop']);

  await showAlert(page, 'a8');
  await page.getByRole('region', { name: 'Fix', exact: true }).getByRole('button', { name: 'Stop' }).click();
  await expect.poll(() => stopped).toEqual(['/api/sessions/sv7/stop', '/api/sessions/sf8/stop']);
});

// The pull request page

const pullRequest = (review: unknown) => ({
  repo_id: 'r1',
  host: 'github',
  slug: 'example/checkout-api',
  number: 7,
  url: 'https://github.com/example/checkout-api/pull/7',
  title: 'Guard empty carts',
  author: 'someone',
  branch: 'fix/empty-cart',
  base_branch: 'main',
  head_sha: '9c1e4b7d00000000000000000000000000000000',
  state: 'open',
  review_state: 'none',
  approved_by: [],
  checks: 'passed',
  additions: 3,
  deletions: 1,
  body: '',
  opened_at: NOW,
  merged_at: null,
  is_mine: true,
  by_agent: false,
  comment_count: 0,
  resolved_count: 0,
  agent_session_id: null,
  latest_agent_review: review,
  files: [],
  comments: [],
  action_sessions: [],
  commits: [],
  conflicts: null,
});

const agentReview = (extra: Record<string, unknown>) => ({
  id: 'ar1',
  repo_id: 'r1',
  pr_number: 7,
  head_sha: '9c1e4b7d00000000000000000000000000000000',
  session_id: null,
  decision: null,
  verdict: null,
  base_branch: null,
  base_sha: null,
  report: null,
  findings: [],
  created_at: NOW,
  stale: false,
  note: null,
  ...extra,
});

test('Review PR reads reviewed once the agent has reviewed this commit', async ({ page }) => {
  const detail = { current: pullRequest(null) };
  await page.route('**/api/repos/r1/pull-requests/7', (route) => route.fulfill({ json: { data: detail.current } }));
  await page.goto(`${daemon.url}/pull-requests?pr=r1/7#token=${daemon.token}`);

  const button = page.getByRole('button', { name: 'Review PR', exact: true });
  await expect(button).toBeEnabled();
  await expect(page.getByRole('button', { name: /^Agent Review/ })).toHaveCount(0);
  await expect(page.getByText('Not reviewed by the agent')).toBeVisible();

  // The review the agent submitted for this commit: nothing left to review until a push.
  detail.current = pullRequest(
    agentReview({ decision: 'request_changes', verdict: 'Ready once the cache has a TTL.' }),
  );
  await page.reload();
  await expect(page.getByRole('button', { name: 'Reviewed at this commit' })).toBeDisabled();
  await expect(page.getByText('Agent reviewed this commit')).toBeVisible();

  detail.current = pullRequest(agentReview({ stale: true }));
  await page.reload();
  await expect(page.getByText('New commit since the agent review')).toBeVisible();
  await expect(button).toBeEnabled();
});

// The Session header

const session = (id: string, alertId: string | null) => ({
  id,
  kind: 'anonymous',
  title: `Session ${id}`,
  model: 'claude-opus-5-5',
  effort: 'medium',
  access_mode: 'auto',
  agent: 'claude',
  supports: { edit: true, warm: true },
  account_id: null,
  repo_id: null,
  branch: null,
  pr_number: null,
  pr_action: null,
  extra_repo_ids: [],
  pull_request: null,
  pull_requests: [],
  alert_id: alertId,
  state: 'idle',
  last_message_preview: null,
  last_error: null,
  created_at: NOW,
  last_active_at: NOW,
  queued_message: null,
  spawned_by: null,
  spawned: [],
  subagents: [],
});

test("an Alert's Session shows the skill its last job followed; another Session shows none", async ({ page }) => {
  await routeAlerts(page, Object.values(ALERTS));
  await page.route(/\/api\/sessions\?kind=anonymous/, (route) =>
    route.fulfill({ json: { data: [session('s1', 'a4'), session('s2', null)] } }),
  );
  await page.route(/\/api\/sessions\?kind=repo/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route(/\/api\/sessions\/s\d\/messages/, (route) => route.fulfill({ json: { data: [] } }));

  await page.goto(`${daemon.url}/sessions?session=s2#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Session s2' })).toBeVisible();
  await expect(page.getByText(/^Followed/)).toHaveCount(0);

  // The Alert's Fix started last, so the header names the skill the Fix followed.
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  await expect(page.getByRole('link', { name: 'Alert →' })).toHaveAttribute('href', '/monitor?alert=a4');
  await expect(page.getByRole('complementary', { name: 'Session', exact: true })).toContainText(
    'Followed monitor-log-fix Ops Console',
  );
});

test('the Monitor search keeps the logs whose words match', async ({ page }) => {
  const a1 = alert('a1', 'open', report('a1', 'ready'));
  const a2 = {
    ...alert('a2', 'open', report('a2', 'ready')),
    route: { id: 'rt2', method: 'GET', path: '/v1/carts' },
    http_status: 404,
    log_line: 'Cart not found',
  };
  await routeAlerts(page, [a1, a2]);
  await page.goto(`${daemon.url}/monitor#token=${daemon.token}`);

  const logs = page
    .getByRole('table', { name: 'Logs' })
    .getByRole('row')
    .filter({ has: page.getByRole('button') });
  // Needs attention is the default view; the search runs across all tiers.
  await page.getByRole('tab', { name: /^All \d/ }).click();
  await expect(logs).toHaveCount(2);
  const search = page.getByRole('searchbox', { name: 'Search logs' });
  await search.fill('carts 404');
  await expect(logs).toHaveCount(1);
  await expect(logs.first()).toContainText('Cart not found');
  await search.fill('nothing like this');
  await expect(page.getByText('No logs match “nothing like this”.')).toBeVisible();
  await search.fill('');
});
