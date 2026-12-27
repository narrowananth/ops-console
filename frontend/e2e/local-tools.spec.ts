import { readFileSync } from 'node:fs';
import { expect, type Page, type Route, test } from '@playwright/test';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

const IDS = ['docker', 'kubectl', 'helm', 'terraform', 'tofu', 'aws', 'gcloud', 'az', 'nginx'];

type Tool = Record<string, unknown>;

/** The nine rows the daemon always returns; each id not in `have` is not installed. */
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
  nginx: { version: '1.27.3', items: [{ name: '/opt/homebrew/var/log/nginx', note: 'logs' }] },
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
    section: page.getByRole('region', { name: 'On this machine' }),
    row: (id: string) =>
      page.getByRole('list', { name: 'On this machine' }).getByRole('listitem', { name: id, exact: true }),
  };
}

const posted = (page: Page, path: string) =>
  page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().endsWith(`/api/machine/local-tools${path}`),
  );

test('On this Mac lists all nine tools: what an installed one reports, Install on the rest', async ({ page }) => {
  const { section, row } = await openIntegrations(page, () => FIRST);

  await expect(
    section.getByRole('listitem', { name: /^(docker|kubectl|helm|terraform|tofu|aws|gcloud|az|nginx)$/ }),
  ).toHaveCount(9);
  await expect(row('docker')).toContainText('27.0.1');
  await expect(row('docker')).toContainText('installed, not running');
  await expect(row('docker').getByRole('button')).toHaveCount(0);
  await expect(row('kubectl').getByRole('list', { name: 'kubectl items' }).getByRole('listitem')).toHaveText([
    /^dev-cluster \(current\)/,
    /^prod-cluster/,
  ]);
  await expect(row('nginx')).toContainText('1.27.3');
  await expect(row('nginx').getByRole('list', { name: 'nginx items' }).getByRole('listitem')).toHaveText([
    '/opt/homebrew/var/log/nginx (logs)',
  ]);
  await expect(row('nginx').getByTitle('NGINX')).toBeVisible();
  await expect(row('terraform')).toContainText('Not installed');
  await expect(row('terraform').getByRole('button', { name: 'Install Terraform' })).toBeEnabled();
  await expect(section.getByRole('button', { name: 'Install 2 missing' })).toBeVisible();
});

test('nginx not installed shows Install, sends nginx, and counts in Install N missing', async ({ page }) => {
  const answer = list({ docker: {}, kubectl: {}, helm: {}, terraform: {}, tofu: {}, aws: {}, gcloud: {}, az: {} });
  await page.route('**/api/machine/local-tools/install', (route) =>
    route.fulfill({ status: 202, json: { data: answer } }),
  );
  const { section, row } = await openIntegrations(page, () => answer);

  await expect(row('nginx')).toContainText('Not installed');
  await expect(row('nginx').getByRole('list', { name: 'nginx items' })).toHaveCount(0);
  const one = posted(page, '/install');
  await row('nginx').getByRole('button', { name: 'Install nginx' }).click();
  expect((await one).postDataJSON()).toEqual({ ids: ['nginx'] });
  const all = posted(page, '/install');
  await section.getByRole('button', { name: 'Install 1 missing' }).click();
  expect((await all).postDataJSON()).toEqual({ ids: ['nginx'] });
});

/**
 * Hands the page's socket to the test: `push` sends a row as the daemon does while it installs, on the newest socket once
 * the page has opened `sockets` of them (a reload opens another).
 */
async function liveRows(page: Page) {
  let opened = 0;
  let send: ((tool: Tool) => void) | null = null;
  await page.routeWebSocket('**/ws', (socket) => {
    opened += 1;
    send = (tool) =>
      socket.send(JSON.stringify({ event: 'local_tool.changed', at: new Date().toISOString(), data: { tool } }));
  });
  return {
    push: async (tool: Tool, sockets = 1) => {
      await expect.poll(() => opened).toBeGreaterThanOrEqual(sockets);
      send?.(tool);
    },
  };
}

/** Within the page's 3-second read of the list, so only the socket can have brought it. */
const SOCKET_MS = { timeout: 2_500 };

const rowOf = (answer: Tool[], id: string): Tool => answer.find((tool) => tool.id === id) ?? {};

test('Install shows the install as it runs, with Homebrew’s last lines, and the result without Sync', async ({
  page,
}) => {
  let answer = FIRST;
  const installing = (output: string[]) =>
    FIRST.map((tool) => (tool.id === 'terraform' ? { ...tool, installing: true, output } : tool));
  await page.route('**/api/machine/local-tools/install', (route) => {
    answer = installing([]);
    return route.fulfill({ status: 202, json: { data: answer } });
  });
  const live = await liveRows(page);
  const tiles = await openIntegrations(page, () => answer);

  const request = posted(page, '/install');
  await tiles.row('terraform').getByRole('button', { name: 'Install Terraform' }).click();
  expect((await request).postDataJSON()).toEqual({ ids: ['terraform'] });
  const button = tiles.row('terraform').getByRole('button', { name: 'Installing Terraform' });
  await expect(button).toHaveText('Installing…');
  await expect(button).toBeDisabled();
  // The other tiles stay usable.
  await expect(tiles.row('tofu').getByRole('button', { name: 'Install tofu' })).toBeEnabled();
  await expect(tiles.section.getByRole('button', { name: 'Sync' })).toBeEnabled();

  // Homebrew's lines arrive on the socket as it prints them; the list the page reads does not have them.
  const printed = installing(['==> Tapping hashicorp/tap', '==> Fetching hashicorp/tap/terraform']);
  await live.push(rowOf(printed, 'terraform'));
  const lines = tiles.row('terraform').getByRole('log', { name: 'terraform install output' });
  await expect(lines).toContainText('==> Fetching hashicorp/tap/terraform', SOCKET_MS);
  await expect(lines).toContainText('==> Tapping hashicorp/tap');

  // A reload mid-install shows the same, from the daemon's list.
  answer = printed;
  await page.reload();
  await expect(tiles.row('terraform').getByRole('button', { name: 'Installing Terraform' })).toBeDisabled();
  await expect(lines).toContainText('==> Fetching hashicorp/tap/terraform');

  // The install ends: the daemon looked at Terraform again and the new socket brings the row, with no Sync.
  const installed = FIRST.map((tool) => (tool.id === 'terraform' ? { ...tool, found: true, version: '1.9.0' } : tool));
  await live.push(rowOf(installed, 'terraform'), 2);
  await expect(tiles.row('terraform')).toContainText('1.9.0', SOCKET_MS);
  answer = installed;
  await expect(tiles.row('terraform')).not.toContainText('Installing…');
  await expect(lines).toHaveCount(0);
});

test('Install N missing sends every missing id; the one running reads Installing, the rest Queued', async ({
  page,
}) => {
  let answer = FIRST;
  await page.route('**/api/machine/local-tools/install', (route) => {
    answer = FIRST.map((tool) =>
      tool.id === 'terraform' ? { ...tool, installing: true } : tool.id === 'tofu' ? { ...tool, queued: true } : tool,
    );
    return route.fulfill({ status: 202, json: { data: answer } });
  });
  const { section, row } = await openIntegrations(page, () => answer);

  const request = posted(page, '/install');
  await section.getByRole('button', { name: 'Install 2 missing' }).click();
  expect((await request).postDataJSON()).toEqual({ ids: MISSING });
  await expect(row('terraform')).toContainText('Installing…');
  const queued = row('tofu').getByRole('button', { name: 'tofu queued to install' });
  await expect(queued).toHaveText('Queued');
  await expect(queued).toBeDisabled();
  await expect(row('tofu')).not.toContainText('Installing…');
});

test('A failed install shows its reason and Homebrew’s last lines on the row, and Try again', async ({ page }) => {
  const failed = list({
    docker: {},
    terraform: {
      found: false,
      version: null,
      detail: 'install failed: Error: tap hashicorp/tap is not reachable',
      install_failed: true,
      output: ['==> Tapping hashicorp/tap', 'Error: tap hashicorp/tap is not reachable'],
    },
  });
  await page.route('**/api/machine/local-tools/install', (route) =>
    route.fulfill({ status: 202, json: { data: failed } }),
  );
  const { row } = await openIntegrations(page, () => failed);

  await expect(row('terraform')).toContainText('install failed: Error: tap hashicorp/tap is not reachable');
  const lines = row('terraform').getByRole('log', { name: 'terraform install output' });
  await expect(lines).toContainText('==> Tapping hashicorp/tap');
  await expect(lines).toContainText('Error: tap hashicorp/tap is not reachable');
  const retry = row('terraform').getByRole('button', { name: 'Try again to install terraform' });
  await expect(retry).toHaveText('Try again');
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

test('a kube context lists with its note and no PROD mark to set', async ({ page }) => {
  const answer = list({
    kubectl: {
      items: ['dev-cluster', 'prod-cluster'].map((name) => ({ name, note: name === 'dev-cluster' ? 'current' : null })),
    },
  });
  const { row } = await openIntegrations(page, () => answer);
  const chips = row('kubectl').getByRole('list', { name: 'kubectl items' });
  await expect(chips.getByRole('listitem')).toHaveCount(2);
  await expect(chips.getByRole('button', { name: /as PROD$/ })).toHaveCount(0);
  await expect(chips.getByText('PROD', { exact: true })).toHaveCount(0);
});

/** The nine programs a Connector uses, as the daemon lists them after the nine tools. */
const PROGRAMS: [string, string, string[], string | null][] = [
  ['pup', 'Datadog pup', ['Datadog'], 'Get it from github.com/datadog-labs/pup'],
  ['gh', 'GitHub CLI', ['GitHub'], null],
  ['github-mcp-server', 'GitHub MCP server', ['GitHub'], null],
  ['glab', 'GitLab CLI', ['GitLab'], null],
  ['bkt', 'Bitbucket CLI', ['Bitbucket'], 'Get it from github.com/avivsinai/bitbucket-cli'],
  ['slashdocs', 'slashdocs CLI', ['slashdocs'], 'Install the slashdocs CLI'],
  ['uvx', 'uv (uvx)', ['AWS'], null],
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
  // The nine tools stay a section of their own.
  await expect(
    section.getByRole('listitem', { name: /^(docker|kubectl|helm|terraform|tofu|aws|gcloud|az|nginx)$/ }),
  ).toHaveCount(9);
  await expect(section.getByRole('list', { name: 'Programs Connectors use' })).toHaveCount(0);
});

test('no Connector program takes a name a Connector card is found by', async ({ page }) => {
  await openIntegrations(page, () => WITH_PROGRAMS);
  await expect(programsSection(page).getByRole('list', { name: 'Programs Connectors use' })).toBeVisible();
  // A name matches as a substring, so a tile called "GitHub CLI" would be found as the GitHub card. (Terraform is left out:
  // the Terraform tool already carries that name, which the specs that look up its card scope around.)
  for (const name of ['GitHub', 'GitLab', 'Bitbucket', 'Datadog', 'slashdocs', 'Render', 'Node', 'Homebrew']) {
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

test('a daemon from before Connector programs shows the nine tools and no second section', async ({ page }) => {
  const { section } = await openIntegrations(page, () => FIRST);
  // The nine tiles by name: kubectl's context chips are list items of the same list.
  await expect(
    section.getByRole('listitem', { name: /^(docker|kubectl|helm|terraform|tofu|aws|gcloud|az|nginx)$/ }),
  ).toHaveCount(9);
  await expect(programsSection(page)).toHaveCount(0);
  await expect(
    page.getByRole('navigation', { name: 'Categories' }).getByRole('button', { name: /^Used by/ }),
  ).toHaveCount(0);
});

test('the side tab has On this Mac with the nine tools and Used by Connectors with the nine, each showing its own section', async ({
  page,
}) => {
  await openIntegrations(page, () => WITH_PROGRAMS);
  const categories = page.getByRole('navigation', { name: 'Categories' });
  await expect(categories.getByRole('button', { name: /^On this machine/ })).toHaveText(/^On this machine\s*9$/);
  await expect(categories.getByRole('button', { name: /^Used by Connectors/ })).toHaveText(/^Used by Connectors\s*9$/);

  await categories.getByRole('button', { name: /^Used by Connectors/ }).click();
  await expect(categories.getByRole('button', { name: /^Used by Connectors/ })).toHaveAttribute('aria-current', 'true');
  await expect(programsSection(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'On this machine' })).toHaveCount(0);

  await categories.getByRole('button', { name: /^On this machine/ }).click();
  await expect(page.getByRole('region', { name: 'On this machine' })).toBeVisible();
  await expect(programsSection(page)).toHaveCount(0);

  await categories.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.getByRole('region', { name: 'On this machine' })).toBeVisible();
  await expect(programsSection(page)).toBeVisible();
});

test("on Linux, a tool the console installs offers its vendor's commands, and one it cannot shows them with Copy", async ({
  page,
}) => {
  const KUBECTL =
    'curl -LO "https://dl.k8s.io/release/$(curl -L -s https://dl.k8s.io/release/stable.txt)/bin/linux/arm64/kubectl"';
  const APT = 'sudo apt-get update && sudo apt-get install -y nginx';
  const linux = list({ docker: {}, helm: {}, aws: {}, gcloud: {}, az: {}, tofu: {}, terraform: {} }).map((tool) =>
    tool.id === 'kubectl'
      ? { ...tool, installable: true, commands: [{ label: 'Kubernetes', command: KUBECTL }] }
      : tool.id === 'nginx'
        ? {
            ...tool,
            installable: false,
            hint: 'Turn Administrator access on to install it with apt-get',
            commands: [{ label: 'apt', command: APT }],
          }
        : tool,
  );
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const { section, row } = await openIntegrations(page, () => linux);
  await expect(section).not.toContainText('Homebrew');

  await expect(row('kubectl').getByRole('button', { name: 'Install kubectl' })).toBeEnabled();
  const yourself = row('kubectl').getByText('Or run it yourself');
  await expect(row('kubectl').getByText(KUBECTL)).toBeHidden();
  await yourself.click();
  await expect(row('kubectl').getByText(KUBECTL)).toBeVisible();

  await expect(row('nginx')).toContainText('Turn Administrator access on to install it with apt-get');
  await expect(row('nginx').getByRole('button', { name: /^Install/ })).toHaveCount(0);
  await expect(row('nginx').getByText(APT)).toBeVisible();
  await row('nginx').getByRole('button', { name: 'Copy' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(APT);
  await expect(section.getByRole('button', { name: 'Install 1 missing' })).toBeVisible();
});
