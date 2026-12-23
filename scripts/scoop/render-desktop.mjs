// Renders the Scoop manifest for one release's Desktop app:
//   node scripts/scoop/render-desktop.mjs <version> <checksums.txt> > bucket/ops-console-desktop.json
// Scoop unpacks the app from the NSIS installer's own archive instead of running it, so the app lives under Scoop and
// `scoop update` moves it; it needs the ops-console manifest, whose command the Desktop app opens.
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { checksumOf } from './render.mjs';

export const SETUP = 'ops-console-desktop-win-x64.exe';
export const SETUP_ARM64 = 'ops-console-desktop-win-arm64.exe';

/** Each installer carries one architecture's app, in an archive named after it. */
function entry(version, setup, sha256, archive) {
  return {
    // `#/dl.7z` has Scoop open the installer as the 7-Zip archive it is.
    url: `https://github.com/narrowananth/ops-console/releases/download/v${version}/${setup}#/dl.7z`,
    hash: sha256,
    installer: {
      script: [
        `Expand-7zipArchive "$dir\\$PLUGINSDIR\\${archive}" "$dir"`,
        'Remove-Item "$dir\\$PLUGINSDIR", "$dir\\Uninstall*" -Recurse -Force -ErrorAction SilentlyContinue',
      ],
    },
  };
}

/** `arm64Sha256` adds the ARM64 installer; without it ARM64 machines take the x64 one under emulation. */
export function renderDesktopManifest({ version, sha256, arm64Sha256 }) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`version "${version}" is not a plain release version`);
  for (const sum of [sha256, ...(arm64Sha256 === undefined ? [] : [arm64Sha256])]) {
    if (!/^[0-9a-f]{64}$/.test(sum)) throw new Error(`sha256 "${sum}" is not 64 hex digits`);
  }
  const manifest = {
    version,
    description: 'Desktop app for the Ops Console daemon',
    homepage: 'https://opsconsole.org',
    license: 'MIT',
    depends: 'ops-console',
    architecture: {
      '64bit': entry(version, SETUP, sha256, 'app-64.7z'),
      ...(arm64Sha256 === undefined ? {} : { arm64: entry(version, SETUP_ARM64, arm64Sha256, 'app-arm64.7z') }),
    },
    shortcuts: [['ops-console-desktop.exe', 'Ops Console']],
    notes: ['The desktop app opens the console the ops-console command runs: ops-console start'],
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [version, checksumsFile] = process.argv.slice(2);
  const checksums = await readFile(checksumsFile, 'utf8');
  const arm64 = checksums.includes(` ${SETUP_ARM64}`) ? checksumOf(checksums, SETUP_ARM64) : undefined;
  process.stdout.write(renderDesktopManifest({ version, sha256: checksumOf(checksums, SETUP), arm64Sha256: arm64 }));
}
