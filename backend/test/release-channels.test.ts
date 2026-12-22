import { mkdir, readFile, readlink, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  channelOfVersion,
  compareVersions,
  feedFileName,
  parsePolicyDocument,
  type Release,
  ReleaseChannel,
  trackSwitchPlan,
  UNMANAGED_UPDATE_POLICY,
  UpdateMode,
  type UpdatePolicy,
  UpdateStatus,
  updatePolicyFrom,
  updatePolicyOf,
} from '@ops-console/shared';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { STORE, type Store } from '../src/db/store';
import { policyIo } from '../src/policy/policy-io';
import { CONTINUE_AFTER_RESTART, PLANNED_RESTART } from '../src/settings/restart-continuation';
import type { Installer } from '../src/updates/installer';
import { GithubReleases, MirrorReleases, type ReleaseSource } from '../src/updates/releases';
import {
  BACKUP_DIR,
  backupBytesNeeded,
  FileUpdateSafety,
  LowDiskError,
  lowDiskMessage,
  RESTORE_PENDING,
  ROLLBACK_FILE,
  type Snapshot,
  type UpdateSafety,
} from '../src/updates/update-safety';
import { UpdatesModule } from '../src/updates/updates.module';
import { removeDir, startTestDaemon, type TestDaemon, tempDir } from './helpers';

const release = (version: string): Release => ({
  version,
  published_at: null,
  url: `https://example.com/v${version}`,
  notes: null,
});

class Tracks implements ReleaseSource {
  stable = release('1.2.3');
  nightly = release('1.2.4-nightly.20261221.7');
  asked: ReleaseChannel[] = [];
  async latest(channel: ReleaseChannel = ReleaseChannel.Stable): Promise<Release> {
    this.asked.push(channel);
    return channel === ReleaseChannel.Nightly ? this.nightly : this.stable;
  }
}

class Installs implements Installer {
  installed: { version: string; from: string | null }[] = [];
  restarts = 0;
  async install(version: string, releaseUrl: string | null = null): Promise<void> {
    this.installed.push({ version, from: releaseUrl });
  }
  restart(): void {
    this.restarts += 1;
  }
}

class Safety implements UpdateSafety {
  snapshots: Snapshot[] = [];
  watched: Snapshot[] = [];
  pointed: string[] = [];
  lowDisk = false;
  newest: number | null = null;
  rollback: { from: string; to: string; at: string; reason: string } | null = null;
  async snapshot(_store: Store, from: string, to: string): Promise<Snapshot> {
    if (this.lowDisk) throw new LowDiskError(lowDiskMessage(3 * 1024 ** 3, 1024 ** 3));
    const snap = { dir: `/backup/${to}`, from, to };
    this.snapshots.push(snap);
    return snap;
  }
  watch(snapshot: Snapshot): void {
    this.watched.push(snapshot);
  }
  async newestMigration(): Promise<number | null> {
    return this.newest;
  }
  async pointCurrent(version: string): Promise<void> {
    this.pointed.push(version);
  }
  takeRollback() {
    const taken = this.rollback;
    this.rollback = null;
    return taken;
  }
}

type Ctx = { daemon: TestDaemon; tracks: Tracks; installs: Installs; safety: Safety; dataDir: string };
const started: Ctx[] = [];
afterEach(async () => {
  for (const ctx of started.splice(0)) {
    await ctx.daemon.stop();
    await removeDir(ctx.dataDir);
  }
});

async function start(
  options: { version?: string; policy?: UpdatePolicy; safety?: Safety; mirror?: ReleaseSource } = {},
): Promise<Ctx> {
  const tracks = new Tracks();
  const installs = new Installs();
  const safety = options.safety ?? new Safety();
  const dataDir = await tempDir();
  const daemon = await startTestDaemon({
    dataDir,
    version: options.version ?? '1.2.3',
    modules: [
      UpdatesModule.forRoot({
        releases: tracks,
        installer: installs,
        safety,
        policy: () => options.policy ?? UNMANAGED_UPDATE_POLICY,
        mirror: () => options.mirror ?? tracks,
      }),
    ],
  });
  const ctx = { daemon, tracks, installs, safety, dataDir };
  started.push(ctx);
  return ctx;
}

const call = (ctx: Ctx) => ({
  get: (url: string) => request(ctx.daemon.url).get(`/api${url}`).set('Authorization', `Bearer ${ctx.daemon.token}`),
  post: (url: string, body?: object) =>
    request(ctx.daemon.url).post(`/api${url}`).set('Authorization', `Bearer ${ctx.daemon.token}`).send(body),
  patch: (url: string, body: object) =>
    request(ctx.daemon.url).patch(`/api${url}`).set('Authorization', `Bearer ${ctx.daemon.token}`).send(body),
});

const managed = (json: object): UpdatePolicy =>
  updatePolicyOf({
    source: '/etc/policy.json',
    document: parsePolicyDocument({ schemaVersion: 1, organization: 'Example Corp', ...json }, '/etc/policy.json'),
  });
const readUpdatePolicy = (file: string) => updatePolicyFrom(policyIo({ OPS_CONSOLE_POLICY_FILE: file }));

describe('versions and tracks', () => {
  it('orders a nightly after the release it follows and before the next one, by date then run', () => {
    expect(compareVersions('2.2.1-nightly.20261221.4', '2.2.0')).toBeGreaterThan(0);
    expect(compareVersions('2.2.1-nightly.20261221.4', '2.2.1')).toBeLessThan(0);
    expect(compareVersions('2.2.1-nightly.20261222.1', '2.2.1-nightly.20261221.9')).toBeGreaterThan(0);
    expect(compareVersions('2.2.1-nightly.20261221.10', '2.2.1-nightly.20261221.9')).toBeGreaterThan(0);
    expect(compareVersions('2.2.0-dryrun.17', '2.2.0')).toBe(0);
    expect(channelOfVersion('2.2.1-nightly.20261221.4')).toBe(ReleaseChannel.Nightly);
    expect(channelOfVersion('2.2.0')).toBe(ReleaseChannel.Stable);
    expect(feedFileName(ReleaseChannel.Nightly, 'darwin')).toBe('nightly-mac.yml');
    expect(feedFileName(ReleaseChannel.Stable, 'win32')).toBe('latest.yml');
  });
});

describe('the daemon on a track', () => {
  it('follows the track of the version it runs: a nightly checks nightlies', async () => {
    const ctx = await start({ version: '1.2.4-nightly.20261220.3' });
    const state = (await call(ctx).post('/updates/checks', {})).body.data;
    expect(state).toMatchObject({ channel: 'nightly', latest: { version: '1.2.4-nightly.20261221.7' } });
    expect(ctx.tracks.asked).toEqual([ReleaseChannel.Nightly]);
    // Auto-update installs the newer nightly, after a database copy and with a watcher.
    expect(ctx.installs.installed).toEqual([{ version: '1.2.4-nightly.20261221.7', from: null }]);
    expect(ctx.safety.snapshots).toEqual([
      { dir: '/backup/1.2.4-nightly.20261221.7', from: '1.2.4-nightly.20261220.3', to: '1.2.4-nightly.20261221.7' },
    ]);
    expect(ctx.safety.watched).toHaveLength(1);
    expect(ctx.installs.restarts).toBe(1);
  });

  it('reads the other track for Update track, and moves to Nightly when asked', async () => {
    const ctx = await start();
    await call(ctx).patch('/settings', { updates: { auto_update: false } });
    const state = (await call(ctx).post('/updates/checks', { channel: 'nightly' })).body.data;
    expect(state.tracks).toMatchObject({
      stable: { version: '1.2.3' },
      nightly: { version: '1.2.4-nightly.20261221.7' },
    });
    expect(state.status).toBe(UpdateStatus.UpToDate);

    const moved = await call(ctx).post('/updates', { when: 'now', channel: 'nightly' });
    expect(moved.status).toBe(202);
    expect(ctx.installs.installed.map((one) => one.version)).toEqual(['1.2.4-nightly.20261221.7']);
  });

  it('refuses an older version without allow_downgrade, and with it checks the database first', async () => {
    const ctx = await start({ version: '1.2.4-nightly.20261221.7' });
    const refused = await call(ctx).post('/updates', { when: 'now', channel: 'stable' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe(
      'ops-console 1.2.3 is older than the installed 1.2.4-nightly.20261221.7. Pass --allow-downgrade to install it anyway.',
    );

    // The older version knows migrations up to a time before this database's newest: it stays on this release.
    ctx.safety.newest = 1;
    const blocked = (await call(ctx).post('/updates', { when: 'now', channel: 'stable', allow_downgrade: true })).body
      .data;
    expect(blocked.status).toBe(UpdateStatus.Failed);
    expect(blocked.error).toBe(
      'The update to 1.2.3 did not install: This database has changes ops-console 1.2.3 does not support yet; it stays on this release.',
    );
    expect(ctx.safety.pointed).toEqual(['1.2.4-nightly.20261221.7']);
    expect(ctx.installs.restarts).toBe(0);

    ctx.safety.newest = Number.MAX_SAFE_INTEGER;
    const down = (await call(ctx).post('/updates', { when: 'now', version: '1.2.3', allow_downgrade: true })).body.data;
    expect(down.status).toBe(UpdateStatus.Updating);
    expect(ctx.installs.restarts).toBe(1);
  });

  it('records the update as a planned restart, so the runs it cuts carry on and never count as a crash', async () => {
    const ctx = await start();
    ctx.tracks.stable = release('1.2.5');
    await call(ctx).post('/updates/checks', {});
    expect(ctx.installs.restarts).toBe(1);
    const settings = (await call(ctx).get('/settings')).body.data;
    expect(settings[PLANNED_RESTART]).toMatchObject({ reason: 'update' });
    expect(settings[CONTINUE_AFTER_RESTART]).toBe(true);
    expect((await call(ctx).get('/updates')).body.data.continue_after_restart).toBe(true);
  });

  it('installs nothing and says why when the disk cannot hold the database copy', async () => {
    const safety = new Safety();
    safety.lowDisk = true;
    const ctx = await start({ safety });
    ctx.tracks.stable = release('1.2.5');
    const state = (await call(ctx).post('/updates/checks', {})).body.data;
    expect(state).toMatchObject({
      status: UpdateStatus.Failed,
      error:
        'Not enough free disk space to back up the database before updating: 3.0 GB needed, 1.0 GB free. Free up disk space and try again.',
    });
    expect(ctx.installs.installed).toEqual([]);
  });

  it('says on the next start that the new version did not start and the console went back', async () => {
    const safety = new Safety();
    safety.rollback = {
      from: '1.2.3',
      to: '1.2.5',
      at: '2026-12-21T10:00:00Z',
      reason: 'it did not answer within 10 minutes',
    };
    const ctx = await start({ safety });
    const state = (await call(ctx).get('/updates')).body.data;
    expect(state.status).toBe(UpdateStatus.Failed);
    expect(state.rolled_back).toMatchObject({ from: '1.2.3', to: '1.2.5' });
    expect(state.error).toBe(
      'ops-console 1.2.5 did not start (it did not answer within 10 minutes), so the console went back to 1.2.3 and restored its database from before the update.',
    );
  });
});

describe('the Managed update policy', () => {
  it('reads no file as unmanaged, a broken file as updates off, and a policy as written', async () => {
    const dir = await tempDir();
    expect(readUpdatePolicy(path.join(dir, 'missing.json'))).toEqual(UNMANAGED_UPDATE_POLICY);
    const broken = path.join(dir, 'policy.json');
    await writeFile(broken, '{ not json');
    expect(readUpdatePolicy(broken)).toMatchObject({
      mode: UpdateMode.Off,
      allowNightly: false,
      message: `Updates are off because Ops Console cannot use the managed policy at ${broken} (it is not valid JSON). Contact your administrator.`,
    });
    await writeFile(
      broken,
      JSON.stringify({
        schemaVersion: 1,
        organization: 'Example Corp',
        limits: { updates: { mode: 'auto', surprise: 1 } },
      }),
    );
    expect(readUpdatePolicy(broken).mode).toBe(UpdateMode.Off);
    await writeFile(
      broken,
      JSON.stringify({
        schemaVersion: 1,
        organization: 'Example Corp',
        limits: { updates: { mode: 'auto', feedUrl: 'http://example.com/' } },
      }),
    );
    expect(readUpdatePolicy(broken).mode).toBe(UpdateMode.Off);
    await removeDir(dir);
  });

  it('names the organization and its Get help address even when it leaves updates alone', async () => {
    const ctx = await start({ policy: managed({ supportUrl: 'https://help.example.com/ops' }) });
    const state = (await call(ctx).get('/updates')).body.data;
    expect(state.policy).toMatchObject({
      managed: false,
      organization: 'Example Corp',
      support_url: 'https://help.example.com/ops',
    });
    // A Get help address that is not a web page or an email stops the daemon, as any bad policy does.
    expect(() => managed({ supportUrl: 'javascript:alert(1)' })).toThrow(/supportUrl/);
  });

  it('turns updates off: nothing checks, Update refuses with the organization', async () => {
    const ctx = await start({ policy: managed({ limits: { updates: { mode: 'off' } } }) });
    const state = (await call(ctx).post('/updates/checks', {})).body.data;
    expect(state).toMatchObject({
      status: UpdateStatus.Disabled,
      policy: { managed: true, mode: 'off', message: 'Example Corp manages Ops Console updates.' },
    });
    expect(ctx.tracks.asked).toEqual([]);
    const refused = await call(ctx).post('/updates', { when: 'now' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toBe('Example Corp manages Ops Console updates.');
  });

  it('keeps the machine on Stable when nightlies are not allowed', async () => {
    const ctx = await start({ policy: managed({ limits: { updates: { mode: 'auto', allowNightly: false } } }) });
    await call(ctx).post('/updates/checks', { channel: 'nightly' });
    expect(ctx.tracks.asked).toEqual([ReleaseChannel.Stable]);
    const refused = await call(ctx).post('/updates', { when: 'now', channel: 'nightly' });
    expect(refused.body.error.message).toBe(
      'Example Corp manages Ops Console updates. Only stable releases can be installed.',
    );
  });

  it("installs from the policy's mirror", async () => {
    const mirror = new MirrorReleases(
      'https://updates.example.com/ops-console/',
      'Example Corp',
      (async (url: string) =>
        new Response(
          String(url).endsWith('/latest-mac.yml') ||
            String(url).endsWith('/latest-linux.yml') ||
            String(url).endsWith('/latest.yml')
            ? 'version: 1.2.9\npath: x\n'
            : 'nope',
          { status: String(url).includes('latest') ? 200 : 404 },
        )) as typeof fetch,
    );
    const ctx = await start({
      policy: managed({ limits: { updates: { mode: 'auto', feedUrl: 'https://updates.example.com/ops-console/' } } }),
      mirror,
    });
    await call(ctx).post('/updates/checks', {});
    expect(ctx.installs.installed).toEqual([
      { version: '1.2.9', from: 'https://updates.example.com/ops-console/v1.2.9' },
    ]);
  });
});

describe('release sources', () => {
  it('reads the newest nightly from the pointer the nightly job keeps', async () => {
    const asked: string[] = [];
    const get = (async (input: string | URL | Request) => {
      const url = String(input);
      asked.push(url);
      if (url.endsWith('/update-feed/nightly.json')) return Response.json({ tag_name: 'v2.2.1-nightly.20261221.4' });
      return Response.json({
        tag_name: 'v2.2.1-nightly.20261221.4',
        published_at: null,
        html_url: 'https://example.com',
        body: 'Nightly',
      });
    }) as typeof fetch;
    const nightly = await new GithubReleases(get).latest(ReleaseChannel.Nightly);
    expect(nightly.version).toBe('2.2.1-nightly.20261221.4');
    expect(asked[0]).toBe('https://github.com/narrowananth/ops-console/releases/download/update-feed/nightly.json');
  });

  it('refuses a mirror feed that names a version of the other track', async () => {
    const get = (async () => new Response('version: 2.2.0\n')) as typeof fetch;
    await expect(
      new MirrorReleases('https://updates.example.com', 'Example Corp', get).latest(ReleaseChannel.Nightly),
    ).rejects.toThrow("Example Corp's update mirror names 2.2.0 for the nightly track.");
  });
});

describe('FileUpdateSafety', () => {
  it('needs the database, 5% more and 256 MiB free for its copy', () => {
    expect(backupBytesNeeded(1000 * 1024 * 1024)).toBe(Math.ceil(1050 * 1024 * 1024) + 256 * 1024 * 1024);
  });

  it('copies the database online beside a restore marker, one copy at a time, and points current back', async () => {
    const root = await tempDir();
    const dataDir = path.join(root, 'data');
    const versionRoot = path.join(root, 'install', 'versions', '1.2.3');
    await mkdir(dataDir, { recursive: true });
    await mkdir(path.join(root, 'install', 'versions', '1.2.4', 'app', 'drizzle', 'meta'), { recursive: true });
    await mkdir(versionRoot, { recursive: true });
    await writeFile(
      path.join(root, 'install', 'versions', '1.2.4', 'app', 'drizzle', 'meta', '_journal.json'),
      JSON.stringify({ entries: [{ when: 5 }, { when: 9 }] }),
    );
    const sqlite = new Database(path.join(dataDir, 'state.db'));
    sqlite.exec('CREATE TABLE t (x); INSERT INTO t VALUES (42);');
    const { Store } = await import('../src/db/store');
    const store = new Store(sqlite, { broadcast: () => undefined } as never);
    const safety = new FileUpdateSafety(dataDir, versionRoot, 'linux');

    await safety.snapshot(store, '1.2.3', '1.2.4');
    const second = await safety.snapshot(store, '1.2.3', '1.2.4');
    const copies = await import('node:fs/promises').then((fs) => fs.readdir(path.join(dataDir, BACKUP_DIR)));
    expect(copies).toEqual([path.basename(second.dir)]);
    const copy = new Database(path.join(second.dir, 'state.db'), { readonly: true });
    expect(copy.prepare('SELECT x FROM t').get()).toEqual({ x: 42 });
    copy.close();
    expect(JSON.parse(await readFile(path.join(second.dir, RESTORE_PENDING), 'utf8'))).toMatchObject({
      from: '1.2.3',
      to: '1.2.4',
    });

    expect(await safety.newestMigration('1.2.4')).toBe(9);
    expect(await safety.newestMigration('9.9.9')).toBeNull();
    await safety.pointCurrent('1.2.3');
    expect(await readlink(path.join(root, 'install', 'current'))).toBe(path.join('versions', '1.2.3'));

    await writeFile(
      path.join(dataDir, ROLLBACK_FILE),
      JSON.stringify({ from: '1.2.3', to: '1.2.4', at: 'now', reason: 'x' }),
    );
    expect(safety.takeRollback()).toMatchObject({ from: '1.2.3' });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await expect(stat(path.join(dataDir, ROLLBACK_FILE))).rejects.toThrow();
    sqlite.close();
    await removeDir(root);
  });

  it('refuses the copy when the disk is short', () => {
    expect(new LowDiskError(lowDiskMessage(2 * 1024 ** 3, 512 * 1024 ** 2)).message).toBe(
      'Not enough free disk space to back up the database before updating: 2.0 GB needed, 0.5 GB free. Free up disk space and try again.',
    );
  });
});

void STORE;

describe('the Update track switch plan', () => {
  const base = {
    current: '2.2.0',
    channel: ReleaseChannel.Stable,
    daemonUpdates: true,
    desktopChannel: null,
  } as const;

  it('moves the daemon to a newer nightly once it is found', () => {
    const target = ReleaseChannel.Nightly;
    expect(trackSwitchPlan({ ...base, target, found: undefined })).toMatchObject({ daemon: true, looking: true });
    expect(trackSwitchPlan({ ...base, target, found: release('2.2.1-nightly.20261221.4') })).toEqual({
      daemon: true,
      desktop: false,
      looking: false,
      blocked: null,
      note: null,
    });
  });

  it('refuses a build that is missing, on the wrong track, or not newer than the one running', () => {
    const target = ReleaseChannel.Nightly;
    expect(trackSwitchPlan({ ...base, target, found: null }).blocked).toBe(
      'No Nightly build was found. Try again in a few minutes.',
    );
    expect(trackSwitchPlan({ ...base, target, found: release('2.2.1') }).blocked).toBe(
      '2.2.1 is not a Nightly build. Try again in a few minutes.',
    );
    expect(
      trackSwitchPlan({ ...base, current: '2.2.1', target, found: release('2.2.1-nightly.20261221.4') }).blocked,
    ).toMatch(/is not newer than 2\.2\.1/);
  });

  it('lets Stable be older than the nightly running', () => {
    const plan = trackSwitchPlan({
      ...base,
      current: '2.2.1-nightly.20261221.4',
      channel: ReleaseChannel.Nightly,
      target: ReleaseChannel.Stable,
      found: release('2.2.0'),
    });
    expect(plan).toMatchObject({ daemon: true, blocked: null });
  });

  it('has nothing to move when the daemon and the app are on the track already', () => {
    expect(trackSwitchPlan({ ...base, target: ReleaseChannel.Stable, found: undefined }).blocked).toBe(
      'Ops Console is already on Stable.',
    );
    expect(
      trackSwitchPlan({
        ...base,
        target: ReleaseChannel.Stable,
        desktopChannel: ReleaseChannel.Stable,
        found: undefined,
      }).blocked,
    ).toBe('Ops Console is already on Stable.');
  });

  it('moves the Desktop app alone when the daemon does not update itself', () => {
    expect(
      trackSwitchPlan({
        ...base,
        daemonUpdates: false,
        desktopChannel: ReleaseChannel.Stable,
        target: ReleaseChannel.Nightly,
        found: undefined,
      }),
    ).toEqual({
      daemon: false,
      desktop: true,
      looking: false,
      blocked: null,
      note: 'Only this app moves. The daemon does not update itself here and stays on 2.2.0.',
    });
  });
});
