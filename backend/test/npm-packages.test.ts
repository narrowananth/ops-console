import { execFile } from 'node:child_process';
import { mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { discardBroken, isModuleMissing, NpmPackages } from '../src/mcp/npm-packages';
import { fakeNpm } from './fakes/npm';
import { tempDir } from './helpers';

const DAY = 24 * 60 * 60 * 1000;
const PKG = '@bytebase/dbhub';
const root = (base: string) => path.join(base, '@bytebase_dbhub');
/** What a start runs for an installed bin: the bin itself, and on Windows, which runs no script by its first line, node on it. */
const runs = (bin: string, args: string[] = []) =>
  process.platform === 'win32' ? { command: process.execPath, args: [bin, ...args] } : { command: bin, args };
/** The fallback: npx in an empty folder, and off Windows a shell that takes the server back to this one. */
const plainNpx = (base: string, args: string[]) => {
  const cwd = path.join(base, '.empty');
  if (process.platform === 'win32') return { command: 'npx', args, dir: null, cwd };
  const shell = `--script-shell=${path.join(base, '.npx-shell')}`;
  return { command: 'npx', args: [shell, ...args], dir: null, cwd, env: { OPS_CONSOLE_SERVER_FOLDER: process.cwd() } };
};
const dirs = async (base: string) =>
  (await readdir(root(base)).catch(() => [])).filter((name) => !name.startsWith('.') && name !== 'current.json').sort();

describe('npm package installs', () => {
  it('installs on the first start and reuses the install, with no npm call, on later starts', async () => {
    const base = await tempDir();
    const fake = fakeNpm();
    const packages = new NpmPackages(base, { npm: fake.npm });

    const first = await packages.prepare('npx', ['-y', `${PKG}@latest`, '--transport', 'stdio']);
    expect({ command: first.command, args: first.args }).toEqual(
      runs(path.join(root(base), '1.0.0', 'node_modules', PKG, 'server.js'), ['--transport', 'stdio']),
    );
    expect(fake.state.installs).toBe(1);

    fake.calls.length = 0;
    const second = await packages.prepare('npx', ['-y', `${PKG}@latest`, '--transport', 'stdio']);
    expect(second.command).toBe(first.command);
    expect(fake.calls).toEqual([]);
  });

  it('installs a package named without a version, and leaves other commands and a path alone', async () => {
    const base = await tempDir();
    const fake = fakeNpm();
    const packages = new NpmPackages(base, { npm: fake.npm });

    const firebase = await packages.prepare('npx', ['firebase-tools', 'mcp']);
    expect({ command: firebase.command, args: firebase.args }).toEqual(
      runs(path.join(base, 'firebase-tools', '1.0.0', 'node_modules', 'firebase-tools', 'server.js'), ['mcp']),
    );
    for (const [command, args] of [
      ['uvx', ['mcp-clickhouse']],
      ['pup', ['--version']],
      ['npx', ['-y', '../evil']],
    ] as const) {
      expect(await packages.prepare(command, [...args])).toEqual({ command, args, dir: null });
    }
    expect(fake.state.installs).toBe(1);
  });

  it('installs an exact version once, beside the latest one, and never looks for a newer one', async () => {
    const base = await tempDir();
    const fake = fakeNpm();
    let now = Date.now();
    const packages = new NpmPackages(base, { npm: fake.npm, now: () => now });
    const pinned = path.join(base, '@bytebase_dbhub@0.9.1');
    const started = await packages.prepare('npx', ['-y', `${PKG}@0.9.1`, '--transport', 'stdio']);
    expect({ command: started.command, args: started.args }).toEqual(
      runs(path.join(pinned, '0.9.1', 'node_modules', PKG, 'server.js'), ['--transport', 'stdio']),
    );
    await packages.prepare('npx', ['-y', `${PKG}@latest`]);
    expect(await dirs(base)).toEqual(['1.0.0']);

    now += 2 * DAY;
    fake.calls.length = 0;
    expect((await packages.prepare('npx', ['-y', `${PKG}@0.9.1`])).dir).toBe(path.join(pinned, '0.9.1'));
    await packages.settled();
    expect(fake.calls).toEqual([]);
  });

  it('installs on demand into the folder a start uses, says the version, and rejects with the reason', async () => {
    const base = await tempDir();
    let fail = true;
    const fake = fakeNpm({ failHalfway: () => fail });
    const packages = new NpmPackages(base, { npm: fake.npm });

    expect(await packages.installedVersion(PKG)).toBeNull();
    await expect(packages.ensure(PKG)).rejects.toThrow();
    expect(await packages.installedVersion(PKG)).toBeNull();
    fail = false;
    expect(await packages.ensure(PKG)).toBe('1.0.0');
    expect(await packages.installedVersion(PKG)).toBe('1.0.0');
    fake.calls.length = 0;
    expect(await packages.ensure(PKG)).toBe('1.0.0');
    expect((await packages.prepare('npx', ['-y', `${PKG}@latest`])).dir).toBe(path.join(root(base), '1.0.0'));
    expect(fake.calls).toEqual([]);
    await expect(packages.ensure('../evil')).rejects.toThrow('not an npm package name');
  });

  it('lets the native binding of a package that needs one run its install script, and no other package', async () => {
    const base = await tempDir();
    const fake = fakeNpm();
    const seen: Record<string, unknown> = {};
    const packages = new NpmPackages(base, {
      npm: async (args) => {
        const prefix = args[args.indexOf('--prefix') + 1] ?? '';
        if (args[0] === 'install')
          seen[args[args.indexOf('--prefix') + 2] ?? ''] = await readFile(path.join(prefix, 'package.json'), 'utf8')
            .then((text) => JSON.parse(text) as unknown)
            .catch(() => null);
        return fake.npm(args);
      },
    });
    await packages.ensure('@confluentinc/mcp-confluent');
    await packages.ensure(PKG);
    expect(seen).toEqual({
      '@confluentinc/mcp-confluent@latest': {
        private: true,
        allowScripts: { '@confluentinc/kafka-javascript': true },
      },
      [`${PKG}@latest`]: null,
    });
  });

  it('installs once when many starts of one package begin together', async () => {
    const base = await tempDir();
    const fake = fakeNpm({ delayMs: 150 });
    const packages = Array.from({ length: 6 }, () => new NpmPackages(base, { npm: fake.npm }));

    const started = await Promise.all(packages.map((one) => one.prepare('npx', ['-y', `${PKG}@latest`])));

    expect(fake.state.installs).toBe(1);
    expect(new Set(started.map((one) => one.command)).size).toBe(1);
    expect(started[0]?.dir).not.toBeNull();
    expect(await dirs(base)).toEqual(['1.0.0']);
  });

  it('leaves no version folder and no pointer after an install that dies halfway, and the next start succeeds', async () => {
    const base = await tempDir();
    let fail = true;
    const fake = fakeNpm({ failHalfway: () => fail });
    const said: string[] = [];
    const packages = new NpmPackages(base, { npm: fake.npm, say: (text) => said.push(text) });

    // The failed install falls back to npx, so the caller still gets a command, and says why.
    expect(await packages.prepare('npx', ['-y', `${PKG}@latest`])).toEqual(plainNpx(base, ['-y', `${PKG}@latest`]));
    expect(said[0]).toMatch(
      /^@bytebase\/dbhub does not start from an install of its own \(.+\), so it starts with npx, which does not wait/,
    );
    expect(await dirs(base)).toEqual([]);
    await expect(stat(path.join(root(base), 'current.json'))).rejects.toThrow();

    fail = false;
    const next = await packages.prepare('npx', ['-y', `${PKG}@latest`]);
    expect(next.dir).toBe(path.join(root(base), '1.0.0'));
    expect(await readFile(path.join(next.dir ?? '', 'node_modules', PKG, 'package.json'), 'utf8')).toContain('1.0.0');
  });

  it.each([
    ['a dead pid', { pid: 2 ** 22 + 12345, ageMs: 0 }],
    ['an old lock of a live pid', { pid: process.pid, ageMs: 11 * 60_000 }],
  ])('takes over a lock left by %s', async (_name, held) => {
    const base = await tempDir();
    const lock = path.join(root(base), '.lock');
    await mkdir(lock, { recursive: true });
    await writeFile(path.join(lock, 'pid'), String(held.pid));
    const old = new Date(Date.now() - held.ageMs);
    await utimes(lock, old, old);
    const fake = fakeNpm();

    const started = await new NpmPackages(base, { npm: fake.npm, lockTimeoutMs: 2000 }).prepare('npx', [
      '-y',
      `${PKG}@latest`,
    ]);

    expect(started.dir).toBe(path.join(root(base), '1.0.0'));
    await expect(stat(lock)).rejects.toThrow();
  });

  it('refreshes after 24 hours into a new folder, switches the pointer and leaves the running folder alone', async () => {
    const base = await tempDir();
    const fake = fakeNpm();
    let now = Date.now();
    const packages = new NpmPackages(base, { npm: fake.npm, now: () => now });
    const running = await packages.prepare('npx', ['-y', `${PKG}@latest`]);
    const runningFile = running.command;

    fake.state.latest = '1.1.0';
    now += DAY - 1000;
    await packages.prepare('npx', ['-y', `${PKG}@latest`]);
    await packages.settled();
    expect(fake.state.installs).toBe(1);

    now += 2000;
    const next = await packages.prepare('npx', ['-y', `${PKG}@latest`]);
    expect(next.dir).toBe(running.dir);
    await packages.settled();

    expect(await dirs(base)).toEqual(['1.0.0', '1.1.0']);
    expect((await stat(runningFile)).isFile()).toBe(true);
    const after = await packages.prepare('npx', ['-y', `${PKG}@latest`]);
    expect(after.dir).toBe(path.join(root(base), '1.1.0'));
    expect(JSON.parse(await readFile(path.join(root(base), 'current.json'), 'utf8'))).toMatchObject({
      version: '1.1.0',
    });
    // Asked with a folder of its own, so the `.npmrc` of the folder a run stands in names no registry.
    expect(fake.calls.find((call) => call[0] === 'view')).toEqual(['view', PKG, 'version', '--prefix', root(base)]);
    // Asked once a day: another start right after does not ask again.
    const asked = fake.calls.filter((call) => call[0] === 'view').length;
    await packages.prepare('npx', ['-y', `${PKG}@latest`]);
    await packages.settled();
    expect(fake.calls.filter((call) => call[0] === 'view')).toHaveLength(asked);
  });

  it('takes a new release once it is three days old, and an exact version at once', async () => {
    const base = await tempDir();
    const fake = fakeNpm();
    let now = Date.now();
    const released = now - 1000;
    fake.state.latest = '1.1.0';
    fake.state.published = { '1.0.0': now - 30 * DAY, '1.1.0': released };
    const packages = new NpmPackages(base, { npm: fake.npm, now: () => now });
    const startNow = async (version: string) => {
      await packages.prepare('npx', ['-y', `${PKG}@${version}`]);
      await packages.settled();
      return path.basename((await packages.prepare('npx', ['-y', `${PKG}@${version}`])).dir ?? '');
    };

    expect(await startNow('latest')).toBe('1.0.0');
    now = released + 3 * DAY - 1000;
    expect(await startNow('latest')).toBe('1.0.0');
    expect(await startNow('1.1.0')).toBe('1.1.0');
    now += DAY + 1000;
    expect(await startNow('latest')).toBe('1.1.0');
  });

  it.each([
    ['the package', 'npm error code ENOVERSIONS\nnpm error No versions available for new-server'],
    [
      'a package it needs',
      'npm error code ETARGET\nnpm error notarget No matching version found for dep@^2.0.0 with a date before 12/22/2026, 4:00:00 PM.',
    ],
  ])('refuses a start while every release of %s is too new, and names the way around it', async (_name, stderr) => {
    const base = await tempDir();
    const refused = async (args: string[]) => {
      if (args[0] === 'install') throw Object.assign(new Error(`Command failed: npm install\n${stderr}`), { stderr });
      return '';
    };
    const packages = new NpmPackages(base, { npm: refused });

    await expect(packages.prepare('npx', ['-y', 'new-server@latest'])).rejects.toThrow('npx -y new-server@<version>');
    await expect(packages.ensure('new-server')).rejects.toThrow('npx -y new-server@<version>');
    // An exact version has no wait, so npm's refusal of one is any other failure.
    expect((await packages.prepare('npx', ['-y', 'new-server@1.0.0'])).command).toBe('npx');
  });

  it.each([
    ['a longer wait', { 'min-release-age': '14' }, '1.0.0'],
    ['a date', { before: new Date(Date.now() - 14 * DAY).toString() }, '1.0.0'],
    ['a shorter wait', { 'min-release-age': '1' }, '1.1.0'],
    ['a wait npm does not know', { 'min-release-age': 'undefined' }, '1.1.0'],
  ])('keeps %s from the operator’s own npm settings when it is the stricter one', async (_name, settings, version) => {
    const base = await tempDir();
    const fake = fakeNpm();
    fake.state.latest = '1.2.0';
    fake.state.published = {
      '1.0.0': Date.now() - 30 * DAY,
      '1.1.0': Date.now() - 7 * DAY,
      '1.2.0': Date.now() - 2 * DAY,
    };
    Object.assign(fake.state.settings, settings);
    const packages = new NpmPackages(base, { npm: fake.npm });

    expect(await packages.ensure(PKG)).toBe(version);
    // Asked with a folder of its own, so the `.npmrc` of the folder a run stands in changes nothing.
    expect(fake.calls[0]).toEqual(['config', 'get', 'before', 'min-release-age', '--prefix', root(base)]);
  });

  it('installs the package of a Windows `cmd /c npx` call, and starts its other forms in the empty folder', async () => {
    const base = await tempDir();
    const packages = new NpmPackages(base, { npm: fakeNpm().npm });

    const started = await packages.prepare('cmd', ['/c', 'npx', '-y', `${PKG}@latest`, '--transport', 'stdio']);
    expect({ command: started.command, args: started.args }).toEqual(
      runs(path.join(root(base), '1.0.0', 'node_modules', PKG, 'server.js'), ['--transport', 'stdio']),
    );
    expect(await packages.prepare('cmd', ['/c', 'npx', '-y', `${PKG}@next`])).toEqual(
      plainNpx(base, ['-y', `${PKG}@next`]),
    );
    for (const args of [
      ['/c', 'uvx', 'mcp-clickhouse'],
      ['/c', 'npx', './server'],
    ])
      expect(await packages.prepare('cmd', args)).toEqual({ command: 'cmd', args, dir: null });
  });

  it('keeps the newest two version folders and removes older ones', async () => {
    const base = await tempDir();
    const fake = fakeNpm();
    let now = Date.now();
    const packages = new NpmPackages(base, { npm: fake.npm, now: () => now });
    await packages.prepare('npx', ['-y', `${PKG}@latest`]);
    for (const version of ['1.1.0', '1.2.0']) {
      fake.state.latest = version;
      now += DAY + 1000;
      await packages.prepare('npx', ['-y', `${PKG}@latest`]);
      await packages.settled();
      // Folders are told apart by age: give each a distinct one.
      const stamp = new Date(now);
      await utimes(path.join(root(base), version), stamp, stamp);
    }
    expect(await dirs(base)).toEqual(['1.1.0', '1.2.0']);
  });

  it.each([
    ['a string', 'server.js', 'server.js'],
    ['the entry named like the package', { other: 'other.js', dbhub: 'server.js' }, 'server.js'],
    ['the first entry', { first: 'server.js', second: 'second.js' }, 'server.js'],
  ])('starts the bin given as %s', async (_name, bin, file) => {
    const base = await tempDir();
    const started = await new NpmPackages(base, { npm: fakeNpm({ bin }).npm }).prepare('npx', ['-y', `${PKG}@latest`]);
    expect({ command: started.command, args: started.args }).toEqual(
      runs(path.join(root(base), '1.0.0', 'node_modules', PKG, file)),
    );
  });

  it('falls back to npx when the package has no bin', async () => {
    const base = await tempDir();
    const started = await new NpmPackages(base, { npm: fakeNpm({ bin: undefined }).npm }).prepare('npx', [
      '-y',
      `${PKG}@latest`,
    ]);
    expect(started).toEqual(plainNpx(base, ['-y', `${PKG}@latest`]));
  });

  it.each([
    ['bunx', ['example-server']],
    ['bun', ['x', '--silent', 'example-server']],
    ['pnpm', ['dlx', 'example-server']],
    ['/opt/tools/pnpm', ['--silent', 'dlx', 'example-server']],
    ['pnpx', ['example-server']],
    ['yarn', ['dlx', 'example-server']],
    ['bunx', ['--config', './bunfig.toml', 'example-server']],
    ['pnpm', ['dlx', '--package', 'example-server', './serve']],
  ])('starts %s %j in the empty folder, leaves the server there and says so', async (command, args) => {
    const base = await tempDir();
    const said: string[] = [];
    const packages = new NpmPackages(base, { npm: fakeNpm().npm, say: (text) => said.push(text) });
    expect(await packages.prepare(command, args)).toEqual({
      command,
      args,
      dir: null,
      cwd: path.join(base, '.empty'),
    });
    expect(said).toEqual([expect.stringContaining('starts in an empty folder')]);
    expect(await readdir(path.join(base, '.empty'))).toEqual([]);
  });

  it.each([
    ['npm', ['run', 'exec']],
    ['npm', ['start']],
    ['pnpm', ['exec', 'dlx']],
    ['bun', ['run', 'server.ts']],
    ['bun', ['server.ts']],
    ['bunx', ['./server']],
    ['npx', ['-y', '--registry=https://registry.example.com', './server']],
    ['npm', ['exec', '-p=../server', 'serve']],
    ['npm', ['exec', '--package', './server', 'serve']],
    ['./node_modules/.bin/npx', ['example-server']],
    ['constructor', ['x']],
  ])('starts %s %j as written, in the Session folder', async (command, args) => {
    const started = await new NpmPackages(await tempDir(), { npm: fakeNpm().npm }).prepare(command, args);
    expect(started).toEqual({ command, args, dir: null });
  });

  it('falls back to npx when npm is missing', async () => {
    const base = await tempDir();
    const started = await new NpmPackages(base, { npm: fakeNpm({ missing: true }).npm }).prepare('npx', [
      '-y',
      `${PKG}@latest`,
    ]);
    expect(started).toEqual(plainNpx(base, ['-y', `${PKG}@latest`]));
  });

  it('falls back to npx when another process holds the lock past the wait', async () => {
    const base = await tempDir();
    const lock = path.join(root(base), '.lock');
    await mkdir(lock, { recursive: true });
    await writeFile(path.join(lock, 'pid'), String(process.pid));
    const fake = fakeNpm();
    const started = await new NpmPackages(base, { npm: fake.npm, lockTimeoutMs: 300 }).prepare('npx', [
      '-y',
      `${PKG}@latest`,
    ]);
    expect(started).toEqual(plainNpx(base, ['-y', `${PKG}@latest`]));
    expect(fake.state.installs).toBe(0);
  });

  it('removes the folder a start ran from, or the npx cache folder named in the error, when a module is missing', async () => {
    const base = await tempDir();
    const packages = new NpmPackages(base, { npm: fakeNpm().npm });
    const managed = await packages.prepare('npx', ['-y', `${PKG}@latest`]);
    await discardBroken(managed, '');
    expect((await dirs(base)).length).toBe(0);

    const cache = path.join(await tempDir(), '_npx', '57c35de36e7d43c4');
    await mkdir(path.join(cache, 'node_modules'), { recursive: true });
    const stack = `Error: Cannot find module 'es-abstract'\nRequire stack:\n- ${path.join(cache, 'node_modules', 'x', 'index.js')}`;
    await discardBroken({ command: 'npx', args: [], dir: null }, stack);
    await expect(stat(cache)).rejects.toThrow();

    expect(isModuleMissing(stack)).toBe(true);
    expect(isModuleMissing("code: 'MODULE_NOT_FOUND'")).toBe(true);
    expect(isModuleMissing('password authentication failed')).toBe(false);
  });
});

describe('npm package installs with the real npm', () => {
  it('installs a real package and runs its bin', async (context) => {
    const run = promisify(execFile);
    const registry = await run('npm', ['view', 'which', 'version'], { timeout: 20_000 }).catch(() => null);
    if (!registry) return context.skip();
    const base = await tempDir();
    const packages = new NpmPackages(base);
    const started = await packages.prepare('npx', ['-y', 'which@latest', 'node']);
    expect(started.dir).not.toBeNull();
    const { stdout } = await run(started.command, started.args);
    expect(stdout.trim()).toMatch(/node/);
    expect(await readdir(path.join(base, 'which'))).toContain('current.json');
  }, 120_000);
});
