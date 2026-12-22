// The open-source packages the console ships and their license notices, read from the installed dependency tree. The
// web UI's build writes the list beside itself as third-party-licenses.json (frontend/licenses-plugin.ts), and
// Settings › Open-source licenses reads it.
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * Each part of the console, the folder of its package and the packages it ships. Its `dependencies` count; the Desktop
 * app bundles three of its devDependencies into the app, so those are named.
 */
export const BUNDLE_ROOTS = [
  { bundle: 'web-ui', dir: 'frontend' },
  { bundle: 'daemon', dir: 'backend' },
  { bundle: 'cli', dir: 'cli' },
  { bundle: 'desktop', dir: 'desktop', also: ['electron', 'electron-updater', 'zod'] },
];

const NOTICE_FILE = /^(licen[cs]e|copying|notice)(\.[a-z0-9-]+)?$/i;

/** Finds `name`'s package folder as Node would from `from`: the nearest `node_modules/<name>` up the tree. */
function findPackage(from, name) {
  let dir = from;
  for (;;) {
    const candidate = path.join(dir, 'node_modules', name);
    if (existsSync(path.join(candidate, 'package.json'))) return realpathSync(candidate);
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** An `https://` address for a package.json `repository`, or null. */
export function sourceUrl(repository) {
  const raw = typeof repository === 'string' ? repository : repository?.url;
  if (typeof raw !== 'string' || raw === '') return null;
  const shorthand = /^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(raw);
  if (shorthand) return `https://github.com/${shorthand[1]}`;
  const url = raw
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^ssh:\/\/git@/, 'https://')
    .replace(/^git@([^:]+):/, 'https://$1/')
    .replace(/\.git$/, '');
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString().replace(/\/$/, '') : null;
  } catch {
    return null;
  }
}

/** The SPDX expression a package.json declares, old `licenses` arrays included. */
function licenseOf(json) {
  if (typeof json.license === 'string') return json.license;
  if (json.license && typeof json.license.type === 'string') return json.license.type;
  if (Array.isArray(json.licenses)) {
    const types = json.licenses.map((one) => (typeof one === 'string' ? one : one?.type)).filter(Boolean);
    if (types.length > 0) return types.length === 1 ? types[0] : `(${types.join(' OR ')})`;
  }
  return 'UNKNOWN';
}

function noticeOf(dir) {
  const files = readdirSync(dir)
    .filter((file) => NOTICE_FILE.test(file))
    .sort();
  return files.map((file) => readFileSync(path.join(dir, file), 'utf8').trim()).join('\n\n');
}

/**
 * Every package each part ships, walked from its `dependencies` through theirs, workspace packages left out: one entry
 * per name and version, A→Z, with the parts that ship it.
 */
export function collectLicenses(repoRoot, roots = BUNDLE_ROOTS) {
  const entries = new Map();
  for (const root of roots) {
    const rootDir = path.join(repoRoot, root.dir);
    const json = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const seen = new Set();
    const queue = [...Object.keys(json.dependencies ?? {}), ...(root.also ?? [])].map((name) => ({
      name,
      from: rootDir,
    }));
    while (queue.length > 0) {
      const next = queue.shift();
      const dir = findPackage(next.from, next.name);
      if (dir === null || seen.has(dir)) continue;
      seen.add(dir);
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (typeof pkg.name === 'string' && pkg.name.startsWith('@ops-console/')) continue;
      const key = `${pkg.name}@${pkg.version}`;
      const entry = entries.get(key) ?? {
        name: pkg.name,
        version: pkg.version ?? '',
        license: licenseOf(pkg),
        bundles: [],
        source_url: sourceUrl(pkg.repository),
        notice: noticeOf(dir),
      };
      if (!entry.bundles.includes(root.bundle)) entry.bundles.push(root.bundle);
      entries.set(key, entry);
      for (const name of [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})]) {
        queue.push({ name, from: dir });
      }
    }
  }
  return [...entries.values()].sort((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  );
}

export function licenseManifest(repoRoot, now = new Date()) {
  return { schema_version: 1, generated_at: now.toISOString(), entries: collectLicenses(repoRoot) };
}
