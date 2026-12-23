import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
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
