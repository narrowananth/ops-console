// The packages the release's daemon loads from node_modules: installed from pnpm-lock.yaml, and checked against it.
import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

const { dump, load } = createRequire(new URL('../backend/package.json', import.meta.url))('js-yaml');

/** The files that install `names` and all they need in a folder of their own, as pnpm-lock.yaml's text pins them. */
export function pinnedInstall(lockfile, workspace, names) {
  const { lockfileVersion, settings, importers, packages, snapshots } = load(lockfile);
  const pinned = { packages: {}, snapshots: {} };
  const pin = (name, version) => {
    // An alias names its package in the version.
    const id = `${name}@${version}` in snapshots ? `${name}@${version}` : version;
    if (id in pinned.snapshots) return;
    const release = id.replace(/\(.*/, '');
    pinned.packages[release] = packages[release];
    pinned.snapshots[id] = snapshots[id];
    const { dependencies, optionalDependencies } = snapshots[id];
    for (const needed of Object.entries({ ...dependencies, ...optionalDependencies })) pin(...needed);
  };
  const manifest = { name: 'ops-console-daemon', private: true, type: 'module', dependencies: {} };
  const dependencies = {};
  for (const name of names) {
    const { version } = importers.backend.dependencies[name];
    pin(name, version);
    manifest.dependencies[name] = version.replace(/\(.*/, '');
    dependencies[name] = { specifier: manifest.dependencies[name], version };
  }
  return {
    'package.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'pnpm-lock.yaml': dump({ lockfileVersion, settings, importers: { '.': { dependencies } }, ...pinned }),
    // Plain folders and copied files, which every archive format holds.
    'pnpm-workspace.yaml': dump({
      allowBuilds: load(workspace).allowBuilds,
      nodeLinker: 'hoisted',
      packageImportMethod: 'copy',
    }),
  };
}

/** Every package under `dir`'s node_modules, at any depth, as `name@version`. */
async function installed(dir) {
  const modules = path.join(dir, 'node_modules');
  const folders = (await readdir(modules).catch(() => [])).filter((name) => !name.startsWith('.'));
  const packages = folders.map(async (name) => {
    if (!name.startsWith('@')) return [name];
    return (await readdir(path.join(modules, name))).map((scoped) => path.join(name, scoped));
  });
  const found = (await Promise.all(packages)).flat().map(async (folder) => {
    const { name, version } = JSON.parse(await readFile(path.join(modules, folder, 'package.json'), 'utf8'));
    return [`${name}@${version}`, ...(await installed(path.join(modules, folder)))];
  });
  return (await Promise.all(found)).flat();
}

/** The packages installed in `dir` that the lockfile's text does not name at that version. */
export async function unpinned(lockfile, dir) {
  const { packages } = load(lockfile);
  return (await installed(dir)).filter((id) => !Object.hasOwn(packages, id));
}
