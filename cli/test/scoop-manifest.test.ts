import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO } from './helpers';

type Entry = { url: string; hash: string; installer: { script: string[] } };
type Manifest = { version: string; architecture: { '64bit': Entry; arm64?: Entry }; bin: string };

const renderer = async () =>
  (await import(path.join(REPO, 'scripts/scoop/render.mjs'))) as {
    renderManifest(input: { version: string; sha256: string; arm64Sha256?: string }): string;
    checksumOf(checksums: string, file: string): string;
  };

const sum = 'e'.repeat(64);

describe('the rendered Scoop manifest', () => {
  it("downloads the release's Windows zip for the version, checked against its sha256 and kept unextracted", async () => {
    const { renderManifest } = await renderer();
    const manifest: Manifest = JSON.parse(renderManifest({ version: '2.3.4', sha256: sum }));

    expect(manifest.version).toBe('2.3.4');
    const { url, hash } = manifest.architecture['64bit'];
    expect(url).toMatch(
      /^https:\/\/github\.com\/narrowananth\/ops-console\/releases\/download\/v2\.3\.4\/ops-console-win32-x64\.zip#\/[^/]+$/,
    );
    // Scoop extracts by the name after `#/`: one with no archive extension stays as downloaded.
    expect(url.split('#/')[1]).not.toMatch(/\.(zip|7z|tar|gz|xz|rar|tgz)$/);
    expect(hash).toBe(sum);
  });

  it('lays out the release folder install.ps1 reads, with the checksum line for the zip, and runs the entry command', async () => {
    const { renderManifest } = await renderer();
    const manifest: Manifest = JSON.parse(renderManifest({ version: '2.3.4', sha256: sum }));
    const script = manifest.architecture['64bit'].installer.script.join('\n');

    expect(script).toContain(`${sum}  ops-console-win32-x64.zip`);
    expect(script).toContain("'install.ps1', 'VERSION', 'scoop-entry.ps1'");
    expect(manifest.bin).toBe('ops-console.ps1');
  });

  it('adds the ARM64 build with its own zip and checksum line, and leaves it out when the release has none', async () => {
    const { renderManifest } = await renderer();
    const arm = 'a'.repeat(64);
    const both: Manifest = JSON.parse(renderManifest({ version: '2.3.4', sha256: sum, arm64Sha256: arm }));
    expect(both.architecture.arm64?.url).toMatch(/\/v2\.3\.4\/ops-console-win32-arm64\.zip#\//);
    expect(both.architecture.arm64?.hash).toBe(arm);
    expect(both.architecture.arm64?.installer.script.join('\n')).toContain(`${arm}  ops-console-win32-arm64.zip`);

    const x64Only: Manifest = JSON.parse(renderManifest({ version: '2.3.4', sha256: sum }));
    expect(x64Only.architecture.arm64).toBeUndefined();
  });

  it('reads the zip sha256 from a checksums.txt with every artifact in it', async () => {
    const { checksumOf } = await renderer();
    const checksums = `${'a'.repeat(64)}  ops-console-darwin-arm64.tar.gz\n${sum}  ops-console-win32-x64.zip\n`;
    expect(checksumOf(checksums, 'ops-console-win32-x64.zip')).toBe(sum);
  });

  it('refuses a version or sha256 that is not what a release makes', async () => {
    const { renderManifest } = await renderer();
    expect(() => renderManifest({ version: 'latest', sha256: sum })).toThrow(/version/);
    expect(() => renderManifest({ version: '2.3.4', sha256: 'xyz' })).toThrow(/sha256/);
  });
});
