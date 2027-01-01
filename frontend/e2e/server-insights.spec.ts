import {
  ContainerEngine,
  DriveKind,
  type Server,
  type ServerContainer,
  type ServerOverview,
  ServerPlatform,
  type ServerSpecification,
} from '@ops-console/shared';
import { expect, test } from '@playwright/test';
import { concernsOf } from '../src/servers/attention';
import { memoryText, runsOf } from '../src/servers/figures';

const container = (name: string, state: string, status: string): ServerContainer => ({
  id: name,
  name,
  image: `example/${name}:1`,
  state,
  status,
  ports: '',
  cpu_percent: null,
  memory: null,
  database: null,
  project: null,
});

const SPECIFICATION: ServerSpecification = {
  host: 'web-1',
  kernel: null,
  architecture: null,
  model: null,
  kind: null,
  firmware: null,
  processor: null,
  heat: { celsius: 79, high: 80 },
  memory_slots: null,
  memory_modules: [],
  graphics: [],
  drives: [{ name: 'sda', model: null, size: 100, kind: DriveKind.Ssd, heat: { celsius: 90, high: null } }],
  cards: [],
};

const FINE: ServerOverview = {
  platform: ServerPlatform.Linux,
  system: 'Ubuntu 24.04 LTS',
  uptime_s: 86_400,
  cpus: 4,
  cpu_percent: 10,
  load: [9, 4, 1],
  memory: { total: 100, used: 50 },
  swap: null,
  network: null,
  programs: [],
  disks: [{ mount: '/', total: 100, used: 79 }],
  updates: 0,
  updates_at: null,
  restart_needed: false,
  failed_services: [],
  engine: ContainerEngine.Docker,
  containers: [container('app', 'running', 'Up 3 hours'), container('job', 'exited', 'Exited (0) 2 hours ago')],
  specification: SPECIFICATION,
};

const concerns = (change: Partial<ServerOverview> | null) =>
  concernsOf({ name: 'web-1', overview: change === null ? null : { ...FINE, ...change } } as Server);
const ids = (change: Partial<ServerOverview>) => concerns(change).map(({ id, tone }) => `${id} ${tone}`);

test('a Server that was never read, or is fine, has nothing that needs attention', () => {
  expect(concerns(null)).toEqual([]);
  expect(concerns({})).toEqual([]);
});

test('each limit turns into a concern at its edge', () => {
  expect(ids({ disks: [{ mount: '/', total: 100, used: 80 }] })).toEqual(['disk warn']);
  expect(ids({ disks: [{ mount: '/', total: 100, used: 90 }] })).toEqual(['disk bad']);
  expect(ids({ memory: { total: 100, used: 89 } })).toEqual([]);
  expect(ids({ memory: { total: 100, used: 90 } })).toEqual(['memory bad']);
  expect(ids({ load: [1, 4.1, 1] })).toEqual(['load warn']);
  expect(ids({ engine: ContainerEngine.Denied })).toEqual(['engine info']);
  expect(ids({ engine: ContainerEngine.None })).toEqual([]);
});

test('a processor or a drive counts from where its maker calls it high', () => {
  const [drive] = SPECIFICATION.drives;
  if (!drive) throw new Error('no drive');
  const hot: ServerSpecification = {
    ...SPECIFICATION,
    heat: { celsius: 80, high: 80 },
    drives: [{ ...drive, heat: { celsius: 71, high: 70 } }],
  };
  expect(concerns({ specification: hot }).map(({ title, tab }) => `${title} ${tab}`)).toEqual([
    'The processor is at 80 °C specification',
    'Drive sda is at 71 °C specification',
  ]);
  expect(concerns({ specification: null })).toEqual([]);
});

test('memory is named by its modules, and by their kind when they share one', () => {
  const module = { size: 8 * 1024 ** 3, type: 'DDR4', speed: 3200 };
  expect(memoryText([module, module])).toBe('16 GB, 2 modules of DDR4-3200');
  expect(memoryText([module, { ...module, speed: 2666 }])).toBe('16 GB, 2 modules');
  expect(memoryText([{ ...module, type: null, speed: null }])).toBe('8 GB, 1 module');
});

test('containers that crash, restart or are unhealthy count; one that ended well or was stopped does not', () => {
  const found = concerns({
    containers: [
      container('job', 'exited', 'Exited (0) 2 hours ago'),
      container('app', 'exited', 'Exited (1) 1 minute ago'),
      container('web', 'exited', 'Exited (143) 1 minute ago'),
      container('slow', 'exited', 'Exited (137) 1 minute ago'),
      container('api', 'running', 'Up 2 minutes (unhealthy)'),
      container('worker', 'restarting', 'Restarting (1) 4 seconds ago'),
    ],
  });
  expect(found.map(({ title, text }) => `${title}: ${text}`)).toEqual([
    '2 containers unhealthy or restarting: api, worker',
    '1 container stopped with an error: app',
  ]);
});

test('the worst comes first, long lists are cut, and the question names the Server', () => {
  const found = concerns({
    updates: 3,
    restart_needed: true,
    failed_services: ['a', 'b', 'c', 'd', 'e'],
    memory: { total: 100, used: 99 },
  });
  expect(found.map(({ id }) => id)).toEqual(['memory', 'services', 'restart', 'updates']);
  expect(found[1]?.text).toBe('a, b, c and 2 more');
  expect(found[1]?.prompt).toMatch(/^On the Server web-1: the systemd services a, b, c and 2 more failed\./);
});

test('a trend line breaks where the console read nothing, not at its usual half hour', () => {
  const minute = 60_000;
  const at = (...minutes: number[]) => minutes.map((one) => ({ at: one * minute, value: 1 }));
  const lengths = (minutes: number[], step: number, every = 30 * minute) =>
    runsOf(at(...minutes), step, every).map((run) => run.length);
  expect(lengths([], minute)).toEqual([]);
  expect(lengths([0, 30, 60], minute)).toEqual([3]);
  expect(lengths([0, 30, 106, 107], minute)).toEqual([2, 2]);
  // On the month's six-hour steps the gap has to be longer.
  expect(lengths([0, 360, 1440, 2521], 360 * minute)).toEqual([3, 1]);
  // Checks set further apart are no gap, and each is a point of its own when they are off.
  expect(lengths([0, 360, 720, 1700], minute, 360 * minute)).toEqual([3, 1]);
  expect(lengths([0, 1, 60], minute, 0)).toEqual([2, 1]);
});
