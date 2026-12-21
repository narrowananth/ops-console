// Renders the Scoop manifest for one release:
//   node scripts/scoop/render.mjs <version> <checksums.txt> > bucket/ops-console.json
// Scoop checks the zip against the release's sha256 and keeps it unextracted. Its installer script lays out the release
// folder install.ps1 reads, and the entry command installs the app from it on first run, as the Brew entry command does.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const ZIP = { '64bit': 'ops-console-win32-x64.zip', arm64: 'ops-console-win32-arm64.zip' };

/** Scoop's script for one architecture: the release folder install.ps1 reads, with that zip and its checksum line. */
function installerScript(zip, sha256) {
  return [
    "$release = Join-Path $dir 'release'",
    'New-Item -ItemType Directory -Force -Path $release | Out-Null',
    `Move-Item -LiteralPath (Join-Path $dir 'ops-console.download') -Destination (Join-Path $release '${zip}') -Force`,
    `[IO.File]::WriteAllText((Join-Path $release 'checksums.txt'), "${sha256}  ${zip}\`n")`,
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `$zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $release '${zip}'))`,
    'try {',
    '  foreach ($entry in $zip.Entries) {',
    "    $name = $entry.FullName -replace '^\\./', ''",
    "    if ($name -in 'install.ps1', 'VERSION', 'scoop-entry.ps1') {",
    '      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $release $name), $true)',
    '    }',
    '  }',
    '} finally {',
    '  $zip.Dispose()',
    '}',
    "Move-Item -LiteralPath (Join-Path $release 'scoop-entry.ps1') -Destination (Join-Path $dir 'ops-console.ps1') -Force",
  ];
}

/**
 * The bucket's manifest, as Scoop reads it: JSON with a final newline. `arm64Sha256` adds the ARM64 build; a release
 * without one leaves ARM64 machines to Scoop's x64 entry, which Windows 11 runs under emulation.
 */
export function renderManifest({ version, sha256, arm64Sha256 }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version "${version}" is not a plain release version`);
  for (const sum of [sha256, ...(arm64Sha256 === undefined ? [] : [arm64Sha256])]) {
    if (!/^[0-9a-f]{64}$/.test(sum)) throw new Error(`sha256 "${sum}" is not 64 hex digits`);
  }
  const entry = (arch, sum) => ({
    // A name with no archive extension: Scoop keeps the file as downloaded instead of extracting it.
    url: `https://github.com/narrowananth/ops-console/releases/download/v${version}/${ZIP[arch]}#/ops-console.download`,
    hash: sum,
    installer: { script: installerScript(ZIP[arch], sum) },
  });
  const manifest = {
    version,
    description: 'Local web console for production ops on top of Claude Code',
    homepage: 'https://opsconsole.org',
    license: 'MIT',
    architecture: {
      '64bit': entry('64bit', sha256),
      ...(arm64Sha256 === undefined ? {} : { arm64: entry('arm64', arm64Sha256) }),
    },
    bin: 'ops-console.ps1',
    notes: [
      'Start the console: ops-console start; ops-console open',
      'The first ops-console command installs the app into %LOCALAPPDATA%\\ops-console. To remove the app, run',
      '`ops-console uninstall` before `scoop uninstall ops-console`. Your data and logs stay.',
      'The desktop app, a window of its own onto the console: scoop install ops-console/ops-console-desktop',
    ],
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

/** The sha256 of a release file, from a `checksums.txt` line `<sha256>  <file>`. */
export function checksumOf(checksums, file) {
  const line = checksums.split('\n').find((l) => l.trim().endsWith(` ${file}`));
  if (!line) throw new Error(`checksums.txt has no line for ${file}`);
  return line.trim().split(/\s+/)[0];
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [version, checksumsFile] = process.argv.slice(2);
  const checksums = await readFile(checksumsFile, 'utf8');
  const arm64 = checksums.includes(` ${ZIP.arm64}`) ? checksumOf(checksums, ZIP.arm64) : undefined;
  process.stdout.write(renderManifest({ version, sha256: checksumOf(checksums, ZIP['64bit']), arm64Sha256: arm64 }));
}
