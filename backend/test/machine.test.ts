import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DiskAccess, StartAtLogin } from '@ops-console/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { DiskAccessGate } from '../src/machine/disk-access';
import { MachineModule } from '../src/machine/machine.module';
import { ServiceStartAtLogin, type StartAtLoginGate } from '../src/machine/start-at-login';
import { type AgentDaemon, api, startAgentDaemon } from './agent-fixtures';
import { tempDir } from './helpers';

const running: AgentDaemon[] = [];
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
});

async function start(options: Parameters<typeof MachineModule.forRoot>[0] = {}) {
  const daemon = await startAgentDaemon({ modules: [MachineModule.forRoot(options)] });
  running.push(daemon);
  return daemon;
}

/** Full Disk Access as the operator switches it on in System Settings; tests never open System Settings. */
class FakeDiskAccess implements DiskAccessGate {
  granted = false;
  opened = 0;

  async check(): Promise<DiskAccess> {
    return { granted: this.granted, app_path: '/Applications/Ops Console.app' };
  }

  async openSettings(): Promise<void> {
    this.opened += 1;
  }
}

/** launchd's agent as the operator switches it under App Background Activity; tests never open System Settings. */
class FakeStartAtLogin implements StartAtLoginGate {
  state: StartAtLogin = { on: false, dev_build: false, os: 'darwin' };
  opened = 0;

  async check(): Promise<StartAtLogin> {
    return this.state;
  }

  async openSettings(): Promise<void> {
    this.opened += 1;
  }

  async switchCommand(): Promise<string[] | null> {
    return null;
  }

  async turn(): Promise<void> {
    throw new Error('macOS switches it in Login Items');
  }
}

describe('what the daemon needs from this Mac', () => {
  it('reports Full Disk Access off, opens System Settings, and reports it on once switched on', async () => {
    const diskAccess = new FakeDiskAccess();
    const daemon = await start({ diskAccess });
    const before = await api(daemon).get('/terminals/disk-access');
    expect(before.status).toBe(200);
    expect(before.body.data).toEqual({ granted: false, app_path: '/Applications/Ops Console.app' });

    expect((await api(daemon).post('/terminals/disk-access/settings')).status).toBe(204);
    expect(diskAccess.opened).toBe(1);

    diskAccess.granted = true;
    const after = await api(daemon).get('/terminals/disk-access');
    expect(after.body.data).toEqual({ granted: true, app_path: '/Applications/Ops Console.app' });
  });

  it('reports Start at login off, opens Login Items, and reports it on once switched on', async () => {
    const startAtLogin = new FakeStartAtLogin();
    const daemon = await start({ startAtLogin });
    const before = await api(daemon).get('/terminals/start-at-login');
    expect(before.status).toBe(200);
    expect(before.body.data).toEqual({ on: false, dev_build: false, os: 'darwin' });

    expect((await api(daemon).post('/terminals/start-at-login/settings')).status).toBe(204);
    expect(startAtLogin.opened).toBe(1);

    startAtLogin.state = { on: true, dev_build: false, os: 'darwin' };
    const after = await api(daemon).get('/terminals/start-at-login');
    expect(after.body.data).toEqual({ on: true, dev_build: false, os: 'darwin' });
  });

  it('no longer serves a Run sandbox check', async () => {
    const daemon = await start();
    expect((await api(daemon).get('/terminals/run-sandbox')).status).toBe(404);
  });

  it('serves the Keychain wait and handover with no other module loaded', async () => {
    const daemon = await start();
    expect((await api(daemon).get('/terminals/keychain-wait')).body.data).toEqual({
      waiting: false,
      since: null,
      pending: 0,
    });
    expect((await api(daemon).get('/terminals/keychain-handover')).body.data).toEqual({
      refused: false,
      reason: null,
    });
  });

  it('turns Start at login off and on again on Linux through the systemd unit, logging each command first', async () => {
    const home = await tempDir('home-');
    await mkdir(path.join(home, '.config', 'systemd', 'user'), { recursive: true });
    await writeFile(path.join(home, '.config', 'systemd', 'user', 'ops-console.service'), '[Unit]\n');
    // The systemd user manager: `is-enabled` exits non-zero unless enabled; `enable` and `disable` switch it.
    let enabled = true;
    const startAtLogin = new ServiceStartAtLogin({
      platform: 'linux',
      home,
      run: async (file, args) => {
        if (file !== 'systemctl' || args[0] !== '--user' || args[2] !== 'ops-console.service') throw new Error(file);
        if (args[1] === 'is-enabled') {
          if (!enabled) throw new Error('disabled');
          return 'enabled\n';
        }
        enabled = args[1] === 'enable';
        return '';
      },
    });
    const daemon = await start({ startAtLogin });

    const off = await api(daemon).put('/terminals/start-at-login', { on: false });
    expect(off.status).toBe(200);
    expect(off.body.data).toEqual({ on: false, dev_build: false, os: 'linux' });
    const on = await api(daemon).put('/terminals/start-at-login', { on: true });
    expect(on.body.data).toEqual({ on: true, dev_build: false, os: 'linux' });

    const log = await api(daemon).get('/action-log');
    expect(log.body.data.map((row: { command: string; outcome: string }) => [row.command, row.outcome])).toEqual([
      ['systemctl --user enable ops-console.service', 'ok'],
      ['systemctl --user disable ops-console.service', 'ok'],
    ]);
  });

  it('refuses to switch it on macOS, where Login Items does, and checks what it is given', async () => {
    const daemon = await start({ startAtLogin: new FakeStartAtLogin() });
    const mac = await api(daemon).put('/terminals/start-at-login', { on: true });
    expect(mac.status).toBe(409);
    expect(mac.body.error.message).toBe('On macOS, switch Ops Console in Login Items');
    expect((await api(daemon).put('/terminals/start-at-login', { on: 'yes' })).status).toBe(400);
  });
});
