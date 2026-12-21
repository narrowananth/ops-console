import {
  CALM_LEVELS,
  CALM_RESOURCES,
  hideWarnings,
  type Maintenance,
  nextPressureLevels,
  PressureLevel,
  type PressureSample,
  type ResourceHide,
  type Resources,
  shownWarnings,
} from '@ops-console/shared';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { STORE, type Store } from '../src/db/store';
import { type InhibitorHold, inhibitorCommand, KeepAwake, type SleepInhibitor } from '../src/maintenance/keep-awake';
import { MaintenanceModule } from '../src/maintenance/maintenance.module';
import { type MaintenanceOptions, MaintenanceService } from '../src/maintenance/maintenance.service';
import { ResourceLevels, type ResourceProbes } from '../src/maintenance/resources';
import { type AgentDaemon, api, gate, listen, startAgentDaemon, until } from './agent-fixtures';

const GiB = 1024 ** 3;

const calm: PressureSample = {
  memorySome: null,
  memoryFull: null,
  memoryAvailableShare: null,
  darwinMemoryLevel: null,
  cpuSome: null,
  ioFull: null,
  loadPerCpu: null,
  cpuIdle: null,
  diskFreeBytes: 400 * GiB,
  diskTotalBytes: 1000 * GiB,
};

describe('resource levels', () => {
  it('grades free disk by the lower of a size and a share, and leaves a level only well clear of it', () => {
    const at = (free: number, from = CALM_LEVELS) =>
      nextPressureLevels(from, { ...calm, diskFreeBytes: free * GiB, diskTotalBytes: 1000 * GiB }).disk;
    expect(at(30)).toBe(PressureLevel.None);
    expect(at(19)).toBe(PressureLevel.Elevated);
    expect(at(4.9)).toBe(PressureLevel.Severe);
    // A small volume: 5% of 40 GiB is 2 GiB.
    expect(nextPressureLevels(CALM_LEVELS, { ...calm, diskFreeBytes: 3 * GiB, diskTotalBytes: 40 * GiB }).disk).toBe(
      PressureLevel.Elevated,
    );
    // Severe holds until 25% past the line.
    const severe = { ...CALM_LEVELS, disk: PressureLevel.Severe };
    expect(at(6, severe)).toBe(PressureLevel.Severe);
    expect(at(6.5, severe)).toBe(PressureLevel.Elevated);
  });

  it('counts host memory stalls only while memory is short, and macOS by its pressure level', () => {
    const linux = (share: number) =>
      nextPressureLevels(CALM_LEVELS, { ...calm, memorySome: 50, memoryFull: 20, memoryAvailableShare: share }).memory;
    expect(linux(0.05)).toBe(PressureLevel.Severe);
    expect(linux(0.5)).toBe(PressureLevel.None);
    const mac = (level: number) => nextPressureLevels(CALM_LEVELS, { ...calm, darwinMemoryLevel: level }).memory;
    expect([mac(1), mac(2), mac(4)]).toEqual([PressureLevel.None, PressureLevel.Elevated, PressureLevel.Severe]);
  });

  it('calls waiting work an overload only while the CPUs are nearly all busy', () => {
    const cpu = (sample: Partial<PressureSample>, from = CALM_LEVELS) =>
      nextPressureLevels(from, { ...calm, ...sample }).cpu;
    expect(cpu({ loadPerCpu: 4, cpuIdle: 0.02 })).toBe(PressureLevel.Severe);
    expect(cpu({ loadPerCpu: 4, cpuIdle: 0.5 })).toBe(PressureLevel.None);
    expect(cpu({ cpuSome: 70, cpuIdle: 0.05 })).toBe(PressureLevel.Severe);
    // Leaving severe takes load under 40% of the line, and idle back past 25%.
    const severe = { ...CALM_LEVELS, cpu: PressureLevel.Severe };
    expect(cpu({ loadPerCpu: 1.5, cpuIdle: 0.2 }, severe)).toBe(PressureLevel.Severe);
    expect(cpu({ loadPerCpu: 1.5, cpuIdle: 0.3 }, severe)).toBe(PressureLevel.None);
    expect(cpu({ ioFull: 40 })).toBe(PressureLevel.None);
    expect(nextPressureLevels(CALM_LEVELS, { ...calm, ioFull: 40 }).io).toBe(PressureLevel.Severe);
  });

  it('keeps a level it cannot read this time', () => {
    const severe = { ...CALM_LEVELS, disk: PressureLevel.Severe, io: PressureLevel.Severe };
    expect(nextPressureLevels(severe, { ...calm, diskFreeBytes: null, diskTotalBytes: null })).toMatchObject({
      disk: PressureLevel.Severe,
      io: PressureLevel.Severe,
    });
  });

  it('dates each warning from its start, and starts a new episode after a gap in readings', () => {
    const levels = new ResourceLevels();
    const full = { ...calm, diskFreeBytes: 1 * GiB };
    expect(levels.apply(full, 1_000)).toBe(true);
    expect(levels.current().severe_since).toEqual({ disk: 1_000 });
    expect(levels.apply(full, 6_000)).toBe(false);
    expect(levels.current().severe_since).toEqual({ disk: 1_000 });
    levels.apply(full, 60_000);
    expect(levels.current().severe_since).toEqual({ disk: 60_000 });
    levels.apply(calm, 65_000);
    expect(levels.current()).toMatchObject({ disk: PressureLevel.None, severe_since: {} });
  });
});

describe('hiding resource notices', () => {
  const disk = (since: number): Resources => ({
    ...CALM_RESOURCES,
    disk: PressureLevel.Severe,
    memory: PressureLevel.Severe,
    severe_since: { disk: since, memory: since },
  });

  it('shows memory before disk, and a busy machine not at all', () => {
    expect(shownWarnings([], disk(1), 0)).toEqual(['memory', 'disk']);
    expect(shownWarnings([], { ...CALM_RESOURCES, cpu: PressureLevel.Elevated }, 0)).toEqual([]);
  });

  it('hides until it clears for one episode only', () => {
    const hides = hideWarnings([], ['memory', 'disk'], disk(1), 'untilClear', 100);
    expect(shownWarnings(hides, disk(1), 10 ** 12)).toEqual([]);
    expect(shownWarnings(hides, disk(2), 200)).toEqual(['memory', 'disk']);
  });

  it('hides for an hour, and a kind it did not show still shows', () => {
    const hides = hideWarnings([], ['disk'], disk(1), 'hour', 0);
    expect(shownWarnings(hides, disk(1), 3_599_999)).toEqual(['memory']);
    expect(shownWarnings(hides, disk(1), 3_600_000)).toEqual(['memory', 'disk']);
  });

  it('hides until 9:00 the next local day, and drops hides that ran out', () => {
    const now = new Date(2026, 11, 21, 23, 30).getTime();
    const [hide] = hideWarnings([], ['disk'], disk(1), 'tomorrow', now);
    expect(new Date(hide?.until ?? 0)).toEqual(new Date(2026, 11, 22, 9, 0));
    const old: ResourceHide = { kind: 'io', since: null, until: now - 1 };
    expect(hideWarnings([old], ['disk'], disk(1), 'hour', now).map((one) => one.kind)).toEqual(['disk']);
  });
});

describe('keep awake', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Holds that end when released, or when the test ends them as an inhibitor that died. */
  class FakeInhibitor implements SleepInhibitor {
    supported = true;
    holds: { released: boolean; end: (why: string) => void }[] = [];

    hold(): InhibitorHold {
      let end = (_why: string) => {};
      const exited = new Promise<string>((resolve) => {
        end = resolve;
      });
      const entry = { released: false, end };
      this.holds.push(entry);
      return {
        exited,
        release: () => {
          entry.released = true;
        },
      };
    }

    get held(): number {
      return this.holds.filter((one) => !one.released).length;
    }
  }

  it('keeps one hold across back-to-back work, and releases it a grace after the work ends', () => {
    vi.useFakeTimers();
    const inhibitor = new FakeInhibitor();
    const keepAwake = new KeepAwake(inhibitor, () => {}, 60_000);
    keepAwake.want(true);
    keepAwake.want(false);
    vi.advanceTimersByTime(30_000);
    keepAwake.want(true);
    keepAwake.want(false);
    vi.advanceTimersByTime(59_000);
    expect(inhibitor.holds).toHaveLength(1);
    expect(inhibitor.held).toBe(1);
    vi.advanceTimersByTime(1_000);
    expect(inhibitor.held).toBe(0);
    expect(keepAwake.holding).toBe(false);
  });

  it('takes a dead inhibitor again after 5 s, doubling to 10 minutes', async () => {
    vi.useFakeTimers();
    const inhibitor = new FakeInhibitor();
    const keepAwake = new KeepAwake(inhibitor, () => {}, 60_000);
    keepAwake.want(true);
    const gaps: number[] = [];
    for (let attempt = 0; attempt < 10; attempt++) {
      inhibitor.holds.at(-1)?.end('exited with code 1');
      await vi.advanceTimersByTimeAsync(0);
      const before = inhibitor.holds.length;
      let waited = 0;
      while (inhibitor.holds.length === before) {
        await vi.advanceTimersByTimeAsync(1_000);
        waited += 1_000;
      }
      gaps.push(waited / 1000);
    }
    expect(gaps).toEqual([5, 10, 20, 40, 80, 160, 320, 600, 600, 600]);
    keepAwake.releaseNow();
  });

  it('runs caffeinate, systemd-inhibit or PowerShell tied to the daemon pid', () => {
    expect(inhibitorCommand('darwin', 42, false)).toMatchObject({
      command: 'sh',
      args: ['-c', 'echo && exec caffeinate -i -w "$0"', '42'],
    });
    expect(inhibitorCommand('linux', 42, false)?.args).toEqual(
      expect.arrayContaining(['--what=sleep', '--mode=block', '42']),
    );
    expect(inhibitorCommand('win32', 42, false)?.args.at(-1)).toContain('Wait-Process -Id 42');
    expect(inhibitorCommand('linux', 42, true)?.command).toBe('powershell.exe');
    expect(inhibitorCommand('freebsd', 42, false)).toBeNull();
  });
});

describe('maintenance on a running daemon', () => {
  const running: AgentDaemon[] = [];
  afterEach(async () => {
    for (const daemon of running.splice(0)) await daemon.stop();
  });

  class FakeProbes implements ResourceProbes {
    next: PressureSample = calm;
    async sample(): Promise<PressureSample> {
      return this.next;
    }
  }

  class CountingInhibitor implements SleepInhibitor {
    supported = true;
    taken = 0;
    released = 0;
    hold(): InhibitorHold {
      this.taken += 1;
      return { exited: new Promise(() => {}), release: () => (this.released += 1) };
    }
  }

  async function start(options: MaintenanceOptions = {}) {
    const probes = new FakeProbes();
    const inhibitor = new CountingInhibitor();
    const daemon = await startAgentDaemon({
      modules: [
        MaintenanceModule.forRoot({ probes, inhibitor, readEveryMs: 3_600_000, keepAwakeGraceMs: 50, ...options }),
      ],
    });
    running.push(daemon);
    return { daemon, probes, inhibitor, maintenance: daemon.app.get(MaintenanceService) };
  }

  const read = async (daemon: AgentDaemon): Promise<Maintenance> => (await api(daemon).get('/maintenance')).body.data;
  const stateOf = (daemon: AgentDaemon, id: string, state: string) =>
    until(
      async () => (await api(daemon).get(`/sessions/${id}`)).body.data.state,
      (value) => value === state,
      state,
    );

  it('reports a full disk with when it began, and sends it once', async () => {
    const { daemon, probes, maintenance } = await start();
    const socket = await listen(daemon);
    probes.next = { ...calm, diskFreeBytes: 2 * GiB };
    await maintenance.read();
    await maintenance.read();
    const data = await read(daemon);
    expect(data.resources).toMatchObject({
      disk: 'severe',
      disk_free_bytes: 2 * GiB,
      severe_since: { disk: expect.any(Number) },
    });
    await until(
      () => socket.events.filter((event) => event.event === 'maintenance.changed').length,
      (count) => count >= 1,
      'maintenance.changed',
    );
    expect(socket.events.filter((event) => event.event === 'maintenance.changed')).toHaveLength(1);
  });

  it('holds sleep off while a run works, releases it after the grace, and not at all when turned off', async () => {
    const { daemon, inhibitor } = await start();
    const id = daemon.createSession();
    const hold = gate();
    daemon.sdk.script({ wait: hold.promise }, { text: 'done' });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    await stateOf(daemon, id, 'working');
    await until(
      () => read(daemon),
      (data) => data.keep_awake.holding,
      'the hold',
    );
    expect((await read(daemon)).keep_awake).toEqual({ on: true, supported: true, holding: true });
    hold.open();
    await stateOf(daemon, id, 'idle');
    await until(
      () => read(daemon),
      (data) => !data.keep_awake.holding,
      'the release',
    );
    expect(inhibitor).toMatchObject({ taken: 1, released: 1 });

    expect((await api(daemon).patch('/settings', { keep_awake_while_agents_work: false })).status).toBe(200);
    daemon.sdk.script({ text: 'done' });
    const again = daemon.createSession();
    await api(daemon).post(`/sessions/${again}/messages`, { text: 'work' });
    await stateOf(daemon, again, 'idle');
    expect(inhibitor.taken).toBe(1);
    expect((await read(daemon)).keep_awake.on).toBe(false);
  });

  /** Leaves free pages in the file: rows written, then deleted. */
  function freePages(daemon: AgentDaemon): void {
    const store = daemon.app.get<Store>(STORE);
    const blob = JSON.stringify('x'.repeat(64 * 1024));
    store.write((tx) => {
      for (let at = 0; at < 64; at++)
        tx.run(sql`insert into settings (key, value) values (${`filler_${at}`}, ${blob})`);
    });
    store.write((tx) => tx.run(sql`delete from settings where key like 'filler_%'`));
    store.checkpoint();
  }

  it('offers a reclaim from the threshold, pauses the run going, rebuilds the file and plays the run again', async () => {
    const { daemon } = await start({ reclaimOfferBytes: 1024 * 1024 });
    expect((await read(daemon)).database.offered).toBe(false);
    expect((await api(daemon).post('/maintenance/reclaims')).status).toBe(409);
    freePages(daemon);
    const before = (await read(daemon)).database;
    expect(before).toMatchObject({ offered: true, reclaiming: false, last: null });
    expect(before.reclaimable_bytes).toBeGreaterThanOrEqual(1024 * 1024);

    const id = daemon.createSession();
    const working = gate();
    daemon.sdk.script({ wait: working.promise });
    await api(daemon).post(`/sessions/${id}/messages`, { text: 'work' });
    await stateOf(daemon, id, 'working');
    daemon.sdk.script({ text: 'carried on' });

    const started = await api(daemon).post('/maintenance/reclaims');
    expect(started.status).toBe(202);
    expect(started.body.data.database.reclaiming).toBe(true);
    const second = await api(daemon).post('/maintenance/reclaims');
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('invalid_state');
    const other = daemon.createSession();
    const held = await api(daemon).post(`/sessions/${other}/messages`, { text: 'hi' });
    expect(held.status).toBe(409);
    expect(held.body.error.message).toMatch(/being reclaimed/);

    const done = await until(
      () => read(daemon),
      (data) => data.database.last !== null,
      'the reclaim to end',
    );
    expect(done.database).toMatchObject({ reclaiming: false, offered: false, reclaimable_bytes: 0 });
    expect(done.database.last).toMatchObject({ error: null, before_bytes: before.bytes });
    expect(done.database.last?.after_bytes).toBeLessThan(before.bytes);
    await until(
      () => daemon.sdk.calls.at(-1)?.prompt ?? '',
      (prompt) => prompt.includes('Carry on from where you stopped'),
      'the paused run to play again',
    );
    working.open();
    await stateOf(daemon, id, 'idle');
  });
});
