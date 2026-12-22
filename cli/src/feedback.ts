import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { RELEASE_REPO } from '@ops-console/shared';
import { z } from 'zod';
import { parseArgs } from './work';

/** The folder in the data folder that keeps feedback reports. Nothing in it leaves the machine. */
export const FEEDBACK_DIR = 'feedback';

const KINDS = ['bug', 'confusing', 'missing'] as const;

const reportSchema = z.object({
  kind: z.enum(KINDS),
  subject: z.string(),
  expected: z.string(),
  actual: z.string(),
  workaround: z.string().nullable(),
  version: z.string(),
  platform: z.string(),
  created_at: z.string(),
});
type Report = z.infer<typeof reportSchema>;

/** The longest link browsers and GitHub take; a longer body is cut and says so. */
const MAX_LINK = 8000;

/** GitHub's "new issue" page with the report filled in: the operator opens it and files it, or not. */
export function issueLink(report: Report): string {
  const title = `${report.kind === 'bug' ? 'Bug' : report.kind === 'confusing' ? 'Confusing' : 'Missing'}: ${report.subject}`;
  const body = [
    `**What I expected**\n\n${report.expected}`,
    `**What happened**\n\n${report.actual}`,
    ...(report.workaround ? [`**Workaround**\n\n${report.workaround}`] : []),
    `Ops Console ${report.version} on ${report.platform}`,
  ].join('\n\n');
  const base = `https://github.com/${RELEASE_REPO}/issues/new`;
  const linkOf = (text: string) => `${base}?${new URLSearchParams({ title, body: text })}`;
  let link = linkOf(body);
  // Encoding grows text unevenly, so cut until it fits.
  for (let keep = body.length; link.length > MAX_LINK && keep > 0; ) {
    keep = Math.floor(keep * Math.min(0.95, MAX_LINK / link.length));
    link = linkOf(`${body.slice(0, keep)}\n\n(cut short: the full report is saved on my machine)`);
  }
  return link;
}

const USAGE = `Usage: ops-console feedback --kind bug|confusing|missing --subject <what> --expected <text> --actual <text> [--workaround <text>]
       ops-console feedback list [--json]`;

/**
 * `feedback`: saves a report in the data folder's `feedback/` and prints a GitHub issue link with it filled in. Nothing
 * is sent (PRIVACY.md). `feedback list` lists the saved ones, newest first.
 */
export async function feedback(
  args: string[],
  options: { dataDir: string; version: string; platform: string; now?: Date },
): Promise<number> {
  const parsed = parseArgs(args, ['--kind', '--subject', '--expected', '--actual', '--workaround'], ['--json']);
  if (typeof parsed === 'string') {
    console.error(`${parsed}\n${USAGE}`);
    return 2;
  }
  const folder = path.join(options.dataDir, FEEDBACK_DIR);
  if (parsed.words[0] === 'list' && parsed.words.length === 1) return list(folder, parsed.flags.has('--json'));
  const value = (flag: string) => {
    const one = parsed.flags.get(flag);
    return typeof one === 'string' && one.trim() !== '' ? one.trim() : null;
  };
  const kind = value('--kind');
  const subject = value('--subject');
  const expected = value('--expected');
  const actual = value('--actual');
  if (parsed.words.length > 0 || subject === null || expected === null || actual === null) {
    console.error(USAGE);
    return 2;
  }
  if (!KINDS.includes(kind as (typeof KINDS)[number])) {
    console.error(`--kind takes ${KINDS.join(', ')}.`);
    return 2;
  }
  const now = options.now ?? new Date();
  const report: Report = {
    kind: kind as Report['kind'],
    subject,
    expected,
    actual,
    workaround: value('--workaround'),
    version: options.version,
    platform: options.platform,
    created_at: now.toISOString(),
  };
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, `${now.toISOString().replace(/[:.]/g, '-')}-${report.kind}.json`);
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Saved ${file}\nNothing was sent. To file it on GitHub, open:\n${issueLink(report)}`);
  return 0;
}

async function list(folder: string, json: boolean): Promise<number> {
  const names = await readdir(folder).catch(() => [] as string[]);
  const reports: (Report & { file: string })[] = [];
  for (const name of names.filter((one) => one.endsWith('.json'))) {
    const file = path.join(folder, name);
    const parsed = reportSchema.safeParse(
      await readFile(file, 'utf8')
        .then(JSON.parse)
        .catch(() => null),
    );
    if (parsed.success) reports.push({ ...parsed.data, file });
  }
  reports.sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (json) console.log(JSON.stringify(reports, null, 2));
  else if (reports.length === 0) console.log('No feedback saved.');
  else
    for (const one of reports)
      console.log(`${one.created_at.slice(0, 16).replace('T', ' ')}  ${one.kind.padEnd(9)}  ${one.subject}`);
  return 0;
}
