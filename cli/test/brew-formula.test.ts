import { spawnSync } from 'node:child_process';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bareMachine, brewEntry, makeRelease, REPO, tempDir } from './helpers';

const render = async (input: Record<string, string>) => {
  const { renderFormula } = (await import(path.join(REPO, 'scripts/homebrew/render.mjs'))) as {
    renderFormula(input: Record<string, string>): Promise<string>;
  };
  return renderFormula(input);
};

const arm = 'a'.repeat(64);
const intel = 'b'.repeat(64);
const linuxArm = 'c'.repeat(64);
const linuxIntel = 'd'.repeat(64);
const sums = { sha256Arm64: arm, sha256X64: intel, sha256LinuxArm64: linuxArm, sha256LinuxX64: linuxIntel };
const hasRuby = spawnSync('ruby', ['--version']).status === 0;
const base = 'https://github.com/narrowananth/ops-console/releases/download/v2.3.4';

// Homebrew runs on macOS and Linux; the Ruby checks need a Ruby, as every Homebrew has.
describe.skipIf(process.platform === 'win32')('the rendered formula', () => {
  it('names the release version, all four tarball URLs and their sha256 values', async () => {
    const formula = await render({ version: '2.3.4', ...sums });

    for (const tarball of ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64']) {
      expect(formula).toContain(`url "${base}/ops-console-${tarball}.tar.gz"`);
    }
    for (const sum of [arm, intel, linuxArm, linuxIntel]) expect(formula).toContain(`sha256 "${sum}"`);
    expect(formula).not.toContain('depends_on :macos');
    expect(formula).not.toContain('{{');
  });

  it('puts the Linux tarballs under on_linux, so a Mac never downloads them', async () => {
    const formula = await render({ version: '2.3.4', ...sums });
    const linux = formula.slice(formula.indexOf('on_linux do'), formula.indexOf('def install'));
    expect(formula.indexOf('ops-console-linux-')).toBeGreaterThan(formula.indexOf('on_linux do'));
    expect(linux).not.toContain('darwin');
  });

  it.runIf(hasRuby)('is valid Ruby', async () => {
    const formula = await render({ version: '2.3.4', ...sums });
    const syntax = spawnSync('ruby', ['-c'], { input: formula, encoding: 'utf8' });

    expect(syntax.status, syntax.stderr).toBe(0);
  });

  it('refuses a version or sha256 that is not what a release makes', async () => {
    await expect(render({ version: 'latest', ...sums })).rejects.toThrow(/version/);
    await expect(render({ version: '2.3.4', ...sums, sha256Arm64: 'xyz' })).rejects.toThrow(/sha256/);
    await expect(render({ version: '2.3.4', ...sums, sha256LinuxX64: 'xyz' })).rejects.toThrow(/sha256/);
  });

  it.runIf(hasRuby).each([
    ['darwin', 'arm64', 'Darwin', 'arm64'],
    ['linux', 'x64', 'Linux', 'x86_64'],
  ] as const)(
    'stages a %s Cellar the entry command installs from, and writes nothing under the home folder',
    async (os, arch, uname, cpu) => {
      const release = await makeRelease('1.0.0', arch, os);
      const tarball = `ops-console-${os}-${arch}.tar.gz`;
      const sum = (await readFile(path.join(release, 'checksums.txt'), 'utf8')).split(' ')[0] ?? '';
      const formula = await render({
        version: '1.0.0',
        ...sums,
        [os === 'darwin' ? 'sha256Arm64' : 'sha256LinuxX64']: sum,
      });
      const work = await tempDir('formula-');
      const build = path.join(work, 'build');
      const prefix = path.join(work, 'prefix');
      const home = path.join(work, 'home');
      await Promise.all([mkdir(build), mkdir(prefix), mkdir(home)]);
      await cp(path.join(release, tarball), path.join(build, tarball));
      await writeFile(path.join(work, 'ops-console.rb'), formula);
      // The few Homebrew helpers the install step uses, so its own code runs.
      const harness = `
      require 'fileutils'; require 'pathname'; require 'digest'
      include FileUtils
      class Pathname
        def install(src); mkpath; FileUtils.mv(src, self + File.basename(src)); end
        def write(text); dirname.mkpath; File.write(self, text); end
      end
      class Formula
        def self.method_missing(*); end
        def self.respond_to_missing?(*); true; end
        def self.test(*); end
        def version; '1.0.0'; end
        def libexec; Pathname.new(ENV.fetch('PREFIX')) + 'libexec'; end
        def bin; Pathname.new(ENV.fetch('PREFIX')) + 'bin'; end
        def system(*args); Kernel.system(*args.map(&:to_s)) or raise "failed: #{args.inspect}"; end
      end
      load ARGV[0]
      Dir.chdir(ARGV[1]) { OpsConsole.new.install }
    `;
      const staged = spawnSync('ruby', ['-e', harness, path.join(work, 'ops-console.rb'), build], {
        env: { ...process.env, PREFIX: prefix, HOME: home },
        encoding: 'utf8',
      });
      expect(staged.status, staged.stderr).toBe(0);
      expect(await readdir(home)).toEqual([]);
      expect(await readFile(path.join(prefix, 'bin/ops-console'), 'utf8')).toBe(
        await readFile(path.join(REPO, 'scripts/homebrew/entry.sh'), 'utf8'),
      );

      const m = await bareMachine(0);
      const result = await brewEntry({ prefix, entry: path.join(prefix, 'bin/ops-console') }, m, ['--version'], {
        FAKE_UNAME_S: uname,
        FAKE_UNAME_M: cpu,
      });

      expect(result.code).toBe(0);
      expect(result.stdout.trim().split('\n').pop()).toBe('1.0.0');
    },
  );
});
