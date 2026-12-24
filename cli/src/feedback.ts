import {
  FeedbackKind,
  FeedbackSource,
  feedbackReportSchema,
  type Runtime,
  sessionPagePath,
  triageStartedSchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { call } from './daemon-call';
import { plain, plainJson, plainLine } from './plain';

export const FEEDBACK_USAGE = `Usage: ops-console feedback [--kind bug|confusing|missing|other] [--about <what>]
         [--expected <text>] [--workaround <text>] [--session <id> [--turns <n>]] <what happened>
       ops-console feedback list [--json]`;

const KINDS = Object.values(FeedbackKind) as string[];

/** Flags that take a value, and the words left over: what happened. */
function parse(args: string[]): { flags: Map<string, string>; words: string[]; bad: string | null } {
  const flags = new Map<string, string>();
  const words: string[] = [];
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] as string;
    if (!arg.startsWith('--')) {
      words.push(arg);
      continue;
    }
    const value = args[at + 1];
    if (value === undefined) return { flags, words, bad: `${arg} needs a value` };
    flags.set(arg.slice(2), value);
    at++;
  }
  return { flags, words, bad: null };
}

/**
 * `feedback`: keeps a Feedback report on this machine and prints a GitHub issue link filled in with it. Nothing is
 * sent: the operator opens the link and files the issue, or not. `feedback list` prints the kept reports.
 */
export async function feedback(
  runtime: Runtime,
  args: string[],
  out: (text: string) => void,
  err: (text: string) => void,
): Promise<number> {
  if (args[0] === 'list') {
    const listed = await call(runtime, 'GET', '/feedback', z.array(feedbackReportSchema));
    if (!listed.ok) return fail(err, listed.message);
    if (args.includes('--json')) {
      out(plainJson(listed.data));
      return 0;
    }
    if (listed.data.length === 0) out('No Feedback reports on this machine.');
    for (const report of listed.data) {
      out(
        `${report.created_at}  ${report.kind.padEnd(9)} ${plainLine(report.subject)}  (${report.source})\n  ${report.issue_url}`,
      );
    }
    return 0;
  }
  const { flags, words, bad } = parse(args);
  const actual = words.join(' ').trim();
  if (bad !== null || actual === '') {
    err(bad === null ? FEEDBACK_USAGE : `${bad}\n${FEEDBACK_USAGE}`);
    return 2;
  }
  const kind = flags.get('kind') ?? FeedbackKind.Bug;
  if (!KINDS.includes(kind)) {
    err(`--kind is one of ${KINDS.join(', ')}`);
    return 2;
  }
  const turns = flags.has('turns') ? Number(flags.get('turns')) : undefined;
  const saved = await call(runtime, 'POST', '/feedback', feedbackReportSchema, {
    source: FeedbackSource.Cli,
    kind,
    subject: flags.get('about') ?? 'general',
    expected: flags.get('expected') ?? '',
    actual,
    workaround: flags.get('workaround') ?? '',
    session_id: flags.get('session') ?? null,
    ...(turns === undefined ? {} : { turns }),
  });
  if (!saved.ok) return fail(err, saved.message);
  out(
    `Kept on this machine as ${saved.data.id}; nothing was sent.\nTo file it as a GitHub issue, open:\n${saved.data.issue_url}`,
  );
  return 0;
}

export const TRIAGE_USAGE = 'Usage: ops-console triage [<what went wrong>]';

/**
 * `triage`: starts a Triage Session, whose agent looks into an Ops Console problem with the playbook and this install's
 * facts, and prints where to open it.
 */
export async function triage(
  runtime: Runtime,
  args: string[],
  out: (text: string) => void,
  err: (text: string) => void,
): Promise<number> {
  if (args.some((arg) => arg.startsWith('--'))) {
    err(TRIAGE_USAGE);
    return 2;
  }
  const started = await call(runtime, 'POST', '/triage', triageStartedSchema, { description: args.join(' ') });
  if (!started.ok) return fail(err, started.message);
  out(
    `Started "${plainLine(started.data.title)}". Open it in the console (ops-console open), or at:\nhttp://127.0.0.1:${runtime.port}${sessionPagePath(started.data.session_id)}`,
  );
  return 0;
}

function fail(err: (text: string) => void, message: string): number {
  err(plain(message));
  return 1;
}
