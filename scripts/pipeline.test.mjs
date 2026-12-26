import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { onlySite } from './changed-parts.mjs';
import { pinnedInstall, unpinned } from './pinned-packages.mjs';
import { pruneApp } from './prune.mjs';
import { nextSite } from './site-branch.mjs';
import { addWindowsRuntime } from './windows-runtime.mjs';

let dir;
let count;
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', dir, ...args], {
    encoding: 'utf8',
  }).trim();

/** A commit that changes `files`; gives its id. */
function commit(...files) {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), String(count++));
  }
  git('add', '-A');
  git('commit', '-qm', files.join(' '));
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'ops-console-site-'));
  count = 0;
  git('init', '-q');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const next = (site, released) => nextSite({ git, site, main: 'HEAD', released });

describe('the commit the site is built from', () => {
  it('is a change to the site alone, with no release', () => {
    const start = commit('backend/a.ts');
    commit('frontend/a.ts');
    const site = commit('site/index.html');
    assert.equal(next(start, start), site);
  });

  it('waits for the release that ships the app the site changed with, and holds what follows', () => {
    const start = commit('backend/a.ts');
    const both = commit('backend/a.ts', 'site/index.html');
    const after = commit('site/index.html');
    assert.equal(next(start, start), null);
    assert.equal(next(start, both), after);
  });

  it('stays where it is when it shows everything already', () => {
    const start = commit('site/index.html');
    assert.equal(next(start, start), null);
  });
});

describe('the packages in the release archive', () => {
  const lockfile = `
lockfileVersion: '9.0'
importers:
  backend:
    dependencies:
      left: { specifier: ^1.0.0, version: 1.2.0(peer@3.0.0) }
      other: { specifier: ^5.0.0, version: 5.0.0 }
packages:
  left@1.2.0: { resolution: { integrity: sha512-left } }
  '@scope/tool@2.0.0-mac': { resolution: { integrity: sha512-tool } }
  peer@3.0.0: { resolution: { integrity: sha512-peer } }
  other@5.0.0: { resolution: { integrity: sha512-other } }
snapshots:
  left@1.2.0(peer@3.0.0):
    dependencies: { peer: 3.0.0 }
    optionalDependencies: { '@scope/tool-mac': '@scope/tool@2.0.0-mac' }
  '@scope/tool@2.0.0-mac': {}
  peer@3.0.0: {}
  other@5.0.0: {}
`;
  const files = pinnedInstall(lockfile, 'allowBuilds: { left: true }', ['left']);
  /** Lays down a package as an install does: `name` at `version`, in `folder`. */
  function place(folder, name, version) {
    mkdirSync(path.join(dir, folder), { recursive: true });
    writeFileSync(path.join(dir, folder, 'package.json'), JSON.stringify({ name, version }));
  }

  it('come from the lockfile at the exact version, with what they need and nothing else', () => {
    assert.deepEqual(JSON.parse(files['package.json']).dependencies, { left: '1.2.0' });
    for (const hash of ['sha512-left', 'sha512-tool', 'sha512-peer']) assert.ok(files['pnpm-lock.yaml'].includes(hash));
    assert.ok(!files['pnpm-lock.yaml'].includes('sha512-other'));
  });

  it('are refused when one is at a version the lockfile does not name', async () => {
    place('node_modules/left', 'left', '1.2.0');
    place('node_modules/@scope/tool-mac', '@scope/tool', '2.0.0-mac');
    place('node_modules/left/node_modules/peer', 'peer', '3.0.0');
    assert.deepEqual(await unpinned(files['pnpm-lock.yaml'], dir), []);
    place('node_modules/left/node_modules/peer', 'peer', '3.0.1');
    assert.deepEqual(await unpinned(files['pnpm-lock.yaml'], dir), ['peer@3.0.1']);
  });
});

describe('what the release archive leaves out', () => {
  /** Lays down `files` as empty files in a daemon folder, prunes it and gives what is left. */
  async function left(platform, arch, files) {
    const app = path.join(dir, 'app');
    for (const file of files) {
      mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
      writeFileSync(path.join(app, file), '');
    }
    await pruneApp(app, platform, arch);
    return files.filter((file) => existsSync(path.join(app, file)));
  }

  it("is other systems' native builds, their sources and debug symbols", async () => {
    const files = [
      'node_modules/better-sqlite3/deps/sqlite3/sqlite3.c',
      'node_modules/better-sqlite3/lib/index.js',
      'node_modules/better-sqlite3/prebuilds/linux-x64.node',
      'node_modules/better-sqlite3/prebuilds/linuxmusl-x64.node',
      'node_modules/better-sqlite3/prebuilds/win32-x64.node',
      'node_modules/node-pty/build/Release/obj.target/pty/pty.o',
      'node_modules/node-pty/build/Release/pty.node',
      'node_modules/node-pty/lib/index.js',
      'node_modules/node-pty/prebuilds/darwin-arm64/pty.node',
      'node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe',
      'node_modules/node-pty/prebuilds/win32-x64/pty.node',
      'node_modules/node-pty/prebuilds/win32-x64/pty.pdb',
    ];
    assert.deepEqual(await left('win32', 'x64', files), [
      'node_modules/better-sqlite3/lib/index.js',
      'node_modules/better-sqlite3/prebuilds/win32-x64.node',
      'node_modules/node-pty/build/Release/pty.node',
      'node_modules/node-pty/lib/index.js',
      'node_modules/node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe',
      'node_modules/node-pty/prebuilds/win32-x64/pty.node',
    ]);
  });

  it('is type files, source maps and the snapshots Drizzle Kit compares', async () => {
    const files = [
      'drizzle/0001_start.sql',
      'drizzle/meta/0001_snapshot.json',
      'drizzle/meta/_journal.json',
      'main.js',
      'main.js.map',
      'node_modules/zod/LICENSE',
      'node_modules/zod/index.d.cts',
      'node_modules/zod/index.d.mts',
      'node_modules/zod/index.d.ts',
      'node_modules/zod/index.js',
    ];
    assert.deepEqual(await left('linux', 'x64', files), [
      'drizzle/0001_start.sql',
      'drizzle/meta/_journal.json',
      'main.js',
      'node_modules/zod/LICENSE',
      'node_modules/zod/index.js',
    ]);
  });
});

describe("Microsoft's C++ runtime in the Windows archive", () => {
  /** Writes a Windows binary of the least that names its processor and the DLLs it imports. */
  function binary(file, machine, imports) {
    const bytes = Buffer.alloc(0x600);
    const [pe, sections, table, raw] = [0x40, 0x148, 0x1000, 0x200];
    bytes.write('MZ', 0);
    bytes.writeUInt32LE(pe, 0x3c);
    bytes.write('PE', pe);
    bytes.writeUInt16LE({ x64: 0x8664, arm64: 0xaa64 }[machine], pe + 4);
    bytes.writeUInt16LE(1, pe + 6);
    bytes.writeUInt16LE(240, pe + 20);
    bytes.writeUInt16LE(0x20b, pe + 24);
    bytes.writeUInt32LE(table, pe + 24 + 112 + 8);
    bytes.writeUInt32LE(table, sections + 12);
    bytes.writeUInt32LE(0x400, sections + 16);
    bytes.writeUInt32LE(raw, sections + 20);
    for (const [index, name] of imports.entries()) {
      const at = 0x100 + index * 0x40;
      bytes.writeUInt32LE(table + at, raw + index * 20 + 12);
      bytes.write(name, raw + at);
    }
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), bytes);
  }
  const add = () => addWindowsRuntime(path.join(dir, 'stage'), path.join(dir, 'system'));

  it('lies beside each module that needs it, with what the runtime itself needs', async () => {
    binary('stage/keyring/keyring.node', 'arm64', ['KERNEL32.dll', 'VCRUNTIME140.dll']);
    binary('stage/pty/pty.node', 'arm64', ['KERNEL32.dll']);
    // This one brought its own.
    binary('stage/voice/voice.dll', 'arm64', ['VCRUNTIME140.dll']);
    binary('stage/voice/vcruntime140.dll', 'arm64', []);
    writeFileSync(path.join(dir, 'stage/readme.exe'), 'no Windows binary');
    binary('system/VCRUNTIME140.dll', 'arm64', ['VCRUNTIME140_1.dll', 'api-ms-win-crt-heap-l1-1-0.dll']);
    binary('system/VCRUNTIME140_1.dll', 'arm64', []);
    await add();
    assert.deepEqual(readdirSync(path.join(dir, 'stage/keyring')).sort(), [
      'VCRUNTIME140.dll',
      'VCRUNTIME140_1.dll',
      'keyring.node',
    ]);
    assert.deepEqual(readdirSync(path.join(dir, 'stage/pty')), ['pty.node']);
    assert.equal(readdirSync(path.join(dir, 'stage/voice')).length, 2);
  });

  it('stops the build when this machine has none for that processor', async () => {
    binary('stage/keyring.node', 'arm64', ['VCRUNTIME140.dll']);
    await assert.rejects(add(), /keyring\.node needs VCRUNTIME140\.dll for arm64; .* is missing/);
    binary('system/VCRUNTIME140.dll', 'x64', []);
    await assert.rejects(add(), /is x64/);
  });
});

describe('a release job on the self-hosted Mac', { skip: process.platform === 'win32' }, () => {
  /** Runs `scripts/job-home.sh` as run `id`, with a `security` that does nothing; gives what it set for later steps. */
  function jobHome(command, id) {
    const at = (name) => path.join(dir, name);
    for (const folder of ['bin', 'temp', 'runner']) mkdirSync(at(folder), { recursive: true });
    writeFileSync(at('bin/security'), '#!/bin/sh\n', { mode: 0o755 });
    writeFileSync(at('env'), '');
    const run = spawnSync('sh', [fileURLToPath(new URL('./job-home.sh', import.meta.url)), command], {
      encoding: 'utf8',
      env: {
        PATH: `${at('bin')}:/usr/bin:/bin`,
        HOME: at('runner'),
        RUNNER_TEMP: at('temp'),
        GITHUB_ENV: at('env'),
        GITHUB_RUN_ID: id,
        GITHUB_RUN_ATTEMPT: '1',
      },
    });
    assert.equal(run.status, 0, run.stderr);
    return Object.fromEntries(
      readFileSync(at('env'), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
  }

  it('starts in an empty home folder of its own and leaves nothing for the next', () => {
    const first = jobHome('make', '1');
    assert.equal(path.dirname(first.HOME), path.join(dir, 'temp'));
    writeFileSync(path.join(first.HOME, 'planted'), '');
    // The first job never got to its last step.
    const second = jobHome('make', '2');
    assert.equal(existsSync(path.join(second.HOME, 'planted')), false);
    assert.notEqual(second.JOB_KEYCHAIN, first.JOB_KEYCHAIN);
    for (const folder of [path.dirname(second.JOB_KEYCHAIN), second.APP_BUILDER_TMP_DIR]) {
      assert.ok(folder.startsWith(second.HOME) && existsSync(folder));
    }
    writeFileSync(path.join(dir, 'runner', 'kept'), '');
    jobHome('remove', '2');
    assert.deepEqual(readdirSync(path.join(dir, 'temp')), []);
    // Without a home folder of the job's own there is nothing to remove, and the runner's stays.
    jobHome('remove', '2');
    assert.ok(existsSync(path.join(dir, 'runner', 'kept')));
  });

  it('takes that folder before it installs anything, and gives it up whatever happens', () => {
    const { load } = createRequire(new URL('../backend/package.json', import.meta.url))('js-yaml');
    const { jobs } = load(readFileSync(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'));
    const onMac = Object.values(jobs).filter((job) => JSON.stringify(job).includes('vars.MAC_RUNNER'));
    assert.equal(onMac.length, 2);
    const selfHosted = "matrix.os == 'darwin' && runner.environment == 'self-hosted'";
    for (const { steps } of onMac) {
      assert.match(steps[0].uses, /^actions\/checkout@/);
      assert.deepEqual([steps[1].if, steps[1].run], [selfHosted, 'sh scripts/job-home.sh make']);
      const last = steps.at(-1);
      assert.deepEqual([last.if, last.run], [`always() && ${selfHosted}`, 'sh scripts/job-home.sh remove']);
    }
  });
});

describe('what a push checks', () => {
  it('runs the site checks alone for the site and docs', () => {
    assert.equal(onlySite(['site/index.html', 'docs/specs/website.md', 'README.md']), true);
    assert.equal(onlySite(['site/index.html', 'shared/src/connectors.ts']), false);
    assert.equal(onlySite(['site/index.html', 'package.json']), false);
    assert.equal(onlySite([]), false);
  });
});

describe('the pre-push hook', { skip: process.platform === 'win32' }, () => {
  /** Runs the hook for a push of `shas`, with a `pnpm` that prints its script and exits with `code`. */
  function push(shas, code = 0) {
    const bin = path.join(dir, '.git', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\necho "ran $1"\nexit ${code}\n`, { mode: 0o755 });
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./pre-push.mjs', import.meta.url))], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      input: shas.map((sha) => `refs/heads/a ${sha} refs/heads/a ${'0'.repeat(40)}\n`).join(''),
    });
    return { code: run.status, out: run.stdout + run.stderr };
  }

  it('runs every check once for the same files, and stops a push that fails', () => {
    const head = commit('backend/a.ts');
    const failed = push([head], 1);
    assert.equal(failed.code, 1);
    assert.match(failed.out, /ran check\n/);
    assert.match(push([head]).out, /ran check\n/);
    const again = push([head], 1);
    assert.equal(again.code, 0);
    assert.doesNotMatch(again.out, /ran /);
  });

  it('refuses a commit that is not checked out, and files that are not committed', () => {
    const other = commit('backend/a.ts');
    const head = commit('backend/a.ts');
    assert.equal(push([other]).code, 1);
    writeFileSync(path.join(dir, 'backend/b.ts'), '');
    const dirty = push([head]);
    assert.equal(dirty.code, 1);
    assert.doesNotMatch(dirty.out, /ran /);
  });

  it('lets a push that only deletes through', () => {
    commit('backend/a.ts');
    const gone = push(['0'.repeat(40)], 1);
    assert.deepEqual(gone, { code: 0, out: '' });
  });
});
