import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));
const NOW = '2026-11-01T09:00:00.000Z';
const SHOTS = process.env.PR_HTML_SHOTS;
const TOKEN = `eyJ${'QWxhZGRpbjpvcGVuIHNlc2FtZQ'.repeat(40)}`;

/** A Cloudflare Workers bot comment as GitHub sends it, with a script, an event handler and a javascript link added. */
const BOT_COMMENT = [
  '## Deploying with Cloudflare Workers',
  '',
  'The latest updates on your project. Learn more about [integrating Git with Workers](https://developers.example.com/workers/git).',
  '',
  '<table>',
  '  <thead>',
  '    <tr>',
  '      <th align="left">Worker</th>',
  '      <th align="left">Status</th>',
  '      <th align="left">Deployment</th>',
  '      <th align="left">Commit</th>',
  '    </tr>',
  '  </thead>',
  '  <tbody>',
  '    <tr>',
  '      <td>checkout-site</td>',
  '      <td><img src="https://example.com/deployed.svg" alt="Deployed" width="16" height="16" onerror="window.__ran = 1"> Deployed</td>',
  '      <td><a href="https://checkout-site.example.com">Preview</a></td>',
  '      <td><code>9c1e4b7</code></td>',
  '    </tr>',
  '  </tbody>',
  '</table>',
  '',
  '<sub>Updated: <relative-time datetime="2026-11-01T09:00:00Z">Nov 1, 2026, 9:00 AM</relative-time> | <a href="https://dash.example.com/workers">Dashboard</a></sub>',
  '',
  '<script>window.__ran = 2</script>',
  '',
  '<a href="javascript:window.__ran=3">Sneaky</a>',
  '<img src="data:image/svg+xml;base64,PHN2Zy8+" alt="Inline data"> <img src="http:api/sessions" alt="Bare host">',
  '',
  '---',
  '',
  'Returns Promise<void> once deployed.<br>Built by <b>Workers Builds</b>.',
  '',
  'Coverage <img src="https://example.com/coverage.svg" alt="CI > 90%"> holds.',
  '',
  `[cloudflare-bot-data]: ${TOKEN}`,
].join('\n');

const DESCRIPTION = [
  'Guards empty carts.',
  '',
  'Follows #6 and 9c1e4b7d00, as @me and @octocat asked. `9c1e4b7d00` stays code.',
  '',
  '<details>',
  '<summary>Checklist</summary>',
  '',
  '- tests added',
  '',
  '</details>',
].join('\n');

const pullRequest = {
  repo_id: 'r1',
  host: 'github',
  slug: 'example/checkout-api',
  number: 7,
  url: 'https://github.com/example/checkout-api/pull/7',
  title: 'Guard empty carts',
  author: 'me',
  branch: 'fix/empty-cart',
  base_branch: 'main',
  head_sha: '9c1e4b7d00000000000000000000000000000000',
  state: 'open',
  review_state: 'none',
  approved_by: [],
  checks: 'passed',
  additions: 3,
  deletions: 1,
  body: DESCRIPTION,
  opened_at: NOW,
  merged_at: null,
  is_mine: true,
  by_agent: false,
  comment_count: 1,
  resolved_count: 0,
  agent_session_id: null,
  latest_agent_review: null,
  files: [],
  comments: [
    {
      id: 'c1',
      parent_id: null,
      author: 'cloudflare-workers-and-pages',
      by_agent: false,
      is_mine: false,
      body: BOT_COMMENT,
      file_path: null,
      line: null,
      resolved: false,
      outdated: null,
      hunk: null,
      created_at: NOW,
      reply_count: 0,
    },
  ],
  action_sessions: [],
  commits: [],
  conflicts: { state: 'clean', files: [], checked_at: null },
};

const IMAGE = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>';

/** Opens the pull request with the Git host faked; returns every address the page asked for. */
async function openPullRequest(page: Page) {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.route(/\/api\/sessions(\?.*)?$/, (route) => route.fulfill({ json: { data: [] } }));
  await page.route('**/api/repos/r1/pull-requests/7', (route) => route.fulfill({ json: { data: pullRequest } }));
  await page.route('https://example.com/**', (route) => route.fulfill({ contentType: 'image/svg+xml', body: IMAGE }));
  await page.goto(`${daemon.url}/pull-requests?pr=r1/7#token=${daemon.token}`);
  return requests;
}

const comment = (page: Page) =>
  page.getByRole('region', { name: 'Activity' }).getByRole('listitem').filter({ hasText: 'Deploying with' });

test('a bot comment’s HTML draws as a table, links and an image, the way GitHub draws it', async ({ page }) => {
  await openPullRequest(page);
  const body = comment(page);

  const table = body.getByRole('table');
  await expect(table).toBeVisible();
  await expect(table.getByRole('columnheader')).toHaveText(['Worker', 'Status', 'Deployment', 'Commit']);
  await expect(table.getByRole('cell', { name: 'checkout-site' })).toBeVisible();
  await expect(body).not.toContainText('<table>');
  await expect(body).not.toContainText('<th');

  await expect(body.getByRole('link', { name: 'Preview' })).toHaveAttribute(
    'href',
    'https://checkout-site.example.com/',
  );
  const dashboard = body.getByRole('link', { name: 'Dashboard' });
  await expect(dashboard).toHaveAttribute('href', 'https://dash.example.com/workers');
  await expect(dashboard).toHaveAttribute('target', '_blank');
  await expect(dashboard).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(body.getByRole('link', { name: 'integrating Git with Workers' })).toBeVisible();
  // A custom element shows its text; a name HTML does not know stays text.
  await expect(body).toContainText('Updated: Nov 1, 2026, 9:00 AM | Dashboard');
  await expect(body).toContainText('Returns Promise<void> once deployed.');
  await expect(body.locator('strong, b').filter({ hasText: 'Workers Builds' })).toBeVisible();
  await expect(body.locator('hr')).toHaveCount(1);
  await expect(body.locator('br')).toHaveCount(1);
  // A hash inside raw `<code>` stays code.
  await expect(body.getByRole('cell', { name: '9c1e4b7' }).getByRole('link')).toHaveCount(0);
  // A `>` inside a quoted attribute does not end the tag.
  await expect(body.getByRole('img', { name: 'CI > 90%' })).toBeVisible();
  await expect(body).toContainText('Coverage holds.');

  const image = body.getByRole('img', { name: 'Deployed' });
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute('src', 'https://example.com/deployed.svg');
  await expect(image).toHaveAttribute('width', '16');
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0);
  if (SHOTS) await body.screenshot({ path: `${SHOTS}/bot-comment.png` });
});

test('a comment’s script, event handlers and javascript links neither run nor survive', async ({ page }) => {
  await openPullRequest(page);
  const body = comment(page);
  await expect(body.getByRole('table')).toBeVisible();

  await expect(body.locator('script')).toHaveCount(0);
  await expect(body.locator('[onerror]')).toHaveCount(0);
  await expect(body).not.toContainText('window.__ran');
  await expect(body.getByRole('link', { name: 'Sneaky' })).toHaveCount(0);
  await expect(body.locator('a[href^="javascript"]')).toHaveCount(0);
  await expect(body).toContainText('Sneaky');
  // A data image is dropped; an address with no slashes is written out in full, never resolved against the console.
  await expect(body.getByRole('img', { name: 'Inline data' })).toHaveCount(0);
  await expect(body.getByRole('img', { name: 'Bare host' })).toHaveAttribute('src', 'http://api/sessions');
  expect(await page.evaluate(() => (window as unknown as { __ran?: number }).__ran)).toBeUndefined();
});

test('a long unbroken token wraps inside the comment and does not widen the page', async ({ page }) => {
  await openPullRequest(page);
  const body = comment(page);
  const token = body.getByText(TOKEN.slice(0, 40));
  await expect(token).toBeVisible();

  const fits = (node: Element) => node.scrollWidth <= node.clientWidth;
  expect(await token.evaluate(fits)).toBe(true);
  expect(await body.evaluate(fits)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('a description links commits and pull requests on the host and draws mentions as chips', async ({ page }) => {
  await openPullRequest(page);
  const description = page.getByRole('region', { name: 'Description' });
  await expect(description.getByRole('link', { name: '#6' })).toHaveAttribute(
    'href',
    'https://github.com/example/checkout-api/pull/6',
  );
  const commit = description.getByRole('link', { name: '9c1e4b7', exact: true });
  await expect(commit).toHaveAttribute('href', 'https://github.com/example/checkout-api/commit/9c1e4b7d00');
  await expect(commit.locator('tt')).toHaveText('9c1e4b7');
  await expect(description.locator('code').filter({ hasText: '9c1e4b7d00' })).toBeVisible();
  await expect(description.getByRole('link')).toHaveCount(2);
  for (const name of ['@me', '@octocat']) {
    const chip = description.getByText(name, { exact: true });
    await expect(chip).toBeVisible();
    expect(await chip.evaluate((node) => getComputedStyle(node).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  }
});

test('a description’s details fold shows its summary and opens on click', async ({ page }) => {
  await openPullRequest(page);
  const description = page.getByRole('region', { name: 'Description' });
  await expect(description).toContainText('Guards empty carts.');
  await expect(description).not.toContainText('<details>');
  const summary = description.getByText('Checklist', { exact: true });
  await expect(summary).toBeVisible();
  await expect(description.getByText('tests added')).toBeHidden();
  await summary.click();
  await expect(description.getByRole('listitem').filter({ hasText: 'tests added' })).toBeVisible();
});
