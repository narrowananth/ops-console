import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO } from './helpers';

const nightly = async () =>
  (await import(path.join(REPO, 'scripts/nightly.mjs'))) as {
    nightlyVersion(base: string, date: string, run: number): string;
    shouldPublish(input: { lastPublishedAt: string | null; ahead: boolean; now: number }): { publish: boolean };
    MINIMUM_GAP_MS: number;
  };
const cask = async () =>
  (await import(path.join(REPO, 'scripts/homebrew/render-cask.mjs'))) as {
    renderCask(input: { version: string; sha256Arm64: string; sha256X64: string }): string;
  };
const scoop = async () =>
  (await import(path.join(REPO, 'scripts/scoop/render-desktop.mjs'))) as {
    renderDesktopManifest(input: { version: string; sha256: string; arm64Sha256?: string }): string;
  };

describe('the nightly job', () => {
  it('versions a nightly after the last stable release, by date and run', async () => {
    const { nightlyVersion } = await nightly();
    expect(nightlyVersion('2.2.0', '20261221', 412)).toBe('2.2.1-nightly.20261221.412');
    expect(() => nightlyVersion('2.2.0', '2026-12-21', 1)).toThrow();
  });

  it('publishes only with new commits and six hours after the last nightly', async () => {
    const { shouldPublish, MINIMUM_GAP_MS } = await nightly();
    const now = Date.parse('2026-12-21T12:00:00Z');
    expect(shouldPublish({ lastPublishedAt: null, ahead: true, now }).publish).toBe(true);
    expect(shouldPublish({ lastPublishedAt: '2026-12-21T01:00:00Z', ahead: false, now }).publish).toBe(false);
    expect(
      shouldPublish({ lastPublishedAt: new Date(now - MINIMUM_GAP_MS + 1).toISOString(), ahead: true, now }).publish,
    ).toBe(false);
    expect(
      shouldPublish({ lastPublishedAt: new Date(now - MINIMUM_GAP_MS).toISOString(), ahead: true, now }).publish,
    ).toBe(true);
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
    expect(manifest.shortcuts).toEqual([['ops-console-desktop.exe', 'Ops Console']]);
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
    launchPlan(input: { platform: string; installed: boolean; version: string; args: string[] }): {
      kind: string;
      file?: string;
      args?: string[];
      text?: string;
    }[];
  };
const npmBuild = async () =>
  (await import(path.join(REPO, 'scripts/npm/build.mjs'))) as {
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
    const plan = launchPlan({ platform: 'linux', installed: false, version: '3.2.0', args: ['status'] });
    expect(plan[0]).toMatchObject({ kind: 'install', file: 'sh' });
    expect(plan[0]?.args?.[1]).toContain('/v3.2.0/install.sh | sh');
    expect(plan[1]).toEqual({ kind: 'run', args: ['status'] });
  });

  it('starts and opens the console with no arguments, and installs nothing when one is there', async () => {
    const { launchPlan } = await npmLauncher();
    expect(launchPlan({ platform: 'darwin', installed: true, version: '3.2.0', args: [] })).toEqual([
      { kind: 'run', args: ['start'] },
      { kind: 'run', args: ['open'] },
    ]);
  });

  it('uses PowerShell and the install folder under LOCALAPPDATA on Windows', async () => {
    const { launchPlan, installedPaths } = await npmLauncher();
    const plan = launchPlan({ platform: 'win32', installed: false, version: '3.2.0', args: ['start'] });
    expect(plan[0]).toMatchObject({ kind: 'install', file: 'powershell.exe' });
    expect(plan[0]?.args?.at(-1)).toContain('/v3.2.0/install.ps1 | iex');
    expect(installedPaths('win32', 'C:\\Users\\op', { LOCALAPPDATA: 'C:\\Users\\op\\AppData\\Local' }).command).toBe(
      'C:\\Users\\op\\AppData\\Local\\ops-console\\current\\bin\\ops-console.cmd',
    );
  });

  it('has nothing to remove when the console is not installed', async () => {
    const { launchPlan } = await npmLauncher();
    expect(launchPlan({ platform: 'linux', installed: false, version: '3.2.0', args: ['uninstall'] })).toEqual([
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
