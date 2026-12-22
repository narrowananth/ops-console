import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type BackgroundActivity,
  BackgroundProfile,
  fetchFailureDelay,
  fetchIdleDelay,
  PauseReason,
} from '@ops-console/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsService } from '../src/accounts/accounts.service';
import { repos } from '../src/db/schema';
import { STORE, type Store } from '../src/db/store';
import { BackgroundActivityService } from '../src/maintenance/background-activity.service';
import {
  darwinLocked,
  darwinLowPower,
  darwinOnBattery,
  type HostPowerProbe,
  linuxOnBattery,
  type PowerReading,
} from '../src/maintenance/host-power';
import { MaintenanceModule } from '../src/maintenance/maintenance.module';
import { type FetchResult, GitRepoFetcher, type RepoFetcher } from '../src/maintenance/repo-fetcher';
import { SettingsService } from '../src/settings/settings.service';
import { type AgentDaemon, api, listen, startAgentDaemon, until } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const daemon of running.splice(0)) await daemon.stop();
});

class FakePower implements HostPowerProbe {
  detects = { locked: true, low_power: true, on_battery: true };
  reading: PowerReading = { locked: false, low_power: false, on_battery: false };
  async read() {
    return this.reading;
  }
}

class FakeFetcher implements RepoFetcher {
  fetched: string[] = [];
  result: FetchResult | Error = 'unchanged';
  async fetch(folder: string): Promise<FetchResult> {
    this.fetched.push(folder);
    if (this.result instanceof Error) throw this.result;
    return this.result;
  }
}

async function start() {
  const power = new FakePower();
  const fetcher = new FakeFetcher();
  const daemon = await startAgentDaemon({
    modules: [
      MaintenanceModule.forRoot({
        readEveryMs: 3_600_000,
        probes: { sample: async () => ({ ...EMPTY }) },
        background: { power, fetcher, tickMs: 0 },
      }),
    ],
  });
  running.push(daemon);
  const background = daemon.app.get(BackgroundActivityService);
  const store = daemon.app.get<Store>(STORE);
  const addRepo = (id: string) => {
    store.db
      .insert(repos)
      .values({ id, name: id, path: `/repos/${id}`, host: 'local' as never, defaultBranch: 'main' })
      .run();
    return `/repos/${id}`;
  };
  const setProfile = (profile: BackgroundProfile, overrides = {}) =>
    api(daemon).patch('/settings', { background_activity: { profile, overrides } });
  return { daemon, power, fetcher, background, addRepo, setProfile };
}

const EMPTY = {
  memorySome: null,
  memoryFull: null,
  memoryAvailableShare: null,
  darwinMemoryLevel: null,
  cpuSome: null,
  ioFull: null,
  loadPerCpu: null,
  cpuIdle: null,
  diskFreeBytes: null,
  diskTotalBytes: null,
};

const read = async (daemon: AgentDaemon): Promise<BackgroundActivity> =>
  (await api(daemon).get('/background-activity')).body.data;

describe('background activity', () => {
  it('is Balanced by default, takes a preset, and reads as Custom only while an override differs from it', async () => {
    const { daemon, setProfile } = await start();
    expect(await read(daemon)).toMatchObject({
      setting: { profile: 'balanced', overrides: {} },
      knobs: { git_fetch_interval_seconds: 30, provider_check_minutes: 5, pause_on_battery: false },
      custom: false,
    });

    await setProfile(BackgroundProfile.BatterySaver);
    expect((await read(daemon)).knobs).toMatchObject({ git_fetch_interval_seconds: 0, provider_check_minutes: 15 });

    await setProfile(BackgroundProfile.BatterySaver, { provider_check_minutes: 15 });
    expect(await read(daemon)).toMatchObject({ setting: { overrides: {} }, custom: false });

    await setProfile(BackgroundProfile.BatterySaver, { git_fetch_interval_seconds: 60 });
    expect(await read(daemon)).toMatchObject({ custom: true, knobs: { git_fetch_interval_seconds: 60 } });

    const refused = await api(daemon).patch('/settings', {
      background_activity: { profile: 'balanced', overrides: { git_fetch_interval_seconds: -1 } },
    });
    expect(refused.status).toBe(400);
  });

  it('pauses on a locked machine, and on battery or low power only where the profile says', async () => {
    const { daemon, power, background, setProfile } = await start();
    const socket = await listen(daemon);
    power.reading = { locked: false, low_power: false, on_battery: true };
    await background.readPower();
    expect((await read(daemon)).paused).toEqual([]);

    await setProfile(BackgroundProfile.BatterySaver);
    expect((await read(daemon)).paused).toEqual([PauseReason.OnBattery]);
    await until(
      () => socket.events.filter((event) => event.event === 'background_activity.changed'),
      (events) => events.some((event) => (event.data as BackgroundActivity).paused.includes(PauseReason.OnBattery)),
      'the pause sent to the browser',
    );

    await setProfile(BackgroundProfile.Performance);
    power.reading = { locked: true, low_power: true, on_battery: true };
    await background.readPower();
    expect((await read(daemon)).paused).toEqual([PauseReason.Locked]);

    // A reading this OS cannot make never pauses.
    power.reading = { locked: null, low_power: null, on_battery: null };
    await setProfile(BackgroundProfile.BatterySaver);
    await background.readPower();
    expect((await read(daemon)).paused).toEqual([]);
  });

  it('fetches the Repos a foreground tab shows, any visible tab on Performance, and none once the lease lapses', async () => {
    const { daemon, fetcher, background, addRepo, setProfile } = await start();
    const a = addRepo('repo-a');
    const b = addRepo('repo-b');
    const now = Date.now();

    expect(
      (await api(daemon).put('/background-activity/leases/tab-1', { repo_ids: ['repo-a'], foreground: true })).status,
    ).toBe(204);
    await api(daemon).put('/background-activity/leases/tab-2', { repo_ids: ['repo-b'], foreground: false });
    await until(
      () => fetcher.fetched,
      (list) => list.includes(a),
      'the fetch',
    );
    expect(fetcher.fetched).not.toContain(b);
    expect((await read(daemon)).fetching_repo_ids).toEqual(['repo-a']);

    await setProfile(BackgroundProfile.Performance);
    background.tick();
    await until(
      () => fetcher.fetched,
      (list) => list.includes(b),
      'the background tab fetched',
    );

    // An empty lease releases; a lapsed one is swept.
    await api(daemon).put('/background-activity/leases/tab-1', { repo_ids: [], foreground: true });
    background.tick(now + 200_000);
    expect(background.fetchingRepoIds(now + 200_000)).toEqual([]);

    // Battery saver's interval is 0: nothing is fetched.
    await setProfile(BackgroundProfile.BatterySaver);
    background.lease('tab-3', { repo_ids: ['repo-a'], foreground: true });
    expect(background.fetchingRepoIds()).toEqual([]);

    // A browser low on battery holds nothing while Pause for a browser low on battery is on.
    await setProfile(BackgroundProfile.Balanced);
    background.lease('tab-5', { repo_ids: ['repo-b'], foreground: true, low_power: true });
    expect(background.fetchingRepoIds()).toEqual(['repo-a']);
    await setProfile(BackgroundProfile.Balanced, { pause_on_client_low_power: false });
    expect(background.fetchingRepoIds()).toEqual(['repo-a', 'repo-b']);

    const tooMany = await api(daemon).put('/background-activity/leases/tab-4', {
      repo_ids: Array.from({ length: 17 }, (_, at) => `r${at}`),
      foreground: true,
    });
    expect(tooMany.status).toBe(400);
  });

  it('waits longer after a failure or a fetch that found nothing, and tells the page when branches moved', async () => {
    const { daemon, fetcher, background, addRepo } = await start();
    addRepo('repo-a');
    const socket = await listen(daemon);
    fetcher.result = 'changed';
    background.lease('tab', { repo_ids: ['repo-a'], foreground: true });
    await until(
      () => socket.events.filter((event) => event.event === 'repo.branches_changed'),
      (events) => events.length === 1,
      'the branches event',
    );
    // Due again only after the interval.
    background.tick(Date.now() + 1000);
    expect(fetcher.fetched).toHaveLength(1);
    background.tick(Date.now() + 31_000);
    await until(
      () => fetcher.fetched.length,
      (count) => count === 2,
      'the next fetch',
    );

    expect(fetchFailureDelay(30_000, 1)).toBe(30_000);
    expect(fetchFailureDelay(30_000, 3)).toBe(120_000);
    expect(fetchFailureDelay(30_000, 20)).toBe(15 * 60_000);
    expect(fetchIdleDelay(30_000, 1)).toBe(60_000);
    expect(fetchIdleDelay(30_000, 9)).toBe(5 * 60_000);
  });

  it('reads the agents’ sign-ins and usage at the profile’s interval, and skips a read while paused', async () => {
    const { daemon, power, background } = await start();
    const accounts = daemon.app.get(AccountsService);
    const polls = vi.spyOn(accounts, 'pollUsage').mockResolvedValue();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const settings = daemon.app.get(SettingsService);
    settings.update({ background_activity: { profile: BackgroundProfile.Performance, overrides: {} } });
    vi.advanceTimersByTime(60_000);
    expect(polls).toHaveBeenCalledTimes(1);

    settings.update({ background_activity: { profile: BackgroundProfile.BatterySaver, overrides: {} } });
    power.reading = { locked: false, low_power: false, on_battery: true };
    await background.readPower();
    vi.advanceTimersByTime(15 * 60_000);
    expect(polls).toHaveBeenCalledTimes(1);

    // Off: no timed read at all, paused or not.
    power.reading = { locked: false, low_power: false, on_battery: false };
    await background.readPower();
    settings.update({
      background_activity: { profile: BackgroundProfile.Performance, overrides: { provider_check_minutes: 0 } },
    });
    vi.advanceTimersByTime(60 * 60_000);
    expect(polls).toHaveBeenCalledTimes(1);
  });

  it('reads the machine again at the power reading interval set, and the locked one while locked', async () => {
    const { daemon, power, background } = await start();
    const settings = daemon.app.get(SettingsService);
    settings.update({
      background_activity: {
        profile: BackgroundProfile.Balanced,
        overrides: { power_active_seconds: 15, power_idle_seconds: 120 },
      },
    });
    expect((await read(daemon)).knobs).toMatchObject({ power_active_seconds: 15, power_idle_seconds: 120 });
    expect(background.nextPowerReadSeconds()).toBe(15);
    power.reading = { locked: true, low_power: false, on_battery: false };
    await background.readPower();
    expect(background.nextPowerReadSeconds()).toBe(120);
    const refused = await api(daemon).patch('/settings', {
      background_activity: { profile: 'balanced', overrides: { power_active_seconds: 1 } },
    });
    expect(refused.status).toBe(400);
  });
});

describe('host power readings', () => {
  it('reads macOS lock, power source and low power mode from ioreg and pmset', () => {
    expect(darwinLocked('| "IOConsoleUsers" = ({"CGSSessionScreenIsLocked"=Yes,"kCGSSessionUserNameKey"="a"})')).toBe(
      true,
    );
    expect(darwinLocked('| "IOConsoleUsers" = ({"kCGSSessionUserNameKey"="a"})')).toBe(false);
    expect(darwinLocked(null)).toBeNull();
    expect(darwinOnBattery("Now drawing from 'Battery Power'\n -InternalBattery-0 80%")).toBe(true);
    expect(darwinOnBattery("Now drawing from 'AC Power'")).toBe(false);
    expect(darwinLowPower('System-wide power settings:\n lowpowermode         1\n')).toBe(true);
    expect(darwinLowPower(' powermode            0\n')).toBe(false);
    expect(darwinLowPower(' sleep 1\n')).toBe(false);
  });

  it('reads Linux power from sysfs: mains online is AC, a discharging battery is battery, no supply is unknown', async () => {
    const root = await tempDir();
    const supply = async (name: string, fields: Record<string, string>) => {
      const { mkdir } = await import('node:fs/promises');
      await mkdir(path.join(root, name), { recursive: true });
      for (const [field, value] of Object.entries(fields)) await writeFile(path.join(root, name, field), `${value}\n`);
    };
    expect(await linuxOnBattery(root)).toBeNull();
    await supply('BAT0', { type: 'Battery', status: 'Discharging' });
    await supply('AC', { type: 'Mains', online: '0' });
    expect(await linuxOnBattery(root)).toBe(true);
    await supply('AC', { type: 'Mains', online: '1' });
    expect(await linuxOnBattery(root)).toBe(false);
  });
});

describe('background git fetch', () => {
  it('fetches origin, says whether anything moved, and skips a Repo with no origin', async () => {
    const dir = await tempDir();
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=a@example.com', '-c', 'user.name=A', ...args], { cwd, stdio: 'pipe' });
    const origin = path.join(dir, 'origin.git');
    const work = path.join(dir, 'work');
    const clone = path.join(dir, 'clone');
    git(dir, 'init', '--bare', '-b', 'main', origin);
    git(dir, 'clone', origin, work);
    git(work, 'commit', '--allow-empty', '-m', 'one');
    git(work, 'push', 'origin', 'HEAD:main');
    git(dir, 'clone', origin, clone);

    const fetcher = new GitRepoFetcher();
    expect(await fetcher.fetch(clone)).toBe('unchanged');
    git(work, 'commit', '--allow-empty', '-m', 'two');
    git(work, 'push', 'origin', 'HEAD:main');
    expect(await fetcher.fetch(clone)).toBe('changed');

    const lone = path.join(dir, 'lone');
    git(dir, 'init', '-b', 'main', lone);
    expect(await fetcher.fetch(lone)).toBe('no-origin');
  });
});
