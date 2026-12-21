import { describe, expect, it } from 'vitest';
import { type UpdateEnvironment, updateBlocker, updateFlow } from '../src/updates';

const packaged: UpdateEnvironment = {
  packaged: true,
  platform: 'darwin',
  disabledByEnv: false,
  appImage: undefined,
  signed: true,
};

describe('whether the desktop app can update itself', () => {
  it('can as a signed macOS build, a Windows build or a Linux AppImage', () => {
    expect(updateBlocker(packaged)).toBeNull();
    expect(updateBlocker({ ...packaged, platform: 'win32', signed: false })).toBeNull();
    expect(updateBlocker({ ...packaged, platform: 'linux', appImage: '/home/ada/Ops.AppImage' })).toBeNull();
  });

  it('cannot as a development run, with updates turned off, unpacked on Linux or unsigned on macOS', () => {
    expect(updateBlocker({ ...packaged, packaged: false })).toMatch(/development run/);
    expect(updateBlocker({ ...packaged, disabledByEnv: true })).toMatch(/OPS_CONSOLE_DISABLE_AUTO_UPDATE/);
    expect(updateBlocker({ ...packaged, platform: 'linux' })).toMatch(/AppImage/);
    expect(updateBlocker({ ...packaged, signed: false })).toMatch(/not signed/);
  });
});

/** An updater offering `latest` (or nothing), and a dialog that presses the buttons named in `presses`, in order. */
function harness(latest: string | null, presses: string[], blocker: string | null = null) {
  const asked: string[] = [];
  const done: string[] = [];
  const flow = updateFlow(blocker, {
    updater: {
      checkForUpdates: async () => ({ isUpdateAvailable: latest !== null, updateInfo: { version: latest ?? '2.2.0' } }),
      downloadUpdate: async () => done.push('download'),
      quitAndInstall: () => done.push('install'),
    },
    ask: async (message, _detail, buttons) => {
      asked.push(message);
      const press = presses.shift() ?? buttons[buttons.length - 1];
      return buttons.indexOf(press as string);
    },
    openReleases: () => done.push('releases'),
    currentVersion: '2.2.0',
    log: () => undefined,
  });
  return { flow, asked, done };
}

describe('the update flow', () => {
  it('asks before it downloads and again before it restarts into the new version', async () => {
    const { flow, asked, done } = harness('2.3.0', ['Download', 'Restart']);
    await flow.check(false);
    expect(asked).toEqual(['Ops Console 2.3.0 is available', 'Ops Console 2.3.0 is ready']);
    expect(done).toEqual(['download', 'install']);
  });

  it('does not ask again in the background about a version the operator put off, but does when they check', async () => {
    const { flow, asked } = harness('2.3.0', ['Later']);
    await flow.check(false);
    await flow.check(false);
    expect(asked).toEqual(['Ops Console 2.3.0 is available']);
    await flow.check(true);
    expect(asked).toHaveLength(2);
  });

  it('says so when the operator checks and nothing is newer; a background check stays quiet', async () => {
    const { flow, asked } = harness(null, []);
    await flow.check(false);
    expect(asked).toEqual([]);
    await flow.check(true);
    expect(asked).toEqual(["You're up to date"]);
  });

  it('tells the operator why a copy cannot update and offers the releases page, without checking', async () => {
    const { flow, asked, done } = harness('2.3.0', ['Open Releases'], 'This build is not signed.');
    await flow.check(false);
    expect(asked).toEqual([]);
    await flow.check(true);
    expect(asked).toEqual(['Ops Console cannot update itself here']);
    expect(done).toEqual(['releases']);
  });
});
