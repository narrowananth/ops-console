// The commit opsconsole.org is built from next, printed for the workflows that move the `site` branch to it:
//   node scripts/site-branch.mjs <latest stable release's tag>
// A commit on main that changed the site alone goes out at once. One that changed the app with it waits until a release
// holds it, and so does what follows it, so the site never describes an app no one can install.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { touchesApp, touchesSite } from './changed-parts.mjs';

/** The newest commit of `main` the site may show, or null when it is there already. `git` runs git and gives its output. */
export function nextSite({ git, site, main, released }) {
  const reached = (commit) => git('merge-base', commit, released) === commit;
  let next = null;
  for (const commit of git('rev-list', '--reverse', '--first-parent', `${site}..${main}`).split('\n').filter(Boolean)) {
    const files = git('diff', '--name-only', `${commit}^1`, commit).split('\n').filter(Boolean);
    if (touchesSite(files) && touchesApp(files) && !reached(commit)) break;
    next = commit;
  }
  return next;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
  const released = git('rev-parse', `${process.argv[2]}^{commit}`);
  const site = git('for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/site') || released;
  const next = nextSite({ git, site, main: 'origin/main', released });
  if (next) console.log(next);
}
