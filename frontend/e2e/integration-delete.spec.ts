import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

type Row = Record<string, unknown> & { id: string; name: string; status: string };

const connector = (id: string, name: string, via: string, extra: Record<string, unknown> = {}): Row => ({
  id,
  name,
  via,
  status: 'off',
  status_detail: null,
  account_label: null,
  login: null,
  config: {},
  last_checked_at: null,
  sign_in: null,
  pick: null,
  ...extra,
});

const render = (extra: Record<string, unknown> = {}) => connector('render', 'Render', 'Render MCP', extra);

/** Integrations with these Connectors and no MCP servers. */
async function integrations(page: Page, rows: Row[]) {
  await page.route('**/api/connectors', (route) =>
    route.fulfill({ json: { data: rows, meta: { next_cursor: null } } }),
  );
  await page.route('**/api/mcp-servers', (route) =>
    route.fulfill({ json: { data: [], meta: { next_cursor: null, connection_server_count: 0 } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  const main = page.getByRole('main');
  return { main, pane: main.getByRole('complementary', { name: 'Integration' }) };
}

test('a row offers Delete… when it is off with settings kept, failed or needs auth, and never when connected or fresh', async ({
  page,
}) => {
  const { main } = await integrations(page, [
    render({ status: 'auth', status_detail: 'Unauthorized' }),
    connector('jenkins', 'Jenkins', 'Jenkins MCP plugin', {
      status: 'fail',
      config: { url: 'https://jenkins.example.com', username: 'ops' },
    }),
    connector('cloudwatch_logs', 'CloudWatch logs', 'aws CLI', {
      config: {
        profile: 'ops',
        region: 'us-east-1',
        log_groups: [],
        environments: ['prod'],
        daily_scan_time: '09:00',
        default_interval: '24h',
        rapid_errors_per_10m: 100,
        failing_errors_per_hour: 5,
        ignore: [],
        reports_folder: 'reports',
      },
      customized: true,
    }),
    connector('figma', 'Figma', 'Figma MCP', { status: 'ok' }),
    connector('notion', 'Notion', 'Notion MCP'),
    // A stored secret masked a default value, so the config no longer reads as the defaults; the daemon says it is.
    connector('loki_logs', 'Loki logs', 'Grafana Cloud MCP', {
      config: { route: 'grafana_cloud', parked: { route: 'direct', url: 'http://[redacted]:3100' } },
      customized: false,
    }),
  ]);
  const row = (name: string) => main.getByRole('listitem', { name });
  for (const name of ['Render', 'Jenkins', 'CloudWatch logs'])
    await expect(row(name).getByRole('button', { name: 'Delete…' }), name).toBeVisible();
  for (const name of ['Figma', 'Notion', 'Loki logs'])
    await expect(row(name).getByRole('button', { name: 'Delete…' }), name).toHaveCount(0);
});

test("the row's Delete… opens the pane with the confirm naming what goes and where to revoke, and Delete sends it", async ({
  page,
}) => {
  const row = render({ status: 'auth', status_detail: 'Unauthorized' });
  await page.route('**/api/connectors/render', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    Object.assign(row, { status: 'off', status_detail: null });
    return route.fulfill({ json: { data: row } });
  });
  const { main, pane } = await integrations(page, [row]);
  await main.getByRole('listitem', { name: 'Render' }).getByRole('button', { name: 'Delete…' }).click();
  await expect(pane.getByText('Delete Render?')).toBeVisible();
  await expect(
    pane.getByText(
      "Removes the render MCP Server from the Claude Code home and every Claude Code account, with Claude Code's sign-in to it in each, the API key from the Keychain and its status and check history. The next Connect starts fresh. Nothing is revoked at Render. The key stays valid at Render: delete it in the Render dashboard.",
    ),
  ).toBeVisible();
  const sent = page.waitForRequest(
    (request) => request.method() === 'DELETE' && request.url().endsWith('/api/connectors/render'),
  );
  await pane.getByRole('button', { name: 'Delete', exact: true }).click();
  await sent;
  await expect(main.getByRole('listitem', { name: 'Render' })).toContainText('○ not connected');
  // Nothing is kept now: neither the row nor the pane offers Delete.
  await expect(main.getByRole('listitem', { name: 'Render' }).getByRole('button', { name: 'Delete…' })).toHaveCount(0);
  await expect(pane.getByRole('button', { name: 'Delete…' })).toHaveCount(0);
});

test('a connected pane shows Delete… beside Disconnect…, and the confirm says the CLI stays signed in; Cancel keeps it', async ({
  page,
}) => {
  const { main, pane } = await integrations(page, [
    connector('github', 'GitHub', 'gh CLI + GitHub MCP', { status: 'ok', login: 'octo', account_label: 'octo' }),
  ]);
  const row = main.getByRole('listitem', { name: 'GitHub' });
  await expect(row.getByRole('button', { name: 'Delete…' })).toHaveCount(0);
  await row.getByRole('button', { name: 'Manage' }).click();
  await expect(pane.getByRole('button', { name: 'Disconnect…' })).toBeVisible();
  await pane.getByRole('button', { name: 'Delete…' }).click();
  await expect(
    pane.getByText(
      "Removes the github MCP Server from the Claude Code home and every Claude Code account, with Claude Code's sign-in to it in each, the copy of your gh token its MCP Server holds from the Keychain, the org and its status and check history. The next Connect starts fresh. Nothing is revoked, and your own terminal stays signed in to gh.",
    ),
  ).toBeVisible();
  await pane.getByRole('button', { name: 'Cancel' }).click();
  await expect(pane.getByText('Delete GitHub?')).toHaveCount(0);
  await expect(pane.getByRole('button', { name: 'Delete…' })).toBeVisible();
});

test('Jira keeps the Atlassian server while Bitbucket uses it, and Outlook says its folder stays', async ({ page }) => {
  const { main, pane } = await integrations(page, [
    connector('jira', 'Jira', 'Atlassian MCP', { status: 'fail' }),
    connector('bitbucket', 'Bitbucket', 'bkt CLI + Atlassian MCP', { status: 'ok', login: 'bb' }),
    connector('outlook', 'Outlook', 'Outlook MCP (Softeria)', { status: 'auth' }),
  ]);
  await main.getByRole('listitem', { name: 'Jira' }).getByRole('button', { name: 'Delete…' }).click();
  await expect(pane.getByText(/The atlassian MCP Server stays while Bitbucket uses it\./)).toBeVisible();
  await expect(pane.getByText(/Removes the site and its status and check history\./)).toBeVisible();
  // Cancel, and the row's Delete… asks again.
  await pane.getByRole('button', { name: 'Cancel' }).click();
  await expect(pane.getByText('Delete Jira?')).toHaveCount(0);
  await main.getByRole('listitem', { name: 'Jira' }).getByRole('button', { name: 'Delete…' }).click();
  await expect(pane.getByText('Delete Jira?')).toBeVisible();
  await main.getByRole('listitem', { name: 'Outlook' }).getByRole('button', { name: 'Delete…' }).click();
  await expect(
    pane.getByText(/Signs the server out first, with its own sign-out command\. .*ms-365-mcp-server, stays\./),
  ).toBeVisible();
});
