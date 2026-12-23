// The pre-push hook (.husky/pre-push): every check, on this machine, before anything reaches origin. A push that changes
// only the site or the docs runs the site's checks. Files that passed once are not checked again, so a retried push, or
// the tag of a checked commit, goes out at once.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { onlySite } from './changed-parts.mjs';

const REMEMBERED = 50;

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

// Git gives a hook one line per ref: <local ref> <local sha> <remote ref> <remote sha>. A deleted ref's sha is zeros.
const refs = readFileSync(0, 'utf8').split('\n').filter(Boolean);
if (refs.length > 0 && refs.every((ref) => /^0+$/.test(ref.split(' ')[1] ?? ''))) process.exit(0);

const passedFile = path.join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'pre-push-passed');
const passed = existsSync(passedFile) ? readFileSync(passedFile, 'utf8').split('\n').filter(Boolean) : [];
const tree = git('rev-parse', 'HEAD^{tree}');
const clean = () => git('status', '--porcelain') === '';
if (clean() && passed.includes(tree)) {
  console.log('pre-push: these files passed every check already.');
  process.exit(0);
}

let files = [];
try {
  files = git('diff', '--name-only', 'origin/main...HEAD').split('\n').filter(Boolean);
} catch {
  // No origin/main to compare with: everything is checked.
}
const script = onlySite(files) ? 'check:site' : 'check';

// Git names this repository in the hook's environment, and the tests run git in folders of their own.
const env = { ...process.env };
for (const name of git('rev-parse', '--local-env-vars').split('\n')) delete env[name];

console.log(`pre-push: pnpm ${script}`);
const started = Date.now();
const { status } = spawnSync(`pnpm ${script}`, { shell: true, stdio: ['ignore', 'inherit', 'inherit'], env });
const minutes = ((Date.now() - started) / 60_000).toFixed(1);
if (status !== 0) {
  console.error(`pre-push: pnpm ${script} failed after ${minutes} min, so nothing was pushed.`);
  process.exit(1);
}
console.log(`pre-push: passed in ${minutes} min.`);
if (script === 'check' && clean() && git('rev-parse', 'HEAD^{tree}') === tree) {
  writeFileSync(passedFile, `${[tree, ...passed].slice(0, REMEMBERED).join('\n')}\n`);
}
