import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, readdir, readFile, readlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { REPO, type Result, run, tempDir } from './helpers';
import { serve } from './release-server';

// install.ps1 runs on Windows only: junctions, the user's PATH in the registry, Windows' own tar.
const onWindows = process.platform === 'win32';
const ZIP = 'ops-console-win32-x64.zip';
const tar = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe');

/** A release folder with the Windows zip and checksums.txt; the zip's Node is a copy of the Node running the tests. */
async function makeWindowsRelease(version: string): Promise<string> {
  const stage = await tempDir('stage-');
  await writeFile(path.join(stage, 'VERSION'), `${version}\n`);
  await mkdir(path.join(stage, 'bin'));
  for (const file of ['ops-console.cmd', 'ops-console-helper.mjs']) {
    await cp(path.join(REPO, 'cli/bin', file), path.join(stage, 'bin', file));
  }
  await cp(path.join(REPO, 'scripts/scoop/entry.ps1'), path.join(stage, 'scoop-entry.ps1'));
  await mkdir(path.join(stage, 'node'));
  await cp(process.execPath, path.join(stage, 'node/node.exe'));
  await mkdir(path.join(stage, 'cli'));
  await cp(path.join(REPO, 'cli/dist/ops-console.js'), path.join(stage, 'cli/ops-console.js'));
  await writeFile(path.join(stage, 'cli/package.json'), '{ "type": "module" }\n');
  await cp(path.join(REPO, 'install.ps1'), path.join(stage, 'install.ps1'));

  const release = await tempDir('release-');
  const zipped = spawnSync(tar, ['-a', '-cf', path.join(release, ZIP), '-C', stage, '.']);
  if (zipped.status !== 0) throw new Error(String(zipped.stderr));
  const sum = createHash('sha256')
    .update(await readFile(path.join(release, ZIP)))
    .digest('hex');
  await writeFile(path.join(release, 'checksums.txt'), `${sum}  ${ZIP}\n`);
  return release;
}

type Machine = { localAppData: string; installDir: string; env: NodeJS.ProcessEnv };

async function machine(release: string): Promise<Machine> {
  const localAppData = await tempDir('localappdata-');
  return {
    localAppData,
    installDir: path.join(localAppData, 'ops-console'),
    env: {
      ...process.env,
      LOCALAPPDATA: localAppData,
      OPS_CONSOLE_RELEASE_URL: pathToFileURL(release).href,
      // The user's real PATH stays as it is; the test with the link puts it back.
      OPS_CONSOLE_NO_LINK: '1',
    },
  };
}

function install(shell: string, m: Machine, env: NodeJS.ProcessEnv = {}): Promise<Result> {
  return run(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(REPO, 'install.ps1')], {
    ...m.env,
    ...env,
  });
}

/** Runs a .cmd the way a terminal does: Node runs batch files only through cmd, given the line as typed. */
function cmd(file: string, ...args: string[]): Result {
  const line = `"${[file, ...args].map((arg) => `"${arg}"`).join(' ')}"`;
  const result = spawnSync('cmd.exe', ['/d', '/s', '/c', line], { encoding: 'utf8', windowsVerbatimArguments: true });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const currentTarget = async (m: Machine) => path.basename(await readlink(path.join(m.installDir, 'current')));

let release100: string;
let release110: string;
let release120: string;

beforeAll(async () => {
  if (!onWindows) return;
  [release100, release110, release120] = await Promise.all([
    makeWindowsRelease('1.0.0'),
    makeWindowsRelease('1.1.0'),
    makeWindowsRelease('1.2.0'),
  ]);
});

// Windows PowerShell 5.1 is the floor; PowerShell 7 must work too.
describe.runIf(onWindows).each(['powershell', 'pwsh'])('install.ps1 under %s', (shell) => {
  it('installs a checked release under LOCALAPPDATA behind a current junction', async () => {
    const m = await machine(release100);

    const result = await install(shell, m);

    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('Installed ops-console 1.0.0');
    expect((await lstat(path.join(m.installDir, 'current'))).isSymbolicLink()).toBe(true);
    expect(await currentTarget(m)).toBe('1.0.0');
    const version = cmd(path.join(m.installDir, 'current/bin/ops-console.cmd'), '--version');
    expect(version.stdout.trim()).toBe('1.0.0');
  });

  it('resumes a download whose connection drops', async () => {
    const m = await machine(release100);
    const server = await serve(release100, 'drops');
    try {
      const result = await install(shell, m, { ...server.env, OPS_CONSOLE_PROGRESS: '1' });

      expect(result.stdout).toContain('Installed ops-console 1.0.0');
      expect(result.stdout).toMatch(/ of \d+ MB, 100%/);
      expect(server.ranges.at(-1)).toMatch(/^bytes=[1-9]\d*-$/);
    } finally {
      server.close();
    }
  });

  it('gives up on a connection that stands still, and installs nothing', async () => {
    const m = await machine(release100);
    const server = await serve(release100, 'stalls');
    try {
      const result = await install(shell, m, { ...server.env, OPS_CONSOLE_STALL_SECONDS: '1' });

      expect(result.code).not.toBe(0);
      expect(result.stderr).toMatch(/could not download/);
      expect(server.ranges).toHaveLength(5);
      expect(await readdir(path.join(m.installDir, 'versions'))).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('refuses a zip whose checksum does not match, and leaves current alone', async () => {
    const m = await machine(release100);
    await install(shell, m);
    const tampered = await makeWindowsRelease('1.1.0');
    await writeFile(path.join(tampered, 'checksums.txt'), `${'0'.repeat(64)}  ${ZIP}\n`);

    const result = await install(shell, m, { OPS_CONSOLE_RELEASE_URL: pathToFileURL(tampered).href });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/checksum mismatch/);
    expect(await readdir(path.join(m.installDir, 'versions'))).toEqual(['1.0.0']);
    expect(await currentTarget(m)).toBe('1.0.0');
  });

  it('keeps the current and previous versions and removes older ones', async () => {
    const m = await machine(release100);
    await install(shell, m);
    await install(shell, m, { OPS_CONSOLE_RELEASE_URL: pathToFileURL(release110).href });
    await install(shell, m, { OPS_CONSOLE_RELEASE_URL: pathToFileURL(release120).href });

    expect((await readdir(path.join(m.installDir, 'versions'))).sort()).toEqual(['1.1.0', '1.2.0']);
    expect(await currentTarget(m)).toBe('1.2.0');
  });

  it("installs through the Scoop manifest's installer script and entry command on first run", async () => {
    const m = await machine(release100);
    const sum = (await readFile(path.join(release100, 'checksums.txt'), 'utf8')).split(' ')[0] ?? '';
    const { renderManifest } = (await import(path.join(REPO, 'scripts/scoop/render.mjs'))) as {
      renderManifest(input: { version: string; sha256: string }): string;
    };
    const manifest = JSON.parse(renderManifest({ version: '1.0.0', sha256: sum }));
    // What Scoop does: the download under its `#/` name in the app folder, then the installer script with $dir set.
    const dir = await tempDir('scoop-app-');
    await cp(path.join(release100, ZIP), path.join(dir, 'ops-console.download'));
    const installer = await run(
      shell,
      [
        '-NoProfile',
        '-Command',
        `$dir = $env:SCOOP_DIR\n${manifest.architecture['64bit'].installer.script.join('\n')}`,
      ],
      { ...process.env, SCOOP_DIR: dir },
    );
    expect(installer.code, installer.stderr).toBe(0);

    const env = { ...m.env, OPS_CONSOLE_RELEASE_URL: '', OPS_CONSOLE_NO_LINK: '' };
    const entry = path.join(dir, manifest.bin);
    const result = await run(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', entry, '--version'], env);

    expect(result.stderr).toContain('ops-console: installing 1.0.0');
    expect(result.stdout.trim().split(/\r?\n/).pop()).toBe('1.0.0');
    expect(await currentTarget(m)).toBe('1.0.0');
  });

  // Writes the runner's own user PATH, then puts it back.
  it.runIf(process.env.CI)("puts the bin folder's ops-console.cmd on the user's PATH once", async () => {
    const m = await machine(release100);
    const read = "(Get-Item -LiteralPath 'HKCU:\\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames')";
    const before = (await run(shell, ['-NoProfile', '-Command', read], process.env)).stdout.trim();
    try {
      await install(shell, m, { OPS_CONSOLE_NO_LINK: '' });
      const again = await install(shell, m, { OPS_CONSOLE_NO_LINK: '' });

      const bin = path.join(m.installDir, 'bin');
      const after = (await run(shell, ['-NoProfile', '-Command', read], process.env)).stdout.trim();
      expect(after.split(';').filter((entry) => entry === bin)).toHaveLength(1);
      expect(again.stdout).not.toContain('Added');
      expect(cmd(path.join(bin, 'ops-console.cmd'), '--version').stdout.trim()).toBe('1.0.0');
    } finally {
      await run(
        shell,
        [
          '-NoProfile',
          '-Command',
          "Set-ItemProperty -LiteralPath 'HKCU:\\Environment' -Name Path -Type ExpandString -Value $env:BEFORE",
        ],
        { ...process.env, BEFORE: before },
      );
    }
  });
});
