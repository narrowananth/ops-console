// Prints a nightly's version: node scripts/nightly.mjs <last stable version> <yyyymmdd> <run number>
import { pathToFileURL } from 'node:url';

/** `<major>.<minor>.<patch + 1>-nightly.<yyyymmdd>.<run>`, from the last stable release's version. */
export function nightlyVersion(base, date, run) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(base);
  if (!match) throw new Error(`not a version: ${base}`);
  if (!/^\d{8}$/.test(date)) throw new Error(`not a yyyymmdd date: ${date}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}-nightly.${date}.${run}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [base, date, run] = process.argv.slice(2);
  console.log(nightlyVersion(base ?? '', date ?? '', Number(run)));
}
