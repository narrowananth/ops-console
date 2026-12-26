// Takes out of the release's daemon what no run of it reads: the packages carry every OS's native builds, their C
// sources, debug symbols, type files and source maps.
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';

const UNREAD = /\.(map|pdb|d\.[mc]?ts)$/;
/** The sources a native package was built from. */
const SOURCES = ['node-pty/deps', 'node-pty/src', 'node-pty/third_party', 'better-sqlite3/deps', 'better-sqlite3/src'];
/** Where a package keeps one native build per OS, each entry named after its OS and processor. */
const PREBUILT = ['node-pty/prebuilds', 'better-sqlite3/prebuilds'];
/** What node-gyp leaves beside the module it built. */
const LEFTOVERS = ['obj.target', 'obj', '.deps'];

const names = (dir) => readdir(dir).catch(() => []);
const drop = (target) => rm(target, { recursive: true, force: true });

/** Prunes the daemon folder `app` for the release of `platform` and `arch`. */
export async function pruneApp(app, platform, arch) {
  const modules = path.join(app, 'node_modules');
  for (const folder of SOURCES) await drop(path.join(modules, folder));
  for (const folder of PREBUILT) {
    for (const name of await names(path.join(modules, folder))) {
      if (name.replace(/\.node$/, '') !== `${platform}-${arch}`) await drop(path.join(modules, folder, name));
    }
    const built = path.join(modules, folder, '../build/Release');
    for (const name of LEFTOVERS) await drop(path.join(built, name));
  }
  // Drizzle Kit compares these when it writes a migration; the daemon reads the journal beside them.
  const meta = path.join(app, 'drizzle/meta');
  for (const name of await names(meta)) if (name.endsWith('_snapshot.json')) await drop(path.join(meta, name));
  for (const entry of await readdir(app, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && UNREAD.test(entry.name)) await drop(path.join(entry.parentPath, entry.name));
  }
}
