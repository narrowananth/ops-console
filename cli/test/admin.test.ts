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
