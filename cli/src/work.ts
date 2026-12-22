import { realpathSync } from 'node:fs';
import path from 'node:path';
import {
  AccessMode,
  Effort,
  type Runtime,
  remoteAccessSchema,
  SessionState,
  sessionPagePath,
  TRIAGE_PROMPT,
  TRIAGE_TITLE,
  UsageRange,
} from '@ops-console/shared';
import { z } from 'zod';
import { call } from './remote';

/**
 * The fields of the daemon's answers the work commands read. Loose, so `--json` prints the daemon's answer whole and a
 * field the daemon adds later does not break an older CLI.
 */
const sessionView = z.looseObject({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  model: z.string(),
  effort: z.string(),
  access_mode: z.string(),
  repo_id: z.string().nullable(),
  branch: z.string().nullable(),
  state: z.enum(SessionState),
  unread: z.boolean().default(false),
  archived_at: z.string().nullable().default(null),
  settled_at: z.string().nullable().default(null),
  last_active_at: z.string(),
  queued_messages: z.array(z.looseObject({ id: z.string() })).default([]),
});
type SessionView = z.infer<typeof sessionView>;

const repoView = z.looseObject({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  branch: z.string().nullable(),
  default_branch: z.string(),
  session_count: z.number().int().default(0),
  hidden_at: z.string().nullable().default(null),
});
type RepoView = z.infer<typeof repoView>;

const messageView = z.looseObject({
  id: z.string(),
  role: z.enum(['user', 'agent']),
  status: z.enum(['streaming', 'done', 'failed']),
  parts: z.array(z.looseObject({ kind: z.string(), text: z.string().optional() })),
  created_at: z.string(),
});
type MessageView = z.infer<typeof messageView>;

const sentView = z.looseObject({ message_id: z.string() });
const queuedView = z.looseObject({ id: z.string().nullable(), steered: z.boolean(), queued: z.boolean() });

const usageView = z.looseObject({
  range: z.string(),
  totals: z.looseObject({ total_tokens: z.number(), cost_usd: z.number(), runs: z.number() }),
  days: z.array(z.looseObject({ date: z.string(), cost_usd: z.number(), tokens: z.number(), runs: z.number() })),
  accounts: z.array(
    z.looseObject({
      label: z.string(),
      cost_usd: z.number(),
      tokens: z.number(),
      runs: z.number(),
      removed: z.boolean(),
    }),
  ),
});

const accountView = z.looseObject({
  id: z.string(),
  label: z.string(),
  agent: z.string(),
  email: z.string().nullable(),
  five_hour_pct: z.number().nullable(),
  five_hour_resets_at: z.string().nullable(),
  weekly_pct: z.number().nullable(),
  weekly_resets_at: z.string().nullable(),
  usage_error: z.looseObject({ message: z.string() }).nullable().default(null),
});

const healthView = z.looseObject({ version: z.string() });

/** What one command line holds: words, and each `--flag` with its value, or `true` for a flag that takes none. */
type Parsed = { words: string[]; flags: Map<string, string | true> };

/**
 * Splits a command line into words and flags. `valued` names the flags that take the next word as their value; any
 * other `--flag` is a switch. A lone `-` is a word: stdin. An unknown flag is an error, so a typo is not sent on.
 */
export function parseArgs(args: string[], valued: string[], switches: string[]): Parsed | string {
  const words: string[] = [];
  const flags = new Map<string, string | true>();
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] as string;
    if (!arg.startsWith('--')) {
      words.push(arg);
      continue;
    }
    if (valued.includes(arg)) {
      const value = args[at + 1];
      if (value === undefined) return `${arg} takes a value.`;
      flags.set(arg, value);
      at++;
    } else if (switches.includes(arg)) flags.set(arg, true);
    else return `Unknown option ${arg}.`;
  }
  return { words, flags };
}

const text = (parsed: Parsed, flag: string): string | undefined => {
  const value = parsed.flags.get(flag);
  return typeof value === 'string' ? value : undefined;
};

/** What the work commands need besides the daemon: stdin, the folder they run in, and how to open the console. */
export type WorkContext = {
  readStdin: () => Promise<string>;
  cwd: string;
  /** Opens the console at a page path, signed in. */
  openPage: (pagePath: string) => Promise<number>;
  dataDir: string;
  /** How often `--wait` asks the daemon how the turn goes. */
  pollMs?: number;
};

const out = (value: unknown) => console.log(JSON.stringify(value, null, 2));

async function repos(runtime: Runtime): Promise<RepoView[] | string> {
  const answer = await call(runtime, 'GET', '/repos', z.array(repoView));
  return answer.ok ? answer.data : `Could not list Repos: ${answer.message}`;
}

/** The real folder, so a path through a symlink, as macOS's `/tmp`, matches the Repo's. */
const real = (folder: string) => {
  try {
    return realpathSync(folder);
  } catch {
    return path.resolve(folder);
  }
};

/**
 * The Repo `named` names: its id, its name (any case), or a path inside it, `.` being this folder. The deepest Repo
 * holding the path wins, so a Repo nested in another is found by its own folder.
 */
export function findRepo(list: RepoView[], named: string, cwd: string): RepoView | null {
  const byId = list.find((repo) => repo.id === named);
  if (byId) return byId;
  const byName = list.filter((repo) => repo.name.toLowerCase() === named.toLowerCase());
  if (byName.length === 1) return byName[0] as RepoView;
  const folder = real(path.resolve(cwd, named));
  const holding = list
    .filter((repo) => {
      const root = real(repo.path);
      return folder === root || folder.startsWith(`${root}${path.sep}`);
    })
    .sort((a, b) => b.path.length - a.path.length);
  return holding[0] ?? null;
}

async function resolveRepo(runtime: Runtime, named: string, cwd: string): Promise<RepoView | string> {
  const list = await repos(runtime);
  if (typeof list === 'string') return list;
  return (
    findRepo(list, named, cwd) ?? `No Repo is named ${named}, or holds that folder. ops-console repo list shows them.`
  );
}

/** The text a message says, its text parts joined. */
const said = (message: MessageView) =>
  message.parts
    .filter((part) => part.kind === 'text' && part.text)
    .map((part) => part.text)
    .join('\n')
    .trim();

const short = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

function sessionLines(session: SessionView, repoName: string | null): string {
  return [
    `id       ${session.id}`,
    `title    ${session.title}`,
    `state    ${session.state}${session.unread ? ', unread' : ''}${session.archived_at ? ', archived' : ''}${session.settled_at ? ', settled' : ''}`,
    `repo     ${repoName ?? '(none)'}`,
    `branch   ${session.branch ?? '-'}`,
    `model    ${session.model} (${session.effort}), access ${session.access_mode}`,
  ].join('\n');
}

/** Exit codes of `--wait`: the turn ended done, failed, or waits on the operator. */
const WAIT_DONE = 0;
const WAIT_FAILED = 1;
const WAIT_ON_OPERATOR = 3;

/**
 * Waits for the turn a message started to end, and prints the agent's reply. `before` is how many messages the Session
 * held when the message was sent: the operator's message lands at or after it, the reply after that. A Queued message
 * lands once the running turn ends.
 */
async function waitForTurn(
  runtime: Runtime,
  sessionId: string,
  before: number,
  context: WorkContext,
  json: boolean,
): Promise<number> {
  const pollMs = context.pollMs ?? 500;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    const [session, messages] = await Promise.all([
      call(runtime, 'GET', `/sessions/${encodeURIComponent(sessionId)}`, sessionView),
      call(runtime, 'GET', `/sessions/${encodeURIComponent(sessionId)}/messages`, z.array(messageView)),
    ]);
    if (!session.ok || !messages.ok) {
      console.error(`Stopped waiting: ${session.ok ? (messages.ok ? '' : messages.message) : session.message}`);
      return WAIT_FAILED;
    }
    const sent = messages.data.findIndex((message, at) => at >= before && message.role === 'user');
    if (sent === -1) continue;
    const replies = messages.data.slice(sent + 1).filter((message) => message.role === 'agent');
    const state = session.data.state;
    const waiting = state === SessionState.WaitingApproval || state === SessionState.WaitingInput;
    const ended = state === SessionState.Idle || state === SessionState.Failed;
    if (!waiting && !(ended && replies.length > 0 && replies.every((reply) => reply.status !== 'streaming'))) continue;
    const reply = replies.map(said).filter(Boolean).join('\n\n');
    const failed = state === SessionState.Failed || replies.some((one) => one.status === 'failed');
    if (json) out({ session: session.data, reply, outcome: waiting ? 'waiting' : failed ? 'failed' : 'done' });
    else {
      if (reply) console.log(reply);
      if (waiting)
        console.error(
          `The agent waits on you: ${state === SessionState.WaitingApproval ? 'an Approval' : 'a question'}.`,
        );
      else if (failed)
        console.error(`The turn failed${session.data.last_error ? `: ${String(session.data.last_error)}` : '.'}`);
    }
    return waiting ? WAIT_ON_OPERATOR : failed ? WAIT_FAILED : WAIT_DONE;
  }
}

/** The message a word names: the word itself, or stdin for `-`. */
async function messageOf(word: string | undefined, context: WorkContext): Promise<string | undefined> {
  if (word === undefined) return undefined;
  return word === '-' ? (await context.readStdin()).trim() : word;
}

/** Sends a message: a Session working gets it as a Queued message for its next turn, so nothing is interrupted. */
async function sendTo(
  runtime: Runtime,
  session: SessionView,
  message: string,
  wait: boolean,
  json: boolean,
  context: WorkContext,
): Promise<number> {
  const id = encodeURIComponent(session.id);
  const before = await call(runtime, 'GET', `/sessions/${id}/messages`, z.array(messageView));
  if (!before.ok) {
    console.error(`Could not read the Session: ${before.message}`);
    return 1;
  }
  const working = session.state === SessionState.Working;
  const answer = working
    ? await call(runtime, 'POST', `/sessions/${id}/queue`, queuedView, { text: message })
    : await call(runtime, 'POST', `/sessions/${id}/messages`, sentView, { text: message });
  if (!answer.ok) {
    console.error(`Not sent: ${answer.message}`);
    return 1;
  }
  if (wait) return waitForTurn(runtime, session.id, before.data.length, context, json);
  if (json) out({ session_id: session.id, queued: working, ...answer.data });
  else console.log(working ? `Queued for ${session.id}'s next turn.` : `Sent to ${session.id}.`);
  return 0;
}

const SESSION_USAGE = `Usage: ops-console session list [--repo <repo>] [--archived] [--limit <n>] [--json]
       ops-console session start <repo|path|none> [--branch <name>] [--new-branch] [--title <title>] [--model <id>] [<message>|-] [--wait] [--json]
       ops-console session send <id> <message|-> [--wait] [--json]
       ops-console session show <id> [--messages <n>] [--json]
       ops-console session configure <id> [--model <id>] [--effort <level>] [--access <mode>] [--title <title>] [--json]
       ops-console session archive|unarchive|read|unread <id>`;

const ACTIONS = ['archive', 'unarchive', 'read', 'unread'];

/** `session …`: list, start, message, read and change Sessions in the running console. */
export async function session(runtime: Runtime, args: string[], context: WorkContext): Promise<number> {
  const parsed = parseArgs(
    args,
    ['--repo', '--limit', '--branch', '--title', '--model', '--messages', '--effort', '--access'],
    ['--archived', '--json', '--wait', '--new-branch'],
  );
  if (typeof parsed === 'string') {
    console.error(`${parsed}\n${SESSION_USAGE}`);
    return 2;
  }
  const [verb, first, second, ...rest] = parsed.words;
  const json = parsed.flags.has('--json');
  const wait = parsed.flags.has('--wait');
  if (rest.length > 0) {
    console.error(SESSION_USAGE);
    return 2;
  }
  switch (verb) {
    case 'list':
      return listSessions(runtime, parsed, json, context);
    case 'start':
      if (first === undefined) break;
      return startSession(runtime, parsed, first, second, context);
    case 'send': {
      if (first === undefined || second === undefined) break;
      const shown = await call(runtime, 'GET', `/sessions/${encodeURIComponent(first)}`, sessionView);
      if (!shown.ok) {
        console.error(`No Session ${first}: ${shown.message}`);
        return 1;
      }
      const message = await messageOf(second, context);
      if (!message) {
        console.error('The message is empty.');
        return 2;
      }
      return sendTo(runtime, shown.data, message, wait, json, context);
    }
    case 'show':
      if (first === undefined || second !== undefined) break;
      return showSession(runtime, first, parsed, json);
    case 'configure':
      if (first === undefined || second !== undefined) break;
      return configureSession(runtime, first, parsed, json);
    default:
      if (verb === undefined || !ACTIONS.includes(verb) || first === undefined || second !== undefined) break;
      return sessionAction(runtime, verb, first, json);
  }
  console.error(SESSION_USAGE);
  return 2;
}

async function listSessions(runtime: Runtime, parsed: Parsed, json: boolean, context: WorkContext): Promise<number> {
  const limitText = text(parsed, '--limit') ?? '50';
  if (!/^\d+$/.test(limitText) || Number(limitText) < 1 || Number(limitText) > 200) {
    console.error('--limit takes a number from 1 to 200.');
    return 2;
  }
  const limit = Number(limitText);
  const list = await repos(runtime);
  if (typeof list === 'string') {
    console.error(list);
    return 1;
  }
  const repoNamed = text(parsed, '--repo');
  const repo = repoNamed === undefined ? null : findRepo(list, repoNamed, context.cwd);
  if (repoNamed !== undefined && repo === null) {
    console.error(`No Repo is named ${repoNamed}, or holds that folder.`);
    return 1;
  }
  const query = new URLSearchParams({ limit: String(repo === null ? limit : 200) });
  if (parsed.flags.has('--archived')) query.set('archived', 'true');
  const answer = await call(runtime, 'GET', `/sessions?${query}`, z.array(sessionView));
  if (!answer.ok) {
    console.error(`Could not list Sessions: ${answer.message}`);
    return 1;
  }
  const sessions = answer.data.filter((one) => repo === null || one.repo_id === repo.id).slice(0, limit);
  if (json) {
    out(sessions);
    return 0;
  }
  if (sessions.length === 0) {
    console.log(parsed.flags.has('--archived') ? 'No archived Sessions.' : 'No Sessions.');
    return 0;
  }
  const names = new Map(list.map((one) => [one.id, one.name]));
  for (const one of sessions) {
    console.log(
      [
        one.unread ? '●' : ' ',
        one.id,
        one.state.padEnd(16),
        (one.repo_id === null ? '-' : (names.get(one.repo_id) ?? '?')).padEnd(16),
        (one.branch ?? '-').padEnd(20),
        short(one.title, 60),
      ].join('  '),
    );
  }
  return 0;
}

async function startSession(
  runtime: Runtime,
  parsed: Parsed,
  repoNamed: string,
  word: string | undefined,
  context: WorkContext,
): Promise<number> {
  const model = text(parsed, '--model');
  const title = text(parsed, '--title');
  const json = parsed.flags.has('--json');
  let body: Record<string, unknown>;
  if (repoNamed === 'none') {
    body = { kind: 'anonymous', ...(title === undefined ? {} : { title }), ...(model === undefined ? {} : { model }) };
  } else {
    const repo = await resolveRepo(runtime, repoNamed, context.cwd);
    if (typeof repo === 'string') {
      console.error(repo);
      return 1;
    }
    const branch = text(parsed, '--branch') ?? repo.branch ?? repo.default_branch;
    body = {
      repo_id: repo.id,
      branch,
      ...(parsed.flags.has('--new-branch') ? { new_branch: true } : {}),
      ...(model === undefined ? {} : { model }),
    };
  }
  const message = await messageOf(word, context);
  if (word !== undefined && !message) {
    console.error('The message is empty.');
    return 2;
  }
  const created = await call(runtime, 'POST', '/sessions', sessionView, body);
  if (!created.ok) {
    console.error(`No Session started: ${created.message}`);
    return 1;
  }
  let started = created.data;
  if (title !== undefined && repoNamed !== 'none') {
    const named = await call(runtime, 'PATCH', `/sessions/${encodeURIComponent(started.id)}`, sessionView, { title });
    if (named.ok) started = named.data;
  }
  if (message === undefined) {
    if (json) out(started);
    else console.log(started.id);
    return 0;
  }
  if (!json && !parsed.flags.has('--wait')) console.log(started.id);
  else if (!json) console.error(`Session ${started.id}`);
  return sendTo(runtime, started, message, parsed.flags.has('--wait'), json, context);
}

async function showSession(runtime: Runtime, id: string, parsed: Parsed, json: boolean): Promise<number> {
  const countText = text(parsed, '--messages') ?? '10';
  if (!/^\d+$/.test(countText)) {
    console.error('--messages takes a number.');
    return 2;
  }
  const at = encodeURIComponent(id);
  const [shown, messages, list] = await Promise.all([
    call(runtime, 'GET', `/sessions/${at}`, sessionView),
    call(runtime, 'GET', `/sessions/${at}/messages`, z.array(messageView)),
    repos(runtime),
  ]);
  if (!shown.ok) {
    console.error(`No Session ${id}: ${shown.message}`);
    return 1;
  }
  const last = messages.ok ? messages.data.slice(-Number(countText) || messages.data.length) : [];
  const trimmed = Number(countText) === 0 ? [] : last;
  if (json) {
    out({ ...shown.data, messages: trimmed });
    return 0;
  }
  const repoName =
    shown.data.repo_id === null || typeof list === 'string'
      ? null
      : (list.find((one) => one.id === shown.data.repo_id)?.name ?? shown.data.repo_id);
  console.log(sessionLines(shown.data, repoName));
  for (const message of trimmed) {
    console.log(
      `\n${message.role === 'user' ? 'you' : 'agent'} · ${message.created_at.slice(0, 16).replace('T', ' ')}`,
    );
    console.log(said(message) || '(no text)');
  }
  return 0;
}

const EFFORTS = Object.values(Effort) as string[];
const ACCESS = Object.values(AccessMode) as string[];

async function configureSession(runtime: Runtime, id: string, parsed: Parsed, json: boolean): Promise<number> {
  const effort = text(parsed, '--effort');
  const access = text(parsed, '--access');
  if (effort !== undefined && !EFFORTS.includes(effort)) {
    console.error(`--effort takes ${EFFORTS.join(', ')}.`);
    return 2;
  }
  if (access !== undefined && !ACCESS.includes(access)) {
    console.error(`--access takes ${ACCESS.join(', ')}.`);
    return 2;
  }
  const patch = {
    ...(text(parsed, '--model') === undefined ? {} : { model: text(parsed, '--model') }),
    ...(effort === undefined ? {} : { effort }),
    ...(access === undefined ? {} : { access_mode: access }),
    ...(text(parsed, '--title') === undefined ? {} : { title: text(parsed, '--title') }),
  };
  const at = `/sessions/${encodeURIComponent(id)}`;
  const answer =
    Object.keys(patch).length === 0
      ? await call(runtime, 'GET', at, sessionView)
      : await call(runtime, 'PATCH', at, sessionView, patch);
  if (!answer.ok) {
    console.error(`Session ${id} did not change: ${answer.message}`);
    return 1;
  }
  if (json) out(answer.data);
  else console.log(sessionLines(answer.data, null).replace(/^repo .*\n/m, ''));
  return 0;
}

const DONE_SAYS: Record<string, string> = {
  archive: 'Archived',
  unarchive: 'Unarchived',
  read: 'Marked read',
  unread: 'Marked unread',
};

async function sessionAction(runtime: Runtime, verb: string, id: string, json: boolean): Promise<number> {
  const answer = await call(runtime, 'POST', `/sessions/${encodeURIComponent(id)}/${verb}`, sessionView);
  if (!answer.ok) {
    console.error(`Could not ${verb} ${id}: ${answer.message}`);
    return 1;
  }
  if (json) out(answer.data);
  else console.log(`${DONE_SAYS[verb]} “${answer.data.title}”.`);
  return 0;
}

const REPO_USAGE = `Usage: ops-console repo list [--json]
       ops-console repo add <path>
       ops-console repo rename <repo> <name>
       ops-console repo hide|unhide <repo>
       ops-console repo remove <repo> [--keep-sessions|--delete-sessions]`;

/** `repo …`: list, import, rename, hide and remove Repos. A Repo is named by its id, its name or a path inside it. */
export async function repo(runtime: Runtime, args: string[], context: WorkContext): Promise<number> {
  const parsed = parseArgs(args, [], ['--json', '--keep-sessions', '--delete-sessions']);
  if (typeof parsed === 'string') {
    console.error(`${parsed}\n${REPO_USAGE}`);
    return 2;
  }
  const [verb, first, second, ...rest] = parsed.words;
  const json = parsed.flags.has('--json');
  if (rest.length > 0) {
    console.error(REPO_USAGE);
    return 2;
  }
  if (verb === 'list' && first === undefined) {
    const list = await repos(runtime);
    if (typeof list === 'string') {
      console.error(list);
      return 1;
    }
    const sorted = [...list].sort((a, b) => a.name.localeCompare(b.name));
    if (json) out(sorted);
    else if (sorted.length === 0) console.log('No Repos. ops-console repo add <path> imports one.');
    else {
      for (const one of sorted) {
        console.log(
          [one.id, one.name.padEnd(20), (one.branch ?? '(folder missing)').padEnd(20), one.path].join('  ') +
            (one.hidden_at ? '  (hidden)' : ''),
        );
      }
    }
    return 0;
  }
  if (verb === 'add' && first !== undefined && second === undefined) {
    const answer = await call(runtime, 'POST', '/repos', repoView, { path: path.resolve(context.cwd, first) });
    if (!answer.ok) {
      console.error(`Not imported: ${answer.message}`);
      return 1;
    }
    if (json) out(answer.data);
    else console.log(`Imported ${answer.data.name} (${answer.data.id}).`);
    return 0;
  }
  const changes: Record<string, (value: string | undefined) => Record<string, unknown> | null> = {
    rename: (value) => (value === undefined ? null : { name: value }),
    hide: (value) => (value === undefined ? { hidden: true } : null),
    unhide: (value) => (value === undefined ? { hidden: false } : null),
  };
  const change = verb === undefined ? undefined : changes[verb];
  if (change && first !== undefined) {
    const body = change(second);
    if (body === null) {
      console.error(REPO_USAGE);
      return 2;
    }
    const found = await resolveRepo(runtime, first, context.cwd);
    if (typeof found === 'string') {
      console.error(found);
      return 1;
    }
    const answer = await call(runtime, 'PATCH', `/repos/${encodeURIComponent(found.id)}`, repoView, body);
    if (!answer.ok) {
      console.error(`${found.name} did not change: ${answer.message}`);
      return 1;
    }
    if (json) out(answer.data);
    else
      console.log(
        verb === 'rename'
          ? `Renamed to ${answer.data.name}.`
          : `${verb === 'hide' ? 'Hid' : 'Unhid'} ${answer.data.name}.`,
      );
    return 0;
  }
  if (verb === 'remove' && first !== undefined && second === undefined) {
    const keep = parsed.flags.has('--keep-sessions');
    const drop = parsed.flags.has('--delete-sessions');
    if (keep && drop) {
      console.error('Pick one of --keep-sessions and --delete-sessions.');
      return 2;
    }
    const found = await resolveRepo(runtime, first, context.cwd);
    if (typeof found === 'string') {
      console.error(found);
      return 1;
    }
    if (found.session_count > 0 && !keep && !drop) {
      console.error(
        `${found.name} has ${found.session_count} Session${found.session_count === 1 ? '' : 's'}: add --keep-sessions or --delete-sessions.`,
      );
      return 2;
    }
    const query = keep ? '?sessions=keep' : drop ? '?sessions=delete' : '';
    const answer = await call(runtime, 'DELETE', `/repos/${encodeURIComponent(found.id)}${query}`, null);
    if (!answer.ok) {
      console.error(`${found.name} was not removed: ${answer.message}`);
      return 1;
    }
    console.log(`Removed ${found.name}. Its folder is untouched.`);
    return 0;
  }
  console.error(REPO_USAGE);
  return 2;
}

const RANGES = Object.values(UsageRange) as string[];
const VIEWS = ['cost', 'tokens', 'limits'];
const USAGE_USAGE = 'Usage: ops-console usage [cost|tokens|limits] [--range today|7d|30d|90d|all] [--json]';

const dollars = (value: number) => `$${value.toFixed(2)}`;
const count = (value: number) => Math.round(value).toLocaleString('en-US');

/** How long until `at`, `2h 5m`, or `-` with none. */
function until(at: string | null, now: number): string {
  if (at === null) return '-';
  const minutes = Math.max(0, Math.round((Date.parse(at) - now) / 60_000));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  return days > 0 ? `${days}d ${hours}h` : `${hours}h ${minutes % 60}m`;
}

const pct = (value: number | null) => (value === null ? '-' : `${Math.round(value)}%`);

/** `usage [cost|tokens|limits]`: what the Usage page shows, for scripts and the terminal. */
export async function usage(runtime: Runtime, args: string[]): Promise<number> {
  const parsed = parseArgs(args, ['--range'], ['--json']);
  if (typeof parsed === 'string') {
    console.error(`${parsed}\n${USAGE_USAGE}`);
    return 2;
  }
  const [view = 'cost', ...rest] = parsed.words;
  const range = text(parsed, '--range') ?? UsageRange.Week;
  if (!VIEWS.includes(view) || rest.length > 0 || !RANGES.includes(range)) {
    console.error(USAGE_USAGE);
    return 2;
  }
  const json = parsed.flags.has('--json');
  if (view === 'limits') {
    const answer = await call(runtime, 'GET', '/agent-accounts', z.array(accountView));
    if (!answer.ok) {
      console.error(`Could not read the accounts: ${answer.message}`);
      return 1;
    }
    if (json) {
      out(answer.data);
      return 0;
    }
    const reporting = answer.data.filter(
      (one) => one.five_hour_pct !== null || one.weekly_pct !== null || one.usage_error !== null,
    );
    if (reporting.length === 0) {
      console.log('No Agent account reports limits.');
      return 0;
    }
    const now = Date.now();
    console.log('account  5-hour  resets in  weekly  resets in');
    for (const one of reporting) {
      const name = one.email ?? one.label;
      if (one.five_hour_pct === null && one.weekly_pct === null && one.usage_error) {
        console.log(`${name}  could not read: ${one.usage_error.message}`);
        continue;
      }
      console.log(
        [
          name,
          pct(one.five_hour_pct),
          until(one.five_hour_resets_at, now),
          pct(one.weekly_pct),
          until(one.weekly_resets_at, now),
        ].join('  '),
      );
    }
    return 0;
  }
  const answer = await call(runtime, 'GET', `/agent-accounts/usage?range=${encodeURIComponent(range)}`, usageView);
  if (!answer.ok) {
    console.error(`Could not read usage: ${answer.message}`);
    return 1;
  }
  const report = answer.data;
  if (json) {
    out(report);
    return 0;
  }
  if (view === 'tokens') {
    console.log(`Tokens, ${range}: ${count(report.totals.total_tokens)} over ${report.totals.runs} runs`);
    for (const day of report.days) console.log(`${day.date}  ${count(day.tokens).padStart(14)}  ${day.runs} runs`);
    return 0;
  }
  console.log(`Cost, ${range}: ${dollars(report.totals.cost_usd)} over ${report.totals.runs} runs`);
  for (const day of report.days) console.log(`${day.date}  ${dollars(day.cost_usd).padStart(10)}  ${day.runs} runs`);
  if (report.accounts.length > 0) {
    console.log('\nBy account');
    for (const one of report.accounts) {
      console.log(
        `${one.label}${one.removed ? ' (removed)' : ''}  ${dollars(one.cost_usd)}  ${count(one.tokens)} tokens`,
      );
    }
  }
  return 0;
}

const ENVIRONMENT_USAGE =
  'Usage: ops-console environment [--json] | environment name <name> | environment name --reset';

/** `environment`: this console, its name, version, port, data folder and how other devices reach it. */
export async function environment(runtime: Runtime, args: string[], context: WorkContext): Promise<number> {
  const parsed = parseArgs(args, [], ['--json', '--reset']);
  if (typeof parsed === 'string') {
    console.error(`${parsed}\n${ENVIRONMENT_USAGE}`);
    return 2;
  }
  const [verb, name, ...rest] = parsed.words;
  const reset = parsed.flags.has('--reset');
  if (verb === 'name') {
    if (rest.length > 0 || (name === undefined) === !reset) {
      console.error(ENVIRONMENT_USAGE);
      return 2;
    }
    const answer = await call(runtime, 'PATCH', '/remote-access', remoteAccessSchema, {
      machine_name: reset ? null : name,
    });
    if (!answer.ok) {
      console.error(`The name did not change: ${answer.message}`);
      return 1;
    }
    console.log(
      reset ? `Named by its host name again: ${answer.data.machine}.` : `Named ${answer.data.machine} on every device.`,
    );
    return 0;
  }
  if (verb !== undefined || reset) {
    console.error(ENVIRONMENT_USAGE);
    return 2;
  }
  const [health, remote] = await Promise.all([
    call(runtime, 'GET', '/health', healthView),
    call(runtime, 'GET', '/remote-access', remoteAccessSchema),
  ]);
  if (!remote.ok) {
    console.error(`Could not read the console: ${remote.message}`);
    return 1;
  }
  const view = {
    name: remote.data.machine,
    named: remote.data.machine_name !== null,
    version: health.ok ? health.data.version : runtime.version,
    port: runtime.port,
    data_dir: context.dataDir,
    remote_access: remote.data.mode,
    addresses: remote.data.addresses,
    active_devices: remote.data.active_devices ?? 0,
    pending_devices: remote.data.pending_devices ?? 0,
  };
  if (parsed.flags.has('--json')) {
    out(view);
    return 0;
  }
  console.log(
    [
      `name       ${view.name}${view.named ? '' : ' (host name)'}`,
      `version    ${view.version}`,
      `port       ${view.port}`,
      `data       ${view.data_dir}`,
      `remote     ${view.remote_access}`,
      `addresses  ${view.addresses.length === 0 ? '(none)' : view.addresses.join('\n           ')}`,
      `devices    ${view.active_devices} active, ${view.pending_devices} waiting for approval`,
    ].join('\n'),
  );
  return 0;
}

/** `triage [--no-open]`: a Session with no Repo whose agent looks into an Ops Console problem and drafts an issue. */
export async function triage(runtime: Runtime, args: string[], context: WorkContext): Promise<number> {
  const parsed = parseArgs(args, [], ['--no-open']);
  if (typeof parsed === 'string' || parsed.words.length > 0) {
    console.error('Usage: ops-console triage [--no-open]');
    return 2;
  }
  const created = await call(runtime, 'POST', '/sessions', sessionView, { kind: 'anonymous', title: TRIAGE_TITLE });
  if (!created.ok) {
    console.error(`No Session started: ${created.message}`);
    return 1;
  }
  const sent = await call(runtime, 'POST', `/sessions/${encodeURIComponent(created.data.id)}/messages`, sentView, {
    text: TRIAGE_PROMPT,
  });
  if (!sent.ok) {
    console.error(`The Session started, but its first message was not sent: ${sent.message}`);
    return 1;
  }
  const page = sessionPagePath(created.data.id);
  console.log(`Triage Session ${created.data.id}\nhttp://127.0.0.1:${runtime.port}${page}`);
  if (parsed.flags.has('--no-open')) return 0;
  return context.openPage(page);
}
