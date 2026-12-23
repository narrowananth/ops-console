// Electron's own install script is off in `pnpm install` (pnpm-workspace.yaml), so CI never downloads the runtime.
// The desktop scripts fetch it the first time they need it.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const desktop = path.resolve(import.meta.dirname, '..');

/** The Electron binary, downloaded first if this checkout has none yet. */
export function electronBinary() {
  try {
    return require('electron');
  } catch {
    const install = require.resolve('electron/install.js');
    console.log('Downloading the Electron runtime…');
    const result = spawnSync(process.execPath, [install], { stdio: 'inherit' });
    if (result.status !== 0) throw new Error('Electron did not download; see the output above.');
    return require('electron');
  }
}

const NAME = 'Ops Console';
// Apart from the installed app's `dev.ops-console.desktop`, so the two never share a Dock entry or settings.
const BUNDLE_ID = 'dev.ops-console.desktop.source';
// Raise it when the bundle below changes, so an older copy is made again.
const BUNDLE_VERSION = 1;

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
}

function setPlist(plist, key, value) {
  if (spawnSync('plutil', ['-replace', key, '-string', value, plist]).status === 0) return;
  run('plutil', ['-insert', key, '-string', value, plist]);
}

/**
 * The binary a run from source starts. On macOS the menu bar and the Dock read the app's name and icon from its
 * bundle, so Electron's own bundle would show as "Electron": as t3code's launcher does, this copies it once to
 * `desktop/.electron-runtime/Ops Console.app` with the console's name, icon and bundle id, signed ad hoc, and makes
 * it again when Electron or the icon changes. Elsewhere the window takes the icon (`main.ts`), and this is Electron's.
 */
export function launcherBinary() {
  const electron = electronBinary();
  if (process.platform !== 'darwin') return electron;
  const source = path.resolve(path.dirname(electron), '../..');
  const icon = path.join(desktop, 'resources', 'icon.icns');
  const runtime = path.join(desktop, '.electron-runtime');
  const bundle = path.join(runtime, `${NAME}.app`);
  const binary = path.join(bundle, 'Contents', 'MacOS', 'Electron');
  const stampPath = path.join(runtime, 'bundle.json');
  const stamp = JSON.stringify({
    version: BUNDLE_VERSION,
    source,
    sourceTime: statSync(source).mtimeMs,
    iconTime: statSync(icon).mtimeMs,
  });
  if (existsSync(binary) && existsSync(stampPath) && readFileSync(stampPath, 'utf8') === stamp) return binary;

  rmSync(bundle, { recursive: true, force: true });
  mkdirSync(runtime, { recursive: true });
  // ditto keeps the framework symlinks and the signatures' extended attributes that cp -R can lose.
  run('ditto', [source, bundle]);
  const plist = path.join(bundle, 'Contents', 'Info.plist');
  setPlist(plist, 'CFBundleName', NAME);
  setPlist(plist, 'CFBundleDisplayName', NAME);
  setPlist(plist, 'CFBundleIdentifier', BUNDLE_ID);
  setPlist(plist, 'CFBundleIconFile', 'icon.icns');
  const resources = path.join(bundle, 'Contents', 'Resources');
  copyFileSync(icon, path.join(resources, 'icon.icns'));
  copyFileSync(icon, path.join(resources, 'electron.icns'));
  for (const [helper, suffix] of [
    ['Electron Helper.app', 'helper'],
    ['Electron Helper (GPU).app', 'helper.gpu'],
    ['Electron Helper (Plugin).app', 'helper.plugin'],
    ['Electron Helper (Renderer).app', 'helper.renderer'],
  ]) {
    const helperPlist = path.join(bundle, 'Contents', 'Frameworks', helper, 'Contents', 'Info.plist');
    if (!existsSync(helperPlist)) continue;
    const name = `${NAME} ${helper.slice('Electron '.length, -'.app'.length)}`;
    setPlist(helperPlist, 'CFBundleName', name);
    setPlist(helperPlist, 'CFBundleDisplayName', name);
    setPlist(helperPlist, 'CFBundleIdentifier', `${BUNDLE_ID}.${suffix}`);
  }
  // Editing Info.plist breaks Electron's signature; Apple silicon runs only signed code, and ad hoc is enough.
  run('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', bundle]);
  // Launch Services caches a bundle's name and icon; registering it makes the Dock read the new ones.
  spawnSync(
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
    ['-f', bundle],
  );
  writeFileSync(stampPath, stamp);
  return binary;
}
