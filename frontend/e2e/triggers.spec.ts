import { readFileSync } from 'node:fs';
import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';
import { BUILTIN_SKILLS, routeTriggers } from './trigger-list';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-01T09:00:00.000Z';
const auth = { Authorization: `Bearer ${daemon.token}` };
const api = (path: string) => `${daemon.url}/api${path}`;

type Saved = {
  trigger: string;
  skill: { id: string | null; name: string; source: string } | null;
  helpers: { id: string; name: string }[];
  branches: string;
  jira_ticket: boolean;
};

async function savedList(request: APIRequestContext): Promise<Saved[]> {
  const list = await request.get(api('/triggers'), { headers: auth });
  return ((await list.json()) as { data: Saved[] }).data;
}

const saved = async (request: APIRequestContext, trigger: string) =>
  (await savedList(request)).find((row) => row.trigger === trigger);

/** Every test starts on the first install: no Custom Skill, and each Trigger on its built-in with no choices made. */
async function reset(request: APIRequestContext) {
  const skills = await request.get(api('/skills'), { headers: auth });
  const list = (await skills.json()) as { data: { items: { id: string; kind: string }[] } };
  for (const skill of list.data.items.filter((item) => item.kind === 'custom')) {
    await request.delete(api(`/skills/${skill.id}`), { headers: auth });
  }
  for (const [trigger, builtin] of Object.entries(BUILTIN_SKILLS)) {
    if (trigger === 'session_message') continue;
    await request.patch(api(`/triggers/${trigger}`), {
      headers: auth,
      data: {
        helper_ids: [],
        ...(builtin ? { skill_id: null } : {}),
        ...(trigger === 'verify' || trigger === 'fix' ? { branches: '' } : {}),
        ...(trigger === 'fix' ? { jira_ticket: false } : {}),
      },
    });
  }
}

async function makeSkill(request: APIRequestContext, name: string, description = `Use ${name} when it applies.`) {
  const made = await request.post(api('/skills'), {
    headers: auth,
    data: { name, description, instructions: `Steps for ${name}.` },
  });
  return ((await made.json()) as { data: { id: string } }).data.id;
}

const setTrigger = (request: APIRequestContext, trigger: string, patch: Record<string, unknown>) =>
  request.patch(api(`/triggers/${trigger}`), { headers: auth, data: patch });

const triggersPage = (page: Page, query = '') => page.goto(`${daemon.url}/triggers${query}#token=${daemon.token}`);

const list = (page: Page) => page.getByRole('complementary', { name: 'Triggers', exact: true });

/** The Trigger's row on the left, by its name. */
const row = (page: Page, trigger: string) => list(page).getByRole('button', { name: new RegExp(`^${trigger} `) });

/** The selected Trigger's panel and its cards. */
const panel = (page: Page, trigger: string) => {
  const region = page.getByRole('region', { name: trigger, exact: true });
  return {
    region,
    skill: region.getByRole('region', { name: 'Trigger skill', exact: true }),
    helpers: region.getByRole('region', { name: 'Helper skills', exact: true }),
    settings: region.getByRole('region', { name: 'Settings', exact: true }),
  };
};

/** The Trigger skill dropdown picks `option`, given as the start of its name. */
async function pick(page: Page, trigger: string, option: string) {
  await page.getByRole('button', { name: `Trigger skill for ${trigger}` }).click();
  await page
    .getByRole('listbox', { name: `Trigger skill for ${trigger}` })
    .getByRole('option', { name: new RegExp(`^${option}`) })
    .click();
}

test.beforeEach(async ({ request }) => {
  await reset(request);
});

// The Triggers page

test('the sidebar opens Triggers: seven Triggers under Monitor and Workspace, on Verify, each on its built-in', async ({
  page,
}) => {
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Triggers' }).click();
  await expect(page).toHaveURL(/\/triggers/);

  await expect(list(page)).toContainText(
    /Monitor.*Verify.*Fix.*Workspace.*Review PR.*Check reply.*Address comments.*Reply in thread.*Session message/,
  );
  await expect(list(page).getByRole('region', { name: 'Monitor' }).getByRole('button')).toHaveCount(2);
  await expect(list(page).getByRole('region', { name: 'Workspace' }).getByRole('button')).toHaveCount(5);
  for (const trigger of ['Verify', 'Fix', 'Review PR', 'Check reply', 'Address comments']) {
    await expect(row(page, trigger)).toContainText('Built-in');
  }
  for (const trigger of ['Reply in thread', 'Session message']) {
    await expect(row(page, trigger)).toContainText('No Trigger skill');
  }

  await expect(row(page, 'Verify')).toHaveAttribute('aria-current', 'true');
  const verify = panel(page, 'Verify');
  await expect(verify.region.getByRole('heading', { name: 'Verify' })).toBeVisible();
  await expect(verify.region).toContainText('The agent follows the failure through the code');
  await expect(verify.skill).toContainText('monitor-log-verify');
  await expect(verify.skill).toContainText('Ops Console');
  // No Playbook editor is left: no New Playbook, flow, Step blocks or Rules.
  for (const gone of [/New Playbook/, /Your Playbooks/, /Step blocks/]) {
    await expect(page.getByText(gone)).toHaveCount(0);
  }

  await row(page, 'Review PR').click();
  await expect(row(page, 'Review PR')).toHaveAttribute('aria-current', 'true');
  await expect(row(page, 'Verify')).not.toHaveAttribute('aria-current', 'true');
  await expect(panel(page, 'Review PR').skill).toContainText('pr-review');
  expect(page.url()).toContain('trigger=review_pr');
});

test('?trigger= selects that Trigger', async ({ page }) => {
  await triggersPage(page, '?trigger=check_reply');
  await expect(row(page, 'Check reply')).toHaveAttribute('aria-current', 'true');
  await expect(panel(page, 'Check reply').skill).toContainText('pr-reply-check');
});

test('Reply in thread and Session message run no Trigger skill; Session message holds no Helper skills', async ({
  page,
}) => {
  await triggersPage(page, '?trigger=thread_reply');
  const reply = panel(page, 'Reply in thread');
  await expect(reply.skill).toContainText('Runs no Trigger skill');
  await expect(reply.skill).toContainText('change no code');
  await expect(reply.skill.getByRole('button', { name: /^Trigger skill for/ })).toHaveCount(0);
  await expect(reply.helpers).toBeVisible();
  await expect(reply.settings).toHaveCount(0);

  await row(page, 'Session message').click();
  const message = panel(page, 'Session message');
  await expect(message.skill).toContainText('Runs no Trigger skill');
  await expect(message.skill).toContainText('type $name to run one');
  await expect(message.helpers).toHaveCount(0);
  await expect(message.settings).toHaveCount(0);
});

test('the built-in Trigger skill opens in Discover under Ops Console, tagged with its Trigger, and Back returns', async ({
  page,
}) => {
  await triggersPage(page, '?trigger=fix');
  await panel(page, 'Fix').skill.getByRole('link', { name: 'Open monitor-log-fix on the Skills page →' }).click();

  await expect(page).toHaveURL(/\/skills\?skill=builtin%3Aops-console%2Fmonitor-log-fix/);
  const triggerSkills = page.getByRole('list', { name: 'Ops Console Trigger skills' });
  const opened = triggerSkills.getByRole('button', { name: /^monitor-log-fix/ });
  await expect(opened).toHaveAttribute('aria-expanded', 'true');
  await expect(opened).toContainText('Trigger skill · Fix');
  await expect(triggerSkills.getByRole('button')).toHaveText([
    /^monitor-log-verify\s*Trigger skill · Verify/,
    /^monitor-log-fix\s*Trigger skill · Fix/,
    /^pr-review\s*Trigger skill · Review PR/,
    /^pr-reply-check\s*Trigger skill · Check reply/,
    /^pr-comments-address\s*Trigger skill · Address comments/,
  ]);
  await expect(page.getByRole('region', { name: 'Trigger skills', exact: true })).toContainText('belong to no pack');

  await page.getByRole('button', { name: '← Back to Triggers' }).click();
  await expect(row(page, 'Fix')).toHaveAttribute('aria-current', 'true');
});

test('the dropdown lists the built-in Trigger skill first, then the Custom Skills A to Z; Escape closes it', async ({
  page,
  request,
}) => {
  await makeSkill(request, 'zeta-check');
  await makeSkill(request, 'alpha-check');
  await triggersPage(page);
  await page.getByRole('button', { name: 'Trigger skill for Verify' }).click();
  const options = page.getByRole('listbox', { name: 'Trigger skill for Verify' });
  await expect(options.getByRole('option')).toHaveText([/^monitor-log-verify/, /^alpha-check/, /^zeta-check/]);
  await page.keyboard.press('Escape');
  await expect(options).toHaveCount(0);
});

test('picking a Custom Skill saves at once and reads Yours; the built-in puts it back', async ({ page, request }) => {
  const alpha = await makeSkill(request, 'alpha-check', 'Check the checkout flow first.');
  await triggersPage(page);
  const verify = panel(page, 'Verify');

  await pick(page, 'Verify', 'alpha-check');
  await expect(row(page, 'Verify')).toContainText('alpha-check');
  await expect(verify.skill).toContainText('Yours');
  await expect(verify.skill).toContainText('Check the checkout flow first.');
  await expect(verify.skill.getByRole('link', { name: 'Open alpha-check on the Skills page →' })).toHaveAttribute(
    'href',
    `/skills?skill=${alpha}`,
  );
  await expect.poll(async () => (await saved(request, 'verify'))?.skill?.id).toBe(alpha);
  await expect(row(page, 'Fix')).toContainText('Built-in');

  await pick(page, 'Verify', 'monitor-log-verify');
  await expect(row(page, 'Verify')).toContainText('Built-in');
  await expect(verify.skill).toContainText('Ops Console');
  await expect.poll(async () => (await saved(request, 'verify'))?.skill?.id).toBeNull();
});

test('picking the Trigger skill already running sends no request', async ({ page, request }) => {
  await makeSkill(request, 'alpha-check');
  const patches: string[] = [];
  await page.route('**/api/triggers/*', (route) => {
    if (route.request().method() === 'PATCH') patches.push(new URL(route.request().url()).pathname);
    return route.continue();
  });
  await triggersPage(page);

  await pick(page, 'Verify', 'monitor-log-verify');
  // A later pick on Fix proves the route counts requests: Verify sent none.
  await row(page, 'Fix').click();
  await pick(page, 'Fix', 'alpha-check');
  await expect(row(page, 'Fix')).toContainText('alpha-check');
  expect(patches).toEqual(['/api/triggers/fix']);
});

test('a Helper skill added shows with a link, leaves the list to add, and goes on Remove; each saves at once', async ({
  page,
  request,
}) => {
  const alpha = await makeSkill(request, 'alpha-method', 'Use it to read a log.');
  await makeSkill(request, 'beta-method');
  await triggersPage(page, '?trigger=fix');
  const { helpers } = panel(page, 'Fix');
  const add = helpers.getByRole('button', { name: '+ Add a Helper skill' });

  await expect(helpers).toContainText('0 / 8');
  await expect(helpers).toContainText('None.');
  await add.click();
  await helpers
    .getByRole('list', { name: 'Skills to add' })
    .getByRole('button', { name: /^alpha-method/ })
    .click();
  await expect(helpers).toContainText('1 / 8');
  const held = helpers.getByRole('listitem', { name: 'alpha-method' });
  await expect(held.getByRole('link', { name: 'alpha-method' })).toHaveAttribute('href', `/skills?skill=${alpha}`);
  await expect.poll(async () => (await saved(request, 'fix'))?.helpers.map((helper) => helper.id)).toEqual([alpha]);

  await add.click();
  const offered = helpers.getByRole('list', { name: 'Skills to add' });
  await expect(offered.getByRole('button', { name: /^alpha-method/ })).toHaveCount(0);
  await expect(offered.getByRole('button', { name: /^beta-method/ })).toBeVisible();

  await page.reload();
  await helpers.getByRole('button', { name: 'Remove alpha-method' }).click();
  await expect(helpers).toContainText('None.');
  await expect.poll(async () => (await saved(request, 'fix'))?.helpers).toEqual([]);
  // The Skill itself stays.
  const skills = await request.get(api('/skills'), { headers: auth });
  const items = ((await skills.json()) as { data: { items: { id: string }[] } }).data.items;
  expect(items.map((skill) => skill.id)).toContain(alpha);
});

test('a Trigger holds eight Helper skills and offers no ninth until one is removed', async ({ page, request }) => {
  const ids: string[] = [];
  for (let n = 1; n <= 9; n += 1) ids.push(await makeSkill(request, `skill-${n}`));
  await setTrigger(request, 'review_pr', { helper_ids: ids.slice(0, 8) });
  await triggersPage(page, '?trigger=review_pr');
  const { helpers } = panel(page, 'Review PR');
  const add = helpers.getByRole('button', { name: /Add a Helper skill|Hide list/ });

  await expect(helpers).toContainText('8 / 8');
  await expect(add).toBeDisabled();
  await helpers.getByRole('button', { name: 'Remove skill-8' }).click();
  await expect(helpers).toContainText('7 / 8');
  await expect(add).toBeEnabled();
  await add.click();
  await helpers
    .getByRole('list', { name: 'Skills to add' })
    .getByRole('button', { name: /^skill-9/ })
    .click();
  await expect(helpers).toContainText('8 / 8');
  await expect(add).toBeDisabled();
  await expect
    .poll(async () => (await saved(request, 'review_pr'))?.helpers.map((helper) => helper.name))
    .toEqual(['skill-1', 'skill-2', 'skill-3', 'skill-4', 'skill-5', 'skill-6', 'skill-7', 'skill-9']);
});

test('Branch and the Jira ticket switch save on Fix; Verify has Branch only; a pull request Trigger has neither', async ({
  page,
  request,
}) => {
  await triggersPage(page, '?trigger=fix');
  const fix = panel(page, 'Fix');
  const branch = fix.settings.getByRole('textbox', { name: 'Branch' });
  const ticket = fix.settings.getByRole('switch', { name: 'Jira ticket' });
  await expect(branch).toHaveValue('');
  await expect(branch).toHaveAttribute('placeholder', 'production, master, main');
  await expect(fix.settings).toContainText("Blank: the Repo's default branch.");
  await expect(ticket).toHaveAttribute('aria-checked', 'false');

  await branch.fill('production, main');
  await branch.press('Enter');
  await expect.poll(async () => (await saved(request, 'fix'))?.branches).toBe('production, main');
  await ticket.click();
  await expect(ticket).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => (await saved(request, 'fix'))?.jira_ticket).toBe(true);
  await page.reload();
  await expect(branch).toHaveValue('production, main');
  await expect(ticket).toHaveAttribute('aria-checked', 'true');

  await row(page, 'Verify').click();
  const verify = panel(page, 'Verify');
  await expect(verify.settings.getByRole('textbox', { name: 'Branch' })).toHaveValue('');
  await expect(verify.settings.getByRole('switch')).toHaveCount(0);

  await row(page, 'Review PR').click();
  await expect(panel(page, 'Review PR').settings).toHaveCount(0);
});

test('a Branch git would take as an option is not saved, and the page says why', async ({ page, request }) => {
  await setTrigger(request, 'verify', { branches: 'main' });
  await triggersPage(page);
  const verify = panel(page, 'Verify');
  const branch = verify.settings.getByRole('textbox', { name: 'Branch' });
  await expect(branch).toHaveValue('main');
  await branch.fill('--upload-pack=x');
  await branch.blur();
  await expect(verify.region.getByRole('alert')).toContainText('Not saved');
  expect((await saved(request, 'verify'))?.branches).toBe('main');
});

test('the page says while it reads the Triggers, and why it could not; Retry reads them again', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/triggers', async (route) => {
    await held;
    await route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'the store is locked' } } });
  });
  await triggersPage(page);
  await expect(page.getByText('Reading Triggers…')).toBeVisible();
  release();
  // The query tries three more times before it gives up.
  await expect(page.getByText('Could not read Triggers: the store is locked')).toBeVisible({ timeout: 15_000 });

  await page.unroute('**/api/triggers');
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(row(page, 'Verify')).toBeVisible();
  await expect(page.getByText('Could not read Triggers')).toHaveCount(0);
});

test('after the upgrade a notice names each Playbook and the Custom Skill it became, until Dismiss', async ({
  page,
  request,
}) => {
  const deep = await makeSkill(request, 'checkout-deep-check');
  const dismissed: string[] = [];
  await page.route('**/api/triggers', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.notice = [
      { playbook: 'Checkout deep check', skill: 'checkout-deep-check', triggers: ['verify', 'session_message'] },
      { playbook: 'Old notes', skill: 'old-notes', triggers: [] },
    ];
    await route.fulfill({ response, json });
  });
  await page.route('**/api/triggers/notice', (route) => {
    dismissed.push(route.request().method());
    return route.fulfill({ status: 204 });
  });
  await triggersPage(page);

  const notice = page.getByRole('region', { name: 'Playbooks became Custom Skills' });
  await expect(notice).toContainText('Your Playbooks are now Custom Skills');
  await expect(notice.getByRole('listitem')).toHaveText([
    'Checkout deep check became checkout-deep-check. Verify runs it. It ran on Session message: call it with $checkout-deep-check when you want it.',
    'Old notes became old-notes. It ran on no Trigger.',
  ]);
  await expect(notice.getByRole('link', { name: 'checkout-deep-check' })).toHaveAttribute(
    'href',
    `/skills?skill=${deep}`,
  );

  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toHaveCount(0);
  expect(dismissed).toEqual(['DELETE']);
});

test('old Playbooks addresses open the Triggers page; a migrated Playbook opens the Custom Skill it became', async ({
  page,
  request,
}) => {
  const deep = await makeSkill(request, 'checkout-deep-check');
  await page.route('**/api/skills', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    for (const skill of json.data.items) if (skill.id === deep) skill.playbook_id = 'pb-deep';
    await route.fulfill({ response, json });
  });

  await page.goto(`${daemon.url}/playbooks#token=${daemon.token}`);
  await expect(page).toHaveURL(/\/triggers$/);
  await expect(row(page, 'Verify')).toHaveAttribute('aria-current', 'true');

  await page.goto(`${daemon.url}/playbooks?trigger=fix#token=${daemon.token}`);
  await expect(page).toHaveURL(/\/triggers\?trigger=fix$/);
  await expect(row(page, 'Fix')).toHaveAttribute('aria-current', 'true');

  await page.goto(`${daemon.url}/playbooks?playbook=pb-gone#token=${daemon.token}`);
  await expect(page).toHaveURL(/\/triggers$/);

  await page.goto(`${daemon.url}/playbooks?playbook=pb-deep#token=${daemon.token}`);
  await expect(page).toHaveURL(new RegExp(`/skills\\?skill=${deep}$`));
  await expect(
    page.getByRole('region', { name: 'Skill', exact: true }).getByRole('textbox', { name: 'Name' }),
  ).toHaveValue('checkout-deep-check');
});

test('a Trigger running a Custom Skill over the length limit says it runs whole and asks to shorten it', async ({
  page,
  request,
}) => {
  const deep = await makeSkill(request, 'checkout-deep-check');
  await setTrigger(request, 'verify', { skill_id: deep });
  // Only the upgrade can store a Skill this long, so the read is made to say so.
  await page.route('**/api/skills', async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    for (const skill of json.data.items) if (skill.id === deep) skill.instructions = 'x'.repeat(20_001);
    await route.fulfill({ response, json });
  });
  await triggersPage(page);
  await expect(panel(page, 'Verify').skill.getByRole('note')).toContainText(
    'checkout-deep-check is 20,001 characters, over the 20,000 a Custom Skill holds.',
  );
});

// The Alert page. Monitor's jobs come from the Datadog fake, so these answer with fixtures.

/** The Trigger skill a job followed, as copied when it started. A Trigger skill's run records no step rows. */
const followed = (name: string, source: 'builtin' | 'custom' = 'builtin') => ({ name, source, steps: [] });

type OldRow = [title: string, status: 'done' | 'skipped' | 'failed' | 'running' | 'pending', summary: string | null];

/** A job from before Trigger skills: the Playbook it followed and the step rows it kept. */
const oldPlaybook = (name: string, rows: OldRow[]) => ({
  name,
  steps: rows.map(([title, status, summary]) => ({
    title,
    status,
    summary,
    // A step that ran started at NOW; one that ended, ended then too.
    started_at: status === 'pending' || status === 'skipped' ? null : NOW,
    finished_at: status === 'pending' || status === 'running' ? null : NOW,
  })),
});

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
  playbook: null,
  ...extra,
});

const fix = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  review_id: `rv-${id}`,
  session_id: null,
  stage: 'steps',
  status: 'running',
  jira_key: null,
  jira_url: null,
  ticket_skipped: null,
  branch: 'fix/orders-empty-cart',
  pr_number: null,
  pr_url: null,
  error_message: null,
  started_at: NOW,
  finished_at: null,
  skill: followed('monitor-log-fix'),
  playbook: null,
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

test('Verify names the Custom Skill its Trigger runs; a Report shows Followed <skill> and no step list; Verify again runs it whole', async ({
  page,
}) => {
  const verified: string[] = [];
  await routeAlerts(page, Object.values(ALERTS));
  await routeTriggers(page, { verify: 'checkout-deep-check' });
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
  await expect(reportPanel.getByRole('list', { name: 'Playbook steps' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Retry from step|Skip step/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Verify again · checkout-deep-check' }).click();
  await expect.poll(() => verified).toEqual(['/api/alerts/a1/verifications']);

  await showAlert(page, 'a2');
  await expect(reportPanel).toContainText('Followed checkout-deep-check Yours');
  await expect(progress).toHaveText([/Follow checkout-deep-check.*In progress/, /Write the Report.*to do/]);
  await expect(page.getByRole('button', { name: 'Agent verifying…' })).toBeDisabled();

  await showAlert(page, 'a3');
  await expect(page.getByRole('button', { name: 'Verify again · checkout-deep-check' })).toBeVisible();
  // Fix runs its built-in, so its buttons name no skill.
  await expect(page.getByRole('button', { name: 'Fix with agent', exact: true })).toBeVisible();
  await expect(reportPanel).toContainText('Followed monitor-log-verify Ops Console');
  await expect(reportPanel).toContainText('mergeCarts returns a cart with no shipping line.');
  await expect(reportPanel).not.toContainText('Playbook');
  await expect(reportPanel).not.toContainText('No steps recorded');
});

test('a Fix shows Followed <skill> and its stages; a failed stage shows the reason and retries that stage', async ({
  page,
}) => {
  const retried: { path: string; body: string | null }[] = [];
  await routeAlerts(page, Object.values(ALERTS));
  await routeTriggers(page, { fix: 'safe-db-fix' });
  await page.route('**/api/fixes/*/retry', (route) => {
    retried.push({ path: new URL(route.request().url()).pathname, body: route.request().postData() });
    return route.fulfill({ status: 202, json: { data: { ...(ALERTS.fixing.fix as object), status: 'running' } } });
  });

  await showAlert(page, 'a3');
  await expect(page.getByRole('button', { name: 'Fix with agent · safe-db-fix' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fix as improvement · safe-db-fix' })).toBeVisible();

  await showAlert(page, 'a4');
  const fixPanel = page.getByRole('region', { name: 'Fix', exact: true });
  await expect(fixPanel).toContainText('Followed monitor-log-fix Ops Console');
  await expect(fixPanel.getByRole('list', { name: 'Fix progress' }).getByRole('listitem')).toHaveText([
    /Ticket.*Skipped.*No Jira connected\./,
    /Branch.*done.*fix\/orders-empty-cart/,
    /Skill.*Failed.*The agent made no change to the code, so there is nothing to push\./,
    /Pull request.*to do/,
  ]);
  await expect(fixPanel.getByRole('button', { name: /Retry from step|Skip step/ })).toHaveCount(0);
  await fixPanel.getByRole('button', { name: 'Retry from Skill' }).click();
  await expect.poll(() => retried).toEqual([{ path: '/api/fixes/fix4/retry', body: null }]);
});

test('a job from before Trigger skills keeps its Playbook name and its step rows, read only', async ({ page }) => {
  const oldReport = alert(
    'a5',
    'verified',
    report('a5', 'ready', {
      skill: null,
      playbook: oldPlaybook('Checkout deep check', [
        ['Find the Repo that owns it', 'done', 'checkout-api owns it: src/orders/checkout.ts:142.'],
        ['Find who else uses it', 'skipped', 'orders-db-dev was not reachable.'],
        ['Write the Report', 'done', 'Written.'],
      ]),
    }),
  );
  const oldFix = alert(
    'a6',
    'fixing',
    report('a6', 'ready'),
    fix('fix6', {
      status: 'failed',
      finished_at: NOW,
      error_message: 'The console restarted while this Fix ran.',
      skill: null,
      playbook: oldPlaybook('Fix (built-in)', [
        ['Code', 'done', 'Guarded the shipping line.'],
        ['Tests', 'failed', '2 tests fail on the empty cart.'],
      ]),
    }),
  );
  await routeAlerts(page, [oldReport, oldFix]);
  await routeTriggers(page);

  await showAlert(page, 'a5');
  const reportPanel = page.getByRole('region', { name: 'Report', exact: true });
  await expect(reportPanel).toContainText('Playbook: Checkout deep check');
  await expect(reportPanel).not.toContainText('Followed');
  await reportPanel.getByText('Playbook steps · 2 done, 1 skipped').click();
  const rows = reportPanel.getByRole('list', { name: 'Playbook steps' });
  await expect(rows.getByRole('listitem')).toHaveText([
    /Find the Repo that owns it.*checkout-api owns it: src\/orders\/checkout\.ts:142\./,
    /Find who else uses it.*Skipped.*orders-db-dev was not reachable\./,
    /Write the Report.*Written\./,
  ]);
  await expect(rows.getByRole('button')).toHaveCount(0);

  await showAlert(page, 'a6');
  const fixPanel = page.getByRole('region', { name: 'Fix', exact: true });
  await expect(fixPanel).toContainText('Playbook: Fix (built-in)');
  await fixPanel.getByText('Playbook steps · 1 done, 1 failed').click();
  await expect(fixPanel.getByRole('list', { name: 'Playbook steps' }).getByRole('listitem')).toHaveText([
    /Code.*Guarded the shipping line\./,
    /Tests.*Failed.*2 tests fail on the empty cart\./,
  ]);
  await expect(fixPanel.getByRole('list', { name: 'Playbook steps' }).getByRole('button')).toHaveCount(0);
  // Its retry runs the Trigger skill's stage again; no step of the old Playbook retries or skips.
  await expect(fixPanel.getByRole('button', { name: 'Retry from Skill' })).toBeVisible();
  await expect(fixPanel.getByRole('button', { name: /Retry from step|Skip step/ })).toHaveCount(0);
});

test('Cancel Fix asks first, then sends the cancel; Keep it sends nothing', async ({ page }) => {
  const cancelled: string[] = [];
  await routeAlerts(page, Object.values(ALERTS));
  await routeTriggers(page);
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
  await routeTriggers(page);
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

test('Review PR names the Custom Skill its Trigger runs, and reads reviewed once the agent has reviewed this commit', async ({
  page,
}) => {
  await routeTriggers(page, { review_pr: 'prod-readiness' });
  const detail = { current: pullRequest(null) };
  await page.route('**/api/repos/r1/pull-requests/7', (route) => route.fulfill({ json: { data: detail.current } }));
  await page.goto(`${daemon.url}/pull-requests?pr=r1/7#token=${daemon.token}`);

  const button = page.getByRole('button', { name: 'Review PR · prod-readiness' });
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
  account_id: null,
  repo_id: null,
  branch: null,
  pr_number: null,
  pr_action: null,
  connection_ids: null,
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
  await expect(page.getByRole('link', { name: /^Playbook:/ })).toHaveCount(0);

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
