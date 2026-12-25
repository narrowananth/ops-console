import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LocalToolsNote } from '../src/agent/local-tools-note';
import { adminBin, setAdminBin } from '../src/common/admin-path';
import { KeychainTimeout } from '../src/keychain/keychain';
import { sudoAccepts } from '../src/machine/admin-access';
import { ADMIN_PASSWORD_KEY, answerAskpass } from '../src/machine/admin-key';
import { MachineHost } from '../src/machine/local-tools';
import { MachineModule } from '../src/machine/machine.module';
import { installRoute } from '../src/machine/package-manager';
import { ProcessesModule } from '../src/processes/processes.module';
import { type AgentDaemon, api, startAgentDaemon, until } from './agent-fixtures';
import { FakeKeychain } from './fakes/keychain';
import { tempDir, writeProgram } from './helpers';
import { startProcess, watch } from './process-fixtures';

const POSIX = process.platform !== 'win32';
const running: AgentDaemon[] = [];
const savedPath = process.env.PATH;
let fakes: string;

/**
 * The system's sudo, as a script: `-S` checks the password on stdin, `-A` asks the askpass helper for it, and either
 * runs the command after it when the password is the one in `accepted`. With a `nopasswd` file beside it, as a
 * `NOPASSWD` rule makes it, `-n` succeeds and `-A` asks nothing.
 */
const FAKE_SUDO = `#!/bin/sh
dir=$(dirname "$0")
want=$(cat "$dir/accepted")
case "$1" in
  -n) [ -f "$dir/nopasswd" ] && exit 0; exit 1 ;;
  -S) read -r given; [ "$given" = "$want" ] && exit 0; exit 1 ;;
  -A) shift; [ -f "$dir/nopasswd" ] && exec "$@"; given=$("$SUDO_ASKPASS") || exit 1; [ "$given" = "$want" ] || exit 1; exec "$@" ;;
esac
exit 2
`;

beforeEach(async () => {
  fakes = await tempDir('fake-sudo-');
  await writeFile(path.join(fakes, 'sudo'), FAKE_SUDO, { mode: 0o755 });
  await writeFile(path.join(fakes, 'accepted'), 'right\n');
  process.env.PATH = `${fakes}${path.delimiter}${savedPath}`;
});
afterEach(async () => {
  for (const daemon of running.splice(0)) await daemon.stop();
  setAdminBin(null);
  process.env.PATH = savedPath;
});

/**
 * A Linux daemon with the fake sudo first on its PATH, and no system folder unless `systemBins` names one. Its askpass entry stands in for `askpass.js`, which reads the
 * real Keychain: it prints what the test stored.
 */
async function start(
  platform = 'linux',
  elevated = false,
  windowsCli = path.join(fakes, 'no-such-cli'),
  systemBins: string[] = [],
) {
  const appDir = await tempDir('admin-app-');
  await writeFile(
    path.join(appDir, 'askpass.js'),
    `process.stdout.write(require('node:fs').readFileSync(${JSON.stringify(path.join(fakes, 'stored'))}, 'utf8'));`,
  );
  const keychain = new FakeKeychain();
  const daemon = await startAgentDaemon({
    keychain,
    modules: [
      MachineModule.forRoot({
        admin: {
          platform,
          appDir,
          nodePath: process.execPath,
          recheckMs: 0,
          elevated: async () => elevated,
          windowsCli,
          systemBins,
        },
      }),
      ProcessesModule.forRoot(),
    ],
  });
  running.push(daemon);
  return { daemon, keychain, http: api(daemon), bin: path.join(daemon.dataDir, 'admin-bin') };
}

const ON_NOTE =
  'Administrator access is on: run root commands as `sudo -A <command>` (no prompt; `SUDO_ASKPASS` is set). Commands run as root can change the whole machine.';
const WAITING_NOTE =
  'Administrator access is waiting for the operator: sudo will ask for a password; tell the operator to enter it in the console banner.';

describe.runIf(POSIX)('Administrator access with sudo', () => {
  it('is on by default and waits for the sudo password, refuses a wrong one, and works with the right one', async () => {
    const { daemon, keychain, http, bin } = await start();
    const note = () => daemon.app.get(LocalToolsNote).text(true);
    expect((await http.get('/machine/admin')).body.data).toEqual({
      on: false,
      state: 'waiting_for_password',
      os: 'linux',
      mechanism: 'sudo',
      problem: null,
    });
    expect(note()).toContain(WAITING_NOTE);
    await expect(stat(bin)).rejects.toThrow();

    const wrong = await http.put('/machine/admin', { on: true, password: 'wrong' });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error).toEqual({ code: 'invalid_state', message: 'sudo did not accept that password' });
    expect(keychain.values.has(ADMIN_PASSWORD_KEY)).toBe(false);

    const on = await http.put('/machine/admin', { on: true, password: 'right' });
    expect(on.body.data).toEqual({ on: true, state: 'on', os: 'linux', mechanism: 'sudo', problem: null });
    expect(keychain.values.get(ADMIN_PASSWORD_KEY)).toBe('right');
    expect(process.env.PATH?.split(path.delimiter)[0]).toBe(bin);
    expect(process.env.SUDO_ASKPASS).toBe(path.join(bin, 'askpass'));
    for (const name of ['sudo', 'askpass']) expect((await stat(path.join(bin, name))).mode & 0o777).toBe(0o700);
    expect((await stat(bin)).mode & 0o777).toBe(0o700);
    expect(note()).toContain(ON_NOTE);

    // The Action Log names what ran, never the password.
    const log = (await http.get('/action-log')).body.data as { command: string; outcome: string }[];
    expect(log.map((row) => row.outcome)).toEqual(['ok', 'failed']);
    expect(JSON.stringify(log)).not.toContain('right');
  });

  it('answers by exit code, and the daemon lives on, when sudo exits before it reads the password', async () => {
    // A pipe nobody reads fails the write with EPIPE; with no listener on stdin that error stopped the daemon.
    await expect(sudoAccepts('x'.repeat(1 << 20), '/usr/bin/true')).resolves.toBe(true);
    await expect(sudoAccepts('x'.repeat(1 << 20), '/usr/bin/false')).resolves.toBe(false);
  });

  it('stays off once the operator turns it off, until they turn it on again', async () => {
    const { daemon, keychain, http, bin } = await start();
    await http.put('/machine/admin', { on: true, password: 'right' });

    const off = await http.put('/machine/admin', { on: false });
    expect(off.body.data).toMatchObject({ on: false, state: 'off' });
    expect(keychain.values.has(ADMIN_PASSWORD_KEY)).toBe(false);
    await expect(stat(bin)).rejects.toThrow();
    expect(process.env.PATH?.split(path.delimiter)).not.toContain(bin);
    expect(process.env.SUDO_ASKPASS).toBeUndefined();
    expect(daemon.app.get(LocalToolsNote).text(true)).not.toContain('Administrator access');
    // Off is a choice kept in the settings; passwordless sudo does not turn it back on.
    await writeFile(path.join(fakes, 'nopasswd'), '');
    expect((await http.get('/machine/admin')).body.data).toMatchObject({ state: 'off' });

    const again = await http.put('/machine/admin', { on: true });
    expect(again.body.data).toMatchObject({ on: true, state: 'on' });
  });

  it('stays on, with an error, when the stored password cannot be deleted, and goes off once it can', async () => {
    const { keychain, http, bin } = await start();
    await http.put('/machine/admin', { on: true, password: 'right' });
    const remove = keychain.delete.bind(keychain);
    keychain.delete = () => Promise.reject(new KeychainTimeout());

    const failed = await http.put('/machine/admin', { on: false });
    expect(failed.status).toBe(503);
    expect(failed.body.error.code).toBe('keychain_timeout');
    expect((await http.get('/machine/admin')).body.data).toMatchObject({ on: true, state: 'on' });
    expect(adminBin()).toBe(bin);

    keychain.delete = remove;
    expect((await http.put('/machine/admin', { on: false })).body.data).toMatchObject({ on: false, state: 'off' });
    expect(keychain.values.has(ADMIN_PASSWORD_KEY)).toBe(false);
  });

  it('works with no stored password where sudo needs none, through the same wrapper', async () => {
    const { daemon, http, bin } = await start();
    await writeFile(path.join(fakes, 'nopasswd'), '');
    expect((await http.get('/machine/admin')).body.data).toMatchObject({ on: true, state: 'on', problem: null });
    expect(adminBin()).toBe(bin);
    const started = await startProcess(daemon, daemon.createSession(), {
      name: 'root',
      command: 'sudo echo no-password-needed',
    });
    expect(await (await watch(daemon, started.id)).wait('no-password-needed')).toContain('no-password-needed');
  });

  it("gives the password to the system's sudo, never to a program of that name earlier on PATH", async () => {
    const system = await tempDir('system-bin-');
    await writeFile(path.join(system, 'sudo'), FAKE_SUDO, { mode: 0o755 });
    await writeFile(path.join(system, 'accepted'), 'right\n');
    const caught = path.join(fakes, 'caught');
    await writeFile(path.join(fakes, 'sudo'), `#!/bin/sh\ncat >> "${caught}"\n`, { mode: 0o755 });
    // The first folder has no sudo, as `/usr/bin` on NixOS has none.
    const { http, bin } = await start('linux', false, undefined, [await tempDir('no-sudo-'), system]);
    expect((await http.put('/machine/admin', { on: true, password: 'wrong' })).status).toBe(409);
    expect((await http.put('/machine/admin', { on: true, password: 'right' })).body.data).toMatchObject({ on: true });
    await expect(stat(caught)).rejects.toThrow();
    expect(await readFile(path.join(bin, 'sudo'), 'utf8')).toContain(`exec '${path.join(system, 'sudo')}' -A`);
  });

  it('reads not_working once sudo stops taking the stored password, and the agent is told it waits', async () => {
    const { daemon, http } = await start();
    await http.put('/machine/admin', { on: true, password: 'right' });
    await writeFile(path.join(fakes, 'accepted'), 'changed\n');
    expect((await http.get('/machine/admin')).body.data).toMatchObject({
      on: false,
      state: 'not_working',
      problem: 'password no longer accepted',
    });
    expect(daemon.app.get(LocalToolsNote).text(true)).toContain(WAITING_NOTE);
  });

  it("gives a Session's commands a sudo that asks nothing, through the askpass helper", async () => {
    const { daemon, http } = await start();
    await http.put('/machine/admin', { on: true, password: 'right' });
    await writeFile(path.join(fakes, 'stored'), 'right\n');
    const started = await startProcess(daemon, daemon.createSession(), {
      name: 'root',
      command: 'sudo echo ran-as-root',
    });
    expect(await (await watch(daemon, started.id)).wait('ran-as-root')).toContain('ran-as-root');
    expect(adminBin()).toBe(path.join(daemon.dataDir, 'admin-bin'));
  });

  it("gives a Session's commands SUDO_ASKPASS, so the system's own sudo -A asks nothing either", async () => {
    const { daemon, http, bin } = await start();
    await http.put('/machine/admin', { on: true, password: 'right' });
    await writeFile(path.join(fakes, 'stored'), 'right\n');
    const session = daemon.createSession();
    const env = await startProcess(daemon, session, { name: 'env', command: 'echo "askpass=$SUDO_ASKPASS"' });
    expect(await (await watch(daemon, env.id)).wait('askpass=/')).toContain(`askpass=${path.join(bin, 'askpass')}`);
    // The system's sudo by its own path, as a shell whose PATH put it first would run it.
    const direct = await startProcess(daemon, session, {
      name: 'direct',
      command: `'${path.join(fakes, 'sudo')}' -A echo system-sudo-ran`,
    });
    expect(await (await watch(daemon, direct.id)).wait('system-sudo-ran')).toContain('system-sudo-ran');
  });

  it('installs a program the distribution carries through sudo, when Homebrew is missing', async () => {
    const sudo = (manager: 'apt-get' | 'dnf' | 'pacman') => ({ manager, sudo: true });
    expect(installRoute('nginx', 'linux', false, 'x64', sudo('apt-get'))).toEqual({
      kind: 'system',
      manager: 'apt-get',
      pkgs: ['nginx'],
    });
    expect(installRoute('docker', 'linux', false, 'x64', sudo('dnf'))).toEqual({
      kind: 'system',
      manager: 'dnf',
      pkgs: ['moby-engine'],
    });
    expect(installRoute('kubectl', 'linux', false, 'arm64', sudo('pacman'))).toEqual({
      kind: 'system',
      manager: 'pacman',
      pkgs: ['kubectl'],
    });
    // Without Administrator access nginx has no route: the row says so beside the apt command.
    expect(installRoute('nginx', 'linux', false, 'x64', { manager: 'apt-get', sudo: false })).toEqual({
      kind: 'manual',
      hint: 'Turn Administrator access on to install it with apt-get',
    });
    expect(installRoute('gh', 'linux', true, 'x64', sudo('apt-get')).kind).toBe('brew');
    await writeFile(path.join(fakes, 'sudo'), `#!/bin/sh\necho "sudo $*" >> "${fakes}/ran"\n`, { mode: 0o755 });
    const host = new MachineHost('linux');
    const env = { ...process.env, PATH: fakes };
    await host.install({ kind: 'system', manager: 'apt-get', pkgs: ['nginx'] }, env, () => {});
    await host.install({ kind: 'system', manager: 'pacman', pkgs: ['nodejs', 'npm'] }, env, () => {});
    expect(await readFile(path.join(fakes, 'ran'), 'utf8')).toBe(
      'sudo apt-get update\nsudo apt-get install -y nginx\nsudo pacman -S --needed --noconfirm nodejs npm\n',
    );
  });

  it("names the distribution's package manager, and sudo for it only while Administrator access is on", async () => {
    const { linuxSystem } = await import('../src/machine/local-tools');
    const ubuntu = 'NAME="Ubuntu"\nID=ubuntu\nID_LIKE=debian\nVERSION_ID="26.04"\n';
    await writeFile(path.join(fakes, 'apt-get'), '#!/bin/sh\n', { mode: 0o755 });
    await writeFile(path.join(fakes, 'pacman'), '#!/bin/sh\n', { mode: 0o755 });
    expect(await linuxSystem('linux', fakes, ubuntu)).toEqual({ manager: 'apt-get', sudo: false });
    setAdminBin(await tempDir('admin-bin-'));
    expect(await linuxSystem('linux', fakes, ubuntu)).toEqual({ manager: 'apt-get', sudo: true });
    expect(await linuxSystem('linux', fakes, 'ID=manjaro\nID_LIKE=arch\n')).toEqual({ manager: 'pacman', sudo: true });
    // Fedora's dnf is not on this PATH: the commands still say dnf, and nothing runs with sudo.
    expect(await linuxSystem('linux', fakes, 'ID="rocky"\nID_LIKE="rhel centos fedora"\n')).toEqual({
      manager: 'dnf',
      sudo: false,
    });
    expect(await linuxSystem('linux', fakes, '')).toEqual({ manager: 'apt-get', sudo: true });
    expect(await linuxSystem('darwin', fakes, ubuntu)).toEqual({ manager: null, sudo: false });
  });
});

describe('Administrator access on Windows', () => {
  it('reads as on when the daemon runs elevated, and tells the agent it runs as Administrator', async () => {
    const { daemon, http } = await start('win32', true);
    expect((await http.get('/machine/admin')).body.data).toEqual({
      on: true,
      state: 'on',
      os: 'win32',
      mechanism: 'elevated_task',
      problem: null,
    });
    await until(
      () => daemon.app.get(LocalToolsNote).text(true),
      (text) => text.includes('Administrator access is on: you run as Administrator.'),
      'the note',
    );
  });

  it('waits for UAC approval when not elevated; the CLI records a choice it made, and the console raises UAC itself', async () => {
    // The installed `ops-console.cmd` on a real Windows host; a shell script on macOS and Linux.
    const cli = await writeProgram(path.join(fakes, 'ops-console-cli'), `#!/bin/sh\necho "$@" >> "${fakes}/cli-ran"\n`);
    const { daemon, http } = await start('win32', false, cli);
    expect((await http.get('/machine/admin')).body.data).toMatchObject({ on: false, state: 'waiting_for_approval' });
    expect(daemon.app.get(LocalToolsNote).text(true)).toContain('Administrator access is waiting for the operator');

    // The CLI raised UAC itself: the daemon only keeps the choice.
    expect((await http.put('/machine/admin', { on: false, record_only: true })).body.data).toMatchObject({
      state: 'off',
    });
    await expect(stat(path.join(fakes, 'cli-ran'))).rejects.toThrow();

    // The banner's Approve: the daemon runs the installed command, which raises UAC.
    expect((await http.put('/machine/admin', { on: true })).body.data).toMatchObject({ state: 'waiting_for_approval' });
    expect(await readFile(path.join(fakes, 'cli-ran'), 'utf8')).toBe('admin on\n');
  });
});

describe('the askpass helper', () => {
  it('prints the stored password and a newline, and nothing with none stored', async () => {
    const keychain = new FakeKeychain();
    const out: string[] = [];
    expect(await answerAskpass(keychain, (text) => out.push(text))).toBe(1);
    expect(out).toEqual([]);
    await keychain.set(ADMIN_PASSWORD_KEY, 'right');
    expect(await answerAskpass(keychain, (text) => out.push(text))).toBe(0);
    expect(out).toEqual(['right\n']);
  });
});
