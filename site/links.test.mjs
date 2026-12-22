import assert from 'node:assert/strict';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { build } from './build.mjs';

// A folder of its own: build.test.mjs builds into site/dist at the same time.
const dist = await mkdtemp(path.join(tmpdir(), 'ops-console-site-'));

/** Every file under `dir`, as paths relative to it. */
async function files(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)));
}

/** The file a site path serves: the file itself, or the folder's index.html. Null when there is none. */
function served(sitePath) {
  const target = path.join(dist, decodeURIComponent(sitePath));
  if (!target.startsWith(dist)) return null;
  if (existsSync(target) && statSync(target).isFile()) return target;
  const index = path.join(target, 'index.html');
  return existsSync(index) ? index : null;
}

const decodeEntities = (value) => value.replace(/&amp;/g, '&').replace(/&quot;/g, '"');

/**
 * Checks one link from `page` (a site path such as /docs/install/) and returns what is wrong with it, or null.
 * `ids` maps a served file to the ids on it.
 */
function check(link, page, ids) {
  if (link === '' || link === '#') return 'empty link';
  if (/^[a-z][a-z0-9+.-]*:/i.test(link)) {
    if (!link.startsWith('https://')) return 'external link is not https';
    try {
      new URL(link);
      return null;
    } catch {
      return 'malformed URL';
    }
  }
  if (link.startsWith('//')) return 'protocol-relative link';
  const base = new URL(page, 'https://site.invalid');
  const url = new URL(link, base);
  const file = served(url.pathname);
  if (!file) return 'no page or file at this path';
  const fragment = decodeURIComponent(url.hash.slice(1));
  if (fragment && !ids.get(file)?.has(fragment)) return `no id="${fragment}" on ${url.pathname}`;
  return null;
}

test('every internal link, asset and anchor on the built site resolves, and every external link is https', async () => {
  await build(dist);
  const all = await files(dist);
  const pages = all.filter((file) => file.endsWith('.html'));
  const ids = new Map();
  const html = new Map();
  for (const file of pages) {
    const full = path.join(dist, file);
    const text = await readFile(full, 'utf8');
    html.set(file, text);
    ids.set(full, new Set([...text.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => decodeEntities(id))));
  }
  const broken = [];
  for (const [file, text] of html) {
    const page = `/${file.replace(/index\.html$/, '')}`;
    for (const [, attr, value] of text.matchAll(/\s(href|src)="([^"]*)"/g)) {
      const problem = check(decodeEntities(value), page, ids);
      if (problem) broken.push(`${page}: ${attr}="${value}": ${problem}`);
    }
  }
  const index = JSON.parse(await readFile(path.join(dist, 'search.json'), 'utf8'));
  for (const { url, sections } of index) {
    for (const { id } of sections) {
      const link = id ? `${url}#${id}` : url;
      const problem = check(link, '/', ids);
      if (problem) broken.push(`search.json: ${link}: ${problem}`);
    }
  }
  assert.deepEqual(broken, [], `${broken.length} broken links:\n${broken.join('\n')}`);
});
