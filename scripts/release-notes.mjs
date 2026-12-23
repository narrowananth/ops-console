// Writes a release's notes from its commits, grouped by the area each subject names (`Desktop app: …`), each line
// as the subject wrote it:
//   node scripts/release-notes.mjs <version> [<previous-tag>] > notes.md
// The commits run from the previous tag to HEAD, the commit being released. The previous tag defaults to the last
// stable tag before HEAD for a stable release, the last nightly's for a nightly; a first release lists everything.
// Merges and housekeeping (specs, formatting, CI, tests, migrations) stay out. A compare link closes the notes.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const REPO_URL = 'https://github.com/narrowananth/ops-console';

/** Areas left out of the notes: they change nothing an operator sees. */
const HOUSEKEEPING = new Set(['spec', 'specs', 'chore', 'format', 'ci', 'e2e', 'test', 'tests', 'docs', 'lint']);
const SKIPPED_SUBJECT = /^(Merge |Revert "|Date (migration|\d)|Format )/;

/** A subject's area and the rest: `Desktop app: SnapShot` reads as `Desktop app` and `SnapShot`. */
export function splitSubject(subject) {
  const match = /^([A-Za-z][\w .'-]{0,30}?):\s+(.+)$/.exec(subject.trim());
  if (!match || match[1].split(' ').length > 3) return { area: null, text: subject.trim() };
  return { area: match[1], text: match[2] };
}

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);

/** The notes in Markdown, from commit subjects oldest first. */
export function renderNotes({ version, previous, subjects }) {
  const groups = new Map();
  const add = (area, text) => {
    const list = groups.get(area) ?? [];
    if (!list.includes(text)) list.push(text);
    groups.set(area, list);
  };
  for (const subject of subjects) {
    if (SKIPPED_SUBJECT.test(subject)) continue;
    const { area, text } = splitSubject(subject);
    if (area !== null && HOUSEKEEPING.has(area.toLowerCase())) continue;
    if (area !== null && area.toLowerCase() === 'fix') add('Fixes', text);
    else add(area === null ? 'Other changes' : capital(area), text);
  }
  const order = [...groups.keys()].filter((area) => area !== 'Fixes' && area !== 'Other changes').sort();
  for (const last of ['Fixes', 'Other changes']) if (groups.has(last)) order.push(last);
  const lines = [`## Ops Console ${version}`, ''];
  if (order.length === 0) lines.push('Maintenance only: no change an operator sees.', '');
  for (const area of order) {
    lines.push(`### ${area}`, '');
    for (const text of groups.get(area)) lines.push(`- ${text}`);
    lines.push('');
  }
  const tag = `v${version}`;
  lines.push(
    previous
      ? `Every commit: [${previous}...${tag}](${REPO_URL}/compare/${previous}...${tag})`
      : `Every commit: [${tag}](${REPO_URL}/commits/${tag})`,
  );
  return `${lines.join('\n')}\n`;
}

const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/** The tag the release follows: the last stable one before HEAD, or for a nightly the last nightly; null for none. */
export function previousTag(version) {
  const args = version.includes('-nightly.')
    ? ['describe', '--tags', '--abbrev=0', '--match', 'v*-nightly.*', 'HEAD']
    : ['describe', '--tags', '--abbrev=0', '--match', 'v*.*.*', '--exclude', '*-*', 'HEAD^'];
  try {
    return git(args) || null;
  } catch {
    return null;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [given, previousGiven] = process.argv.slice(2);
  if (!given) {
    console.error('usage: node scripts/release-notes.mjs <version> [<previous-tag>]');
    process.exit(2);
  }
  const version = given.replace(/^v/, '');
  const previous = previousGiven ?? previousTag(version);
  const range = previous ? `${previous}..HEAD` : 'HEAD';
  const subjects = git(['log', '--no-merges', '--reverse', '--format=%s', range]).split('\n').filter(Boolean);
  process.stdout.write(renderNotes({ version, previous, subjects }));
}
