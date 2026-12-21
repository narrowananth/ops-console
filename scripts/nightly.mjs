// Decides whether the scheduled nightly build runs, and its version, as t3code's nightly gate:
//   node scripts/nightly.mjs <base version> <yyyymmdd> <run number> <last nightly published_at | -> <ahead: true|false>
// Prints `version=<v>` and `publish=true|false` lines for $GITHUB_OUTPUT. A nightly goes out at most every six hours,
// and only with commits since the last one.
import { pathToFileURL } from 'node:url';

/** Six hours between nightlies, as t3code's MINIMUM_RELEASE_GAP_MS. */
export const MINIMUM_GAP_MS = 6 * 60 * 60_000;

/** `<major>.<minor>.<patch + 1>-nightly.<yyyymmdd>.<run>`, from the last stable release's version. */
export function nightlyVersion(base, date, run) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(base);
  if (!match) throw new Error(`not a version: ${base}`);
  if (!/^\d{8}$/.test(date)) throw new Error(`not a yyyymmdd date: ${date}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}-nightly.${date}.${run}`;
}

/** Whether a nightly goes out now: new commits since the last one, and the gap passed. */
export function shouldPublish({ lastPublishedAt, ahead, now }) {
  if (!ahead) return { publish: false, reason: 'no commits since the last nightly' };
  if (lastPublishedAt && now - Date.parse(lastPublishedAt) < MINIMUM_GAP_MS) {
    return { publish: false, reason: 'the last nightly is less than six hours old' };
  }
  return { publish: true, reason: null };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [base, date, run, last, ahead] = process.argv.slice(2);
  const decision = shouldPublish({
    lastPublishedAt: last === '-' ? null : last,
    ahead: ahead === 'true',
    now: Date.now(),
  });
  if (decision.reason) console.error(`No nightly: ${decision.reason}.`);
  process.stdout.write(`version=${nightlyVersion(base ?? '', date ?? '', Number(run))}\npublish=${decision.publish}\n`);
}
