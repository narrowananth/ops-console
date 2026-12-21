import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const SDK = '@anthropic-ai/claude-agent-sdk';

/** Whether this Linux runs on musl, as the Agent SDK decides it: no glibc version in the process report. */
function onMusl(): boolean {
  try {
    const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
    if (report?.header?.glibcVersionRuntime) return false;
  } catch {
    // No report: read the loader instead.
  }
  try {
    return readFileSync('/usr/bin/ldd', 'utf8').includes('musl');
  } catch {
    return false;
  }
}

/**
 * The Claude Code executable the Agent SDK ships for this machine, the one every Claude run already uses, or null when
 * none is installed. The SDK's own order: its `<os>-<arch>` package, and on Linux the musl or glibc build first by the
 * C library. Signing in and `claude mcp` through this executable work on a machine with no Claude Code of its own.
 */
export function bundledClaudeBin(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  musl: () => boolean = onMusl,
): string | null {
  // The SDK's main entry: its `exports` do not open `package.json`. Its platform packages resolve from beside it.
  let fromSdk: NodeJS.Require;
  try {
    fromSdk = createRequire(createRequire(import.meta.url).resolve(SDK));
  } catch {
    return null;
  }
  const exe = platform === 'win32' ? 'claude.exe' : 'claude';
  const glibc = `${SDK}-linux-${arch}`;
  const packages =
    platform === 'linux'
      ? musl()
        ? [`${glibc}-musl`, glibc]
        : [glibc, `${glibc}-musl`]
      : [`${SDK}-${platform}-${arch}`];
  for (const name of packages) {
    try {
      const bin = fromSdk.resolve(`${name}/${exe}`);
      if (existsSync(bin)) return bin;
    } catch {
      // Not installed for this machine: try the next.
    }
  }
  return null;
}
