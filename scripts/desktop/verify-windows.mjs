// Checks the Windows Desktop app electron-builder left in desktop/out before anything is published:
//   node scripts/desktop/verify-windows.mjs <out-dir> <version> [--signed]
// Each architecture's installer is there; its unpacked app is built for that architecture (one runner cross-builds
// arm64); the update feed names the installers with their real size and sha512, at this version; with --signed, on
// Windows, every installer and app carries a valid Authenticode signature. Prints each problem and exits 1 on any.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ARCHES = ['x64', 'arm64'];
export const installerOf = (arch) => `ops-console-desktop-win-${arch}.exe`;
/** electron-builder's unpacked folder for each architecture: x64 has no suffix. */
export const unpackedOf = (arch) => (arch === 'x64' ? 'win-unpacked' : `win-${arch}-unpacked`);
export const EXECUTABLE = 'ops-console-desktop.exe';

const MACHINES = { 34404: 'x64', 43620: 'arm64', 332: 'ia32' };

/** The architecture a Windows executable is built for, from its PE header; null when it is no PE file. */
export function peMachine(bytes) {
  if (bytes.length < 0x40 || bytes.readUInt16LE(0) !== 0x5a4d) return null;
  const pe = bytes.readUInt32LE(0x3c);
  if (pe + 6 > bytes.length || bytes.readUInt32LE(pe) !== 0x00004550) return null;
  return MACHINES[bytes.readUInt16LE(pe + 4)] ?? 'unknown';
}

/** The files and version of an electron-builder update feed (latest.yml), which is flat enough to read by line. */
export function readFeed(text) {
  const version = /^version:\s*['"]?([^'"\n]+)['"]?\s*$/m.exec(text)?.[1] ?? null;
  const files = [];
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const url = /^\s*-\s*url:\s*['"]?([^'"\n]+?)['"]?\s*$/.exec(line);
    if (url) {
      current = { url: url[1], sha512: null, size: null };
      files.push(current);
      continue;
    }
    if (!current || !/^\s+\S/.test(line)) {
      if (/^\S/.test(line)) current = null;
      continue;
    }
    const sha = /^\s+sha512:\s*['"]?([^'"\n]+?)['"]?\s*$/.exec(line);
    if (sha) current.sha512 = sha[1];
    const size = /^\s+size:\s*(\d+)\s*$/.exec(line);
    if (size) current.size = Number(size[1]);
  }
  return { version, files };
}

const sha512 = (bytes) => createHash('sha512').update(bytes).digest('base64');

/**
 * The problems in `dir`, an electron-builder output folder: none means the Windows build may ship. `signature` reads a
 * file's Authenticode status, only asked for with `signed`.
 */
export function windowsProblems({ dir, version, signed = false, signature = authenticodeStatus }) {
  const problems = [];
  const files = existsSync(dir) ? readdirSync(dir) : [];
  for (const arch of ARCHES) {
    const installer = installerOf(arch);
    if (!files.includes(installer)) problems.push(`${installer} is missing`);
    const exe = path.join(dir, unpackedOf(arch), EXECUTABLE);
    if (!existsSync(exe)) {
      problems.push(`${unpackedOf(arch)}/${EXECUTABLE} is missing`);
      continue;
    }
    const machine = peMachine(readFileSync(exe));
    if (machine !== arch)
      problems.push(`${unpackedOf(arch)}/${EXECUTABLE} is built for ${machine ?? 'no PE'}, not ${arch}`);
  }
  const feeds = files.filter((name) => /\.yml$/.test(name) && !/mac|linux/.test(name) && !name.startsWith('builder-'));
  if (feeds.length === 0) problems.push('no Windows update feed (latest.yml)');
  for (const name of feeds) {
    const feed = readFeed(readFileSync(path.join(dir, name), 'utf8'));
    if (feed.version !== version) problems.push(`${name} says version ${feed.version}, not ${version}`);
    for (const arch of ARCHES) {
      if (!feed.files.some((one) => one.url === installerOf(arch)))
        problems.push(`${name} does not name ${installerOf(arch)}`);
    }
    for (const entry of feed.files) {
      const file = path.join(dir, entry.url);
      if (!existsSync(file)) {
        problems.push(`${name} names ${entry.url}, which is missing`);
        continue;
      }
      if (entry.size !== statSync(file).size) problems.push(`${name} gives ${entry.url} the wrong size`);
      if (entry.sha512 !== sha512(readFileSync(file))) problems.push(`${name} gives ${entry.url} the wrong sha512`);
    }
  }
  if (signed) {
    for (const arch of ARCHES) {
      for (const file of [path.join(dir, installerOf(arch)), path.join(dir, unpackedOf(arch), EXECUTABLE)]) {
        if (!existsSync(file)) continue;
        const status = signature(file);
        if (status !== 'Valid') problems.push(`${path.relative(dir, file)} signature is ${status}`);
      }
    }
  }
  return problems;
}

/** PowerShell's Get-AuthenticodeSignature status of a file: Valid, NotSigned, HashMismatch and so on. */
function authenticodeStatus(file) {
  try {
    return execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `(Get-AuthenticodeSignature -LiteralPath '${file.replaceAll("'", "''")}').Status`,
      ],
      { encoding: 'utf8' },
    ).trim();
  } catch (error) {
    return `unreadable (${error.message})`;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [dir, version] = process.argv.slice(2);
  if (!dir || !version) {
    console.error('usage: node scripts/desktop/verify-windows.mjs <out-dir> <version> [--signed]');
    process.exit(2);
  }
  const problems = windowsProblems({ dir, version, signed: process.argv.includes('--signed') });
  for (const problem of problems) console.error(`::error::${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`The Windows Desktop app ${version} in ${dir} checks out for ${ARCHES.join(' and ')}.`);
}
