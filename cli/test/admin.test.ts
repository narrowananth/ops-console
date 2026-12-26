import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { type AdminStateName, cli, cliOnTerminal, fakeAdminDaemon, RIGHT } from './admin-daemon';

const daemons: { close(): Promise<unknown> }[] = [];
afterEach(async () => {
  for (const daemon of daemons.splice(0)) await daemon.close();
});
const started = async (state?: AdminStateName) => {
  const daemon = await fakeAdminDaemon(state);
  daemons.push(daemon);
  return daemon;
};

// macOS and Linux keep a sudo password; Windows elevates its task instead (task-scheduler.test.ts).
describe.skipIf(process.platform === 'win32')('ops-console admin', () => {
  /** The daemon crashed: its pid is a program's that ended, and what answers on its port is not the daemon. */
  const crash = async (dataDir: string) => {
    const pid = spawnSync(process.execPath, ['-e', '']).pid;
    const file = path.join(dataDir, 'runtime.json');
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), pid }));
    await writeFile(path.join(dataDir, 'daemon.lock'), `${pid}\n`);
  };

  it('turns it on with the password piped to --password-stdin, sending it without the line break', async () => {
    const daemon = await started();

    const result = await cli(daemon.dataDir, ['admin', 'on', '--password-stdin'], `${RIGHT}\n`);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('Administrator access is on');
    expect(result.stdout).not.toContain(RIGHT);
    expect(daemon.state).toMatchObject({ state: 'on', passwords: [RIGHT] });
  });

  it('says sudo did not accept a wrong password, exits 1 and leaves it off', async () => {
    const daemon = await started();

    const result = await cli(daemon.dataDir, ['admin', 'on', '--password-stdin'], 'wrong\n');

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('sudo did not accept that password');
    expect(daemon.state.state).toBe('waiting_for_password');
  });

  it('takes no password when the daemon crashed and another program answers on its port', async () => {
    const daemon = await started();
    await crash(daemon.dataDir);

    const result = await cli(daemon.dataDir, ['admin', 'on', '--password-stdin'], `${RIGHT}\n`);

    expect(result.code).toBe(1);
    // It takes the crashed daemon as gone and starts one, which this test's empty HOME has no program for.
    expect(result.stderr).toMatch(/The daemon did not answer|systemctl --user could not start/);
    expect(daemon.state).toMatchObject({ requests: 0, passwords: [] });
  });

  it('sends the password nowhere when the daemon ends while it is asked for', async () => {
    const daemon = await started();

    const result = await cli(daemon.dataDir, ['admin', 'on', '--password-stdin'], async () => {
      await expect.poll(() => daemon.state.requests, { timeout: 10_000 }).toBeGreaterThan(0);
      await crash(daemon.dataDir);
      return `${RIGHT}\n`;
    });

    expect(result.code).toBe(1);
    expect(result.stderr).toBe(
      'The daemon stopped, so your password was not sent. Run ops-console admin on to try again.\n',
    );
    expect(daemon.state.passwords).toEqual([]);
  });

  it('start sends the password nowhere when the daemon ends while it is asked for', async () => {
    const daemon = await started('waiting_for_password');

    const typing = cliOnTerminal(daemon.dataDir, ['start'], `${RIGHT}\r`);
    await expect.poll(() => daemon.state.reads, { timeout: 10_000, interval: 20 }).toBeGreaterThan(0);
    await crash(daemon.dataDir);
    const result = await typing;

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('your password was not sent');
    expect(daemon.state.passwords).toEqual([]);
  });

  it('open gives no signed-in link when the daemon ends while the password is asked for', async () => {
    const daemon = await started('waiting_for_password');

    // No such browser, so a link that is still given opens no window.
    const typing = cliOnTerminal(daemon.dataDir, ['open', 'No Such Browser'], `${RIGHT}\r`);
    await expect.poll(() => daemon.state.reads, { timeout: 10_000, interval: 20 }).toBeGreaterThan(0);
    await crash(daemon.dataDir);
    const result = await typing;

    expect(result.stdout).toContain('The daemon is not running');
    expect(result.stdout).not.toContain('t0ken');
    expect(daemon.state.passwords).toEqual([]);
  });

  // Linux reads the start time from /proc, so a `ps` of the test's own changes nothing there.
  it.skipIf(process.platform === 'linux')(
    "sends the password nowhere when another program has the daemon's pid by then",
    async () => {
      const daemon = await started();
      const startedAt = new Date(Math.floor(Date.now() / 1000) * 1000);
      await writeFile(path.join(daemon.dataDir, 'daemon.lock'), `${process.pid}\n${startedAt.getTime()}\n`);
      const says = path.join(daemon.dataDir, 'started');
      await writeFile(says, startedAt.toString());
      await writeFile(path.join(daemon.dataDir, 'ps'), `#!/bin/sh\n/bin/cat '${says}'\n`, { mode: 0o755 });

      const result = await cli(
        daemon.dataDir,
        ['admin', 'on', '--password-stdin'],
        async () => {
          await expect.poll(() => daemon.state.requests, { timeout: 10_000 }).toBeGreaterThan(0);
          await writeFile(says, new Date(startedAt.getTime() + 3_600_000).toString());
          return `${RIGHT}\n`;
        },
        { PATH: daemon.dataDir },
      );

      expect(result.code).toBe(1);
      expect(result.stderr).toContain('your password was not sent');
      expect(daemon.state.passwords).toEqual([]);
    },
  );

  // Linux reads /proc and starts no program for it.
  it.skipIf(process.platform === 'linux')(
    'says in one line that it cannot check the daemon, and sends it nothing',
    async () => {
      const daemon = await started();
      await writeFile(path.join(daemon.dataDir, 'daemon.lock'), `${process.pid}\n${Date.now()}\n`);

      // A PATH with no `ps` on it.
      const result = await cli(daemon.dataDir, ['admin', 'on', '--password-stdin'], `${RIGHT}\n`, {
        PATH: daemon.dataDir,
      });

      expect(result.code).toBe(1);
      expect(result.stderr).toMatch(/^Could not check that process \d+ is the Ops Console daemon.*\n$/);
      expect(daemon.state).toMatchObject({ requests: 0, passwords: [] });
    },
  );

  it('asks nothing and says to run it in a terminal when there is none', async () => {
    const daemon = await started();

    const result = await cli(daemon.dataDir, ['admin', 'on']);

    expect(result.code).toBe(1);
    expect(result.stderr).toContain('run ops-console admin on in a terminal');
    expect(daemon.state.passwords).toEqual([]);
  });

  it.each([
    ['on', 0, /^on\nmechanism\s+sudo/],
    ['off', 3, /^off/],
    ['waiting_for_password', 4, /^waiting for your sudo password/],
    ['not_working', 4, /^not working/],
  ] as const)('admin status reads %s and exits %i', async (state, code, line) => {
    const daemon = await started(state);
    const result = await cli(daemon.dataDir, ['admin', 'status']);
    expect(result.code).toBe(code);
    expect(result.stdout).toMatch(line);
  });

  it("admin status shows control characters in the daemon's reason and sends none to the terminal", async () => {
    const daemon = await started('not_working');
    daemon.state.problem = 'sudo said \u001b]0;gone\u0007';
    const { stdout } = await cli(daemon.dataDir, ['admin', 'status']);
    expect(stdout).toContain('problem    sudo said \\u001b]0;gone\\u0007\n');
  });

  it('admin off turns it off and asks nothing', async () => {
    const daemon = await started('on');
    expect((await cli(daemon.dataDir, ['admin', 'off'])).code).toBe(0);
    expect(daemon.state).toMatchObject({ state: 'off', puts: [false] });
  });

  it('start in a terminal asks for the password while Administrator access waits for it, with nothing echoed', async () => {
    const daemon = await started('waiting_for_password');

    const result = await cliOnTerminal(daemon.dataDir, ['start'], `${RIGHT}\r`);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('sudo password for');
    expect(result.stdout).not.toContain(RIGHT);
    expect(result.stdout).toContain('Administrator access is on');
    expect(daemon.state).toMatchObject({ state: 'on', passwords: [RIGHT] });
  });

  it('start goes on without it when the operator presses Enter at the prompt', async () => {
    const daemon = await started('waiting_for_password');

    const result = await cliOnTerminal(daemon.dataDir, ['start'], '\r');

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('still waiting');
    expect(daemon.state).toMatchObject({ state: 'waiting_for_password', puts: [] });
  });

  it('start with no terminal says Administrator access waits and how to give the password', async () => {
    const daemon = await started('waiting_for_password');

    const result = await cli(daemon.dataDir, ['start']);

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('waiting for your sudo password: run ops-console admin on in a terminal');
    expect(daemon.state.puts).toEqual([]);
  });

  it('start asks nothing when Administrator access was turned off', async () => {
    const daemon = await started('off');

    const result = await cliOnTerminal(daemon.dataDir, ['start'], `${RIGHT}\r`);

    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain('sudo password');
    expect(daemon.state.state).toBe('off');
  });
});
