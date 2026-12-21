import type { ConnectionType, FoundDatabase } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { connections, settings } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import type { Listener, LocalToolsHost } from '../src/machine/local-tools';
import { parseListeners } from '../src/machine/local-tools';
import { MachineModule } from '../src/machine/machine.module';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { mac } from './fakes/mac-host';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(host: LocalToolsHost, dataDir?: string) {
  const daemon = await startAgentDaemon({
    ...(dataDir ? { dataDir } : {}),
    modules: [MachineModule.forRoot({ localTools: host })],
  });
  running.push(daemon);
  return daemon;
}

const PS = 'docker ps --format {{.Names}}\\t{{.Image}}\\t{{.Ports}}';
const ps = (...rows: string[][]) => `${rows.map((row) => row.join('\t')).join('\n')}\n`;
const DOCKER = { 'docker context show': 'orbstack\n' };

const listOf = async (daemon: AgentDaemon): Promise<FoundDatabase[]> =>
  (await api(daemon).get('/machine/local-databases')).body.data;
const keys = (list: FoundDatabase[]) => list.map((one) => one.key).sort();

const connection = (daemon: AgentDaemon, name: string, type: ConnectionType, config: object) =>
  daemon.app.get<Store>(STORE).write((tx) => {
    tx.insert(connections)
      .values({ id: crypto.randomUUID(), name, type, config: JSON.stringify(config) })
      .run();
  });

describe('Databases found on this Mac', () => {
  describe('in Docker', () => {
    it('finds the containers of each kind at the host port they publish, and reads the runtime', async () => {
      const { host } = await mac(
        {
          ...DOCKER,
          [PS]: ps(
            ['shop-db', 'postgres:16', '0.0.0.0:55432->5432/tcp, :::55432->5432/tcp'],
            ['events', 'mongo:7', '0.0.0.0:27018->27017/tcp'],
            ['cache', 'redis:7-alpine', '127.0.0.1:6380->6379/tcp'],
            ['olap', 'clickhouse/clickhouse-server:24', '0.0.0.0:9001->9000/tcp, 0.0.0.0:8124->8123/tcp'],
            ['bus', 'redpandadata/redpanda:v24', '0.0.0.0:9093->9092/tcp'],
            ['geo', 'postgis/postgis:16-3.4', '0.0.0.0:5433->5432/tcp'],
          ),
        },
        ['docker'],
      );
      const daemon = await start(host);
      const { status, body } = await api(daemon).get('/machine/local-databases');
      expect(status).toBe(200);
      expect(Date.parse(body.meta.scanned_at)).not.toBeNaN();
      const byName = Object.fromEntries(body.data.map((one: FoundDatabase) => [one.name, one]));
      expect(Object.keys(byName).sort()).toEqual(['bus', 'cache', 'events', 'geo', 'olap', 'shop-db']);
      expect(byName['shop-db']).toEqual({
        key: 'docker:postgres:55432:shop-db',
        type: 'postgres',
        name: 'shop-db',
        host: 'localhost',
        port: 55432,
        source: 'docker',
        detail: 'postgres:16',
        runtime: 'orbstack',
        ignored: false,
      });
      expect(byName.events).toMatchObject({ type: 'mongodb', port: 27018 });
      expect(byName.cache).toMatchObject({ type: 'redis', port: 6380 });
      // ClickHouse is found once, at its HTTP port, which is the one a Connection uses.
      expect(byName.olap).toMatchObject({ type: 'clickhouse', port: 8124 });
      expect(byName.bus).toMatchObject({ type: 'kafka', port: 9093 });
      expect(byName.geo).toMatchObject({ type: 'postgres', port: 5433 });
    });

    it('finds the SQL wire databases by image, each at its usual port', async () => {
      const { host } = await mac(
        {
          ...DOCKER,
          [PS]: ps(
            ['my', 'mysql:8.4', '0.0.0.0:3307->3306/tcp'],
            ['maria', 'mariadb:11', '0.0.0.0:3308->3306/tcp'],
            ['mssql', 'mcr.microsoft.com/mssql/server:2022-latest', '0.0.0.0:1433->1433/tcp'],
            ['roach', 'cockroachdb/cockroach:v25.4', '0.0.0.0:26257->26257/tcp, 0.0.0.0:8080->8080/tcp'],
            ['ti', 'pingcap/tidb:v8.5', '0.0.0.0:4000->4000/tcp'],
            ['ob', 'oceanbase/oceanbase-ce:4.3', '0.0.0.0:2881->2881/tcp'],
            ['sr', 'starrocks/allin1-ubuntu:3.4', '0.0.0.0:9030->9030/tcp, 0.0.0.0:8030->8030/tcp'],
            ['bend', 'datafuselabs/databend:latest', '0.0.0.0:8000->8000/tcp, 0.0.0.0:3307->3307/tcp'],
          ),
        },
        ['docker'],
      );
      const found = Object.fromEntries(
        (await listOf(await start(host))).map((one) => [one.name, [one.type, one.port]]),
      );
      expect(found).toEqual({
        my: ['mysql', 3307],
        maria: ['mariadb', 3308],
        mssql: ['sqlserver', 1433],
        roach: ['cockroachdb', 26257],
        ti: ['tidb', 4000],
        ob: ['oceanbase', 2881],
        sr: ['starrocks', 9030],
        bend: ['databend', 8000],
      });
    });

    it('finds the cloud warehouse and enterprise engines that run locally, by image', async () => {
      const { host } = await mac(
        {
          ...DOCKER,
          [PS]: ps(
            ['ora', 'gvenzl/oracle-free:slim-faststart', '0.0.0.0:1522->1521/tcp'],
            ['kb', 'wephoon/kingbase:latest', '0.0.0.0:54321->54321/tcp'],
            ['influx', 'influxdb:3-core', '0.0.0.0:8181->8181/tcp'],
            ['sqld', 'ghcr.io/tursodatabase/libsql-server:latest', '0.0.0.0:8081->8080/tcp'],
            ['ddb', 'amazon/dynamodb-local:latest', '0.0.0.0:8001->8000/tcp'],
            ['tr', 'trinodb/trino:latest', '0.0.0.0:8082->8080/tcp'],
            ['pr', 'prestodb/presto:latest', '0.0.0.0:8083->8080/tcp'],
            ['hx', 'saplabs/hanaexpress:2.00', '0.0.0.0:39041->39041/tcp, 0.0.0.0:39017->39017/tcp'],
            ['dm', 'example/dm8:latest', '0.0.0.0:5236->5236/tcp'],
          ),
        },
        ['docker'],
      );
      const found = Object.fromEntries(
        (await listOf(await start(host))).map((one) => [one.name, [one.type, one.port]]),
      );
      expect(found).toEqual({
        ora: ['oracle', 1522],
        kb: ['kingbase', 54321],
        influx: ['influxdb', 8181],
        sqld: ['libsql', 8081],
        ddb: ['dynamodb', 8001],
        tr: ['trino', 8082],
        pr: ['presto', 8083],
        hx: ['hana', 39041],
        dm: ['dameng', 5236],
      });
    });

    it('leaves out one a Connection already reaches by its URL', async () => {
      const { host } = await mac(
        {
          ...DOCKER,
          [PS]: ps(
            ['influx', 'influxdb:3-core', '0.0.0.0:8181->8181/tcp'],
            ['sqld', 'ghcr.io/tursodatabase/libsql-server:latest', '0.0.0.0:8081->8080/tcp'],
            ['ddb', 'amazon/dynamodb-local:latest', '0.0.0.0:8001->8000/tcp'],
          ),
        },
        ['docker'],
      );
      const daemon = await start(host);
      connection(daemon, 'influx', 'influxdb', { url: 'http://localhost:8181' });
      connection(daemon, 'sqld', 'libsql', { url: 'http://127.0.0.1:8081' });
      expect((await listOf(daemon)).map((one) => one.name)).toEqual(['ddb']);
    });

    it('leaves out a container that is not a database, or publishes no port for its kind', async () => {
      const { host } = await mac(
        {
          ...DOCKER,
          [PS]: ps(
            ['web', 'nginx:1', '0.0.0.0:8080->80/tcp'],
            ['redis-ui', 'redis/redisinsight', '0.0.0.0:5540->5540/tcp'],
            ['private-db', 'postgres:16', '5432/tcp'],
            ['no-ports', 'postgres:16', ''],
            ['range', 'postgres:16', '0.0.0.0:6000-6010->6000-6010/tcp'],
            ['udp', 'redis:7', '0.0.0.0:6379->6379/udp'],
          ),
        },
        ['docker'],
      );
      expect(await listOf(await start(host))).toEqual([]);
    });

    it('names the runtime Docker Desktop and leaves it empty when the context cannot be read', async () => {
      const row = ps(['db', 'postgres:16', '0.0.0.0:5432->5432/tcp']);
      const desktop = await start(
        (await mac({ [PS]: row, 'docker context show': 'desktop-linux\n' }, ['docker'])).host,
      );
      expect((await listOf(desktop))[0]).toMatchObject({ runtime: 'docker-desktop' });
      const unknown = await start((await mac({ [PS]: row }, ['docker'])).host);
      expect((await listOf(unknown))[0]).toMatchObject({ name: 'db', runtime: null });
    });

    it('finds nothing, without an error, when docker is missing or stopped', async () => {
      const missing = await start((await mac({}, [])).host);
      const answer = await api(missing).get('/machine/local-databases');
      expect(answer.status).toBe(200);
      expect(answer.body.data).toEqual([]);

      const stopped = await start(
        (await mac({ ...DOCKER, [PS]: new Error('Cannot connect to the Docker daemon') }, ['docker'])).host,
      );
      expect((await api(stopped).get('/machine/local-databases')).body.data).toEqual([]);
    });
  });

  describe('installed on the Mac', () => {
    const at = (command: string, port: number, address = '127.0.0.1'): Listener => ({ command, port, address });

    it('finds a server by its usual port and its program, and offers a name from the kind and port', async () => {
      const { host } = await mac({}, [], undefined, [
        at('postgres', 5432),
        at('postgres', 5432, '[::1]'),
        at('mongod', 27017, '*'),
        at('redis-server', 6379),
        at('clickhouse', 8123),
        at('java', 9092, '0.0.0.0'),
        at('mysqld', 3306),
        at('mariadbd', 3306, '[::1]'),
        at('sqlservr', 1433),
        at('cockroach', 26257),
        at('tidb-serv', 4000),
        at('observer', 2881),
        at('java', 9030),
        at('databend-q', 8000),
      ]);
      const list = await listOf(await start(host));
      expect(keys(list)).toEqual([
        'installed:clickhouse:8123:clickhouse',
        'installed:cockroachdb:26257:cockroach',
        'installed:databend:8000:databend-q',
        'installed:kafka:9092:java',
        'installed:mariadb:3306:mariadbd',
        'installed:mongodb:27017:mongod',
        'installed:mysql:3306:mysqld',
        'installed:oceanbase:2881:observer',
        'installed:postgres:5432:postgres',
        'installed:redis:6379:redis-server',
        'installed:sqlserver:1433:sqlservr',
        'installed:starrocks:9030:java',
        'installed:tidb:4000:tidb-serv',
      ]);
      expect(list.find((one) => one.type === 'postgres')).toEqual({
        key: 'installed:postgres:5432:postgres',
        type: 'postgres',
        name: 'postgres-5432',
        host: 'localhost',
        port: 5432,
        source: 'installed',
        detail: 'postgres',
        runtime: null,
        ignored: false,
      });
    });

    it('leaves out a listener on the wrong port, of another program, or on a network address', async () => {
      const { host } = await mac({}, [], undefined, [
        at('postgres', 5433),
        at('node', 5432),
        at('postgres', 5432, '192.168.1.20'),
        at('Slack Helper', 6379),
      ]);
      expect(await listOf(await start(host))).toEqual([]);
    });

    it('skips what belongs to Docker and finds the container once', async () => {
      const { host } = await mac(
        { ...DOCKER, [PS]: ps(['db', 'postgres:16', '0.0.0.0:5432->5432/tcp']) },
        ['docker'],
        undefined,
        [at('com.docker.backend', 5432, '*'), at('OrbStack Helper', 6379), at('limactl', 6379)],
      );
      expect(keys(await listOf(await start(host)))).toEqual(['docker:postgres:5432:db']);
    });

    it("finds another user's server by its port alone, as Linux's ss lists it with no program", async () => {
      const { host } = await mac({}, [], undefined, [at('', 5432), at('', 5433)]);
      const list = await listOf(await start(host));
      expect(list.map((one) => [one.key, one.detail])).toEqual([['installed:postgres:5432:', 'port 5432']]);
    });

    it('finds nothing, without an error, when lsof fails', async () => {
      const { host } = await mac({}, [], undefined, new Error('lsof: not permitted'));
      const answer = await api(await start(host)).get('/machine/local-databases');
      expect(answer.status).toBe(200);
      expect(answer.body.data).toEqual([]);
    });
  });

  describe('lsof output', () => {
    it('reads each process, its command with spaces, and every address it listens on', () => {
      const out = [
        'p652',
        'cControlCenter',
        'f7',
        'n*:7000',
        'p901',
        'credis-server',
        'f6',
        'n127.0.0.1:6379',
        'f7',
        'n[::1]:6379',
        'p77',
        'cOrbStack Helper',
        'f9',
        'n*:5432',
        '',
      ].join('\n');
      expect(parseListeners(out)).toEqual([
        { command: 'ControlCenter', port: 7000, address: '*' },
        { command: 'redis-server', port: 6379, address: '127.0.0.1' },
        { command: 'redis-server', port: 6379, address: '[::1]' },
        { command: 'OrbStack Helper', port: 5432, address: '*' },
      ]);
    });
  });

  describe('already a Connection', () => {
    it('leaves out a database a Connection reaches on the same local host and port, whatever the host is called', async () => {
      const { host } = await mac(
        {
          ...DOCKER,
          [PS]: ps(
            ['a', 'postgres:16', '0.0.0.0:5001->5432/tcp'],
            ['b', 'redis:7', '0.0.0.0:5002->6379/tcp'],
            ['c', 'clickhouse/clickhouse-server', '0.0.0.0:5003->8123/tcp'],
            ['d', 'redpandadata/redpanda', '0.0.0.0:5004->9092/tcp'],
            ['e', 'postgres:16', '0.0.0.0:5005->5432/tcp'],
            ['f', 'postgres:16', '0.0.0.0:5006->5432/tcp'],
          ),
        },
        ['docker'],
      );
      const daemon = await start(host);
      expect(await listOf(daemon)).toHaveLength(6);
      const pg = { database: 'app', user: 'ro' };
      connection(daemon, 'pg', 'postgres', { host: 'localhost', port: 5001, ...pg });
      connection(daemon, 'redis', 'redis', { host: '127.0.0.1', port: 5002, db_index: 0 });
      connection(daemon, 'ch', 'clickhouse', { host: '::1', http_port: 5003, ...pg });
      connection(daemon, 'kafka', 'kafka', {
        bootstrap_servers: 'broker.example.com:9092, localhost:5004',
        sasl_mechanism: '',
        schema_registry_url: '',
        kafbat_url: '',
      });
      // The same port on a host that is not this Mac is another database.
      connection(daemon, 'remote', 'postgres', { host: 'db.example.com', port: 5005, ...pg });
      // Without a rescan, the list already leaves them out.
      expect(keys(await listOf(daemon))).toEqual(['docker:postgres:5005:e', 'docker:postgres:5006:f']);
    });
  });

  describe('ignoring', () => {
    const container = ps(['shop-db', 'postgres:16', '0.0.0.0:55432->5432/tcp']);
    const KEY = 'docker:postgres:55432:shop-db';

    it('hides one for good, across a restart, until the operator stops ignoring it', async () => {
      const { host } = await mac({ ...DOCKER, [PS]: container }, ['docker']);
      const first = await start(host);
      expect((await listOf(first))[0]).toMatchObject({ key: KEY, ignored: false });
      expect((await api(first).post('/machine/local-databases/ignore', { key: KEY })).status).toBe(204);
      expect((await listOf(first))[0]).toMatchObject({ key: KEY, ignored: true });
      const { dataDir } = first;
      await first.stop();
      running.splice(running.indexOf(first), 1);

      const second = await start(host, dataDir);
      expect((await listOf(second))[0]).toMatchObject({ key: KEY, ignored: true });
      // The key travels URL-encoded.
      const shown = await api(second).delete(`/machine/local-databases/ignore/${encodeURIComponent(KEY)}`);
      expect(shown.status).toBe(204);
      expect((await listOf(second))[0]).toMatchObject({ key: KEY, ignored: false });
      const { dataDir: again } = second;
      await second.stop();
      running.splice(running.indexOf(second), 1);
      expect((await listOf(await start(host, again)))[0]).toMatchObject({ ignored: false });
    });

    it('ignoring twice or stopping what was not ignored changes nothing', async () => {
      const { host } = await mac({ ...DOCKER, [PS]: container }, ['docker']);
      const daemon = await start(host);
      await api(daemon).post('/machine/local-databases/ignore', { key: KEY });
      await api(daemon).post('/machine/local-databases/ignore', { key: KEY });
      expect((await api(daemon).delete('/machine/local-databases/ignore/nothing')).status).toBe(204);
      expect(await listOf(daemon)).toHaveLength(1);
      expect((await listOf(daemon))[0]).toMatchObject({ ignored: true });
    });

    it('takes a key of one to 200 characters', async () => {
      const { host } = await mac({}, []);
      const daemon = await start(host);
      for (const body of [{}, { key: '' }, { key: 'x'.repeat(201) }, { key: 4 }]) {
        const res = await api(daemon).post('/machine/local-databases/ignore', body);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.error.code).toBe('validation_failed');
      }
    });
  });

  describe('scanning', () => {
    it('answers from memory until a rescan, which picks up a new container', async () => {
      const answers: Record<string, string | Error> = {
        ...DOCKER,
        [PS]: ps(['one', 'postgres:16', '0.0.0.0:5001->5432/tcp']),
      };
      const { host, calls } = await mac(answers, ['docker']);
      const daemon = await start(host);
      const first = await api(daemon).get('/machine/local-databases');
      answers[PS] = ps(['one', 'postgres:16', '0.0.0.0:5001->5432/tcp'], ['two', 'redis:7', '0.0.0.0:5002->6379/tcp']);
      const again = await api(daemon).get('/machine/local-databases');
      expect(again.body).toEqual(first.body);
      expect(calls.filter((call) => call === PS)).toHaveLength(1);

      const rescanned = await api(daemon).post('/machine/local-databases/scan');
      expect(rescanned.status).toBe(200);
      expect(rescanned.body.data.map((one: FoundDatabase) => one.name).sort()).toEqual(['one', 'two']);
      expect(Date.parse(rescanned.body.meta.scanned_at)).toBeGreaterThanOrEqual(Date.parse(first.body.meta.scanned_at));
    });

    it('scans only when the page asks, not when the daemon starts', async () => {
      const { host, calls } = await mac({ ...DOCKER, [PS]: '' }, ['docker']);
      const daemon = await start(host);
      expect(calls.filter((call) => call.startsWith('docker ps'))).toEqual([]);
      await api(daemon).get('/machine/local-databases');
      expect(calls.filter((call) => call.startsWith('docker ps'))).toHaveLength(1);
    });

    it('asks only for the list of containers and sockets, and writes nothing but the ignore list', async () => {
      const { host, calls } = await mac(
        { ...DOCKER, [PS]: ps(['db', 'postgres:16', '0.0.0.0:5432->5432/tcp']) },
        ['docker'],
        undefined,
        [{ command: 'redis-server', port: 6379, address: '*' }],
      );
      const daemon = await start(host);
      const store = daemon.app.get<Store>(STORE);
      const before = store.db.select().from(settings).all().length;
      await api(daemon).get('/machine/local-databases');
      await api(daemon).post('/machine/local-databases/scan');
      // The Local tools' own look at Docker runs at start-up, apart from this scan.
      const mine = calls.filter((call) => call !== 'docker --version' && !call.startsWith('docker info'));
      expect(new Set(mine)).toEqual(new Set(['docker context show', PS]));
      expect(store.db.select().from(connections).all()).toEqual([]);
      expect(store.db.select().from(settings).all()).toHaveLength(before);
      await api(daemon).post('/machine/local-databases/ignore', { key: 'docker:postgres:5432:db' });
      const rows = store.db.select().from(settings).all();
      expect(rows.filter((row) => row.key === 'local_databases_ignored')).toHaveLength(1);
    });
  });
});
