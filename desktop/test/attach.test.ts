import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Runtime } from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { type AttachDeps, attachDaemon, loginShellPath, mergePaths, runStart } from '../src/attach';

const runtime: Runtime = { pid: 1, port: 4545, token: 't', version: '2.2.0', started_at: '2026-12-21T00:00:00.000Z' };
const cli = { node: '/opt/node', entry: '/opt/ops-console.js' };

/** A daemon that answers from the `answersFrom`-th health read on, counting reads, and a `start` that records its calls. */
function deps(answersFrom: number, startCode = 0, overrides: Partial<AttachDeps> = {}) {
  let reads = 0;
  const starts: string[] = [];
  const value: AttachDeps = {
    running: async () => (++reads >= answersFrom ? runtime : null),
    cli,
    dev: false,
    start: async (given) => {
      starts.push(given.entry);
      return { code: startCode, output: startCode === 0 ? 'ops-console 2.2.0 is running' : 'launchctl said no' };
    },
    ...overrides,
  };
  return { value, starts };
}

describe('attaching to the daemon', () => {
  it('attaches to a running daemon without starting another', async () => {
    const { value, starts } = deps(1);
    expect(await attachDaemon(value)).toEqual({ ok: true, runtime });
    expect(starts).toEqual([]);
  });

  it('starts the installed console through its CLI when none runs, then attaches', async () => {
    const { value, starts } = deps(2);
    expect(await attachDaemon(value)).toEqual({ ok: true, runtime });
    expect(starts).toEqual([cli.entry]);
  });

  it('says the console is not installed when there is no CLI to start it with', async () => {
    const { value } = deps(Number.POSITIVE_INFINITY, 0, { cli: null });
    expect(await attachDaemon(value)).toEqual({ ok: false, problem: { kind: 'not_installed' } });
  });

  it('shows what start printed when it fails, or when the daemon never answers after it', async () => {
    expect(await attachDaemon(deps(Number.POSITIVE_INFINITY, 1).value)).toEqual({
      ok: false,
      problem: { kind: 'start_failed', output: 'launchctl said no' },
    });
    const silent = await attachDaemon(deps(Number.POSITIVE_INFINITY, 0).value);
    expect(silent).toMatchObject({ ok: false, problem: { kind: 'start_failed' } });
    expect(silent.ok ? '' : 'output' in silent.problem ? silent.problem.output : '').toContain('did not answer');
  });

  it('never starts a daemon in a development run', async () => {
    const { value, starts } = deps(Number.POSITIVE_INFINITY, 0, { dev: true });
    expect(await attachDaemon(value)).toEqual({ ok: false, problem: { kind: 'dev_not_running' } });
    expect(starts).toEqual([]);
  });
});

describe('running ops-console start', () => {
  it.skipIf(process.platform === 'win32')(
    'passes the PATH it is given and reports the exit code and output',
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'ops-console-desktop-'));
      const entry = path.join(dir, 'ops-console.js');
      await writeFile(
        entry,
        "console.log(process.argv[2], process.env.PATH); process.exit(process.env.PATH === '/x' ? 0 : 4);",
      );
      expect(await runStart({ node: process.execPath, entry }, { PATH: '/x' })).toEqual({
        code: 0,
        output: 'start /x',
      });
      expect(await runStart({ node: process.execPath, entry }, { PATH: '/y' })).toEqual({
        code: 4,
        output: 'start /y',
      });
    },
  );
});

describe('the login PATH', () => {
  it.skipIf(process.platform === 'win32')(
    'is what the login shell prints, past any banner its profile writes',
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'ops-console-desktop-shell-'));
      const shell = path.join(dir, 'shell');
      // A login shell whose profile prints a banner before running the command.
      await writeFile(
        shell,
        '#!/bin/sh\necho "Welcome back"\nPATH=/login/bin:/usr/bin\nexport PATH\nexec /bin/sh -c "$2"\n',
      );
      await chmod(shell, 0o755);
      expect(await loginShellPath('darwin', { SHELL: shell, PATH: '/usr/bin' })).toBe('/login/bin:/usr/bin');
      expect(await loginShellPath('linux', { SHELL: path.join(dir, 'missing'), PATH: '/usr/bin' })).toBeNull();
      expect(await loginShellPath('win32', {})).toBeNull();
    },
  );

  it('comes first, with each folder once', () => {
    expect(mergePaths('/login/bin:/usr/bin', '/usr/bin:/bin', ':')).toBe('/login/bin:/usr/bin:/bin');
    expect(mergePaths(null, '/usr/bin:/bin', ':')).toBe('/usr/bin:/bin');
  });
});
