// Renders the Scoop manifest for one release's Desktop app:
//   node scripts/scoop/render-desktop.mjs <version> <checksums.txt> > bucket/ops-console-desktop.json
// Scoop unpacks the app from the NSIS installer's own archive instead of running it, so the app lives under Scoop and
// `scoop update` moves it; it needs the ops-console manifest, whose command the Desktop app opens.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { checksumOf } from './render.mjs';

export const SETUP = 'ops-console-desktop-win-x64.exe';

export function renderDesktopManifest({ version, sha256 }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version "${version}" is not a plain release version`);
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`sha256 "${sha256}" is not 64 hex digits`);
  const manifest = {
    version,
    description: 'Desktop app for the Ops Console daemon',
    homepage: 'https://opsconsole.org',
    license: 'MIT',
    depends: 'ops-console',
    architecture: {
      '64bit': {
        // `#/dl.7z` has Scoop open the installer as the 7-Zip archive it is.
        url: `https://github.com/narrowananth/ops-console/releases/download/v${version}/${SETUP}#/dl.7z`,
        hash: sha256,
      },
    },
    installer: {
      script: [
        'Expand-7zipArchive "$dir\\$PLUGINSDIR\\app-64.7z" "$dir"',
        'Remove-Item "$dir\\$PLUGINSDIR", "$dir\\Uninstall*" -Recurse -Force -ErrorAction SilentlyContinue',
      ],
    },
    shortcuts: [['ops-console-desktop.exe', 'Ops Console']],
    notes: ['The desktop app opens the console the ops-console command runs: ops-console start'],
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [version, checksumsFile] = process.argv.slice(2);
  const checksums = await readFile(checksumsFile, 'utf8');
  process.stdout.write(renderDesktopManifest({ version, sha256: checksumOf(checksums, SETUP) }));
}
