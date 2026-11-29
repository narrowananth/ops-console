import { readFileSync } from 'node:fs';
import { expect, type Page, type Route, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const IDS = ['docker', 'kubectl', 'helm', 'terraform', 'tofu', 'aws', 'gcloud', 'az'];

type Tool = Record<string, unknown>;

/** The eight rows the daemon always returns; each id not in `have` is not installed. */
function list(have: Record<string, Tool>): Tool[] {
  return IDS.map((id) => ({
    id,
    name: id,
    found: id in have,
    version: id in have ? '1.0.0' : null,
    detail: null,
    installing: false,
    items: [],
    ...have[id],
  }));
}

const FIRST = list({
  docker: { version: '27.0.1', detail: 'installed, not running' },
  kubectl: {
    version: 'v1.31.0',
    items: [
      { name: 'prod-cluster', note: null, prod: true },
      { name: 'dev-cluster', note: 'current', prod: false },
    ],
  },
  helm: {},
  aws: {},
  gcloud: {},
  az: {},
});
const MISSING = ['terraform', 'tofu'];

/** The Integrations page's other reads, empty, so only the tools show. */
async function mockIntegrations(page: Page) {
  await page.route('**/api/connectors', (route) => route.fulfill({ json: { data: [], meta: { next_cursor: null } } }));
  await page.route('**/api/mcp-servers', (route) =>
    route.fulfill({ json: { data: [], meta: { next_cursor: null, connection_server_count: 0 } } }),
  );
  await page.route('**/api/machine/local-databases', (route) =>
    route.fulfill({ json: { data: [], meta: { scanned_at: '2026-11-28T10:00:00.000Z' } } }),
  );
}

async function openIntegrations(page: Page, answer: () => Tool[]) {
  await mockIntegrations(page);
  await page.route('**/api/machine/local-tools', (route) => route.fulfill({ json: { data: answer() } }));
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  return {
    section: page.getByRole('region', { name: 'On this Mac' }),
    row: (id: string) =>
      page.getByRole('list', { name: 'On this Mac' }).getByRole('listitem', { name: id, exact: true }),
  };
}

const posted = (page: Page, path: string) =>
  page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith(`/api/machine/local-tools${path}`),
  );

test('On this Mac lists all eight tools: what an installed one reports, Install on the rest', async ({ page }) => {
  const { section, row } = await openIntegrations(page, () => FIRST);

  await expect(
    section.getByRole('listitem', { name: /^(docker|kubectl|helm|terraform|tofu|aws|gcloud|az)$/ }),
  ).toHaveCount(8);
  await expect(row('docker')).toContainText('27.0.1');
  await expect(row('docker')).toContainText('installed, not running');
  await expect(row('docker').getByRole('button')).toHaveCount(0);
  await expect(row('kubectl').getByRole('list', { name: 'kubectl items' }).getByRole('listitem')).toHaveText([
    /^dev-cluster \(current\)/,
    /^prod-cluster/,
  ]);
  await expect(row('terraform')).toContainText('Not installed');
  await expect(row('terraform').getByRole('button', { name: 'Install Terraform' })).toBeEnabled();
  await expect(section.getByRole('button', { name: 'Install 2 missing' })).toBeVisible();
});

test('Install sends the one tool, shows Installing…, and the polled list shows it installed', async ({ page }) => {
  let answer = FIRST;
  await page.route('**/api/machine/local-tools/install', (route) => {
    answer = list({ docker: {}, terraform: { installing: true } });
    return route.fulfill({ status: 202, json: { data: answer } });
  });
  const { row } = await openIntegrations(page, () => answer);

  const request = posted(page, '/install');
  await row('terraform').getByRole('button', { name: 'Install Terraform' }).click();
  expect((await request).postDataJSON()).toEqual({ ids: ['terraform'] });
  await expect(row('terraform')).toContainText('Installing…');
  await expect(row('terraform').getByRole('button', { name: 'Install Terraform' })).toBeDisabled();
  await expect(row('tofu').getByRole('button', { name: 'Install tofu' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /missing$/ })).toHaveCount(0);

  answer = list({ docker: {}, terraform: { version: '1.9.0' } });
  await expect(row('terraform')).toContainText('1.9.0', { timeout: 10_000 });
  await expect(row('terraform')).not.toContainText('Installing…');
});

test('Install N missing sends every missing id', async ({ page }) => {
  let answer = FIRST;
  await page.route('**/api/machine/local-tools/install', (route) => {
    answer = FIRST.map((tool) => (MISSING.includes(tool.id as string) ? { ...tool, installing: true } : tool));
    return route.fulfill({ status: 202, json: { data: answer } });
  });
  const { section, row } = await openIntegrations(page, () => answer);

  const request = posted(page, '/install');
  await section.getByRole('button', { name: 'Install 2 missing' }).click();
  expect((await request).postDataJSON()).toEqual({ ids: MISSING });
  await expect(row('terraform')).toContainText('Installing…');
  await expect(row('tofu')).toContainText('Installing…');
});

test('A failed install shows its reason on the row and the Install button again', async ({ page }) => {
  const failed = list({
    docker: {},
    terraform: { found: false, version: null, detail: 'install failed: tap hashicorp/tap is not reachable' },
  });
  const { row } = await openIntegrations(page, () => failed);

  await expect(row('terraform')).toContainText('install failed: tap hashicorp/tap is not reachable');
  const retry = row('terraform').getByRole('button', { name: 'Install Terraform' });
  await expect(retry).toBeEnabled();

  const request = posted(page, '/install');
  await retry.click();
  expect((await request).postDataJSON()).toEqual({ ids: ['terraform'] });
});

test('An install the daemon refuses shows why under the title', async ({ page }) => {
  await page.route('**/api/machine/local-tools/install', (route: Route) =>
    route.fulfill({
      status: 409,
      json: { error: { code: 'invalid_state', message: 'Homebrew is missing: install it from brew.sh' } },
    }),
  );
  const { section, row } = await openIntegrations(page, () => FIRST);

  await row('terraform').getByRole('button', { name: 'Install Terraform' }).click();
  await expect(section.getByText('Could not install: Homebrew is missing: install it from brew.sh')).toBeVisible();
});

test('Sync posts the refresh and shows the new answer', async ({ page }) => {
  let answer = FIRST;
  await page.route('**/api/machine/local-tools/refresh', (route) => {
    answer = list({ docker: { detail: 'context desktop-linux' }, terraform: { version: '1.9.0' } });
    return route.fulfill({ json: { data: answer } });
  });
  const { section, row } = await openIntegrations(page, () => answer);

  const request = posted(page, '/refresh');
  await section.getByRole('button', { name: 'Sync' }).click();
  await request;
  await expect(row('terraform')).toContainText('1.9.0');
  await expect(row('docker')).toContainText('context desktop-linux');
  await expect(row('kubectl').getByRole('button', { name: 'Install kubectl' })).toBeVisible();
});

test('On this Mac says why it could not read', async ({ page }) => {
  await mockIntegrations(page);
  await page.route('**/api/machine/local-tools', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'the shell would not start' } } }),
  );
  await page.goto(`${daemon.url}/#token=${daemon.token}`);
  await page.getByRole('navigation').getByRole('link', { name: 'Integrations' }).click();
  await expect(page.getByText('Could not read: the shell would not start')).toBeVisible();
});

test('A kube context shows a PROD tag when marked, and its toggle marks and unmarks it', async ({ page }) => {
  const kubectl = (prod: string[]) =>
    list({
      kubectl: {
        items: ['dev-cluster', 'prod-cluster'].map((name) => ({
          name,
          note: name === 'dev-cluster' ? 'current' : null,
          prod: prod.includes(name),
        })),
      },
    });
  let answer = kubectl(['prod-cluster']);
  await page.route('**/api/machine/local-tools/kubectl/prod', (route) => {
    const { context, prod } = route.request().postDataJSON() as { context: string; prod: boolean };
    answer = kubectl(prod ? ['prod-cluster', context] : []);
    return route.fulfill({ status: 204 });
  });
  const { row } = await openIntegrations(page, () => answer);
  const chips = row('kubectl').getByRole('list', { name: 'kubectl items' });
  const put = (request: { method(): string; url(): string }) =>
    request.method() === 'PUT' && request.url().endsWith('/api/machine/local-tools/kubectl/prod');

  // The exact text, since a plain `PROD` also matches the name `prod-cluster`.
  await expect(
    chips.getByRole('listitem').filter({ hasText: 'prod-cluster' }).getByText('PROD', { exact: true }),
  ).toBeVisible();
  await expect(chips.getByRole('button', { name: 'Unmark prod-cluster as PROD' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(chips.getByRole('button', { name: 'Mark dev-cluster as PROD' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );

  const marked = page.waitForRequest(put);
  await chips.getByRole('button', { name: 'Mark dev-cluster as PROD' }).click();
  expect((await marked).postDataJSON()).toEqual({ context: 'dev-cluster', prod: true });
  await expect(chips.getByRole('button', { name: 'Unmark dev-cluster as PROD' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  const unmarked = page.waitForRequest(put);
  await chips.getByRole('button', { name: 'Unmark prod-cluster as PROD' }).click();
  expect((await unmarked).postDataJSON()).toEqual({ context: 'prod-cluster', prod: false });
  await expect(chips.getByRole('button', { name: 'Mark prod-cluster as PROD' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});
