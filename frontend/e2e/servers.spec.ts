import { readFileSync } from 'node:fs';
import type {
  Connection,
  Server,
  ServerAdmin,
  ServerDatabase,
  ServerSample,
  ServerTerminal,
  ServerUpdateRun,
  ServerUpdates,
  ServerWorkloads,
} from '@ops-console/shared';
import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import type { Wire } from './fixtures';
import { DAEMON_FILE } from './global-setup';

const daemon: { url: string; token: string } = JSON.parse(readFileSync(DAEMON_FILE, 'utf8'));

type FakeServer = Wire<Server>;
type Overview = NonNullable<FakeServer['overview']>;

const GB = 1024 ** 3;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const container = (
  name: string,
  change: Partial<Overview['containers'][number]> = {},
): Overview['containers'][number] => ({
  id: name,
  name,
  image: `example/${name}:1`,
  state: 'running',
  status: 'Up 3 hours',
  ports: '',
  cpu_percent: 1.5,
  memory: 200 * 1024 ** 2,
  database: null,
  project: null,
  ...change,
});

const SPECIFICATION: NonNullable<Overview['specification']> = {
  host: 'web-1',
  kernel: 'Linux 6.8.0-45-generic',
  architecture: 'x86_64',
  model: 'Example Tower 100',
  kind: 'desktop',
  firmware: 'Example F.10 (01/02/2025)',
  processor: { model: 'Example Core 5', sockets: 1, cores: 2, max_mhz: 3600 },
  heat: { celsius: 48, high: 80 },
  memory_slots: 2,
  memory_modules: [{ size: 16 * GB, type: 'DDR4', speed: 2666 }],
  graphics: ['Example Graphics 600'],
  drives: [
    { name: 'nvme0n1', model: 'Example NVMe 500', size: 500 * GB, kind: 'nvme', heat: { celsius: 41, high: 85 } },
  ],
  cards: [
    { name: 'eth0', model: 'Example Gigabit', wireless: false, up: true, speed_mbps: 1000, address: '192.0.2.10' },
    { name: 'wlan0', model: null, wireless: true, up: false, speed_mbps: null, address: null },
  ],
};

const overview = (change: Partial<Overview> = {}): Overview => ({
  platform: 'linux',
  system: 'Ubuntu 24.04 LTS',
  uptime_s: 12 * 86_400,
  cpus: 4,
  cpu_percent: 23,
  load: [0.5, 0.4, 0.3],
  memory: { total: 16 * GB, used: 8 * GB },
  swap: null,
  network: { received: 2048, sent: 1024 },
  programs: [
    { name: 'node', processes: 3, cpu_percent: 12, memory: 1 * GB },
    { name: 'postgres', processes: 9, cpu_percent: 4, memory: 3 * GB },
  ],
  disks: [
    { mount: '/', total: 100 * GB, used: 40 * GB },
    { mount: '/data', total: 100 * GB, used: 95 * GB },
  ],
  updates: 7,
  updates_at: ago(10),
  restart_needed: false,
  failed_services: [],
  engine: 'docker',
  containers: [
    container('app'),
    container('cache', { state: 'exited', status: 'Exited (0) 2 hours ago', cpu_percent: null, memory: null }),
    container('orders-db', { image: 'postgres:17', database: 'postgres' }),
  ],
  specification: SPECIFICATION,
  ...change,
});

const fakeServer = (id: string, change: Partial<FakeServer> = {}): FakeServer => ({
  id,
  name: id,
  address: `${id}.example.com`,
  port: null,
  user: 'deploy',
  auth: 'agent',
  key_path: null,
  access: 'write',
  status: 'ok',
  status_detail: null,
  latency_ms: 900,
  last_checked_at: ago(1),
  secret_stored: false,
  passphrase_stored: false,
  admin_password_stored: false,
  restarting_since: null,
  fingerprint: 'SHA256:trusted',
  seen_fingerprint: null,
  overview: overview(),
  overview_at: ago(1),
  created_at: ago(60),
  ...change,
});

const DATABASE: Wire<ServerDatabase> = {
  container: 'orders-db',
  type: 'postgres',
  image: 'postgres:17',
  running: true,
  port: 5432,
  user: 'orders',
  database: 'orders',
  password_found: true,
  connection: null,
};

const service = (name: string, change: Partial<NonNullable<ServerWorkloads['services']>[number]> = {}) => ({
  name,
  description: `The ${name} service`,
  active: 'active',
  state: 'running',
  memory: 20 * 1024 ** 2,
  own: false,
  ...change,
});

/** A Server with something of every kind. */
const WORKLOADS: Wire<ServerWorkloads> = {
  kubernetes: {
    problem: null,
    nodes: [{ name: 'node-1', ready: true, version: 'v1.31.0' }],
    workloads: [
      { kind: 'deployment', namespace: 'shop', name: 'checkout', ready: 1, wanted: 2, images: ['example/checkout:3'] },
    ],
    pods: [
      {
        namespace: 'shop',
        name: 'checkout-abc',
        status: 'Running',
        ready: 1,
        containers: 1,
        restarts: 0,
        node: 'node-1',
      },
      {
        namespace: 'shop',
        name: 'checkout-def',
        status: 'CrashLoopBackOff',
        ready: 0,
        containers: 1,
        restarts: 7,
        node: 'node-1',
      },
    ],
  },
  terraform: {
    programs: ['Terraform v1.9.0'],
    folders: [
      {
        path: '/srv/infra',
        resources: 12,
        version: '1.9.0',
        backend: 'local',
        workspaces: ['default'],
        changed_at: ago(120),
      },
    ],
  },
  services: [
    ...Array.from({ length: 12 }, (_, index) => service(`a-system-${index + 10}`)),
    service('worker', { own: true }),
    service('backup', { active: 'failed', state: 'failed', memory: null }),
  ],
  pm2: [{ id: 0, name: 'api', status: 'online', cpu_percent: 2, memory: 90 * 1024 ** 2, restarts: 1 }],
  ports: [
    { port: 443, local: false, program: 'nginx' },
    { port: 5432, local: true, program: null },
  ],
  tools: ['nginx', 'ansible'],
};

const sample = (minutes: number, cpu: number): Wire<ServerSample> => ({
  at: ago(minutes),
  cpu_percent: cpu,
  memory_percent: 50,
  disk_percent: 95,
  load: 0.5,
  received: 2048,
  sent: 1024,
});

const UPDATES: Wire<ServerUpdates> = {
  manager: 'apt',
  packages: [
    { name: 'curl', current: '8.5.0-1', version: '8.5.0-2', kind: 'package' },
    { name: 'linux-image-generic', current: '6.8.0-45', version: '6.8.0-50', kind: 'kernel' },
  ],
  restart_needed: false,
  run: null,
};

const updateRun = (change: Partial<Wire<ServerUpdateRun>> = {}): Wire<ServerUpdateRun> => ({
  action: 'install',
  state: 'running',
  exit_code: null,
  started_at: ago(1),
  ended_at: null,
  log: 'Unpacking curl',
  ...change,
});

/** Answers the Servers API from a list in memory; every call that changes something is kept with its body. */
async function mock(page: Page, first: FakeServer[]) {
  const state = {
    servers: first,
    databases: [DATABASE],
    workloads: WORKLOADS,
    updates: UPDATES,
    run: null as Wire<ServerUpdateRun> | null,
    admin: { kind: 'none', detail: 'sudo: a password is required' } as Wire<ServerAdmin>,
    history: [sample(45, 10), sample(30, 40), sample(15, 20)],
    ranges: [] as (string | null)[],
    terminals: [] as Wire<ServerTerminal>[],
    calls: [] as { call: string; body: unknown }[],
    checks: 0,
    sockets: new Map<string, WebSocketRoute>(),
    typed: [] as string[],
  };
  let made = 0;
  await page.routeWebSocket(/\/server-terminals\//, (ws) => {
    const id = new URL(ws.url()).pathname.split('/').at(-1) ?? '';
    state.sockets.set(id, ws);
    ws.onMessage((message) => state.typed.push(String(message)));
    ws.send(JSON.stringify({ type: 'output', data: `hello from ${id}\r\n` }));
  });
  await page.route(/\/api\/(servers|server-terminals)(\/|$|\?)/, async (route) => {
    const request = route.request();
    const method = request.method();
    const [, , area, id = '', part, name] = new URL(request.url()).pathname.split('/').map(decodeURIComponent);
    const body: unknown = request.postDataJSON();
    const answer = (data: unknown) => route.fulfill({ json: { data } });
    const current = state.servers.find((one) => one.id === id);
    const change = (fields: Partial<FakeServer>) => {
      const next = { ...(current as FakeServer), ...fields };
      state.servers = state.servers.map((one) => (one.id === id ? next : one));
      return answer(next);
    };
    if (part === 'checks') {
      state.checks++;
      return answer(current);
    }
    if (method === 'GET' && part === 'databases') return answer(state.databases);
    if (method === 'GET' && part === 'terminals') return answer(state.terminals.filter((one) => one.server_id === id));
    if (method === 'GET' && part === 'workloads') return answer(state.workloads);
    if (method === 'GET' && part === 'admin') return answer(state.admin);
    if (method === 'GET' && part === 'updates') return answer(name === 'run' ? state.run : state.updates);
    if (method === 'GET' && part === 'history') {
      state.ranges.push(new URL(request.url()).searchParams.get('range'));
      return answer(state.history);
    }
    if (method === 'GET') return answer(state.servers);
    state.calls.push({ call: [method, area, id, part, name].filter(Boolean).join(' '), body });
    if (area === 'server-terminals') {
      state.terminals = state.terminals.filter((one) => one.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (part === 'terminals') {
      const asked = body as Pick<Wire<ServerTerminal>, 'kind'> & Partial<Wire<ServerTerminal>>;
      const terminal: Wire<ServerTerminal> = {
        id: `t${++made}`,
        server_id: id,
        kind: asked.kind,
        target: asked.target ?? null,
        running: true,
        exit_code: null,
        created_at: ago(0),
      };
      state.terminals.push(terminal);
      return answer(terminal);
    }
    if (part === 'trust') {
      const { fingerprint } = body as { fingerprint: string };
      return change({ fingerprint, seen_fingerprint: null, status: 'ok', status_detail: null, overview: overview() });
    }
    if (part === 'restart') return change({ restarting_since: ago(0) });
    if (part === 'updates') {
      const { action } = body as { action: 'refresh' | 'install' };
      // A refresh can have ended before the console first reads it.
      const ended = { state: 'done', exit_code: 0, ended_at: ago(0) } as const;
      state.run = updateRun({ action, ...(action === 'refresh' ? ended : {}) });
      return answer(state.run);
    }
    if (part === 'workloads') return answer({});
    if (part === 'containers') {
      const stopped = (body as { action: string }).action === 'stop';
      return change({
        overview: overview({
          containers: overview().containers.map((one) =>
            one.name === name ? { ...one, state: stopped ? 'exited' : 'running', status: 'Just now' } : one,
          ),
        }),
      });
    }
    if (method === 'DELETE') {
      state.servers = state.servers.filter((one) => one.id !== id);
      return route.fulfill({ status: 204 });
    }
    if (method === 'PATCH') return change(body as Partial<FakeServer>);
    const added = fakeServer('new-one', {
      ...(body as Partial<FakeServer>),
      status: 'auth',
      status_detail: 'Trust its fingerprint first',
      fingerprint: null,
      seen_fingerprint: 'SHA256:first-seen',
      overview: null,
      overview_at: null,
    });
    state.servers = [...state.servers, added];
    return answer(added);
  });
  return state;
}

const open = (page: Page, path = '/servers') => page.goto(`${daemon.url}${path}#token=${daemon.token}`);

test('the page lists Servers A to Z with their load, and an offline one keeps its last numbers', async ({ page }) => {
  await mock(page, [
    fakeServer('web-2', { status: 'fail', status_detail: 'Connection timed out', overview_at: ago(120) }),
    fakeServer('web-1'),
  ]);
  await open(page);
  const cards = page.getByRole('list', { name: 'Servers' }).getByRole('listitem');
  await expect(cards.getByRole('heading')).toHaveText(['web-1', 'web-2']);
  const summary = page.getByRole('region', { name: 'All servers' });
  await expect(summary).toContainText('1 of 2');
  await expect(summary).toContainText('1 server not answering');
  const online = cards.nth(0);
  await expect(online).toContainText('Online');
  await expect(online).toContainText('deploy@web-1.example.com');
  await expect(online).toContainText('23%');
  await expect(online).toContainText('50%');
  // The fullest disk, not the first.
  await expect(online).toContainText('Disk /data');
  await expect(online).toContainText('95%');
  await expect(online).toContainText('2 of 3 containers running · 7 updates waiting · Up 12 days');
  await expect(online).toContainText('Disk /data is 95% full');
  const offline = cards.nth(1);
  await expect(offline).toContainText('Offline');
  await expect(offline).toContainText('Connection timed out');
  await expect(offline).toContainText('Last numbers from 2h ago');
});

test('with no Servers the page says what one is, and a failed read says why', async ({ page }) => {
  await mock(page, []);
  await open(page);
  await expect(page.getByRole('heading', { name: 'No servers yet' })).toBeVisible();
  await page.route('**/api/servers', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'the daemon is busy' } } }),
  );
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('the daemon is busy');
});

test('Add server sends the form, shows the fingerprint, and Trust opens the Server', async ({ page }) => {
  const state = await mock(page, []);
  await open(page);
  await page.getByRole('button', { name: 'Add server' }).first().click();
  const form = page.getByRole('alertdialog', { name: 'Add a server' });
  await expect(form.getByLabel('Name')).toBeFocused();
  await expect(form.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
  await form.getByLabel('Name').fill('web-1');
  await form.getByLabel('Address').fill('-oProxyCommand=x');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(form.getByRole('alert')).toContainText('Address:');
  expect(state.calls).toEqual([]);

  await form.getByLabel('Address').fill('web-1.example.com');
  await form.getByLabel('Port').fill('2222');
  await form.getByLabel('User').fill('deploy');
  await form.getByRole('button', { name: 'Sign-in' }).click();
  await page.getByRole('option', { name: /^Password/ }).click();
  await form.getByLabel('Password', { exact: true }).fill('example-password');
  await form.getByLabel('Password', { exact: true }).press('Enter');
  expect(state.calls).toEqual([
    {
      call: 'POST servers',
      body: {
        name: 'web-1',
        address: 'web-1.example.com',
        port: 2222,
        user: 'deploy',
        auth: 'password',
        key_path: null,
        access: 'write',
        secret: 'example-password',
      },
    },
  ]);

  const trust = page.getByRole('alertdialog', { name: 'Trust web-1?' });
  await expect(trust).toContainText('SHA256:first-seen');
  await trust.getByRole('button', { name: 'Trust' }).click();
  await expect(page).toHaveURL(/\/servers\/new-one/);
  await expect(page.getByRole('tab', { name: 'Overview' })).toBeVisible();
  await expect(page.getByText('Online', { exact: true })).toBeVisible();
  expect(state.calls.at(-1)).toEqual({
    call: 'POST servers new-one trust',
    body: { fingerprint: 'SHA256:first-seen' },
  });
});

test('a changed fingerprint warns with both, and nothing else is offered as the reason', async ({ page }) => {
  const state = await mock(page, [
    fakeServer('web-1', { status: 'fail', status_detail: 'Its fingerprint changed', seen_fingerprint: 'SHA256:other' }),
  ]);
  await open(page, '/servers/web-1');
  const note = page.getByRole('region', { name: 'Fingerprint' });
  await expect(note).toContainText('SHA256:trusted');
  await expect(note).toContainText('SHA256:other');
  await note.getByRole('button', { name: 'Trust the new one' }).click();
  await expect(note).toHaveCount(0);
  expect(state.calls).toEqual([{ call: 'POST servers web-1 trust', body: { fingerprint: 'SHA256:other' } }]);
});

test('an open Server checks itself, shows its machine, and hands a question to a new Session', async ({ page }) => {
  await page.clock.install();
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1');
  const usage = page.getByRole('region', { name: 'Usage' });
  await expect(usage).toContainText('4 threads · load 0.50');
  await expect(usage).toContainText('Fullest disk, /data');
  await expect(usage).toContainText('2 KB/s');
  await expect.poll(() => state.checks).toBeGreaterThan(0);
  const before = state.checks;
  await page.clock.runFor(31_000);
  await expect.poll(() => state.checks).toBeGreaterThan(before);
  await page.getByRole('link', { name: 'Ask the agent', exact: true }).click();
  await expect(page).toHaveURL(/\/sessions/);
  await expect(page.getByText(/On the Server web-1: why is it slow\?/).first()).toBeVisible();
});

test('the Overview says what needs a look and leads to it', async ({ page }) => {
  await mock(page, [fakeServer('web-1', { overview: overview({ failed_services: ['backup'] }) })]);
  await open(page, '/servers/web-1');
  const items = page.getByRole('listitem');
  await expect(items.filter({ hasText: 'Disk /data is 95% full' })).toBeVisible();
  await expect(items.filter({ hasText: '7 updates waiting' })).toBeVisible();
  await items.filter({ hasText: '1 service failed' }).getByRole('button', { name: 'Show' }).click();
  await expect(page).toHaveURL(/tab=workloads/);
  await expect(page.getByRole('tab', { name: 'Workloads' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('row', { name: 'backup' })).toContainText('failed');
});

test('the Overview shows the containers that use the most, and leads to the rest', async ({ page }) => {
  const containers = [
    container('quiet', { cpu_percent: 0.1 }),
    container('busy', { cpu_percent: 80 }),
    container('cache', { state: 'exited' }),
  ];
  await mock(page, [fakeServer('web-1', { overview: overview({ containers }) })]);
  await open(page, '/servers/web-1');
  const block = page.getByRole('region', { name: 'Busiest containers' });
  await expect(block).toContainText('2 of 3 running');
  await expect(block.getByRole('row')).toContainText(['Container', 'busy', 'quiet']);
  await block.getByRole('button', { name: 'Show all' }).click();
  await expect(page).toHaveURL(/tab=workloads/);
});

test('Specification says what the machine is and what state it is in', async ({ page }) => {
  await mock(page, [fakeServer('web-1', { overview: overview({ failed_services: ['backup'] }) })]);
  await open(page, '/servers/web-1');
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Disk /data is 95% full' })
    .getByRole('button', { name: 'Show' })
    .click();
  await expect(page.getByRole('tab', { name: 'Specification' })).toHaveAttribute('aria-selected', 'true');
  const condition = page.getByRole('region', { name: 'Condition' });
  await expect(condition).toContainText('1 problem');
  await expect(condition).toContainText('48 °C');
  await expect(condition).toContainText('12 days 0 h');
  await expect(condition).toContainText('no restart needed');
  // The failed service is no matter of the machine, and the disk's Show would lead here.
  const items = page.getByRole('listitem');
  await expect(items).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Show', exact: true })).toHaveCount(1);
  await expect(items.filter({ hasText: '7 updates waiting' }).getByRole('button', { name: 'Show' })).toBeVisible();
  const part = (name: string) => page.getByRole('region', { name, exact: true });
  await expect(part('Machine')).toContainText('Example Tower 100');
  await expect(part('System')).toContainText('Ubuntu 24.04 LTS');
  await expect(part('Processor')).toContainText('2 cores, 4 threads');
  await expect(part('Memory')).toContainText('16 GB, 1 module of DDR4-2666');
  await expect(part('Memory')).toContainText('1 of 2 free');
  await expect(part('Storage')).toContainText('NVMe SSD, 500.00 GB, 41 °C');
  await expect(part('Storage')).toContainText('300.00 GB of the drive is outside these file systems.');
  await expect(part('Network')).toContainText('Wired, 1 Gbit/s, 192.0.2.10');
  await expect(part('Network')).toContainText('Not connected');
});

test('Specification of a machine that is fine, offline, or says little', async ({ page }) => {
  const fine = overview({ updates: 0, disks: [{ mount: '/', total: 100 * GB, used: 40 * GB }] });
  const bare: Overview['specification'] = {
    ...SPECIFICATION,
    model: null,
    kind: null,
    processor: null,
    heat: null,
    memory_slots: null,
    memory_modules: [],
    drives: [],
    cards: [],
  };
  await mock(page, [
    fakeServer('fine', { overview: fine }),
    fakeServer('gone', { overview: fine, status: 'fail', status_detail: 'It did not answer' }),
    fakeServer('bare', { overview: { ...fine, specification: bare } }),
  ]);
  const condition = page.getByRole('region', { name: 'Condition' });
  await open(page, '/servers/fine?tab=specification');
  await expect(condition).toContainText('Good');
  await expect(condition).toContainText('disks, memory, load and heat are fine');
  await open(page, '/servers/gone?tab=specification');
  await expect(condition).toContainText('Offline');
  await expect(condition).toContainText('these are its last values');
  await open(page, '/servers/bare?tab=specification');
  await expect(condition).toContainText('disks, memory and load are fine');
  await expect(condition).toContainText('this machine does not say');
  await expect(page.getByRole('region', { name: 'Machine', exact: true })).toContainText('Not said by this machine');
  await expect(page.getByText('This machine does not list its network cards.')).toBeVisible();
});

test('a Server with nothing wrong says so', async ({ page }) => {
  const fine = overview({ updates: 0, disks: [{ mount: '/', total: 100 * GB, used: 40 * GB }] });
  await mock(page, [fakeServer('web-1', { overview: fine })]);
  await open(page, '/servers/web-1');
  await expect(page.getByText(/^Nothing\. Its disks, memory/)).toBeVisible();
});

test('the trends read out each reading, and a longer range is asked for', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1');
  const cpu = page.getByRole('figure', { name: 'CPU' });
  await expect(cpu).toContainText('average 23% · peak 40%');
  const line = cpu.getByRole('slider');
  await expect(line).toHaveAttribute('aria-valuetext', /: 20%$/);
  await line.press('ArrowLeft');
  await expect(line).toHaveAttribute('aria-valuetext', /: 40%$/);
  await page.getByRole('group', { name: 'Range' }).getByText('7 d').click();
  await expect.poll(() => state.ranges).toContain('7d');
  await expect(cpu.getByRole('slider', { name: 'CPU over the last 7 days' })).toBeVisible();
});

test('one reading is not drawn: the page says the curves fill in', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  state.history = [sample(5, 10)];
  await open(page, '/servers/web-1');
  await expect(page.getByText(/^Not enough readings in the last 24 hours/)).toBeVisible();
});

test('the busiest programs sort by CPU or by memory', async ({ page }) => {
  await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1');
  const rows = page.getByRole('row').filter({ hasText: /node|postgres/ });
  await expect(rows).toContainText(['node', 'postgres']);
  await page.getByRole('group', { name: 'Sort by' }).getByText('Memory').click();
  await expect(rows).toContainText(['postgres', 'node']);
});

test('Stop asks first, Start does not, and a container’s logs close with their panel', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1?tab=workloads');
  await page.getByRole('button', { name: 'Stop app' }).click();
  const asked = page.getByRole('alertdialog', { name: 'Stop app?' });
  expect(state.calls).toEqual([]);
  await asked.getByRole('button', { name: 'Stop' }).click();
  await expect(asked).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start app' })).toBeVisible();
  await page.getByRole('button', { name: 'Start cache' }).click();
  await expect
    .poll(() => state.calls)
    .toEqual([
      { call: 'POST servers web-1 containers app', body: { action: 'stop' } },
      { call: 'POST servers web-1 containers cache', body: { action: 'start' } },
    ]);

  await page.getByRole('button', { name: 'Logs of orders-db' }).click();
  const logs = page.getByRole('region', { name: 'Logs of orders-db' });
  await expect(logs).toContainText('hello from t1');
  await logs.getByRole('button', { name: 'Close logs' }).click();
  await expect(logs).toHaveCount(0);
  await expect.poll(() => state.terminals).toEqual([]);
});

test('a paused or restarting container can be stopped or restarted, not started', async ({ page }) => {
  const containers = [container('app', { state: 'paused' }), container('worker-1', { state: 'restarting' })];
  await mock(page, [fakeServer('web-1', { overview: overview({ containers }) })]);
  await open(page, '/servers/web-1?tab=workloads');
  for (const name of ['app', 'worker-1']) {
    await expect(page.getByRole('button', { name: `Stop ${name}` })).toBeVisible();
    await expect(page.getByRole('button', { name: `Restart ${name}` })).toBeVisible();
    await expect(page.getByRole('button', { name: `Start ${name}`, exact: true })).toHaveCount(0);
  }
});

test('Workloads lists what was found of each kind, and the picker keeps one', async ({ page }) => {
  await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1?tab=workloads');
  await expect(page.getByRole('row', { name: 'checkout', exact: true })).toContainText('1 of 2');
  await expect(page.getByRole('row', { name: 'checkout-def' })).toContainText('CrashLoopBackOff');
  await expect(page.getByRole('row', { name: '/srv/infra' })).toContainText('12');
  await expect(page.getByRole('row', { name: 'api' })).toContainText('online');
  await expect(page.getByRole('listitem').filter({ hasText: '443' })).toContainText('Network');
  await expect(page.getByRole('listitem').filter({ hasText: '5432' })).toContainText('Local');
  // The failed one and the operator's own come before the system's, which are cut.
  await expect(page.getByRole('row', { name: 'backup' })).toBeVisible();
  await expect(page.getByRole('row', { name: 'worker' })).toContainText('Yours');
  await expect(page.getByRole('row', { name: 'a-system-21' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show all 14' }).click();
  await expect(page.getByRole('row', { name: 'a-system-21' })).toBeVisible();

  await page.getByRole('group', { name: 'Show' }).getByText('Terraform').click();
  await expect(page.getByRole('row', { name: '/srv/infra' })).toBeVisible();
  await expect(page.getByRole('row', { name: 'app' })).toHaveCount(0);
});

test('a Server without the other kinds shows no place for them', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  state.workloads = { kubernetes: null, terraform: null, services: null, pm2: null, ports: [], tools: [] };
  await open(page, '/servers/web-1?tab=workloads');
  await expect(page.getByRole('row', { name: 'app' })).toBeVisible();
  await expect(page.getByText(/^Looking for services/)).toHaveCount(0);
  for (const name of ['Kubernetes', 'Terraform', 'Services', 'PM2', 'Ports']) {
    await expect(page.getByRole('heading', { name })).toHaveCount(0);
  }
});

test('services, PM2 apps and deployments take their own actions, and a service has logs', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1?tab=workloads');
  const restart = async (name: string) => {
    await page.getByRole('button', { name: `Restart ${name}`, exact: true }).click();
    const asked = page.getByRole('alertdialog', { name: `Restart ${name}?` });
    await asked.getByRole('button', { name: 'Restart' }).click();
    await expect(asked).toHaveCount(0);
  };
  await page.getByRole('button', { name: 'Start backup' }).click();
  await restart('worker');
  await restart('api');
  await restart('checkout');
  const call = 'POST servers web-1 workloads actions';
  expect(state.calls).toEqual([
    { call, body: { kind: 'service', name: 'backup', action: 'start' } },
    { call, body: { kind: 'service', name: 'worker', action: 'restart' } },
    { call, body: { kind: 'pm2', id: 0, action: 'restart' } },
    { call, body: { kind: 'deployment', namespace: 'shop', name: 'checkout' } },
  ]);
  await page.getByRole('button', { name: 'Logs of worker' }).click();
  await expect(page.getByRole('region', { name: 'Logs of worker' })).toContainText('hello from t1');
  expect(state.calls.at(-1)?.body).toEqual({ kind: 'logs', target: { kind: 'service', name: 'worker' } });
});

test('a shell opens in a container, a pod or a Terraform folder, on the Terminal tab', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  for (const [index, [button, target]] of [
    ['Open a shell in app', { kind: 'container', name: 'app' }] as const,
    ['Open a shell in checkout-abc', { kind: 'pod', namespace: 'shop', name: 'checkout-abc' }] as const,
    ['Open a terminal in /srv/infra', { kind: 'folder', path: '/srv/infra' }] as const,
  ].entries()) {
    await open(page, '/servers/web-1?tab=workloads');
    await page.getByRole('button', { name: button }).click();
    await expect(page.locator(`[data-terminal=t${index + 1}]`)).toContainText(`hello from t${index + 1}`);
    await expect(page).toHaveURL(/tab=terminal/);
    expect(state.calls.at(-1)?.body).toEqual({ kind: 'shell', target });
  }
});

test('a Server whose user may not use Docker says how to fix it', async ({ page }) => {
  await mock(page, [fakeServer('web-1', { overview: overview({ engine: 'denied', containers: [] }) })]);
  await open(page, '/servers/web-1?tab=workloads');
  await expect(page.getByText(/add the user to the docker group/)).toBeVisible();
});

test('a database in a container connects with what the container says, and only what was typed is sent', async ({
  page,
}) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1?tab=databases');
  const row = page.getByRole('listitem', { name: 'orders-db' });
  await expect(row).toContainText('database orders · user orders · password found');
  await row.getByRole('button', { name: 'Connect' }).click();
  const form = page.getByRole('alertdialog', { name: 'Connect orders-db' });
  await expect(form.getByLabel('Connection name')).toHaveValue('web-1-orders-db');
  await expect(form.getByLabel('Host')).toHaveCount(0);
  await page.route('**/api/servers/web-1/connections', (route) => {
    state.calls.push({ call: 'connect', body: route.request().postDataJSON() });
    return route.fulfill({
      status: 502,
      json: { error: { code: 'upstream_failed', message: 'the check failed: password refused' } },
    });
  });
  await form.getByRole('button', { name: 'Connect' }).click();
  await expect(form.getByRole('alert')).toContainText('password refused');
  expect(state.calls).toEqual([
    {
      call: 'connect',
      body: {
        type: 'postgres',
        name: 'web-1-orders-db',
        config: { user: 'orders', database: 'orders' },
        access: 'read',
        container: 'orders-db',
      },
    },
  ]);
});

/** Answers the Connections API for one Connection; `refuse` is what a check says, null when it works. */
async function mockConnection(page: Page, change: Partial<Wire<Connection>> = {}) {
  const state = {
    connection: {
      id: 'c1',
      name: 'web-1-orders-db',
      type: 'postgres',
      access: 'read',
      config: { user: 'orders', database: 'orders', tls: 'disable' },
      status: 'ok',
      status_detail: null,
      latency_ms: 20,
      last_checked_at: ago(1),
      created_at: ago(60),
      secret_stored: true,
      server_id: 'web-1',
      container: 'orders-db',
      ...change,
    } as Wire<Connection>,
    refuse: null as string | null,
    bodies: [] as unknown[],
  };
  await page.route(/\/api\/connections(\/|$|\?)/, (route) => {
    const request = route.request();
    if (request.method() === 'GET') {
      return route.fulfill({ json: { data: [state.connection], meta: { next_cursor: null } } });
    }
    if (request.method() === 'POST') {
      state.connection = { ...state.connection, status: 'ok', status_detail: null };
      return route.fulfill({ json: { data: { status: 'ok' } } });
    }
    const body = request.postDataJSON() as { check: boolean; name?: string };
    state.bodies.push(body);
    if (body.check && state.refuse !== null) {
      return route.fulfill({
        status: 502,
        json: { error: { code: 'upstream_failed', message: `the check failed: ${state.refuse}` } },
      });
    }
    state.connection = { ...state.connection, name: body.name ?? state.connection.name };
    return route.fulfill({ json: { data: state.connection } });
  });
  return state;
}

test('a connected database says when it is down, and Reconnect brings it back', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  state.databases = [{ ...DATABASE, connection: 'web-1-orders-db' }];
  await mockConnection(page, { status: 'fail', status_detail: 'the container is gone' });
  await open(page, '/servers/web-1?tab=databases');
  const row = page.getByRole('listitem', { name: 'orders-db' });
  await expect(row).toContainText('Not connected');
  await expect(row.getByRole('alert')).toContainText('the container is gone');
  await row.getByRole('button', { name: 'Reconnect web-1-orders-db' }).click();
  await expect(row).toContainText('Connected');
  await expect(row.getByRole('alert')).toHaveCount(0);
});

test('Edit sends only what changed, and a failed check can be saved all the same', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  state.databases = [{ ...DATABASE, connection: 'web-1-orders-db' }];
  const connections = await mockConnection(page);
  connections.refuse = 'password refused';
  await open(page, '/servers/web-1?tab=databases');
  await page.getByRole('button', { name: 'Edit web-1-orders-db' }).click();
  const form = page.getByRole('alertdialog', { name: 'Edit web-1-orders-db' });
  await expect(form.getByLabel('User')).toHaveValue('orders');
  await expect(form.getByLabel('Host')).toHaveCount(0);
  await expect(form.getByLabel('Password')).toHaveAttribute('placeholder', /^Stored/);
  await expect(form.getByRole('button', { name: 'Save' })).toBeDisabled();
  await form.getByLabel('User').fill('reader');
  await form.getByLabel('TLS (optional)').fill('');
  await form.getByLabel('Password').fill('example-password');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form.getByRole('alert')).toContainText('password refused');
  await form.getByRole('button', { name: 'Save anyway' }).click();
  await expect(form).toHaveCount(0);
  const change = { config: { user: 'reader', tls: null }, secret: 'example-password' };
  expect(connections.bodies).toEqual([
    { ...change, check: true },
    { ...change, check: false },
  ]);
});

test('Restart asks first, and the Server says so until it is back', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1');
  const restart = page.getByRole('button', { name: 'Restart', exact: true });
  await restart.click();
  const asked = page.getByRole('alertdialog', { name: 'Restart web-1?' });
  expect(state.calls).toEqual([]);
  await asked.getByRole('button', { name: 'Restart' }).click();
  await expect(asked).toHaveCount(0);
  await expect(page.getByText('Restarting', { exact: true })).toBeVisible();
  await expect(restart).toBeDisabled();
  expect(state.calls.map(({ call }) => call)).toEqual(['POST servers web-1 restart']);
  // A Server on its way down is not one that failed.
  state.servers = state.servers.map((one) => ({ ...one, status: 'fail', status_detail: 'Connection refused' }));
  await page.reload();
  await expect(page.getByText('Restarting', { exact: true })).toBeVisible();
  await expect(page.getByText('Connection refused')).toHaveCount(0);
});

test('Updates lists the kernel first, installs after a yes, and follows the log to its end', async ({ page }) => {
  await page.clock.install();
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1');
  await page
    .getByRole('listitem')
    .filter({ hasText: '7 updates waiting' })
    .getByRole('button', { name: 'Show' })
    .click();
  await expect(page).toHaveURL(/tab=updates/);
  const rows = page.getByRole('row');
  await expect(rows).toContainText(['Name', 'linux-image-generic', 'curl']);
  await expect(rows.nth(1)).toContainText('Kernel');
  await expect(rows.nth(1)).toContainText('6.8.0-50');
  await page.getByRole('button', { name: 'Install 2 updates' }).click();
  const asked = page.getByRole('alertdialog', { name: 'Install 2 updates on web-1?' });
  expect(state.calls).toEqual([]);
  await asked.getByRole('button', { name: 'Install' }).click();
  await expect(asked).toHaveCount(0);
  const last = page.getByRole('region', { name: 'Last run' });
  await expect(last).toContainText('Running');
  await expect(last.getByRole('log')).toContainText('Unpacking curl');
  await expect(page.getByRole('button', { name: 'Check for updates' })).toBeDisabled();
  expect(state.calls).toEqual([{ call: 'POST servers web-1 updates', body: { action: 'install' } }]);

  state.run = updateRun({ state: 'done', exit_code: 0, ended_at: ago(0), log: 'Setting up curl' });
  state.updates = { ...UPDATES, packages: [], restart_needed: true };
  await page.clock.runFor(4_000);
  await expect(last).toContainText('Done');
  await expect(last.getByRole('log')).toContainText('Setting up curl');
  await expect(page.getByText(/^Nothing waits\./)).toBeVisible();
  await expect(page.getByText('A restart is needed.')).toBeVisible();

  state.updates = UPDATES;
  await page.getByRole('button', { name: 'Check for updates' }).click();
  await expect(page.getByRole('button', { name: 'Install 2 updates' })).toBeEnabled();
});

test('a terminal takes what is typed, says when the connection was lost, and Open again replaces it', async ({
  page,
}) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1?tab=terminal');
  await page.getByRole('button', { name: 'Open a terminal' }).click();
  await expect(page.locator('[data-terminal=t1]')).toContainText('hello from t1');
  await expect(page.getByRole('button', { name: 'Reconnect' })).toBeDisabled();
  await page.locator('.xterm').click();
  await page.keyboard.type('ls');
  await expect.poll(() => state.typed.join('')).toContain('s');

  state.terminals = state.terminals.map((one) => ({ ...one, running: false, exit_code: 255 }));
  state.sockets.get('t1')?.send(JSON.stringify({ type: 'exit', code: 255 }));
  await expect(page.getByText('The connection to the Server was lost.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
  await page.getByRole('button', { name: 'Open again' }).click();
  await expect(page.locator('[data-terminal=t2]')).toContainText('hello from t2');
  await expect(page.getByText('The connection to the Server was lost.')).toHaveCount(0);
  await expect.poll(() => state.terminals.map((one) => one.id)).toEqual(['t2']);
});

test('terminals split, list, find, clear and maximize, and closing a live one asks first', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1?tab=terminal');
  const bar = page.getByRole('region', { name: 'Terminals' });
  await bar.getByRole('button', { name: 'New terminal' }).click();
  await expect(page.locator('[data-terminal=t1]')).toContainText('hello from t1');
  await bar.getByRole('button', { name: 'Split terminal', exact: true }).click();
  await expect(page.locator('[data-terminal=t2]')).toContainText('hello from t2');
  await expect(page.locator('[data-split=horizontal]')).toHaveCount(2);
  const tabs = page.getByRole('tablist', { name: 'Open terminals' }).getByRole('tab');
  await expect(tabs).toHaveCount(2);

  await bar.getByRole('button', { name: 'New terminal' }).click();
  await expect(tabs).toHaveCount(3);
  await expect(page.locator('[data-terminal=t1]')).toBeHidden();
  await tabs.nth(0).click();
  await expect(page.locator('[data-terminal=t1]')).toBeVisible();

  await bar.getByRole('button', { name: 'Find', exact: true }).click();
  await page.getByRole('textbox', { name: 'Find in terminal' }).fill('hello');
  await expect(bar).toContainText('1 of 1');
  await page.getByRole('button', { name: 'Close find' }).click();
  await bar.getByRole('button', { name: 'Clear terminal' }).click();
  await expect(page.locator('[data-terminal=t2]')).toContainText('hello from t2');

  const heading = page.getByRole('navigation', { name: 'Breadcrumb' });
  await bar.getByRole('button', { name: 'Maximize terminal' }).click();
  await expect(page.getByRole('tablist', { name: 'Server', exact: true })).toHaveCount(0);
  await expect(heading).toHaveCount(0);
  await bar.getByRole('button', { name: 'Restore terminal' }).click();
  await expect(page.getByRole('tablist', { name: 'Server', exact: true })).toBeVisible();

  await bar.getByRole('button', { name: 'Close terminal' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Close' }).click();
  await expect(tabs).toHaveCount(2);
  expect(state.terminals.map((one) => one.id)).toEqual(['t2', 't3']);
});

test('a terminal whose socket drops comes back by itself with its output', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1?tab=terminal');
  await page.getByRole('button', { name: 'Open a terminal' }).click();
  await expect(page.locator('[data-terminal=t1]')).toContainText('hello from t1');
  const first = state.sockets.get('t1');
  await first?.close();
  await expect.poll(() => state.sockets.get('t1') !== first).toBe(true);
  await expect(page.locator('[data-terminal=t1]')).toContainText('hello from t1');
  await expect(page.getByText(/^The console lost this terminal/)).toHaveCount(0);
});

test('a log whose socket drops is opened anew, since the daemon ended it', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1?tab=workloads');
  await page.getByRole('button', { name: 'Logs of app' }).click();
  const logs = page.getByRole('region', { name: 'Logs of app' });
  await expect(logs).toContainText('hello from t1');
  // The daemon is away for the first try.
  await page.route('**/api/servers/web-1/terminals', (route) => route.abort(), { times: 1 });
  await state.sockets.get('t1')?.close();
  await expect(logs.getByText(/^The console lost this terminal/)).toBeVisible();
  await expect(logs).toContainText('hello from t2');
  await expect(logs.getByText(/^The console lost this terminal/)).toHaveCount(0);
  await logs.getByRole('button', { name: 'Close logs' }).click();
  await expect.poll(() => state.calls.at(-1)?.call).toBe('DELETE server-terminals t2');
});

test('Settings sends no secret that was not typed, and Delete goes back to the list', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1', { auth: 'password', secret_stored: true })]);
  await open(page, '/servers/web-1?tab=settings');
  await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('placeholder', /^Stored/);
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await page.getByLabel('Name', { exact: true }).fill('web-9');
  await expect(page.getByText('You have changes that are not saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('web-1');
  expect(state.calls).toEqual([]);

  await page.getByRole('button', { name: 'Access Level' }).click();
  await page.getByRole('option', { name: /^Read only/ }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toHaveText('Saved');
  expect(state.calls[0]?.body).toMatchObject({ access: 'read', auth: 'password' });
  expect(state.calls[0]?.body).not.toHaveProperty('secret');

  await page.getByRole('button', { name: 'Delete server' }).click();
  await page.getByRole('alertdialog', { name: 'Delete web-1?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { name: 'No servers yet' })).toBeVisible();
});

test('an administrator password is stored, tried and forgotten, and never shown', async ({ page }) => {
  const state = await mock(page, [fakeServer('web-1')]);
  await open(page, '/servers/web-1?tab=settings');
  const part = page.getByRole('region', { name: 'Administrator' });
  await part.getByRole('button', { name: 'Check' }).click();
  await expect(part.getByRole('alert')).toContainText('sudo: a password is required');

  state.admin = { kind: 'password', detail: null };
  const field = part.getByLabel('Administrator password');
  await field.fill('example-password');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(part).toContainText('sudo takes the password the console has');
  await expect(field).toHaveValue('');
  expect(state.calls[0]?.body).toMatchObject({ admin_password: 'example-password' });

  state.servers = [fakeServer('web-1', { admin_password_stored: true })];
  await page.reload();
  await expect(field).toHaveAttribute('placeholder', /^Stored/);
  await part.getByRole('button', { name: 'Forget' }).click();
  await expect.poll(() => state.calls.at(-1)?.body).toEqual({ admin_password: null });
});

test('an unknown Server says so and links to the list', async ({ page }) => {
  await mock(page, []);
  await open(page, '/servers/gone');
  await expect(page.getByText('This Server is no longer here.')).toBeVisible();
  await page.getByRole('link', { name: 'All servers' }).click();
  await expect(page).toHaveURL(/\/servers$/);
});

test('through the real daemon: a Server that does not answer is stored with the reason, and deleted', async ({
  page,
}) => {
  await open(page);
  await page.getByRole('button', { name: 'Add server' }).first().click();
  const form = page.getByRole('alertdialog', { name: 'Add a server' });
  await form.getByLabel('Name').fill('nobody-home');
  await form.getByLabel('Address').fill('127.0.0.1');
  await form.getByLabel('Port').fill('1');
  await form.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page).toHaveURL(/\/servers\/[\w-]+$/, { timeout: 20_000 });
  await expect(page.getByText('Offline', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Delete server' }).click();
  await page.getByRole('alertdialog', { name: 'Delete nobody-home?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { name: 'No servers yet' })).toBeVisible();
});
