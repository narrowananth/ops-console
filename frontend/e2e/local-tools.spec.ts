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

/** The nine programs a Connector uses, as the daemon lists them after the eight tools. */
const PROGRAMS: [string, string, string[], string | null][] = [
  ['pup', 'Datadog pup', ['Datadog'], 'Get it from github.com/datadog-labs/pup'],
  ['gh', 'GitHub CLI', ['GitHub'], null],
  ['github-mcp-server', 'GitHub MCP server', ['GitHub'], null],
  ['glab', 'GitLab CLI', ['GitLab'], null],
  ['bkt', 'Bitbucket CLI', ['Bitbucket'], 'Get it from github.com/avivsinai/bitbucket-cli'],
  ['slashdocs', 'slashdocs CLI', ['slashdocs'], 'Install the slashdocs CLI'],
  ['uvx', 'uv (uvx)', ['CloudWatch logs'], null],
  ['npx', 'Node (npx)', ['Render', 'Terraform'], 'It comes with Node.js'],
  ['brew', 'Homebrew', ['GitHub', 'GitLab'], 'Install Homebrew from brew.sh'],
];

/** The nine rows; each id not in `have` is not installed. */
function programs(have: Record<string, Tool>): Tool[] {
  return PROGRAMS.map(([id, name, usedBy, hint]) => ({
    id,
    name,
    found: id in have,
    version: id in have ? '1.0.0' : null,
    detail: null,
    installing: false,
    items: [],
    kind: 'connector',
    used_by: usedBy,
    installable: hint === null,
    hint,
    ...have[id],
  }));
}

const WITH_PROGRAMS = [...FIRST, ...programs({ pup: { version: '2.3.5' }, gh: { version: '2.101.0' }, glab: {} })];

/** The "Used by Connectors" section, which sits after On this Mac. */
const programsSection = (page: Page) => page.getByRole('region', { name: 'Used by Connectors' });

test('Used by Connectors lists the programs with their version and who uses them, and a missing one says how to get it', async ({
  page,
}) => {
  const { section } = await openIntegrations(page, () => WITH_PROGRAMS);
  const group = programsSection(page).getByRole('list', { name: 'Programs Connectors use' });
  const tile = (name: string) => group.getByRole('listitem').filter({ hasText: name });

  await expect(programsSection(page).getByRole('heading', { name: 'Used by Connectors' })).toBeVisible();
  await expect(group.getByRole('listitem')).toHaveCount(9);
  await expect(tile('Datadog pup')).toContainText('2.3.5');
  await expect(tile('Datadog pup')).toContainText('Used by Datadog');
  await expect(tile('Datadog pup').getByRole('button')).toHaveCount(0);
  await expect(tile('Node (npx)')).toContainText('Used by Render, Terraform');
  // Homebrew cannot install pup, Bitbucket's CLI, slashdocs, Node or itself: the tile says where to get it, with no button.
  await expect(tile('Bitbucket CLI')).toContainText('Not installed');
  await expect(tile('Bitbucket CLI')).toContainText('github.com/avivsinai/bitbucket-cli');
  await expect(tile('Bitbucket CLI').getByRole('button')).toHaveCount(0);
  await expect(tile('Node (npx)')).toContainText('It comes with Node.js');
  // Homebrew can install the GitHub MCP server.
  await expect(tile('GitHub MCP server')).toContainText('Not installed');
  await expect(tile('GitHub MCP server').getByRole('button', { name: 'Install GitHub MCP server' })).toBeEnabled();
  // Each program carries its own product's mark.
  await expect(tile('Datadog pup').getByTitle('Datadog')).toBeVisible();
  await expect(tile('Node (npx)').getByTitle('Node.js')).toBeVisible();
  await expect(tile('uv (uvx)').getByTitle('uv')).toBeVisible();
  await expect(tile('Homebrew').getByTitle('Homebrew')).toBeVisible();
  // The eight tools stay a section of their own.
  await expect(
    section.getByRole('listitem', { name: /^(docker|kubectl|helm|terraform|tofu|aws|gcloud|az)$/ }),
  ).toHaveCount(8);
  await expect(section.getByRole('list', { name: 'Programs Connectors use' })).toHaveCount(0);
});

test('no Connector program takes a name a Connector card is found by', async ({ page }) => {
  await openIntegrations(page, () => WITH_PROGRAMS);
  await expect(programsSection(page).getByRole('list', { name: 'Programs Connectors use' })).toBeVisible();
  // A name matches as a substring, so a tile called "GitHub CLI" would be found as the GitHub card. (Terraform is left out:
  // the Terraform tool already carries that name, which the specs that look up its card scope around.)
  for (const name of [
    'GitHub',
    'GitLab',
    'Bitbucket',
    'Datadog',
    'slashdocs',
    'Render',
    'CloudWatch',
    'Node',
    'Homebrew',
  ]) {
    await expect(page.getByRole('listitem', { name }), name).toHaveCount(0);
  }
});

test('each section counts and installs only its own missing programs', async ({ page }) => {
  await page.route('**/api/machine/local-tools/install', (route) =>
    route.fulfill({ status: 202, json: { data: WITH_PROGRAMS } }),
  );
  const { section } = await openIntegrations(page, () => WITH_PROGRAMS);

  // On this Mac: terraform and tofu. Used by Connectors: the GitHub MCP server and uv, not pup, bkt, slashdocs, Node or
  // Homebrew, which the console cannot install.
  const tools = posted(page, '/install');
  await section.getByRole('button', { name: 'Install 2 missing' }).click();
  expect((await tools).postDataJSON()).toEqual({ ids: ['terraform', 'tofu'] });
  const programs = posted(page, '/install');
  await programsSection(page).getByRole('button', { name: 'Install 2 missing' }).click();
  expect((await programs).postDataJSON()).toEqual({ ids: ['github-mcp-server', 'uvx'] });
});

test('Install on a program sends that program', async ({ page }) => {
  await page.route('**/api/machine/local-tools/install', (route) =>
    route.fulfill({ status: 202, json: { data: WITH_PROGRAMS } }),
  );
  await openIntegrations(page, () => WITH_PROGRAMS);
  const request = posted(page, '/install');
  await programsSection(page).getByRole('button', { name: 'Install uv (uvx)' }).click();
  expect((await request).postDataJSON()).toEqual({ ids: ['uvx'] });
});

test('a daemon from before Connector programs shows the eight tools and no second section', async ({ page }) => {
  const { section } = await openIntegrations(page, () => FIRST);
  // The eight tiles by name: kubectl's context chips are list items of the same list.
  await expect(
    section.getByRole('listitem', { name: /^(docker|kubectl|helm|terraform|tofu|aws|gcloud|az)$/ }),
  ).toHaveCount(8);
  await expect(programsSection(page)).toHaveCount(0);
  await expect(
    page.getByRole('navigation', { name: 'Categories' }).getByRole('button', { name: /^Used by/ }),
  ).toHaveCount(0);
});

test('the side tab has On this Mac with the eight tools and Used by Connectors with the nine, each showing its own section', async ({
  page,
}) => {
  await openIntegrations(page, () => WITH_PROGRAMS);
  const categories = page.getByRole('navigation', { name: 'Categories' });
  await expect(categories.getByRole('button', { name: /^On this Mac/ })).toContainText('8');
  await expect(categories.getByRole('button', { name: /^Used by Connectors/ })).toContainText('9');

  await categories.getByRole('button', { name: /^Used by Connectors/ }).click();
  await expect(categories.getByRole('button', { name: /^Used by Connectors/ })).toHaveAttribute('aria-current', 'true');
  await expect(programsSection(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'On this Mac' })).toHaveCount(0);

  await categories.getByRole('button', { name: /^On this Mac/ }).click();
  await expect(page.getByRole('region', { name: 'On this Mac' })).toBeVisible();
  await expect(programsSection(page)).toHaveCount(0);

  await categories.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.getByRole('region', { name: 'On this Mac' })).toBeVisible();
  await expect(programsSection(page)).toBeVisible();
});
