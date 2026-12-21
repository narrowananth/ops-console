import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  formatTraceSummary,
  INVALID_DURATION,
  parseDuration,
  summarizeTraceLines,
  TRACE_DIR,
  TRACE_FILE,
  TRACE_MAX_FILES,
  traceFilesOldestFirst,
} from '@ops-console/shared';

export const TRACE_USAGE = 'Usage: ops-console trace summary [--since <duration>] [--limit <n>] [--base-dir <dir>]';

const FLAGS = ['--since', '--limit', '--base-dir'];

type Env = Record<string, string | undefined>;

/** The flags as name to value; null when one is unknown or has no value. */
function parseFlags(args: string[]): Map<string, string> | null {
  const flags = new Map<string, string>();
  for (let at = 0; at < args.length; at += 2) {
    const flag = args[at] ?? '';
    const value = args[at + 1];
    if (!FLAGS.includes(flag) || value === undefined) return null;
    flags.set(flag, value);
  }
  return flags;
}

/**
 * `ops-console trace summary`: the busiest span names in the daemon's trace files, with their rate, p50, p90, longest
 * time, interrupts and failures. Exit 0, or 2 for a bad flag.
 */
export async function traceSummary(
  args: string[],
  env: Env,
  dataDir: string,
  out: (text: string) => void,
  err: (text: string) => void,
  now = Date.now(),
): Promise<number> {
  const flags = args[0] === 'summary' ? parseFlags(args.slice(1)) : null;
  if (flags === null) {
    err(TRACE_USAGE);
    return 2;
  }
  const since = flags.get('--since');
  const sinceMs = since === undefined ? null : parseDuration(since);
  if (since !== undefined && sinceMs === null) {
    err(INVALID_DURATION);
    return 2;
  }
  const limit = flags.get('--limit');
  const count = limit === undefined ? 25 : /^\d+$/.test(limit) ? Number(limit) : 0;
  if (count < 1) {
    err('--limit takes a positive whole number.');
    return 2;
  }
  const base = flags.get('--base-dir') ?? env.OPS_CONSOLE_DATA_DIR ?? dataDir;
  const active = env.OPS_CONSOLE_TRACE_FILE || path.join(base, TRACE_DIR, TRACE_FILE);
  const maxFiles = Number.parseInt(env.OPS_CONSOLE_TRACE_MAX_FILES ?? '', 10) || TRACE_MAX_FILES;
  const lines: string[] = [];
  let found = 0;
  for (const file of traceFilesOldestFirst(active, maxFiles)) {
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) continue;
    found += 1;
    lines.push(...text.split('\n'));
  }
  if (found === 0) {
    out(`No trace files in ${path.dirname(active)}.`);
    return 0;
  }
  out(formatTraceSummary(summarizeTraceLines(lines, { now, sinceMs, limit: count })));
  return 0;
}
