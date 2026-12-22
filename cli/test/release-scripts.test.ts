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
