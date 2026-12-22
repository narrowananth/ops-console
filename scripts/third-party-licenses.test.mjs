import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { collectLicenses, sourceUrl } from './third-party-licenses.mjs';

/** A package folder under `parent/node_modules`, with its LICENSE when given. */
function pkg(parent, json, license) {
  const dir = path.join(parent, 'node_modules', json.name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify(json));
  if (license) writeFileSync(path.join(dir, 'LICENSE'), license);
  return dir;
}

test('every shipped package once, with the parts that ship it, its notice and source', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'licenses-'));
  try {
    const web = path.join(root, 'web');
    const daemon = path.join(root, 'daemon');
    mkdirSync(web);
    mkdirSync(daemon);
    writeFileSync(
      path.join(web, 'package.json'),
      JSON.stringify({ dependencies: { left: '1', '@ops-console/shared': '*' } }),
    );
    writeFileSync(
      path.join(daemon, 'package.json'),
      JSON.stringify({ dependencies: { right: '1' }, devDependencies: { tool: '1' } }),
    );
    pkg(
      root,
      { name: 'left', version: '1.0.0', license: 'MIT', dependencies: { shared: '2' }, repository: 'example/left' },
      'MIT text',
    );
    pkg(root, { name: 'right', version: '3.1.0', licenses: [{ type: 'Apache-2.0' }], dependencies: { shared: '2' } });
    pkg(
      root,
      { name: 'shared', version: '2.0.0', license: 'ISC', repository: { url: 'git+https://example.com/shared.git' } },
      'ISC text',
    );
    pkg(root, { name: 'tool', version: '9.0.0', license: 'MIT' });
    pkg(root, { name: '@ops-console/shared', version: '0.0.0' });

    const entries = collectLicenses(root, [
      { bundle: 'web-ui', dir: 'web' },
      { bundle: 'daemon', dir: 'daemon' },
    ]);

    assert.deepEqual(
      entries.map((entry) => [entry.name, entry.version, entry.license, entry.bundles, entry.source_url, entry.notice]),
      [
        ['left', '1.0.0', 'MIT', ['web-ui'], 'https://github.com/example/left', 'MIT text'],
        ['right', '3.1.0', 'Apache-2.0', ['daemon'], null, ''],
        ['shared', '2.0.0', 'ISC', ['web-ui', 'daemon'], 'https://example.com/shared', 'ISC text'],
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('repository fields become https addresses', () => {
  assert.equal(sourceUrl('git@github.com:example/pkg.git'), 'https://github.com/example/pkg');
  assert.equal(sourceUrl({ url: 'git://github.com/example/pkg.git' }), 'https://github.com/example/pkg');
  assert.equal(sourceUrl('file:../pkg'), null);
  assert.equal(sourceUrl(undefined), null);
});
