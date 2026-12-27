// Builds the release artifact for the machine it runs on:
//   node scripts/package.mjs [version]
// out/ops-console-darwin-<arch>.tar.gz, out/ops-console-linux-<arch>.tar.gz or out/ops-console-win32-<arch>.zip. It holds
// this Node's own build from nodejs.org, the daemon, the UI, the CLI and the native modules pnpm builds on this OS for
// that Node, so the version running here must be the version shipped.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildAppBundle } from './app-bundle.mjs';
import { pinnedInstall, unpinned } from './pinned-packages.mjs';
import { pruneApp } from './prune.mjs';
import { addWindowsRuntime } from './windows-runtime.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const version = process.argv[2] ?? JSON.parse(await readFile(path.join(repo, 'package.json'), 'utf8')).version;
const { platform, arch } = process;
const supported = { darwin: ['arm64', 'x64'], linux: ['arm64', 'x64'], win32: ['arm64', 'x64'] };
if (!supported[platform]?.includes(arch)) {
  throw new Error(`package on macOS, Linux or Windows, arm64 or x64, not ${platform} ${arch}`);
}
const windows = platform === 'win32';
const name = `ops-console-${platform}-${arch}`;
const artifact = `${name}${windows ? '.zip' : '.tar.gz'}`;
const out = path.join(repo, 'out');
const stage = path.join(out, name);
// pnpm is a .cmd script on Windows, which only cmd runs; the arguments here are fixed.
const sh = (command, args, cwd = repo) =>
  windows && command === 'pnpm'
    ? execFileSync('cmd.exe', ['/d', '/s', '/c', command, ...args], { cwd, stdio: 'inherit' })
    : execFileSync(command === 'node' ? process.execPath : command, args, { cwd, stdio: 'inherit' });
const system32 = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
// Windows' own bsdtar reads and writes zip; Git's GNU tar, often first on PATH, does neither.
const tar = windows ? path.join(system32, 'tar.exe') : 'tar';

await rm(out, { recursive: true, force: true });
await mkdir(stage, { recursive: true });

// Chrome's DevTools for the Inspector window land in frontend/public, which the UI build copies.
sh('node', ['scripts/devtools-frontend.mjs']);
// The UI is built as the daemon's version, so a page and a daemon that differ can say so.
process.env.OPS_CONSOLE_VERSION = version;
sh('pnpm', ['-r', 'build']);

await writeFile(path.join(stage, 'VERSION'), `${version}\n`);
// Each OS gets its own installer, which `ops-console update` runs, and its own entry command.
const entries = windows ? ['ops-console.cmd', 'ops-console-helper.mjs'] : ['ops-console'];
const installer = windows ? 'install.ps1' : 'install.sh';
await cp(path.join(repo, installer), path.join(stage, installer));
// The Scoop manifest's installer script takes its entry command from the zip Scoop checked.
if (windows) await cp(path.join(repo, 'scripts/scoop/entry.ps1'), path.join(stage, 'scoop-entry.ps1'));
await mkdir(path.join(stage, 'bin'));
for (const entry of entries) await cp(path.join(repo, 'cli/bin', entry), path.join(stage, 'bin', entry));
await cp(path.join(repo, 'cli/dist'), path.join(stage, 'cli'), { recursive: true });
await writeFile(path.join(stage, 'cli/package.json'), '{ "type": "module" }\n');
await cp(path.join(repo, 'backend/dist'), path.join(stage, 'app'), { recursive: true });
await cp(path.join(repo, 'frontend/dist'), path.join(stage, 'app/public'), { recursive: true });

// The Google OAuth client Ops Console ships, from the release's secrets. A desktop app's client secret is not
// confidential to Google, but it stays out of git: it exists only in the tarball. No client, no file, and a Google
// Connect says so.
const googleId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
const googleSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim();
if (googleId && googleSecret) {
  await writeFile(
    path.join(stage, 'app/google-client.json'),
    `${JSON.stringify({ client_id: googleId, client_secret: googleSecret }, null, 2)}\n`,
    { mode: 0o600 },
  );
}

// Native modules, the Agent SDK and the Codex CLI with their platform binaries, at the versions the backend was tested with.
const app = path.join(stage, 'app');
const install = pinnedInstall(
  await readFile(path.join(repo, 'pnpm-lock.yaml'), 'utf8'),
  await readFile(path.join(repo, 'pnpm-workspace.yaml'), 'utf8'),
  [
    'better-sqlite3',
    '@napi-rs/keyring',
    'node-pty',
    '@anthropic-ai/claude-agent-sdk',
    // The Codex CLI with its platform binary: Codex runs start its app-server.
    '@openai/codex',
    // Drives the operator's own Chrome; it downloads no browser.
    'playwright-core',
  ],
);
for (const [file, text] of Object.entries(install)) await writeFile(path.join(app, file), text);
sh('pnpm', ['install', '--prod', '--frozen-lockfile'], app);
const strays = await unpinned(install['pnpm-lock.yaml'], app);
if (strays.length > 0) throw new Error(`not the versions pnpm-lock.yaml pins: ${strays.join(', ')}`);
// pnpm's own files name this machine's folders.
for (const file of await readdir(path.join(app, 'node_modules'))) {
  if (file.startsWith('.')) await rm(path.join(app, 'node_modules', file), { recursive: true });
}
await pruneApp(app, platform, arch);

// This Node's own build for this OS, checked against nodejs.org's published sums.
const nodeOs = { darwin: 'darwin', linux: 'linux', win32: 'win' }[platform];
const nodeName = `node-${process.version}-${nodeOs}-${arch}`;
const nodeFile = `${nodeName}${{ darwin: '.tar.gz', linux: '.tar.xz', win32: '.zip' }[platform]}`;
const dist = `https://nodejs.org/dist/${process.version}`;
const download = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`could not download ${url}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
};
const nodeArchive = path.join(out, nodeFile);
await writeFile(nodeArchive, await download(`${dist}/${nodeFile}`));
const sums = (await download(`${dist}/SHASUMS256.txt`)).toString('utf8');
const expected = sums
  .split('\n')
  .find((line) => line.endsWith(`  ${nodeFile}`))
  ?.split(' ')[0];
const actual = createHash('sha256')
  .update(await readFile(nodeArchive))
  .digest('hex');
if (expected !== actual) throw new Error(`checksum mismatch for ${nodeFile}`);
await mkdir(path.join(stage, 'node'));
// node/bin/node on macOS and Linux, node/node.exe on Windows, as Node's own archives lay them out.
const nodeBinary = windows ? 'node.exe' : 'bin/node';
sh(tar, [
  '-xf',
  nodeArchive,
  '-C',
  path.join(stage, 'node'),
  '--strip-components=1',
  `${nodeName}/${nodeBinary}`,
  `${nodeName}/LICENSE`,
]);
if (platform === 'darwin') {
  // The daemon runs as Ops Console.app; the CLI and the MCP helpers reach the same binary through node/bin/node.
  const executable = await buildAppBundle({ node: path.join(stage, 'node/bin/node'), dir: stage });
  await rm(path.join(stage, 'node/bin/node'));
  await symlink(path.relative(path.join(stage, 'node/bin'), executable), path.join(stage, 'node/bin/node'));
}
if (windows) {
  for (const file of await addWindowsRuntime(stage, system32)) console.log(`added ${path.relative(stage, file)}`);
}

const packed = path.join(out, artifact);
// `-a` picks the format from the name: zip for Windows, where install.ps1 unpacks it.
sh(tar, windows ? ['-a', '-cf', packed, '-C', stage, '.'] : ['-czf', packed, '-C', stage, '.']);
console.log(
  `${createHash('sha256')
    .update(await readFile(packed))
    .digest('hex')}  ${artifact}`,
);
