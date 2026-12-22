import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { dropdown, pick } from './dropdown';
import { fakeSession } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-02T09:00:00.000Z';

const REPO = {
  id: 'r1',
  name: 'orders-api',
  path: '/work/orders-api',
  host: 'github',
  remote_slug: 'example/orders-api',
  origin_slug: null,
  default_branch: 'main',
  created_at: NOW,
  branch: 'main',
  dirty: false,
  missing: false,
  session_count: 0,
};

const GITHUB_TRACKER = { url: 'https://github.com/example/orders-api/issues', kind: 'github', from: 'origin' };

const issue = (key: string, extra: Record<string, unknown> = {}) => ({
  key,
  ref: `#${key}`,
  url: `https://github.com/example/orders-api/issues/${key}`,
  title: `Totals are off, part ${key}`,
  state: 'open',
  status: null,
  author: 'octo',
  assignees: [],
  labels: ['bug'],
  created_at: NOW,
  updated_at: NOW,
  comment_count: 1,
  ...extra,
});

const detail = (key: string, extra: Record<string, unknown> = {}) => ({
  ...issue(key),
  body: 'The **total** misses the tax.',
  comments: [{ id: 'c1', author: 'hubot', body: 'Seen it on staging too.', created_at: NOW }],
  sessions: [],
  ...extra,
});

type Asked = { lists: URLSearchParams[]; writes: { method: string; path: string; body: unknown }[] };

/** The Issues page over a GitHub Repo whose tracker answers from these stand-ins; returns what the page asked. */
async function serve(page: Page, tracker: Record<string, unknown> = GITHUB_TRACKER): Promise<Asked> {
  const asked: Asked = { lists: [], writes: [] };
  const write = (method: string, path: string, body: unknown) => asked.writes.push({ method, path, body });
  await page.route('**/api/repos', (route) => route.fulfill({ json: { data: [REPO], meta: { next_cursor: null } } }));
  await page.route('**/api/repos/r1/issue-tracker', (route) => route.fulfill({ json: { data: tracker } }));
  await page.route('**/api/repos/r1/issue-labels', (route) => route.fulfill({ json: { data: ['bug', 'docs'] } }));
  await page.route('**/api/repos/r1/issue-templates', (route) =>
    route.fulfill({
      json: {
        data: [
          {
            file: '.github/ISSUE_TEMPLATE/bug.md',
            name: 'Bug report',
            about: 'Something broke',
            title: '[bug] ',
            body: '## What happened\n',
            labels: ['bug'],
            assignees: [],
          },
        ],
      },
    }),
  );
  await page.route(/\/api\/repos\/r1\/issues(\?.*)?$/, (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      write('POST', '/issues', request.postDataJSON());
      return route.fulfill({ status: 201, json: { data: issue('13', { title: '[bug] Tax missing' }) } });
    }
    const params = new URL(request.url()).searchParams;
    asked.lists.push(params);
    const state = params.get('state');
    const data = state === 'closed' ? [issue('9', { state: 'closed' })] : [issue('12'), issue('11')];
    return route.fulfill({ json: { data, meta: { next_cursor: null, tracker: 'github' } } });
  });
  await page.route(/\/api\/repos\/r1\/issues\/(12|13)$/, (route) => {
    const request = route.request();
    const key = request.url().endsWith('13') ? '13' : '12';
    if (request.method() === 'PATCH') {
      write('PATCH', `/issues/${key}`, request.postDataJSON());
      return route.fulfill({ json: { data: issue(key, request.postDataJSON()) } });
    }
    return route.fulfill({ json: { data: detail(key) } });
  });
  await page.route('**/api/repos/r1/issues/12/comments', (route) => {
    write('POST', '/issues/12/comments', route.request().postDataJSON());
    return route.fulfill({
      status: 201,
      json: { data: { id: 'c2', author: 'me', body: 'On it.', created_at: NOW } },
    });
  });
  await page.route('**/api/repos/r1/issues/12/sessions', (route) => {
    write('POST', '/issues/12/sessions', route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { data: fakeSession({ id: 's9', title: '#12 Totals are off' }) } });
  });
  return asked;
}

const list = (page: Page) => page.getByRole('list', { name: 'Issues' });

test('the Issues page lists the Repo’s open issues, and the state tabs, Mine and the search ask the tracker', async ({
  page,
}) => {
  const asked = await serve(page);
  await page.goto(`${daemon.url}/issues#token=${daemon.token}`);
  await expect(list(page).getByText('Totals are off, part 12')).toBeVisible();
  await expect(list(page).getByText('Totals are off, part 11')).toBeVisible();
  expect(asked.lists.at(-1)?.get('state')).toBe('open');

  await page.getByRole('group', { name: 'Issue state' }).getByRole('button', { name: 'Closed' }).click();
  await expect(list(page).getByText('Totals are off, part 9')).toBeVisible();
  expect(asked.lists.at(-1)?.get('state')).toBe('closed');

  await page.getByRole('button', { name: 'Mine' }).click();
  await expect.poll(() => asked.lists.at(-1)?.get('mine')).toBe('true');

  await page.getByRole('searchbox', { name: 'Search issues' }).fill('tax');
  await expect.poll(() => asked.lists.at(-1)?.get('q')).toBe('tax');
});

test('an issue opens with its text and comments; a comment, Close and a new label are written to the tracker', async ({
  page,
}) => {
  const asked = await serve(page);
  await page.goto(`${daemon.url}/issues?repo=r1#token=${daemon.token}`);
  await list(page).getByText('Totals are off, part 12').click();
  await expect(page).toHaveURL(/issue=12/);
  await expect(page.getByRole('heading', { name: /#12 Totals are off, part 12/ })).toBeVisible();
  await expect(page.getByText('Seen it on staging too.')).toBeVisible();

  await page.getByRole('textbox', { name: 'New comment' }).fill('On it.');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect
    .poll(() => asked.writes.find((one) => one.path === '/issues/12/comments')?.body)
    .toEqual({
      body: 'On it.',
    });

  await page.getByRole('button', { name: 'Close issue' }).click();
  await expect.poll(() => asked.writes.find((one) => one.method === 'PATCH')?.body).toEqual({ state: 'closed' });

  await pick(dropdown(page, 'Add a label'), 'docs');
  await expect
    .poll(() => asked.writes.filter((one) => one.method === 'PATCH').at(-1)?.body)
    .toEqual({ labels: ['bug', 'docs'] });
});

test('New issue fills in from the Repo’s template, files the issue and opens it', async ({ page }) => {
  const asked = await serve(page);
  await page.goto(`${daemon.url}/issues?repo=r1#token=${daemon.token}`);
  await page.getByRole('button', { name: 'New issue' }).click();
  await pick(dropdown(page, 'Template'), /^Bug report/);
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('[bug] ');
  await page.getByRole('textbox', { name: 'Title' }).fill('[bug] Tax missing');
  await page.getByRole('button', { name: 'File issue' }).click();
  await expect
    .poll(() => asked.writes.find((one) => one.path === '/issues')?.body)
    .toEqual({
      title: '[bug] Tax missing',
      body: '## What happened\n',
      labels: ['bug'],
      assignees: [],
    });
  await expect(page).toHaveURL(/issue=13/);
});

test('Start a Session makes a Session for the issue and opens it', async ({ page }) => {
  const asked = await serve(page);
  await page.route(/\/api\/sessions(\?.*)?$/, (route) =>
    route.fulfill({ json: { data: [fakeSession({ id: 's9', title: '#12 Totals are off' })] } }),
  );
  await page.goto(`${daemon.url}/issues?repo=r1&issue=12#token=${daemon.token}`);
  await page.getByRole('button', { name: 'Start a Session' }).click();
  await expect(page).toHaveURL(/\/sessions\?session=s9/);
  expect(asked.writes.find((one) => one.path === '/issues/12/sessions')?.body).toEqual({});
});

test('a tracker with no sign-in links to Settings › Issue trackers, which keeps a token for it', async ({ page }) => {
  await serve(page, { url: 'https://example.atlassian.net/browse/OPS', kind: 'jira', from: 'setting' });
  await page.route(/\/api\/repos\/r1\/issues(\?.*)?$/, (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: {
          code: 'tracker_not_signed_in',
          message: 'Jira at example.atlassian.net has no sign-in the console can use',
        },
      },
    }),
  );
  const saved: unknown[] = [];
  await page.route('**/api/issue-tracker-accounts', (route) => {
    if (route.request().method() === 'PUT') {
      saved.push(route.request().postDataJSON());
      return route.fulfill({
        json: { data: { kind: 'jira', account: 'example.atlassian.net', email: 'me@example.com', created_at: NOW } },
      });
    }
    return route.fulfill({ json: { data: [], meta: { next_cursor: null } } });
  });
  await page.goto(`${daemon.url}/issues?repo=r1#token=${daemon.token}`);
  await expect(page.getByText('Jira at example.atlassian.net has no sign-in the console can use')).toBeVisible();
  await page.getByRole('link', { name: /Sign in to the tracker/ }).click();

  await expect(page).toHaveURL(/tab=trackers/);
  await expect(dropdown(page, 'Tracker')).toContainText('Jira');
  await expect(page.getByRole('textbox', { name: 'Site' })).toHaveValue('example.atlassian.net');
  await page.getByRole('textbox', { name: 'Atlassian email' }).fill('me@example.com');
  await page.getByLabel('Token').fill('atlassian-token-1234');
  await page.getByRole('button', { name: 'Save sign-in' }).click();
  await expect
    .poll(() => saved[0])
    .toEqual({
      kind: 'jira',
      account: 'example.atlassian.net',
      token: 'atlassian-token-1234',
      email: 'me@example.com',
    });
  await expect(page.getByText('Jira at example.atlassian.net is signed in.')).toBeVisible();
});

test('Mod+Shift+Y opens the Issues page from anywhere', async ({ page }) => {
  await serve(page);
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Sessions', exact: true }).first()).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+Y');
  await expect(page).toHaveURL(/\/issues/);
  await expect(list(page).getByText('Totals are off, part 12')).toBeVisible();
});

test('a Jira key typed in the palette opens that issue on the Repo whose tracker has it', async ({ page }) => {
  await serve(page);
  const looked: string[] = [];
  const jira = {
    ...issue('OPS-7'),
    ref: 'OPS-7',
    url: 'https://example.atlassian.net/browse/OPS-7',
    title: 'Refunds count twice',
  };
  await page.route(/\/api\/issues\/lookup\?/, (route) => {
    looked.push(new URL(route.request().url()).searchParams.get('ref') ?? '');
    return route.fulfill({ json: { data: { repo_id: 'r1', issue: jira } } });
  });
  await page.route('**/api/repos/r1/issues/OPS-7', (route) =>
    route.fulfill({ json: { data: { ...detail('OPS-7'), ...jira } } }),
  );
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.goto(`${daemon.url}/sessions#token=${daemon.token}`);
  await expect(page.getByRole('heading', { name: 'Sessions', exact: true }).first()).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByTestId('command-palette');
  await palette.getByRole('combobox').fill('ops-7');
  await palette.getByRole('option', { name: /Open issue OPS-7/ }).click();
  await expect(page).toHaveURL(/\/issues\?.*issue=OPS-7/);
  expect(looked).toEqual(['OPS-7']);
  await expect(page.getByRole('heading', { name: /Refunds count twice/ })).toBeVisible();
});

test('a pull request shows a chip for each issue it names, which opens the issue', async ({ page }) => {
  await serve(page);
  await page.route('**/api/sessions', (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/repos/r1/pull-requests/7', (route) =>
    route.fulfill({
      json: {
        data: {
          repo_id: 'r1',
          host: 'github',
          slug: 'example/orders-api',
          number: 7,
          url: 'https://github.com/example/orders-api/pull/7',
          title: 'Add the tax to the total',
          author: 'me',
          branch: 'fix/tax',
          base_branch: 'main',
          head_sha: '9c1e4b7d00000000000000000000000000000000',
          state: 'open',
          review_state: 'none',
          approved_by: [],
          checks: 'passed',
          additions: 4,
          deletions: 1,
          body: 'Fixes #12',
          opened_at: NOW,
          merged_at: null,
          is_mine: true,
          by_agent: false,
          comment_count: 0,
          resolved_count: 0,
          agent_session_id: null,
          latest_agent_review: null,
          files: [],
          comments: [],
          action_sessions: [],
          commits: [],
          conflicts: { state: 'clean', files: [], checked_at: null },
        },
      },
    }),
  );
  await page.goto(`${daemon.url}/pull-requests?pr=r1/7#token=${daemon.token}`);
  const chip = page.getByRole('list', { name: 'Issues' }).getByRole('link', { name: '#12' });
  await expect(chip).toBeVisible();
  await chip.click();
  await expect(page).toHaveURL(/\/issues\?repo=r1&issue=12/);
  await expect(page.getByRole('heading', { name: /#12 Totals are off/ })).toBeVisible();
});

test('the Session panel lists the issues linked to the Session, links another and unlinks one', async ({ page }) => {
  await serve(page);
  const session = fakeSession({ title: 'Fix the tax', branch: 'issue-12-tax' });
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({ json: { data: kind === 'anonymous' || kind === 'devtools' ? [] : [session] } });
  });
  await page.route('**/api/sessions/s1/messages', (route) => route.fulfill({ json: { data: [] } }));
  const linked = [
    {
      repo_id: 'r1',
      key: '12',
      ref: '#12',
      url: 'https://github.com/example/orders-api/issues/12',
      title: 'Totals are off',
      tracker: 'github',
      linked_at: NOW,
    },
  ];
  const calls: string[] = [];
  await page.route('**/api/sessions/s1/issues', (route) => {
    if (route.request().method() === 'POST') {
      calls.push(`link ${JSON.stringify(route.request().postDataJSON())}`);
      return route.fulfill({
        status: 201,
        json: { data: [...linked, { ...linked[0], key: '11', ref: '#11', title: 'Rounding' }] },
      });
    }
    return route.fulfill({ json: { data: linked, meta: { next_cursor: null } } });
  });
  await page.route('**/api/sessions/s1/issues/r1/12', (route) => {
    calls.push('unlink 12');
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${daemon.url}/sessions?session=s1#token=${daemon.token}`);
  const panel = page.getByRole('complementary', { name: 'Session' });
  const issues = panel.getByRole('list', { name: 'Issues linked to this Session' });
  await expect(issues.getByRole('link', { name: /#12 Totals are off/ })).toHaveAttribute(
    'href',
    '/issues?repo=r1&issue=12',
  );
  await panel.getByRole('textbox', { name: 'Link an issue' }).fill('#11');
  await panel.getByRole('textbox', { name: 'Link an issue' }).press('Enter');
  await expect(issues.getByRole('link', { name: /#11 Rounding/ })).toBeVisible();
  await panel.getByRole('button', { name: 'Unlink #12' }).click();
  await expect.poll(() => calls).toEqual(['link {"repo_id":"r1","key":"11"}', 'unlink 12']);
});
