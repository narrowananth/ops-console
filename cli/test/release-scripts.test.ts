import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO } from './helpers';

const nightly = async () =>
  (await import(path.join(REPO, 'scripts/nightly.mjs'))) as {
    nightlyVersion(base: string, date: string, run: number): string;
  };
const cask = async () =>
  (await import(path.join(REPO, 'scripts/homebrew/render-cask.mjs'))) as {
    renderCask(input: { version: string; sha256Arm64: string; sha256X64: string }): string;
  };
const scoop = async () =>
  (await import(path.join(REPO, 'scripts/scoop/render-desktop.mjs'))) as {
    renderDesktopManifest(input: { version: string; sha256: string; arm64Sha256?: string }): string;
  };

describe('a nightly', () => {
  it('is versioned after the last stable release, by date and run', async () => {
    const { nightlyVersion } = await nightly();
    expect(nightlyVersion('2.2.0', '20261221', 412)).toBe('2.2.1-nightly.20261221.412');
    expect(() => nightlyVersion('2.2.0', '2026-12-21', 1)).toThrow();
  });
});

describe('the Desktop app in Homebrew and Scoop', () => {
  const sum = 'a'.repeat(64);
  it('renders a cask for each Mac with the formula it needs', async () => {
    const { renderCask } = await cask();
    const text = renderCask({ version: '2.3.0', sha256Arm64: sum, sha256X64: 'b'.repeat(64) });
    expect(text).toContain('cask "ops-console-desktop" do');
    expect(text).toContain('version "2.3.0"');
    expect(text).toContain('download/v#{version}/ops-console-desktop-mac-#{arch}.dmg');
    expect(text).toContain('depends_on formula: "narrowananth/ops-console/ops-console"');
    // `brew style --cask` fails the tap job without these two.
    expect(text).toContain('depends_on :macos');
    expect(text).toContain('homepage "https://opsconsole.org/"');
    expect(text).toContain('app "Ops Console.app"');
    expect(() => renderCask({ version: '2.3.0-nightly.20261221.1', sha256Arm64: sum, sha256X64: sum })).toThrow();
  });

  it("renders a Scoop manifest that unpacks the app from the installer's archive", async () => {
    const { renderDesktopManifest } = await scoop();
    const manifest = JSON.parse(renderDesktopManifest({ version: '2.3.0', sha256: sum }));
    expect(manifest.architecture['64bit'].url).toBe(
      'https://github.com/narrowananth/ops-console/releases/download/v2.3.0/ops-console-desktop-win-x64.exe#/dl.7z',
    );
    expect(manifest.depends).toBe('ops-console');
    expect(manifest.shortcuts).toEqual([['Ops Console.exe', 'Ops Console']]);
    expect(manifest.architecture['64bit'].installer.script[0]).toContain('app-64.7z');
    expect(manifest.architecture.arm64).toBeUndefined();
  });

  it('adds the ARM64 installer, which unpacks its own archive', async () => {
    const { renderDesktopManifest } = await scoop();
    const manifest = JSON.parse(renderDesktopManifest({ version: '2.3.0', sha256: sum, arm64Sha256: 'c'.repeat(64) }));
    expect(manifest.architecture.arm64.url).toBe(
      'https://github.com/narrowananth/ops-console/releases/download/v2.3.0/ops-console-desktop-win-arm64.exe#/dl.7z',
    );
    expect(manifest.architecture.arm64.hash).toBe('c'.repeat(64));
    expect(manifest.architecture.arm64.installer.script[0]).toContain('app-arm64.7z');
  });
});

const aur = async () =>
  (await import(path.join(REPO, 'scripts/aur/render.mjs'))) as {
    renderPkgbuild(input: { version: string; sha256X64: string; sha256Arm64: string; entrySha256: string }): string;
    renderSrcinfo(input: { version: string; sha256X64: string; sha256Arm64: string; entrySha256: string }): string;
  };
const npmLauncher = async () =>
  (await import(path.join(REPO, 'scripts/npm/launcher.mjs'))) as {
    installedPaths(platform: string, home: string, env: Record<string, string>): { command: string; version: string };
    launchPlan(input: { platform: string; installed: boolean; folder: string; args: string[] }): {
      kind: string;
      file?: string;
      args?: string[];
      text?: string;
    }[];
  };
const npmBuild = async () =>
  (await import(path.join(REPO, 'scripts/npm/build.mjs'))) as {
    build(version: string, out: string): Promise<void>;
    packageJson(version: string): { name: string; bin: Record<string, string>; publishConfig: { tag: string } };
  };

describe('the AUR package', () => {
  const input = {
    version: '3.2.0',
    sha256X64: 'a'.repeat(64),
    sha256Arm64: 'b'.repeat(64),
    entrySha256: 'c'.repeat(64),
  };

  it('keeps each architecture its own tarball and the shared entry command', async () => {
    const { renderPkgbuild } = await aur();
    const text = renderPkgbuild(input);
    expect(text).toContain('pkgname=ops-console-bin');
    expect(text).toContain('pkgver=3.2.0');
    expect(text).toContain("arch=('x86_64' 'aarch64')");
    expect(text).toContain(
      "source_x86_64=('ops-console-linux-x64.tar.gz::https://github.com/narrowananth/ops-console/releases/download/v3.2.0/ops-console-linux-x64.tar.gz')",
    );
    expect(text).toContain(`sha256sums_aarch64=('${'b'.repeat(64)}')`);
    expect(text).toContain('scripts/homebrew/entry.sh');
    expect(text).toContain('ln -s /usr/lib/ops-console/bin/ops-console "$pkgdir/usr/bin/ops-console"');
  });

  it('writes a .SRCINFO that agrees with the PKGBUILD', async () => {
    const { renderSrcinfo } = await aur();
    const text = renderSrcinfo(input);
    expect(text).toMatch(/^pkgbase = ops-console-bin\n/);
    expect(text).toContain('\tpkgver = 3.2.0');
    expect(text).toContain(`\tsha256sums_x86_64 = ${'a'.repeat(64)}`);
    expect(text).toContain('\npkgname = ops-console-bin\n');
  });

  it('refuses a nightly or a bad checksum', async () => {
    const { renderPkgbuild } = await aur();
    expect(() => renderPkgbuild({ ...input, version: '3.2.1-nightly.20261222.1' })).toThrow();
    expect(() => renderPkgbuild({ ...input, sha256X64: 'zz' })).toThrow();
  });
});

describe('the npm launcher', () => {
  it('installs the pinned release first when none is there, then runs the command', async () => {
    const { launchPlan } = await npmLauncher();
    const plan = launchPlan({ platform: 'linux', installed: false, folder: '/pkg/bin', args: ['status'] });
    expect(plan).toEqual([
      { kind: 'install', file: 'sh', args: ['/pkg/bin/install.sh'] },
      { kind: 'run', args: ['status'] },
    ]);
  });

  it.skipIf(process.platform === 'win32')(
    'installs with the script it carries and fetches only the release',
    async () => {
      const folder = mkdtempSync(path.join(tmpdir(), 'npm-launcher-'));
      try {
        const { build } = await npmBuild();
        await build('3.2.0', path.join(folder, 'package'));
        // A curl that writes down what it was asked for and gets nothing.
        const asked = path.join(folder, 'asked');
        writeFileSync(path.join(folder, 'curl'), `#!/bin/sh\necho "$*" >>'${asked}'\nexit 22\n`, { mode: 0o755 });
        // Started through a link, as `npx` does.
        const command = path.join(folder, 'ops-console');
        symlinkSync(path.join(folder, 'package', 'bin', 'ops-console.mjs'), command);
        const run = spawnSync(process.execPath, [command, 'status'], {
          env: { HOME: folder, PATH: `${folder}:/usr/bin:/bin` },
          encoding: 'utf8',
          timeout: 100_000,
        });
        expect(run.status).not.toBe(0);
        expect(run.stderr).toContain('ops-console install:');
        const urls = readFileSync(asked, 'utf8').match(/https:\S+/g) ?? [];
        expect(urls.length).toBeGreaterThan(0);
        for (const url of urls) expect(url).toContain('/releases/download/v3.2.0/');
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  );

  it('starts and opens the console with no arguments, and installs nothing when one is there', async () => {
    const { launchPlan } = await npmLauncher();
    expect(launchPlan({ platform: 'darwin', installed: true, folder: '/pkg/bin', args: [] })).toEqual([
      { kind: 'run', args: ['start'] },
      { kind: 'run', args: ['open'] },
    ]);
  });

  it('uses PowerShell and the install folder under LOCALAPPDATA on Windows', async () => {
    const { launchPlan, installedPaths } = await npmLauncher();
    const plan = launchPlan({ platform: 'win32', installed: false, folder: 'C:\\pkg\\bin', args: ['start'] });
    expect(plan[0]).toMatchObject({ kind: 'install', file: 'powershell.exe' });
    expect(plan[0]?.args?.slice(-2)).toEqual(['-File', 'C:\\pkg\\bin\\install.ps1']);
    expect(installedPaths('win32', 'C:\\Users\\op', { LOCALAPPDATA: 'C:\\Users\\op\\AppData\\Local' }).command).toBe(
      'C:\\Users\\op\\AppData\\Local\\ops-console\\current\\bin\\ops-console.cmd',
    );
  });

  it('has nothing to remove when the console is not installed', async () => {
    const { launchPlan } = await npmLauncher();
    expect(launchPlan({ platform: 'linux', installed: false, folder: '/pkg/bin', args: ['uninstall'] })).toEqual([
      { kind: 'say', text: 'ops-console is not installed; nothing to remove' },
    ]);
  });

  it('publishes a nightly under the nightly tag', async () => {
    const { packageJson } = await npmBuild();
    expect(packageJson('3.2.0')).toMatchObject({ name: 'ops-console', publishConfig: { tag: 'latest' } });
    expect(packageJson('3.2.1-nightly.20261222.4').publishConfig.tag).toBe('nightly');
    expect(packageJson('3.2.0').bin['ops-console']).toBe('bin/ops-console.mjs');
    expect(() => packageJson('3.2.0-dryrun.5')).toThrow();
  });
});

const verifyWindows = async () =>
  (await import(path.join(REPO, 'scripts/desktop/verify-windows.mjs'))) as {
    peMachine(bytes: Buffer): string | null;
    readFeed(text: string): {
      version: string | null;
      files: { url: string; sha512: string | null; size: number | null }[];
    };
    windowsProblems(input: {
      dir: string;
      version: string;
      signed?: boolean;
      signature?: (file: string) => string;
    }): string[];
  };
const releaseNotes = async () =>
  (await import(path.join(REPO, 'scripts/release-notes.mjs'))) as {
    splitSubject(subject: string): { area: string | null; text: string };
    renderNotes(input: { version: string; previous: string | null; subjects: string[] }): string;
  };
const announce = async () =>
  (await import(path.join(REPO, 'scripts/announce-release.mjs'))) as {
    LIMIT: number;
    announcement(input: { version: string; url: string; notes?: string }): string;
    payload(message: string): { content: string; text: string };
  };

/** A minimal PE file for `machine`: the MZ header pointing at a PE signature and its machine field. */
function peFile(machine: number): Buffer {
  const bytes = Buffer.alloc(0x100);
  bytes.writeUInt16LE(0x5a4d, 0);
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.writeUInt32LE(0x00004550, 0x80);
  bytes.writeUInt16LE(machine, 0x84);
  return bytes;
}

describe('the Windows Desktop app check', () => {
  const sha512 = (bytes: Buffer) => createHash('sha512').update(bytes).digest('base64');

  /** An electron-builder output folder with both installers, both unpacked apps and a feed naming the installers. */
  function windowsOut(change: { arm64Machine?: number; feedVersion?: string; wrongSum?: boolean } = {}): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'win-out-'));
    const entries: string[] = [];
    for (const [arch, machine, folder] of [
      ['x64', 0x8664, 'win-unpacked'],
      ['arm64', change.arm64Machine ?? 0xaa64, 'win-arm64-unpacked'],
    ] as const) {
      const installer = Buffer.from(`installer ${arch}`);
      writeFileSync(path.join(dir, `ops-console-desktop-win-${arch}.exe`), installer);
      mkdirSync(path.join(dir, folder));
      writeFileSync(path.join(dir, folder, 'Ops Console.exe'), peFile(machine));
      const sum = change.wrongSum && arch === 'x64' ? sha512(Buffer.from('other')) : sha512(installer);
      entries.push(`  - url: ops-console-desktop-win-${arch}.exe\n    sha512: ${sum}\n    size: ${installer.length}`);
    }
    writeFileSync(
      path.join(dir, 'latest.yml'),
      `version: ${change.feedVersion ?? '3.2.0'}\nfiles:\n${entries.join('\n')}\npath: ops-console-desktop-win-x64.exe\nreleaseDate: '2026-12-22T10:00:00.000Z'\n`,
    );
    writeFileSync(path.join(dir, 'builder-debug.yml'), 'x64: {}\n');
    return dir;
  }

  it("reads a PE file's architecture", async () => {
    const { peMachine } = await verifyWindows();
    expect(peMachine(peFile(0x8664))).toBe('x64');
    expect(peMachine(peFile(0xaa64))).toBe('arm64');
    expect(peMachine(Buffer.from('#!/bin/sh\n'))).toBeNull();
  });

  it("reads electron-builder's update feed", async () => {
    const { readFeed } = await verifyWindows();
    const feed = readFeed(
      'version: 3.2.0\nfiles:\n  - url: a.exe\n    sha512: abc==\n    size: 12\npath: a.exe\nsha512: abc==\n',
    );
    expect(feed).toEqual({ version: '3.2.0', files: [{ url: 'a.exe', sha512: 'abc==', size: 12 }] });
  });

  it('passes a complete build for both architectures', async () => {
    const { windowsProblems } = await verifyWindows();
    expect(windowsProblems({ dir: windowsOut(), version: '3.2.0' })).toEqual([]);
  });

  it('names each problem: a wrong architecture, version, checksum or a missing installer', async () => {
    const { windowsProblems } = await verifyWindows();
    expect(windowsProblems({ dir: windowsOut({ arm64Machine: 0x8664 }), version: '3.2.0' })).toEqual([
      'win-arm64-unpacked/Ops Console.exe is built for x64, not arm64',
    ]);
    expect(windowsProblems({ dir: windowsOut({ feedVersion: '3.1.0' }), version: '3.2.0' })).toEqual([
      'latest.yml says version 3.1.0, not 3.2.0',
    ]);
    expect(windowsProblems({ dir: windowsOut({ wrongSum: true }), version: '3.2.0' })).toEqual([
      'latest.yml gives ops-console-desktop-win-x64.exe the wrong sha512',
    ]);
    const dir = windowsOut();
    rmSync(path.join(dir, 'ops-console-desktop-win-arm64.exe'));
    expect(windowsProblems({ dir, version: '3.2.0' })).toEqual([
      'ops-console-desktop-win-arm64.exe is missing',
      'latest.yml names ops-console-desktop-win-arm64.exe, which is missing',
    ]);
  });

  it('checks signatures only when the build was signed', async () => {
    const { windowsProblems } = await verifyWindows();
    const dir = windowsOut();
    const read: string[] = [];
    const signature = (file: string) => {
      read.push(path.basename(file));
      return file.includes('arm64-unpacked') ? 'NotSigned' : 'Valid';
    };
    expect(windowsProblems({ dir, version: '3.2.0', signature })).toEqual([]);
    expect(read).toEqual([]);
    expect(windowsProblems({ dir, version: '3.2.0', signed: true, signature })).toEqual([
      `${path.join('win-arm64-unpacked', 'Ops Console.exe')} signature is NotSigned`,
    ]);
  });
});

describe('the release notes', () => {
  it("reads a subject's area", async () => {
    const { splitSubject } = await releaseNotes();
    expect(splitSubject('Desktop app: SnapShot')).toEqual({ area: 'Desktop app', text: 'SnapShot' });
    expect(splitSubject('Remove Session snoozing')).toEqual({ area: null, text: 'Remove Session snoozing' });
    expect(splitSubject('A long sentence with words: then more')).toEqual({
      area: null,
      text: 'A long sentence with words: then more',
    });
  });

  it('groups changes by area, fixes last, and leaves housekeeping out', async () => {
    const { renderNotes } = await releaseNotes();
    const notes = renderNotes({
      version: '3.2.0',
      previous: 'v3.1.0',
      subjects: [
        'Spec: Desktop app native touches',
        'Settings: every row at one size',
        'Desktop app: SnapShot',
        'Fix: a refused key says so',
        'Merge main: things',
        'Format two test files biome flagged',
        'CI: retry once',
        'Remove Session snoozing',
        'Desktop app: Alt menu',
      ],
    });
    expect(notes).toBe(
      [
        '## Ops Console 3.2.0',
        '',
        '### Desktop app',
        '',
        '- SnapShot',
        '- Alt menu',
        '',
        '### Settings',
        '',
        '- every row at one size',
        '',
        '### Fixes',
        '',
        '- a refused key says so',
        '',
        '### Other changes',
        '',
        '- Remove Session snoozing',
        '',
        'Every commit: [v3.1.0...v3.2.0](https://github.com/narrowananth/ops-console/compare/v3.1.0...v3.2.0)',
        '',
      ].join('\n'),
    );
  });

  it('says so when only housekeeping changed', async () => {
    const { renderNotes } = await releaseNotes();
    expect(renderNotes({ version: '3.2.1', previous: null, subjects: ['CI: x'] })).toContain('Maintenance only');
  });
});

describe('the release announcement', () => {
  it('names the release and its link, then the notes without their title', async () => {
    const { announcement, payload } = await announce();
    const text = announcement({
      version: '3.2.0',
      url: 'https://example.com/r',
      notes: '## Ops Console 3.2.0\n\n### Desktop app\n\n- SnapShot\n',
    });
    expect(text).toBe('Ops Console 3.2.0 is out: https://example.com/r\n\n### Desktop app\n\n- SnapShot');
    expect(payload(text)).toEqual({ content: text, text });
    expect(announcement({ version: '3.2.1-nightly.20261222.4', url: 'https://example.com/n' })).toBe(
      'Ops Console Nightly 3.2.1-nightly.20261222.4 is out: https://example.com/n',
    );
  });

  it('cuts long notes to fit a chat message', async () => {
    const { announcement, LIMIT } = await announce();
    const text = announcement({ version: '3.2.0', url: 'https://example.com/r', notes: 'word '.repeat(1000) });
    expect(text.length).toBeLessThanOrEqual(LIMIT);
    expect(text.endsWith(' …')).toBe(true);
  });
});
