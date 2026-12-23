import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { onlySite } from './changed-parts.mjs';
import { nextSite } from './site-branch.mjs';

let dir;
let count;
const git = (...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', dir, ...args], {
    encoding: 'utf8',
  }).trim();

/** A commit that changes `files`; gives its id. */
function commit(...files) {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), String(count++));
  }
  git('add', '-A');
  git('commit', '-qm', files.join(' '));
  return git('rev-parse', 'HEAD');
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'ops-console-site-'));
  count = 0;
  git('init', '-q');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const next = (site, released) => nextSite({ git, site, main: 'HEAD', released });

describe('the commit the site is built from', () => {
  it('is a change to the site alone, with no release', () => {
    const start = commit('backend/a.ts');
    commit('frontend/a.ts');
    const site = commit('site/index.html');
    assert.equal(next(start, start), site);
  });

  it('waits for the release that ships the app the site changed with, and holds what follows', () => {
    const start = commit('backend/a.ts');
    const both = commit('backend/a.ts', 'site/index.html');
    const after = commit('site/index.html');
    assert.equal(next(start, start), null);
    assert.equal(next(start, both), after);
  });

  it('stays where it is when it shows everything already', () => {
    const start = commit('site/index.html');
    assert.equal(next(start, start), null);
  });
});

describe('what a push checks', () => {
  it('runs the site checks alone for the site and docs', () => {
    assert.equal(onlySite(['site/index.html', 'docs/specs/website.md', 'README.md']), true);
    assert.equal(onlySite(['site/index.html', 'shared/src/connectors.ts']), false);
    assert.equal(onlySite(['site/index.html', 'package.json']), false);
    assert.equal(onlySite([]), false);
  });
});

describe('the pre-push hook', { skip: process.platform === 'win32' }, () => {
  /** Runs the hook for a push of `shas`, with a `pnpm` that prints its script and exits with `code`. */
  function push(shas, code = 0) {
    const bin = path.join(dir, '.git', 'bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, 'pnpm'), `#!/bin/sh\necho "ran $1"\nexit ${code}\n`, { mode: 0o755 });
    const run = spawnSync(process.execPath, [fileURLToPath(new URL('./pre-push.mjs', import.meta.url))], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      input: shas.map((sha) => `refs/heads/a ${sha} refs/heads/a ${'0'.repeat(40)}\n`).join(''),
    });
    return { code: run.status, out: run.stdout + run.stderr };
  }

  it('runs every check once for the same files, and stops a push that fails', () => {
    const head = commit('backend/a.ts');
    const failed = push([head], 1);
    assert.equal(failed.code, 1);
    assert.match(failed.out, /ran check\n/);
    assert.match(push([head]).out, /ran check\n/);
    const again = push([head], 1);
    assert.equal(again.code, 0);
    assert.doesNotMatch(again.out, /ran /);
  });

  it('refuses a commit that is not checked out, and files that are not committed', () => {
    const other = commit('backend/a.ts');
    const head = commit('backend/a.ts');
    assert.equal(push([other]).code, 1);
    writeFileSync(path.join(dir, 'backend/b.ts'), '');
    const dirty = push([head]);
    assert.equal(dirty.code, 1);
    assert.doesNotMatch(dirty.out, /ran /);
  });

  it('lets a push that only deletes through', () => {
    commit('backend/a.ts');
    const gone = push(['0'.repeat(40)], 1);
    assert.deepEqual(gone, { code: 0, out: '' });
  });
});
