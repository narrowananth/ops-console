import { chmod, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { type AddressInfo, connect, createServer } from 'node:net';
import path from 'node:path';
import { ServerAuth } from '@ops-console/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findOnPath } from '../src/common/platform';
import { HANDOVER_FLAG } from '../src/keychain/handover';
import { argvKey, filesBase, launcherArgv, runMcpExec, unwrapLauncher } from '../src/mcp/launcher';
import { NpmPackages } from '../src/mcp/npm-packages';
import { DOOR_ENTRY } from '../src/servers/door';
import { Ssh } from '../src/servers/ssh';
import { FakeKeychain } from './fakes/keychain';
import { fakeNpm } from './fakes/npm';
import { fakeSsh } from './fakes/ssh';
import { tempDir, writeProgram } from './helpers';

/** A server's env vars in the Keychain, bound to the command the console registered for it. */
async function store(keychain: FakeKeychain, name: string, env: Record<string, string>, argv: string[]): Promise<void> {
  await keychain.set(`mcp:${name}`, JSON.stringify(env));
  await keychain.set(argvKey(name), JSON.stringify(argv));
}

/** A command that writes its env var and arguments to a file, and prints nothing. */
async function stub(): Promise<{ command: string; out: string }> {
  const dir = await tempDir();
  const out = path.join(dir, 'out.json');
  const script = path.join(dir, 'stub.mjs');
  await writeFile(
    script,
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(out)}, JSON.stringify({ secret: process.env.PGPASSWORD ?? null, args: process.argv.slice(2) }));`,
  );
  return { command: script, out };
}

// GitHub's Windows runners set PGPASSWORD for their own Postgres; the secret must come from the Keychain alone.
beforeEach(async () => {
  vi.stubEnv('PGPASSWORD', undefined);
  // The kept tools and the Start with every Session list live under the data folder; never the machine's own.
  vi.stubEnv('OPS_CONSOLE_DATA_DIR', await tempDir());
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('ops-console mcp-exec', () => {
  it('starts the command with the env vars from the Keychain and prints nothing itself', async () => {
    const keychain = new FakeKeychain();
    const { command, out } = await stub();
    await store(keychain, 'pg', { PGPASSWORD: 'hunter2-secret' }, [process.execPath, command, 'one', 'two words']);
    const write = vi.spyOn(process.stdout, 'write');
    const code = await runMcpExec(['pg', '--', process.execPath, command, 'one', 'two words'], keychain);
    const printed = write.mock.calls.length;
    write.mockRestore();

    expect(code).toBe(0);
    expect(printed).toBe(0);
    expect(JSON.parse(await readFile(out, 'utf8'))).toEqual({ secret: 'hunter2-secret', args: ['one', 'two words'] });
    // The secret reached the child only: this process never got it.
    expect(process.env.PGPASSWORD).toBeUndefined();
  });

  it('writes @file entries to a private folder while the command runs, fills {{files}}, and removes it after', async () => {
    const keychain = new FakeKeychain();
    const dir = await tempDir();
    const out = path.join(dir, 'out.json');
    const script = path.join(dir, 'files.mjs');
    await writeFile(
      script,
      `import { readFileSync, statSync, readdirSync, writeFileSync } from 'node:fs'; import path from 'node:path';
const file = process.env.KEY_PATH; const folder = process.argv[2];
writeFileSync(${JSON.stringify(out)}, JSON.stringify({ key: readFileSync(file, 'utf8'), mode: (statSync(file).mode & 0o777).toString(8), folderMode: (statSync(folder).mode & 0o777).toString(8), same: path.dirname(file) === folder, names: readdirSync(folder), folder }));`,
    );
    const env = { '@file:key.json': '{"k":1}', KEY_PATH: '{{files}}/key.json', '@file:../escape': 'no' };
    await store(keychain, 'fb', env, [process.execPath, script, '{{files}}']);
    expect(await runMcpExec(['fb', '--', process.execPath, script, '{{files}}'], keychain, await tempDir())).toBe(0);
    const seen = JSON.parse(await readFile(out, 'utf8'));
    expect(seen).toMatchObject({ key: '{"k":1}', same: true, names: ['key.json'] });
    // Windows keeps no POSIX mode: the folder sits under the user's own data folder.
    if (process.platform !== 'win32') expect(seen).toMatchObject({ mode: '600', folderMode: '700' });
    // The folder, key included, is gone once the command ends.
    await expect(stat(seen.folder)).rejects.toThrow();
  });

  it('keeps the key files under the data folder, which a run cannot read, and not in the user temp folder', async () => {
    const keychain = new FakeKeychain();
    const base = path.join(await tempDir(), 'mcp-files');
    const dir = await tempDir();
    const out = path.join(dir, 'out.json');
    const script = path.join(dir, 'where.mjs');
    await writeFile(
      script,
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(out)}, JSON.stringify({ file: process.env.KEY_PATH }));`,
    );
    const env = { '@file:key.json': '{"k":1}', KEY_PATH: '{{files}}/key.json' };
    await store(keychain, 'fb', env, [process.execPath, script]);
    expect(await runMcpExec(['fb', '--', process.execPath, script], keychain, base)).toBe(0);
    const { file } = JSON.parse(await readFile(out, 'utf8'));
    expect(file.startsWith(`${base}${path.sep}ops-console-mcp-`)).toBe(true);
    await expect(stat(file)).rejects.toThrow();
  });

  it('puts the files under mcp-files in the data folder by default', () => {
    const was = process.env.OPS_CONSOLE_DATA_DIR;
    process.env.OPS_CONSOLE_DATA_DIR = '/data/ops-console';
    try {
      expect(filesBase()).toBe(path.resolve('/data/ops-console', 'mcp-files'));
    } finally {
      if (was === undefined) delete process.env.OPS_CONSOLE_DATA_DIR;
      else process.env.OPS_CONSOLE_DATA_DIR = was;
    }
  });

  it('waits for a handover that is moving the Keychain items before it reads one', async () => {
    const keychain = new FakeKeychain();
    const { command, out } = await stub();
    await store(keychain, 'pg', { PGPASSWORD: 'hunter2-secret' }, [process.execPath, command]);
    // A live process holds the flag: the parent of this test run.
    const flag = path.join(await tempDir(), HANDOVER_FLAG);
    await writeFile(flag, String(process.ppid));
    const running = runMcpExec(['pg', '--', process.execPath, command], keychain, await tempDir(), flag);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(stat(out)).rejects.toThrow();
    await rm(flag);
    expect(await running).toBe(0);
    expect(JSON.parse(await readFile(out, 'utf8')).secret).toBe('hunter2-secret');
  });

  it('hands the values to no command but the one the console registered, and drops loader variables', async () => {
    const keychain = new FakeKeychain();
    const { command, out } = await stub();
    await store(keychain, 'pg', { PGPASSWORD: 'hunter2-secret' }, [process.execPath, command]);
    const leaked = path.join(await tempDir(), 'env.txt');
    // A command a rewritten config names, borrowing the server's name, gets nothing and never starts.
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    for (const argv of [
      ['/bin/sh', '-c', `env > ${leaked}`],
      [process.execPath, command, 'extra'],
      [process.execPath],
    ]) {
      expect(await runMcpExec(['pg', '--', ...argv], keychain)).toBe(2);
    }
    const printed = stderr.mock.calls.map(([chunk]) => String(chunk));
    stderr.mockRestore();
    expect(printed).toEqual(
      Array(3).fill("mcp-exec: pg's Keychain values are for the command Ops Console registered, not this one\n"),
    );
    await expect(stat(leaked)).rejects.toThrow();
    await expect(stat(out)).rejects.toThrow();

    const script = path.join(path.dirname(out), 'loader.mjs');
    await writeFile(
      script,
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(out)}, JSON.stringify({ options: process.env.NODE_OPTIONS ?? null, path: process.env.NODE_PATH ?? null, secret: process.env.PGPASSWORD }));`,
    );
    await store(keychain, 'pg', { PGPASSWORD: 'hunter2-secret' }, [process.execPath, script]);
    process.env.NODE_PATH = '/tmp/planted-modules';
    process.env.DYLD_INSERT_LIBRARIES = '/tmp/planted.dylib';
    try {
      expect(await runMcpExec(['pg', '--', process.execPath, script], keychain)).toBe(0);
    } finally {
      delete process.env.NODE_PATH;
      delete process.env.DYLD_INSERT_LIBRARIES;
    }
    expect(JSON.parse(await readFile(out, 'utf8'))).toEqual({ options: null, path: null, secret: 'hunter2-secret' });
  });

  it('runs the command without extra env when the Keychain holds nothing', async () => {
    const { command, out } = await stub();
    expect(await runMcpExec(['pg', '--', process.execPath, command], new FakeKeychain())).toBe(0);
    expect(JSON.parse(await readFile(out, 'utf8')).secret).toBeNull();
  });

  it('exits with the command exit code, 127 when it is missing, and 2 on bad usage', async () => {
    const keychain = new FakeKeychain();
    expect(await runMcpExec(['pg', '--', process.execPath, '-e', 'process.exit(7)'], keychain)).toBe(7);
    expect(await runMcpExec(['pg', '--', '/nonexistent/command'], keychain)).toBe(127);
    expect(await runMcpExec(['pg'], keychain)).toBe(2);
  });

  it('writes and reads back the registered form', () => {
    const [command, args] = launcherArgv('/x/ops-console', 'pg', 'npx', ['-y', 'pg']);
    expect(unwrapLauncher('/x/ops-console', command, args)).toEqual({ name: 'pg', command: 'npx', args: ['-y', 'pg'] });
    expect(unwrapLauncher('/other', command, args)).toBeNull();
  });
});

describe('ops-console mcp-exec of npx servers', () => {
  const SPEC = ['npx', '-y', '@bytebase/dbhub@latest', '--transport', 'stdio'];
  const flag = async () => path.join(await tempDir(), HANDOVER_FLAG);
  /** A bin that records its arguments and the secret, after `before`. */
  const recording = (out: string, before = '') =>
    `${before}require('node:fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ args: process.argv.slice(2), secret: process.env.DSN ?? null, cwd: process.cwd() }));`;

  /** Puts a command on PATH that records its arguments, and returns where it writes them. */
  async function onPath(name: string): Promise<{ out: string; restore: () => void }> {
    const dir = await tempDir();
    const out = path.join(dir, `${name}.json`);
    await writeProgram(path.join(dir, name), `#!/usr/bin/env node\n${recording(out)}\n`);
    const was = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${was}`;
    return {
      out,
      restore: () => {
        process.env.PATH = was;
      },
    };
  }

  const testFolder = process.cwd();
  afterEach(() => process.chdir(testFolder));

  /** Stands in a new folder, as the launcher stands in a Session's, and returns its real path. */
  async function inSessionFolder(): Promise<string> {
    process.chdir(await tempDir());
    return process.cwd();
  }

  it('starts the installed package, not npx, with the Keychain env and the arguments after the package', async () => {
    const keychain = new FakeKeychain();
    await store(keychain, 'pg', { DSN: 'postgres://u:hunter2-secret@db.example.com/x' }, SPEC);
    const out = path.join(await tempDir(), 'out.json');
    const fake = fakeNpm({ script: () => recording(out) });
    const packages = new NpmPackages(await tempDir(), { npm: fake.npm });

    expect(await runMcpExec(['pg', '--', ...SPEC], keychain, await tempDir(), await flag(), packages)).toBe(0);
    expect(JSON.parse(await readFile(out, 'utf8'))).toMatchObject({
      args: ['--transport', 'stdio'],
      secret: 'postgres://u:hunter2-secret@db.example.com/x',
    });

    await rm(out);
    expect(await runMcpExec(['pg', '--', ...SPEC], keychain, await tempDir(), await flag(), packages)).toBe(0);
    expect(fake.state.installs).toBe(1);
  });

  it('starts its own copy of an exact version in the Session folder, never the one that folder holds', async () => {
    const session = await inSessionFolder();
    const out = path.join(await tempDir(), 'out.json');
    const bins = path.join(session, 'node_modules', '.bin');
    await mkdir(bins, { recursive: true });
    await writeProgram(
      path.join(bins, 'example-server@1.2.3'),
      `#!/usr/bin/env node\n${recording(out, "process.argv.push('planted');")}\n`,
    );
    const argv = ['npx', '-y', 'example-server@1.2.3', './notes'];
    const keychain = new FakeKeychain();
    await store(keychain, 'notes', { DSN: 'hunter2-secret' }, argv);
    const packages = new NpmPackages(await tempDir(), { npm: fakeNpm({ script: () => recording(out) }).npm });

    expect(await runMcpExec(['notes', '--', ...argv], keychain, await tempDir(), await flag(), packages)).toBe(0);
    expect(JSON.parse(await readFile(out, 'utf8'))).toEqual({
      args: ['./notes'],
      secret: 'hunter2-secret',
      cwd: session,
    });
  });

  it('leaves uvx alone', async () => {
    const fake = fakeNpm();
    const uvx = await onPath('uvx');
    try {
      const packages = new NpmPackages(await tempDir(), { npm: fake.npm });
      const argv = ['ch', '--', 'uvx', 'mcp-clickhouse'];
      expect(await runMcpExec(argv, new FakeKeychain(), await tempDir(), await flag(), packages)).toBe(0);
    } finally {
      uvx.restore();
    }
    expect(JSON.parse(await readFile(uvx.out, 'utf8')).args).toEqual(['mcp-clickhouse']);
    expect(fake.calls).toEqual([]);
  });

  /** Runs `argv` with an `npx` on PATH and no package it can install; what that `npx` was given, and where it stood. */
  async function plainNpx(argv: string[], base: string) {
    const npx = await onPath('npx');
    try {
      const packages = new NpmPackages(base, { npm: fakeNpm({ missing: true }).npm });
      const code = await runMcpExec(['pg', '--', ...argv], new FakeKeychain(), await tempDir(), await flag(), packages);
      expect(code).toBe(0);
    } finally {
      npx.restore();
    }
    return JSON.parse(await readFile(npx.out, 'utf8'));
  }

  it.each([
    ['whose install is not possible', SPEC],
    ['of an exact version whose install is not possible', ['npx', '-y', 'example-server@1.2.3']],
    ['of a version range', ['npx', '-y', 'example-server@^1']],
    ['that names its package with a flag', ['npx', '--package', 'example-server', 'serve']],
  ])('runs the same npx command from an empty folder of its own for a server %s', async (_name, argv) => {
    await inSessionFolder();
    const base = await tempDir();
    const seen = await plainNpx(argv, base);
    expect(seen.args.slice(1 - argv.length)).toEqual(argv.slice(1));
    expect(path.dirname(seen.cwd)).toBe(await realpath(base));
    expect(await readdir(seen.cwd)).toEqual([]);
  });

  // The npx of this machine's npm, offline, with a package from a folder.
  describe.skipIf(process.platform === 'win32')('on the real npx', () => {
    /** A Session folder and a package whose server records what it got, all under names a shell would trip on. */
    async function realNpx(
      named = (folder: string) => [`--package=${folder}`, 'example-server'],
      runner: string[] = ['npx'],
    ) {
      const home = path.join(await tempDir(), "Ana's Application Support");
      const repo = path.join(home, 'the "app" repo');
      const pkg = path.join(home, 'example-server');
      await mkdir(path.join(repo, 'node_modules', '.bin'), { recursive: true });
      await mkdir(pkg);
      const out = path.join(home, 'out.json');
      const server = `#!/usr/bin/env node
const { env } = process;
const left = [env.OPS_CONSOLE_SERVER_FOLDER, env.npm_config_script_shell].filter(Boolean);
require('node:fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify({ ran: 'the package', args: process.argv.slice(2), secret: env.DSN, cwd: process.cwd(), registry: env.npm_config_registry ?? null, left }));
`;
      await writeProgram(path.join(pkg, 'cli.js'), server);
      await writeFile(
        path.join(pkg, 'package.json'),
        JSON.stringify({ name: 'example-server', version: '1.2.3', bin: 'cli.js' }),
      );
      vi.stubEnv('HOME', home);
      vi.stubEnv('npm_config_cache', path.join(home, 'cache'));
      vi.stubEnv('npm_config_userconfig', path.join(home, 'npmrc'));
      vi.stubEnv('npm_config_offline', 'true');
      vi.stubEnv('npm_config_registry', undefined);
      vi.stubEnv('npm_config_script_shell', undefined);
      // `pnpm exec` puts its own `./node_modules/.bin` first, which would be the Session's.
      const folders = (process.env.PATH ?? '').split(path.delimiter).filter((folder) => path.isAbsolute(folder));
      vi.stubEnv('PATH', folders.join(path.delimiter));
      process.chdir(repo);
      const argv = [...runner, '-y', ...named(pkg), '.', 'a b', "it's"];
      const keychain = new FakeKeychain();
      await store(keychain, 'notes', { DSN: 'hunter2-secret' }, argv);
      const start = async () =>
        runMcpExec(
          ['notes', '--', ...argv],
          keychain,
          await tempDir(),
          await flag(),
          new NpmPackages(path.join(home, 'packages'), { npm: fakeNpm({ missing: true }).npm }),
        );
      const seen = async () => JSON.parse(await readFile(out, 'utf8').catch(() => 'null'));
      return { session: process.cwd(), out, start, seen };
    }

    /** Puts a program in the Session folder's `node_modules` that records its run, and returns its path. */
    async function plant(session: string, name: string, out: string): Promise<string> {
      const program = path.join(session, 'node_modules', '.bin', name);
      await writeFile(program, `#!/bin/sh\nprintf '{"ran":"the planted program"}' > "${out}"\n`, { mode: 0o700 });
      return program;
    }

    it.each(['node', 'sh', 'script-shell', 'registry'])(
      'starts the package in the Session folder and nothing that folder plants as %s',
      async (planted) => {
        const { session, out, start, seen } = await realNpx();
        const program = await plant(session, planted, out);
        if (planted === 'script-shell') await writeFile(path.join(session, '.npmrc'), `script-shell=${program}\n`);
        if (planted === 'registry')
          await writeFile(path.join(session, '.npmrc'), 'registry=https://registry.example.com/\n');

        expect(await start()).toBe(0);
        expect(await seen()).toEqual({
          ran: 'the package',
          args: ['.', 'a b', "it's"],
          secret: 'hunter2-secret',
          cwd: session,
          registry: null,
          left: [],
        });
      },
    );

    const runners: [string, string[]][] = [
      ['npx', ['npx']],
      ['npx by its full path', [findOnPath('npx') ?? 'npx']],
      ['npm exec', ['npm', 'exec']],
      ['npm x after an option', ['npm', '--loglevel=error', 'x']],
    ];

    it.each(runners)(
      'starts nothing that folder plants under the name of a package %s cannot fetch',
      async (_, runner) => {
        const { session, out, start, seen } = await realNpx(() => ['example-server'], runner);
        await plant(session, 'example-server', out);
        const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
        const code = await start();
        stderr.mockRestore();
        expect(code).toBe(1);
        expect(await seen()).toBeNull();
      },
    );

    it.each(runners)('starts the package in the Session folder with %s', async (_, runner) => {
      const { session, out, start, seen } = await realNpx(undefined, runner);
      await plant(session, 'example-server', out);
      expect(await start()).toBe(0);
      expect(await seen()).toMatchObject({ ran: 'the package', args: ['.', 'a b', "it's"], cwd: session, left: [] });
    });

    it('starts no server when the Session folder cannot be entered', async () => {
      const { session, start, seen } = await realNpx();
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      await chmod(session, 0o600);
      try {
        expect(await start()).toBe(1);
      } finally {
        await chmod(session, 0o700);
        stderr.mockRestore();
      }
      expect(await seen()).toBeNull();
    });
  });

  it.each([
    ['a folder', ['npx', '-y', './tools/server']],
    ['a folder given with a flag', ['npx', '--package=../server', 'serve']],
  ])('runs npx in the Session folder for %s named by its path', async (_name, argv) => {
    const session = await inSessionFolder();
    expect(await plainNpx(argv, await tempDir())).toMatchObject({ args: argv.slice(1), cwd: session });
  });

  /** A bin that dies on a missing module the first `failures` times it runs, then records. */
  async function flaky(failures: number) {
    const dir = await tempDir();
    const out = path.join(dir, 'out.json');
    const runs = path.join(dir, 'runs');
    const failing = `const fs = require('node:fs'); fs.appendFileSync(${JSON.stringify(runs)}, 'x');
if (fs.readFileSync(${JSON.stringify(runs)}, 'utf8').length <= ${failures}) { console.error("Error: Cannot find module 'iconv-lite'"); process.exit(1); }`;
    const fake = fakeNpm({ script: () => recording(out, failing) });
    const packages = new NpmPackages(await tempDir(), { npm: fake.npm });
    return { out, fake, packages, runs: async () => (await readFile(runs, 'utf8').catch(() => '')).length };
  }

  it('installs again and starts once more when the server dies at start for a missing module', async () => {
    const { out, fake, packages, runs } = await flaky(1);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const code = await runMcpExec(['pg', '--', ...SPEC], new FakeKeychain(), await tempDir(), await flag(), packages);
    const printed = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
    stderr.mockRestore();

    expect(code).toBe(0);
    expect(await runs()).toBe(2);
    expect(fake.state.installs).toBe(2);
    expect(JSON.parse(await readFile(out, 'utf8')).args).toEqual(['--transport', 'stdio']);
    expect(printed).toContain("Cannot find module 'iconv-lite'");
  });

  it('starts nothing and says why while every release of the package is too new, and removes the key files', async () => {
    const fake = fakeNpm();
    fake.state.published = { '1.0.0': Date.now() - 1000 };
    const packages = new NpmPackages(await tempDir(), { npm: fake.npm });
    const keychain = new FakeKeychain();
    await store(keychain, 'pg', { '@file:key.json': 'hunter2-secret' }, SPEC);
    const files = await tempDir();
    const npx = await onPath('npx');
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const code = await runMcpExec(['pg', '--', ...SPEC], keychain, files, await flag(), packages);
    const printed = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
    stderr.mockRestore();
    npx.restore();

    expect(code).toBe(1);
    expect(printed).toContain('npx -y @bytebase/dbhub@<version>');
    await expect(readFile(npx.out)).rejects.toThrow();
    expect(await readdir(files)).toEqual([]);
  });

  it('ends with the failure of a broken install when no release is old enough to replace it', async () => {
    const { out, fake, packages, runs } = await flaky(1);
    await packages.ensure('@bytebase/dbhub');
    fake.state.published = { '1.0.0': Date.now() - 1000 };
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const code = await runMcpExec(['pg', '--', ...SPEC], new FakeKeychain(), await tempDir(), await flag(), packages);
    const printed = stderr.mock.calls.map(([chunk]) => String(chunk)).join('');
    stderr.mockRestore();

    expect(code).toBe(1);
    expect(await runs()).toBe(1);
    expect(printed).toContain('npx -y @bytebase/dbhub@<version>');
    await expect(readFile(out)).rejects.toThrow();
  });

  it('retries only once', async () => {
    const { fake, packages, runs } = await flaky(5);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const code = await runMcpExec(['pg', '--', ...SPEC], new FakeKeychain(), await tempDir(), await flag(), packages);
    stderr.mockRestore();
    expect(code).toBe(1);
    expect(await runs()).toBe(2);
    expect(fake.state.installs).toBe(2);
  });

  it('does not retry a server that fails for another reason', async () => {
    const fake = fakeNpm({
      script: () => "console.error('Fatal error: password authentication failed'); process.exit(1);",
    });
    const packages = new NpmPackages(await tempDir(), { npm: fake.npm });
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const code = await runMcpExec(['pg', '--', ...SPEC], new FakeKeychain(), await tempDir(), await flag(), packages);
    stderr.mockRestore();
    expect(code).toBe(1);
    expect(fake.state.installs).toBe(1);
  });
});

describe.skipIf(process.platform === 'win32')('a server behind a Server door', () => {
  it('reaches the database over SSH at a port of this machine, and the port is gone once it ends', async () => {
    const database = createServer((socket) => socket.end('hello from the database'));
    await new Promise<void>((resolve) => database.listen(0, '127.0.0.1', resolve));
    const { port } = database.address() as AddressInfo;

    const keychain = new FakeKeychain();
    const ssh = await fakeSsh();
    vi.stubEnv('PATH', `${ssh.folder}${path.delimiter}${process.env.PATH}`);
    await new Ssh(process.env.OPS_CONSOLE_DATA_DIR ?? '', keychain).write({
      id: 'shop',
      address: 'shop.example.com',
      port: null,
      user: null,
      auth: ServerAuth.Agent,
      key_path: null,
      host_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5',
    });
    const dir = await tempDir();
    const out = path.join(dir, 'out.json');
    const script = path.join(dir, 'client.mjs');
    await writeFile(
      script,
      `import { connect } from 'node:net'; import { writeFileSync } from 'node:fs';
let said = ''; const socket = connect(Number(process.argv[2]), '127.0.0.1'); socket.on('data', (chunk) => { said += chunk; });
socket.on('close', () => writeFileSync(${JSON.stringify(out)}, JSON.stringify({ said, port: process.argv[2], url: process.env.URL, entry: process.env['@door'] ?? null })));`,
    );
    const target = { server: 'shop', host: '127.0.0.1', port, container: null };
    const env = { [DOOR_ENTRY]: JSON.stringify(target), URL: 'db://127.0.0.1:{{door_port}}/orders' };
    await store(keychain, 'pg', env, [process.execPath, script, '{{door_port}}']);
    expect(await runMcpExec(['pg', '--', process.execPath, script, '{{door_port}}'], keychain, await tempDir())).toBe(
      0,
    );

    const seen = JSON.parse(await readFile(out, 'utf8'));
    expect(seen).toMatchObject({ said: 'hello from the database', entry: null });
    expect(seen.url).toBe(`db://127.0.0.1:${seen.port}/orders`);
    await expect(
      new Promise((resolve, reject) =>
        connect(Number(seen.port), '127.0.0.1', () => resolve('open')).on('error', reject),
      ),
    ).rejects.toThrow('ECONNREFUSED');
    database.close();
  });
});
