// Renders the Scoop manifest for one release:
//   node scripts/scoop/render.mjs <version> <checksums.txt> > bucket/ops-console.json
// Scoop checks the zip against the release's sha256 and keeps it unextracted. Its installer script lays out the release
// folder install.ps1 reads, and the entry command installs the app from it on first run, as the Brew entry command does.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const ZIP = 'ops-console-win32-x64.zip';

/** The bucket's manifest, as Scoop reads it: JSON with a final newline. */
export function renderManifest({ version, sha256 }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version "${version}" is not a plain release version`);
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`sha256 "${sha256}" is not 64 hex digits`);
  const manifest = {
    version,
    description: 'Local web console for production ops on top of Claude Code',
    homepage: 'https://opsconsole.org',
    license: 'MIT',
    architecture: {
      '64bit': {
        // A name with no archive extension: Scoop keeps the file as downloaded instead of extracting it.
        url: `https://github.com/narrowananth/ops-console/releases/download/v${version}/${ZIP}#/ops-console.download`,
        hash: sha256,
      },
    },
    installer: {
      script: [
        "$release = Join-Path $dir 'release'",
        'New-Item -ItemType Directory -Force -Path $release | Out-Null',
        `Move-Item -LiteralPath (Join-Path $dir 'ops-console.download') -Destination (Join-Path $release '${ZIP}') -Force`,
        `[IO.File]::WriteAllText((Join-Path $release 'checksums.txt'), "${sha256}  ${ZIP}\`n")`,
        'Add-Type -AssemblyName System.IO.Compression.FileSystem',
        `$zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $release '${ZIP}'))`,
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
      ],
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
  process.stdout.write(renderManifest({ version, sha256: checksumOf(checksums, ZIP) }));
}
