import { afterEach, describe, expect, it } from 'vitest';
import { ConsoleTools } from '../src/agent/drivers/console-tools';
import type { DeviceFetch } from '../src/devices/device-sources';
import { DevicesModule } from '../src/devices/devices.module';
import {
  type CommandResult,
  type DeviceRunner,
  parseAdbDevices,
  parseAvds,
  parseSimctl,
  runtimeLabel,
  versionOf,
} from '../src/devices/local-devices';
import { KEYCHAIN, type Keychain } from '../src/keychain/keychain';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';

const SIMCTL = JSON.stringify({
  devices: {
    'com.apple.CoreSimulator.SimRuntime.iOS-18-2': [
      { udid: 'AAA-1', name: 'iPhone 16', state: 'Shutdown', isAvailable: true },
      { udid: 'AAA-2', name: 'iPhone 16 Pro', state: 'Booted', isAvailable: true },
      { udid: 'AAA-3', name: 'Gone', state: 'Shutdown', isAvailable: false },
    ],
  },
});

/** Answers each device command as a Mac with Xcode and the Android SDK would. */
class FakeRunner implements DeviceRunner {
  readonly ran: string[] = [];
  readonly started: string[] = [];
  answers = new Map<string, CommandResult>([
    ['xcodebuild -version', { code: 0, stdout: 'Xcode 16.2\nBuild version 16C5032a\n', stderr: '' }],
    ['adb version', { code: 0, stdout: 'Android Debug Bridge version 1.0.41\nVersion 35.0.2-12147458\n', stderr: '' }],
    ['emulator -version', { code: 0, stdout: 'Android emulator version 35.2.10.0 (build_id 1)\n', stderr: '' }],
    ['xcrun simctl list devices --json', { code: 0, stdout: SIMCTL, stderr: '' }],
    [
      'adb devices -l',
      {
        code: 0,
        stdout: 'List of devices attached\nemulator-5554  device product:sdk model:sdk_gphone64 device:emu64a\n',
        stderr: '',
      },
    ],
    ['adb -s emulator-5554 emu avd name', { code: 0, stdout: 'Pixel_8\nOK\n', stderr: '' }],
    ['emulator -list-avds', { code: 0, stdout: 'INFO | storage\nPixel_8\nPixel_Tablet\n', stderr: '' }],
  ]);

  async run(bin: string, args: string[]): Promise<CommandResult> {
    const line = [bin.split('/').at(-1), ...args].join(' ');
    this.ran.push(line);
    // The longest answer the line ends with: an SSH target's own answer wins over the local one.
    const key = [...this.answers.keys()].filter((one) => line.endsWith(one)).sort((a, b) => b.length - a.length)[0];
    return (key && this.answers.get(key)) || { code: 0, stdout: '', stderr: '' };
  }

  start(bin: string, args: string[]): void {
    this.started.push([bin.split('/').at(-1), ...args].join(' '));
  }
}

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(fetcher: DeviceFetch = async () => new Response('{}', { status: 500 })) {
  const runner = new FakeRunner();
  const calls: { url: string; init: RequestInit }[] = [];
  const daemon = await startAgentDaemon({
    modules: [
      DevicesModule.forRoot({
        runner,
        fetch: (url, init) => {
          calls.push({ url, init });
          return fetcher(url, init);
        },
      }),
    ],
  });
  running.push(daemon);
  return { daemon, runner, calls, keychain: daemon.app.get<Keychain>(KEYCHAIN) };
}

describe('reading the device tools', () => {
  it('lists the available simulators by runtime, skipping unavailable ones', () => {
    expect(parseSimctl(SIMCTL).map((one) => [one.id, one.runtime, one.state])).toEqual([
      ['AAA-1', 'iOS 18.2', 'shutdown'],
      ['AAA-2', 'iOS 18.2', 'booted'],
    ]);
    expect(parseSimctl('not json')).toEqual([]);
    expect(runtimeLabel('com.apple.CoreSimulator.SimRuntime.watchOS-11-0')).toBe('watchOS 11.0');
  });

  it('reads adb devices, AVD names and versions', () => {
    expect(parseAdbDevices('List of devices attached\nemulator-5554 offline\nR58M device model:Galaxy_S23\n')).toEqual([
      { serial: 'emulator-5554', model: null, online: false },
      { serial: 'R58M', model: 'Galaxy S23', online: true },
    ]);
    expect(parseAvds('INFO | x\nPixel_8\n\n')).toEqual(['Pixel_8']);
    expect(versionOf('Xcode 16.2\nBuild', 'Xcode ')).toBe('Xcode 16.2');
    expect(versionOf('nothing')).toBeNull();
  });
});

describe('Settings › Devices', () => {
  it('with the hub off lists the tools only; agent access needs the hub, and the hub off turns it off', async () => {
    const { daemon } = await start();
    const off = await api(daemon).get('/devices').expect(200);
    expect(off.body.data.setting).toEqual({ enabled: false, agent_access: false });
    expect(off.body.data.local.devices).toBeNull();
    expect(off.body.data.tools.map((tool: { version: string | null }) => tool.version)).toEqual(
      process.platform === 'darwin' ? ['Xcode 16.2', '35.0.2', '35.2.10.0'] : [null, '35.0.2', '35.2.10.0'],
    );

    await api(daemon).patch('/devices/settings', { agent_access: true }).expect(409);
    await api(daemon).patch('/devices/settings', { enabled: true }).expect(200);
    await api(daemon).patch('/devices/settings', { agent_access: true }).expect(200);
    const on = await api(daemon).get('/devices').expect(200);
    const names = on.body.data.local.devices.map((one: { name: string; state: string }) => `${one.name} ${one.state}`);
    expect(names).toEqual([
      ...(process.platform === 'darwin' ? ['iPhone 16 shutdown', 'iPhone 16 Pro booted'] : []),
      'Pixel_8 booted',
      'Pixel_Tablet shutdown',
    ]);

    const hubOff = await api(daemon).patch('/devices/settings', { enabled: false }).expect(200);
    expect(hubOff.body.data).toEqual({ enabled: false, agent_access: false });
  });

  it('boots an AVD in its emulator and stops a running emulator; an unknown device is not found', async () => {
    const { daemon, runner } = await start();
    await api(daemon).post('/devices/local/Pixel_Tablet/actions', { action: 'boot' }).expect(409);
    await api(daemon).patch('/devices/settings', { enabled: true }).expect(200);

    const booted = await api(daemon).post('/devices/local/Pixel_Tablet/actions', { action: 'boot' }).expect(200);
    expect(booted.body.data.state).toBe('booted');
    expect(runner.started).toContain('emulator -avd Pixel_Tablet');

    await api(daemon).post('/devices/local/emulator-5554/actions', { action: 'shutdown' }).expect(200);
    expect(runner.ran).toContain('adb -s emulator-5554 emu kill');

    await api(daemon).post('/devices/local/nope/actions', { action: 'boot' }).expect(404);
    await api(daemon).post('/devices/local/Pixel_8/actions', { action: 'restart' }).expect(400);
  });

  it.runIf(process.platform === 'darwin')('boots an iOS simulator and opens Simulator on it', async () => {
    const { daemon, runner } = await start();
    await api(daemon).patch('/devices/settings', { enabled: true }).expect(200);
    await api(daemon).post('/devices/local/AAA-1/actions', { action: 'boot' }).expect(200);
    expect(runner.ran).toContain('xcrun simctl boot AAA-1');
    expect(runner.started).toContain('open -a Simulator --args -CurrentDeviceUDID AAA-1');
  });

  it('checks a Mac over SSH with keys only, and lists its simulators under the source', async () => {
    const { daemon, runner } = await start();
    const added = await api(daemon)
      .post('/devices/sources', {
        source: { kind: 'ssh', label: 'Build Mac', target: 'ci@mac.example.com', port: 2222 },
      })
      .expect(201);
    expect(runner.ran).toContain(
      'ssh -o BatchMode=yes -o ConnectTimeout=8 -p 2222 -- ci@mac.example.com xcrun simctl list devices --json',
    );
    expect(added.body.data.check).toMatchObject({ ok: true, detail: 'Reached ci@mac.example.com: 2 simulators' });

    runner.answers.set('ci@mac.example.com xcrun simctl list devices --json', {
      code: 255,
      stdout: '',
      stderr: 'ssh: connect to host mac.example.com port 2222: Connection refused\n',
    });
    const checked = await api(daemon).post(`/devices/sources/${added.body.data.id}/check`).expect(200);
    expect(checked.body.data.check).toMatchObject({ ok: false });
    expect(checked.body.data.check.detail).toContain('Connection refused');

    await api(daemon)
      .post('/devices/sources', { source: { kind: 'ssh', label: 'Bad', target: '-oProxyCommand=evil' } })
      .expect(400);
  });

  it('keeps an Expo token in the Keychain, never sends it back, checks who it signs in as, and Remove deletes it', async () => {
    const { daemon, calls, keychain } = await start(
      async () => new Response(JSON.stringify({ data: { meActor: { __typename: 'User', username: 'ada' } } })),
    );
    const added = await api(daemon)
      .post('/devices/sources', {
        source: { kind: 'eas', label: 'Expo', max_session_minutes: 30, idle_minutes: 10 },
        token: 'expo-secret-token',
      })
      .expect(201);
    expect(added.body.data).toMatchObject({ has_token: true, check: { ok: true, detail: 'Signed in to Expo as ada' } });
    expect(JSON.stringify(added.body)).not.toContain('expo-secret-token');
    expect(calls[0]?.url).toBe('https://api.expo.dev/graphql');
    expect((calls[0]?.init.headers as Record<string, string> | undefined)?.authorization).toBe(
      'Bearer expo-secret-token',
    );
    const id = added.body.data.id as string;
    expect(await keychain.get(`device-source:${id}`)).toBe('expo-secret-token');

    const view = await api(daemon).get('/devices').expect(200);
    expect(JSON.stringify(view.body)).not.toContain('expo-secret-token');

    await api(daemon)
      .post('/devices/sources', { source: { kind: 'eas', label: 'Bad', max_session_minutes: 10, idle_minutes: 10 } })
      .expect(400);

    await api(daemon).delete(`/devices/sources/${id}`).expect(204);
    expect(await keychain.get(`device-source:${id}`)).toBeNull();
    expect((await api(daemon).get('/devices')).body.data.sources).toEqual([]);
  });

  it('says when a Simlock gateway refuses the token, and keeps the saved token on an edit without one', async () => {
    const { daemon, calls } = await start(async () => new Response('', { status: 401 }));
    const added = await api(daemon)
      .post('/devices/sources', {
        source: { kind: 'simlock', label: 'Pool', gateway_url: 'https://gateway.example.com:4700/' },
        token: 'simlock-token',
      })
      .expect(201);
    expect(calls[0]?.url).toBe('https://gateway.example.com:4700/v1/identity');
    expect(added.body.data.check).toMatchObject({ ok: false, detail: 'The Simlock gateway refused the agent token.' });

    const edited = await api(daemon)
      .put(`/devices/sources/${added.body.data.id}`, {
        source: { kind: 'simlock', label: 'Pool 2', gateway_url: 'https://gateway.example.com:4700' },
      })
      .expect(200);
    expect(edited.body.data).toMatchObject({ has_token: true, config: { label: 'Pool 2' } });
    expect((calls[1]?.init.headers as Record<string, string> | undefined)?.authorization).toBe('Bearer simlock-token');
    await api(daemon)
      .put(`/devices/sources/${added.body.data.id}`, { source: { kind: 'ssh', label: 'x', target: 'mac' } })
      .expect(409);
  });

  it('offers the agent the device tools only while the hub and agent access are both on', async () => {
    const { daemon } = await start();
    const tools = daemon.app.get(ConsoleTools);
    expect(tools.deviceTools?.offers()).toBe(false);
    await api(daemon).patch('/devices/settings', { enabled: true }).expect(200);
    expect(tools.deviceTools?.offers()).toBe(false);
    await api(daemon).patch('/devices/settings', { agent_access: true }).expect(200);
    expect(tools.deviceTools?.offers()).toBe(true);
    const listed = await tools.deviceTools?.devices();
    expect(listed?.some((one) => one.name === 'Pixel_Tablet')).toBe(true);
  });
});
