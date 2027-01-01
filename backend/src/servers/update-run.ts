import { type ServerUpdateRun, UpdateAction, UpdateRunState } from '@ops-console/shared';

/** What a Server keeps of the last run. Times are seconds since 1970. */
type RunFacts = {
  action: string | undefined;
  started: number | null;
  ended: number | null;
  code: number | null;
  running: boolean;
  log: string;
};

const ESCAPES = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g');

/** Each line as a terminal leaves it: a progress bar writes over its own line again and again. */
const settled = (log: string): string =>
  log
    .replaceAll(ESCAPES, '')
    .split(/\r?\n/)
    .map((line) => line.slice(line.lastIndexOf('\r') + 1))
    .join('\n')
    .trim();

/** The last run; null when the console never started one there. */
export function runOf(facts: RunFacts): ServerUpdateRun | null {
  const action = Object.values(UpdateAction).find((one) => one === facts.action);
  if (action === undefined || facts.started === null) return null;
  const time = (seconds: number) => new Date(seconds * 1000).toISOString();
  const ended = facts.code === 0 ? UpdateRunState.Done : UpdateRunState.Failed;
  const unended = facts.running ? UpdateRunState.Running : UpdateRunState.Interrupted;
  return {
    action,
    state: facts.code === null ? unended : ended,
    exit_code: facts.code,
    started_at: time(facts.started),
    ended_at: facts.ended === null ? null : time(facts.ended),
    log: settled(facts.log),
  };
}
