import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const tool = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  found: true,
  version: '1.0.0',
  detail: null,
  items: [],
  ...extra,
});

const FIRST = [
  tool('docker', { version: '27.0.1', detail: 'installed, not running' }),
  tool('kubectl', {
    version: 'v1.31.0',
    items: [
      { name: 'prod-cluster', note: null },
      { name: 'dev-cluster', note: 'current' },
    ],
  }),
  tool('terraform', { found: false, version: null }),
];

const SECOND = [
  tool('docker', { version: '27.0.1', detail: 'context desktop-linux' }),
  tool('terraform', { version: '1.9.0' }),
];

async function openIntegrations(page: Page) {
  await page.route('**/api/connectors', (route) => route.fulfill({ json: { data: [], meta: { next_cursor: null } } }));
  await page.route('**/api/mcp-servers', (route) =>
    route.fulfill({ json: { data: [], meta: { next_cursor: null, connection_server_count: 0 } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  return page.getByRole('list', { name: 'On this Mac' });
}

test('On this Mac lists each tool, and Refresh posts and shows the new answer', async ({ page }) => {
  let answer = FIRST;
  await page.route('**/api/machine/local-tools', (route) => route.fulfill({ json: { data: answer } }));
  await page.route('**/api/machine/local-tools/refresh', (route) => {
    answer = SECOND;
    return route.fulfill({ json: { data: SECOND } });
  });
  const tools = await openIntegrations(page);

  await expect(tools.getByRole('listitem', { name: 'docker', exact: true })).toContainText('installed, not running');
  const kubectl = tools.getByRole('listitem', { name: 'kubectl', exact: true });
  const chips = kubectl.getByRole('list', { name: 'kubectl items' }).getByRole('listitem');
  await expect(chips).toHaveText(['dev-cluster (current)', 'prod-cluster']);
  const terraform = tools.getByRole('listitem', { name: 'terraform', exact: true });
  await expect(terraform).toContainText('not found');
  await expect(terraform.getByRole('button')).toHaveCount(0);

  const posted = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith('/api/machine/local-tools/refresh'),
  );
  await page.getByRole('region', { name: 'On this Mac' }).getByRole('button', { name: 'Refresh' }).click();
  await posted;
  await expect(terraform).toContainText('1.9.0');
  await expect(terraform).not.toContainText('not found');
  await expect(tools.getByRole('listitem', { name: 'docker', exact: true })).toContainText('context desktop-linux');
  await expect(tools.getByRole('listitem', { name: 'kubectl', exact: true })).toHaveCount(0);
});

test('On this Mac says why it could not read', async ({ page }) => {
  await page.route('**/api/machine/local-tools', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'the shell would not start' } } }),
  );
  await openIntegrations(page);
  await expect(page.getByText('Could not read: the shell would not start')).toBeVisible();
});
