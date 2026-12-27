import { EventEmitter } from 'node:events';
import {
  type DesktopUpdateState,
  parsePolicyDocument,
  ReleaseChannel,
  UNMANAGED_UPDATE_POLICY,
  UpdateMode,
  type UpdatePolicy,
  updatePolicyOf,
} from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import {
  CHECK_EVERY_MS,
  DesktopUpdates,
  DOWNLOAD_RETRY_MS,
  type DownloadRecord,
  FIRST_CHECK_MS,
  INSTALL_APPLY_GRACE_MS,
  type InstallRecord,
  METERED_PAUSE,
  quitAndInstall,
  RETRY_CHECK_MS,
  type UpdateEnvironment,
  updateBlocker,
  WAKE_CHECK_MS,
} from '../src/updates';

const packaged: UpdateEnvironment = {
  packaged: true,
  platform: 'darwin',
  disabledByEnv: false,
  appImage: undefined,
  deb: false,
  signed: true,
  policy: UNMANAGED_UPDATE_POLICY,
};

const managed = (updates: object): UpdatePolicy =>
  updatePolicyOf({
    source: '/p.json',
    document: parsePolicyDocument({ schemaVersion: 1, organization: 'Example Corp', limits: { updates } }, '/p.json'),
  });

describe('whether the desktop app can update itself', () => {
  it('can as a signed macOS build, a Windows build, a Linux AppImage or an installed deb', () => {
    expect(updateBlocker(packaged)).toBeNull();
    expect(updateBlocker({ ...packaged, platform: 'win32', signed: false })).toBeNull();
    expect(updateBlocker({ ...packaged, platform: 'linux', appImage: '/home/ada/Ops.AppImage' })).toBeNull();
    expect(updateBlocker({ ...packaged, platform: 'linux', deb: true })).toBeNull();
  });

  it('cannot with the policy off, as a development run, turned off, unpacked on Linux or unsigned on macOS', () => {
    expect(updateBlocker({ ...packaged, policy: managed({ mode: 'off' }), packaged: false })).toBe(
      'Example Corp manages Ops Console updates.',
    );
    expect(updateBlocker({ ...packaged, packaged: false })).toMatch(/development run/);
    expect(updateBlocker({ ...packaged, disabledByEnv: true })).toMatch(/OPS_CONSOLE_DISABLE_AUTO_UPDATE/);
    expect(updateBlocker({ ...packaged, platform: 'linux' })).toMatch(/AppImage/);
    expect(updateBlocker({ ...packaged, signed: false })).toMatch(/not signed/);
  });
});

/** A clock whose timers run when the test moves time on. */
function harness(
  options: { offer?: string | null; version?: string; policy?: UpdatePolicy; channel?: ReleaseChannel } = {},
) {
  let now = 1_000_000;
  const timers: { at: number; run: () => void; id: number }[] = [];
  let nextId = 0;
  const states: DesktopUpdateState[] = [];
  const calls: string[] = [];
  let offer: string | null = options.offer === undefined ? '2.3.0' : options.offer;
  let checkFails = false;
  let downloadFails = false;
  let metered = false;
  let channel = options.channel ?? ReleaseChannel.Stable;
  let install: InstallRecord | null = null;
  let download: DownloadRecord | null = null;
  const updates = new DesktopUpdates({
    updater: {
      configure: (o) =>
        calls.push(`configure ${o.channel} downgrade=${o.allowDowngrade} feed=${o.feedUrl ?? 'github'}`),
      check: async () => {
        calls.push('check');
        if (checkFails) throw new Error('network down');
        return offer === null ? null : { version: offer, notes: '- fix' };
      },
      download: async (progress) => {
        calls.push('download');
        for (const percent of [3, 12, 18, 55, 100]) progress(percent);
        if (downloadFails) throw new Error('stalled');
      },
      install: () => calls.push('install'),
    },
    version: options.version ?? '2.2.0',
    blocker: null,
    policy: options.policy ?? UNMANAGED_UPDATE_POLICY,
    channel: { get: () => channel, set: (c) => (channel = c) },
    records: {
      install: { read: () => install, write: (r) => (install = r) },
      download: { read: () => download, write: (r) => (download = r) },
    },
    now: () => now,
    setTimer: (run, ms) => {
      const id = nextId++;
      timers.push({ at: now + ms, run, id });
      return id;
    },
    clearTimer: (id) => {
      const index = timers.findIndex((timer) => timer.id === id);
      if (index >= 0) timers.splice(index, 1);
    },
    metered: async () => metered,
    onState: (state) => states.push(state),
    log: () => undefined,
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return {
    updates,
    states,
    calls,
    async advance(ms: number) {
      now += ms;
      for (const timer of timers.filter((one) => one.at <= now)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.run();
      }
      await settle();
      await settle();
    },
    settle,
    set offer(value: string | null) {
      offer = value;
    },
    set checkFails(value: boolean) {
      checkFails = value;
    },
    set downloadFails(value: boolean) {
      downloadFails = value;
    },
    set metered(value: boolean) {
      metered = value;
    },
    get install() {
      return install;
    },
    set install(value: InstallRecord | null) {
      install = value;
    },
    get download() {
      return download;
    },
    get channel() {
      return channel;
    },
  };
}

describe('Restart on a downloaded build', () => {
  it('throws what electron-updater reports as an event, and nothing when the install went well', () => {
    const cancelled = new EventEmitter() as EventEmitter & { quitAndInstall(): void };
    cancelled.quitAndInstall = () => cancelled.emit('error', new Error('Command pkexec exited with code 126'));
    expect(() => quitAndInstall(cancelled)).toThrow('Command pkexec exited with code 126');
    const fine = Object.assign(new EventEmitter(), { quitAndInstall: () => {} });
    expect(() => quitAndInstall(fine)).not.toThrow();
  });
});

describe('the Desktop app updates', () => {
  it('checks 15 seconds after launch and every hour, and downloads a newer build in the background', async () => {
    const h = harness();
    h.updates.start();
    await h.advance(FIRST_CHECK_MS - 1);
    expect(h.calls.filter((c) => c === 'check')).toHaveLength(0);
    await h.advance(1);
    expect(h.calls).toContain('download');
    expect(h.updates.current()).toMatchObject({
      status: 'downloaded',
      available_version: '2.3.0',
      release_notes: '- fix',
    });
    // Progress goes out in 10% steps.
    expect(h.states.map((s) => s.progress).filter((p) => p !== null && p > 0)).toEqual([10, 50, 100, 100]);
    await h.advance(CHECK_EVERY_MS);
    expect(h.calls.filter((c) => c === 'check')).toHaveLength(2);
  });

  it('on a metered connection a background check finds the update but leaves the download to the operator', async () => {
    const h = harness();
    h.metered = true;
    h.updates.start();
    await h.advance(FIRST_CHECK_MS);
    expect(h.calls).not.toContain('download');
    expect(h.updates.current()).toMatchObject({
      status: 'available',
      available_version: '2.3.0',
      error: METERED_PAUSE,
    });
    await h.updates.download(true);
    expect(h.updates.current()).toMatchObject({ status: 'downloaded', error: null });
  });

  it('downloads at once when the operator checks, metered or not', async () => {
    const h = harness();
    h.metered = true;
    await h.updates.check(true);
    await h.settle();
    expect(h.calls).toContain('download');
  });

  it('tries a failed check once more after two minutes, and checks 15 seconds after the machine wakes', async () => {
    const h = harness({ offer: null });
    h.checkFails = true;
    h.updates.start();
    await h.advance(FIRST_CHECK_MS);
    expect(h.updates.current()).toMatchObject({ status: 'error', error: 'network down', error_context: 'check' });
    h.checkFails = false;
    await h.advance(RETRY_CHECK_MS);
    expect(h.updates.current().status).toBe('up_to_date');
    h.updates.wake();
    await h.advance(WAKE_CHECK_MS);
    expect(h.calls.filter((c) => c === 'check')).toHaveLength(3);
  });

  it('retries a failed background download a day later, then only when the operator asks', async () => {
    const h = harness();
    h.downloadFails = true;
    await h.updates.check(false);
    await h.settle();
    expect(h.updates.current()).toMatchObject({ status: 'available', error_context: 'download' });
    expect(h.download?.retry_at).not.toBeNull();
    await h.updates.check(false);
    await h.settle();
    expect(h.calls.filter((c) => c === 'download')).toHaveLength(1);
    await h.advance(DOWNLOAD_RETRY_MS);
    await h.updates.check(false);
    await h.settle();
    expect(h.calls.filter((c) => c === 'download')).toHaveLength(2);
    expect(h.download?.retry_at).toBeNull();
    await h.advance(DOWNLOAD_RETRY_MS * 2);
    await h.updates.check(false);
    await h.settle();
    expect(h.calls.filter((c) => c === 'download')).toHaveLength(2);
    h.downloadFails = false;
    await h.updates.download(true);
    expect(h.updates.current().status).toBe('downloaded');
  });

  it('installs on Restart and says on the next launch, after five minutes, that an install did not take', async () => {
    const h = harness();
    await h.updates.check(true);
    await h.settle();
    h.updates.install();
    expect(h.calls.at(-1)).toBe('install');
    expect(h.install).toMatchObject({ from: '2.2.0', to: '2.3.0' });

    const again = harness();
    again.install = { from: '2.2.0', to: '2.3.0', started_at: 1_000_000 - 60_000 };
    again.updates.start();
    expect(again.updates.current().not_applied_version).toBeNull();
    await again.advance(INSTALL_APPLY_GRACE_MS);
    expect(again.updates.current().not_applied_version).toBe('2.3.0');

    const applied = harness({ version: '2.3.0' });
    applied.install = { from: '2.2.0', to: '2.3.0', started_at: 0 };
    applied.updates.start();
    expect(applied.install).toBeNull();
  });

  it('moves to Nightly with a check at once, and back to Stable through a guarded downgrade', async () => {
    const h = harness({ offer: '2.2.1-nightly.20261221.4' });
    await h.updates.setChannel(ReleaseChannel.Nightly);
    expect(h.channel).toBe(ReleaseChannel.Nightly);
    expect(h.calls).toContain('configure nightly downgrade=true feed=github');
    const nightly = harness({ version: '2.2.1-nightly.20261221.4', offer: '2.2.0', channel: ReleaseChannel.Nightly });
    const state = await nightly.updates.setChannel(ReleaseChannel.Stable);
    expect(nightly.calls).toContain('configure stable downgrade=true feed=github');
    expect(state.available_version).toBe('2.2.0');
  });

  it("refuses Nightly when the policy keeps the machine on Stable, and reads the policy's mirror", async () => {
    const policy = managed({ mode: 'auto', allowNightly: false, feedUrl: 'https://updates.example.com/oc' });
    const h = harness({ policy });
    await expect(h.updates.setChannel(ReleaseChannel.Nightly)).rejects.toThrow(
      'Example Corp manages Ops Console updates. Only stable releases can be installed. The nightly track is not available.',
    );
    h.updates.start();
    expect(h.calls[0]).toBe('configure stable downgrade=false feed=https://updates.example.com/oc');
    expect(h.updates.current()).toMatchObject({
      allow_nightly: false,
      managed: 'Example Corp manages Ops Console updates.',
    });
    expect(managed({ mode: 'off' }).mode).toBe(UpdateMode.Off);
  });
});
