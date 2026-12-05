import { existsSync } from 'node:fs';
import path from 'node:path';
import { mcpTool } from '../action-log/classify';
import { RUNTIME_FILE } from '../common/data-dir';
import { realPath } from './edit-scope';
import { type Segment, segmentsOf } from './local-tool-commands';
import { RUN_INTEGRATION_TOOL } from './pull-request-tool';
import { START_PROCESS_TOOL } from './session-tools';

/**
 * Where a run's crucial files are: the operator's home, the console's data folder, and the folder relative paths start
 * from; `repo` keeps the run's own folder once a `cd` moved that.
 */
export type GuardPlaces = { home: string; dataDir: string; workingDir: string; repo?: string };

/** What the agent is told after the operator's yes. */
export const CRUCIAL_YES = 'The operator approved this crucial operation, once.';
/** What the agent is told after a no, or when nobody answered. */
export const CRUCIAL_NO =
  'The operator denied this crucial operation. Never retry it, in this or any other way, and do not say it was done.';

/** One word of a subcommand: a name, a name ending in `*` for every name it starts, or a list of either. */
type Word = string | readonly string[];

const GIT_HOST: Word[][] = [['auth', ['login', 'logout', 'token', 'refresh', 'setup-git', 'switch']]];

/** The subcommands that sign in or out, or hand out or change a credential, by program. */
const SIGN_IN_COMMANDS = new Map<string, Word[][]>([
  [
    'claude',
    [
      ['auth', ['login', 'logout']],
      [['login', 'logout', 'setup-token']],
      ['mcp', ['login', 'logout', 'remove', 'add', 'add-json', 'add-from-claude-desktop', 'reset-project-choices']],
    ],
  ],
  ['gh', GIT_HOST],
  ['glab', GIT_HOST],
  ['bkt', GIT_HOST],
  ['pup', [['auth', ['login', 'logout']], [['api-keys', 'app-keys']]]],
  ['slashdocs', [['auth', ['login', 'logout']]]],
  ['aws', [[['login', 'logout', 'configure']], ['sso', ['login', 'logout']]]],
  ['gcloud', [['auth', ['login', 'revoke', 'application-default']]]],
  ['az', [[['login', 'logout']], ['account', 'clear']]],
  ['docker', [[['login', 'logout']]]],
  ['npm', [[['login', 'logout', 'adduser', 'token']]]],
  [
    'git',
    [
      [
        ['credential', 'credential-osxkeychain'],
        ['store', 'erase', 'approve', 'reject'],
      ],
    ],
  ],
  ['git-credential-osxkeychain', [[['store', 'erase']]]],
  [
    'security',
    [
      [
        [
          'add-*',
          'set-*',
          'delete-*',
          'import',
          'export',
          'dump-keychain',
          'unlock-keychain',
          'lock-keychain',
          'create-keychain',
          'default-keychain',
          'authorizationdb',
        ],
      ],
    ],
  ],
]);

/** What each program signs in to, in the operator's words. */
const SERVICE_NAMES = new Map([
  ['claude', 'Claude'],
  ['gh', 'GitHub'],
  ['glab', 'GitLab'],
  ['bkt', 'Bitbucket'],
  ['pup', 'Datadog'],
  ['slashdocs', 'slashdocs'],
  ['aws', 'AWS'],
  ['gcloud', 'Google Cloud'],
  ['az', 'Azure'],
  ['docker', 'a container registry'],
  ['npm', 'npm'],
]);

/** The word after a matched subcommand that makes it a read: `aws configure list`, `npm token list`. */
const READ_FORMS = new Map([
  ['aws', new Set(['list', 'list-profiles', 'get'])],
  ['npm', new Set(['list', 'ls'])],
  ['gcloud', new Set(['list', 'print-access-token'])],
]);

/** Words before a program that run it, each with its flags that take a value. `env -S` is read on its own. */
const PREFIXES = new Map<string, Set<string>>([
  ['sudo', new Set(['-u', '-g', '-C', '-h', '-p', '-U', '-r', '-t', '-D', '-R', '-T'])],
  ['doas', new Set(['-u', '-C'])],
  ['env', new Set(['-u', '-P', '-C'])],
  ['command', new Set()],
  ['builtin', new Set()],
  ['exec', new Set(['-a'])],
  ['nohup', new Set()],
  ['time', new Set()],
  ['nice', new Set(['-n'])],
  ['caffeinate', new Set(['-t', '-w'])],
]);
/** Programs that delete, move, overwrite or change the mode of the paths they name. */
const FILE_CHANGERS = new Set(['rm', 'mv', 'cp', 'unlink', 'truncate', 'shred', 'chmod', 'chflags', 'ln', 'tee']);
/** Of those, the ones that take away what the path held. */
const REMOVERS = new Set(['rm', 'mv', 'unlink', 'truncate', 'shred']);
/** Programs that run a script given after `-c`, or read from their input. */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
/** Programs that run some of the words after them as a command; the npm runners name a package instead. */
const RUNNERS = new Set(['xargs', 'timeout', 'watch', 'npx', 'bunx', 'pnpx']);
const PACKAGE_RUNNERS = new Set(['pnpm', 'yarn', 'bun', 'npm']);
const HTTP_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh', 'xhs']);
/** Shell words before a command that are not its program. */
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!']);
/** An MCP tool that signs out or disconnects an account. */
const SIGN_OUT_TOOL =
  /^(log_?out|log_?off|sign_?out|sign_?off|disconnect|deauth\w*)(_(account|accounts|user|session|sessions|app|integration|workspace|all|me))?$/;
/** An MCP tool that revokes, deletes or changes a credential, or unlinks an account or app. */
const CREDENTIAL_TOOL =
  /^(revoke|delete|remove|clear|rotate|regenerate|reset|change|unlink|uninstall)_(\w+_)?(tokens?|api_keys?|keys?|secrets?|credentials?|passwords?|accounts?|apps?|oauth\w*|sessions?)$/;
/** SQL that changes a database, or a `sqlite3` dot command that loads into it. */
const SQL_WRITE =
  /\b(insert|update|delete|drop|alter|create|replace|vacuum|reindex|attach|detach)\b|pragma\s+\w+\s*=|(^|\s)\.(import|restore|read|clone)\b/i;
/** `find` tests that pick some files. */
const FIND_TESTS =
  /^-(i?name|i?path|i?wholename|i?regex|type|newer\w*|[amc]time|[amc]min|size|empty|perm|user|group|links)$/;
const FILE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
/** Past this many wrappers inside wrappers a command is not read further. */
const MAX_DEPTH = 4;

/** The parts of the data folder, and what deleting each, or one Session's or account's folder in it, does. */
const DATA_PARTS = new Map([
  [
    'state.db',
    { all: "Deletes the console's database: every Session, Connection, Approval and Action Log row", one: '' },
  ],
  ['attachments', { all: "Deletes every Session's attachments", one: "Deletes a Session's attachments" }],
  ['outputs', { all: "Deletes every Session's output files", one: "Deletes a Session's output files" }],
  ['session-worktrees', { all: "Deletes every Session's worktree", one: "Deletes a Session's worktree" }],
  [
    'accounts',
    { all: "Deletes every Claude account's folder and sign-in", one: "Deletes a Claude account's folder and sign-in" },
  ],
]);

/**
 * What a tool call does, in the operator's words, when it is a crucial operation; null when it is not. Crucial: signing
 * in or out of Claude or an integration, changing or deleting a credential, deleting the console's data, a whole repo or
 * the home folder, writing the console's database, and reading or using the daemon's session token. Read from a shell
 * command (Bash, or the console's `start_process` and `run_integration`), an MCP tool's name, or a file tool's path.
 * Text a program only reads (a commit message, an `echo`, a `grep` pattern, a heredoc body) does not count. A deny list
 * cannot follow every shell trick; it reads the ways a command is usually chained, wrapped and quoted.
 */
export function crucialOperation(toolName: string, input: Record<string, unknown>, places: GuardPlaces): string | null {
  if (toolName === 'Bash' || toolName === START_PROCESS_TOOL)
    return typeof input.command === 'string' ? commandText(input.command, places, 0) : null;
  if (toolName === RUN_INTEGRATION_TOOL) {
    const args = Array.isArray(input.args) ? input.args.filter((arg) => typeof arg === 'string') : [];
    return typeof input.cli === 'string' ? segmentText([input.cli, ...args], places, 0) : null;
  }
  if (FILE_TOOLS.has(toolName)) {
    const file = [input.file_path, input.notebook_path].find((value) => typeof value === 'string');
    if (typeof file !== 'string') return null;
    const target = pathOf(file, places);
    if (isCredentialPath(target, places)) return `Changes a sign-in file: ${shown(target, places)}`;
    return isDatabase(target, places) ? "Overwrites the console's database" : null;
  }
  const mcp = mcpTool(toolName);
  if (mcp === null) return null;
  const words = mcp.tool
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/-/g, '_')
    .toLowerCase()
    .split('_');
  // `slack_logout` on the `slack` server: the server's own name comes first.
  const server = mcp.server.toLowerCase().split(/[_-]/);
  const name = (words.length > 1 && server.includes(words[0] ?? '') ? words.slice(1) : words).join('_');
  const service = serviceName(mcp.server);
  if (SIGN_OUT_TOOL.test(name)) return `Signs you out of ${service} in this account (${mcp.tool})`;
  if (CREDENTIAL_TOOL.test(name)) return `Revokes or changes a ${service} credential (${mcp.tool})`;
  return null;
}

/** Where a tool result came from, in the operator's words: the text a crucial operation may have been asked for in. */
export function sourceOf(toolName: string, input: Record<string, unknown>): string {
  if (toolName === RUN_INTEGRATION_TOOL) return `the output of ${String(input.cli ?? 'an integration CLI')}`;
  if (toolName === 'WebFetch' || toolName === 'WebSearch') return 'a web page';
  const mcp = mcpTool(toolName);
  if (mcp === null) return `the result of ${toolName}`;
  const server = mcp.server;
  const kind = /slack/i.test(server)
    ? 'Slack'
    : /mail|outlook/i.test(server)
      ? 'email'
      : /github|gitlab|bitbucket/i.test(server)
        ? 'a pull request or issue'
        : /datadog|grafana|new.?relic|cloudwatch|loki|sentry|logs?\b/i.test(server)
          ? 'logs'
          : /atlassian|jira|linear|shortcut|notion|confluence/i.test(server)
            ? 'a ticket or page'
            : /browser/i.test(mcp.tool)
              ? 'a web page'
              : `the ${serviceName(server)} MCP server`;
  return `${kind} (${mcp.tool})`;
}

/** A server name as the operator knows it: `claude_ai_Slack` is Slack. */
function serviceName(server: string): string {
  const name = server.replace(/^claude_ai_/, '').replace(/[_-]+/g, ' ');
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** A path with the home folder shown as `~`. */
const shown = (target: string, { home }: GuardPlaces) =>
  target.toLowerCase().startsWith(`${home.toLowerCase()}/`) ? `~${target.slice(home.length)}` : target;

function commandText(command: string, places: GuardPlaces, depth: number): string | null {
  if (depth > MAX_DEPTH) return null;
  const text = withoutHeredocs(normalized(command));
  const segments = segmentsOf(text);
  // `cd` moves the folder that later relative paths in the chain start from.
  let cwd = places.workingDir;
  for (const segment of segments) {
    const here = { ...places, repo: places.repo ?? places.workingDir, workingDir: cwd };
    const found = segmentText(segment.words, here, depth);
    if (found !== null) return found;
    const words = commandWords(segment.words);
    if (programOf(words) === 'cd' || programOf(words) === 'pushd') {
      const to = argsOf(words.slice(1))[0]?.word;
      cwd = to === undefined ? places.home : pathOf(to, here);
    }
  }
  for (const inner of substitutions(text)) {
    const found = commandText(inner, places, depth + 1);
    if (found !== null) return found;
  }
  return promptText(segments) ?? (segments.some(runsText) ? mentionText(text) : null);
}

/** Line continuations joined, ANSI-C quotes (`$'…'`) decoded and `>|` read as `>`, as the shell reads them. */
function normalized(command: string): string {
  return command
    .replace(/\\\r?\n/g, '')
    .replace(/\$'((?:[^'\\]|\\.)*)'/g, (_match, body: string) => `'${ansiC(body).replace(/'/g, "'\\''")}'`)
    .replace(/\$"/g, '"')
    .replace(/>\|/g, '>');
}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v' };

const ansiC = (body: string) =>
  body.replace(/\\(x[0-9A-Fa-f]{1,2}|u[0-9A-Fa-f]{1,4}|[0-7]{1,3}|.)/g, (_match, code: string) => {
    if (code.startsWith('x') || code.startsWith('u')) return String.fromCharCode(Number.parseInt(code.slice(1), 16));
    if (/^[0-7]/.test(code)) return String.fromCharCode(Number.parseInt(code, 8));
    return ESCAPES[code] ?? code;
  });

function segmentText(words: string[], places: GuardPlaces, depth: number): string | null {
  if (depth > MAX_DEPTH) return null;
  for (const target of redirectTargets(words)) {
    const file = pathOf(target, places);
    if (isCredentialPath(file, places)) return `Overwrites a sign-in file: ${shown(file, places)}`;
    if (isDatabase(file, places)) return "Overwrites the console's database";
  }
  const command = commandWords(words);
  const program = programOf(command);
  const rest = command.slice(1);
  const args = argsOf(rest);
  if (args.some((arg) => isTokenFile(pathOf(arg.word, places), places)))
    return "Reads the console's session token, which lets a command act as you in the console";
  if (SHELLS.has(program)) {
    const script = rest.findIndex((word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word));
    return script === -1 ? null : commandText(rest[script + 1] ?? '', places, depth + 1);
  }
  if (program === 'eval') return commandText(rest.join(' '), places, depth + 1);
  const runner = RUNNERS.has(program)
    ? rest
    : PACKAGE_RUNNERS.has(program) && ['dlx', 'exec', 'x'].includes(args[0]?.word ?? '')
      ? rest.slice(rest.indexOf(args[0]?.word ?? '') + 1)
      : null;
  if (runner !== null) {
    for (const [index] of runner.entries()) {
      const found = segmentText(asProgram(runner.slice(index)), places, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  if (program === 'find') return findText(rest, places, depth);
  if (HTTP_CLIENTS.has(program)) return apiText(rest);
  const lead = leadingFlags(rest);
  const help = lead.includes('--help') || (args[0]?.word === 'help' && !args[0].flagValue);
  // `claude -p` takes a prompt, not a subcommand; `promptText` reads it.
  const prompt = program === 'claude' && lead.some((word) => word === '-p' || word === '--print');
  const subcommand = help || prompt ? null : subcommandText(program, args);
  if (subcommand !== null) return subcommand;
  if (program === 'git') return gitText(rest, args);
  // Prints a Keychain password: `-w` the password alone, `-g` with the item.
  if (
    program === 'security' &&
    /^find-.+-password$/.test(args[0]?.word ?? '') &&
    rest.some((word) => /^-[A-Za-z]*[wg]/.test(word))
  )
    return 'Shows a password from the macOS Keychain';
  if (program === 'sqlite3' || program === 'sqlite') return sqliteText(rest, args, places);
  if (!FILE_CHANGERS.has(program)) return null;
  // `cp` and `ln` write only their last path; the others change every path they name.
  const targets = program === 'cp' || program === 'ln' ? args.slice(-1) : args;
  const recursive = rest.some((word) => /^-[A-Za-z]*[rR]/.test(word) || word === '--recursive');
  for (const arg of targets) {
    const target = pathOf(arg.word, places);
    if (isCredentialPath(target, places, program === 'rm' || program === 'mv'))
      return `Changes or deletes a sign-in file: ${shown(target, places)}`;
    if (!REMOVERS.has(program)) continue;
    const deleted =
      dataText(target, places) ?? (program === 'rm' && recursive ? wholeFolderText(target, places) : null);
    if (deleted !== null) return deleted;
  }
  return null;
}

function subcommandText(program: string, args: Arg[]): string | null {
  const reads = READ_FORMS.get(program);
  for (const pattern of SIGN_IN_COMMANDS.get(program) ?? []) {
    const end = matchEnd(args, pattern);
    if (end === null) continue;
    const next = args.slice(end).find((arg) => !arg.flagValue)?.word ?? '';
    if (reads?.has(next)) continue;
    const matched = args
      .slice(0, end)
      .filter((arg) => !arg.flagValue || pattern.some((part) => fits(arg.word, part)))
      .map((arg) => arg.word);
    return signInText(program, matched, next);
  }
  return null;
}

/** What a sign-in subcommand does: `claude mcp logout slack` signs you out of the slack MCP server. */
function signInText(program: string, matched: string[], object: string): string {
  const service = SERVICE_NAMES.get(program) ?? program;
  const verb = matched.at(-1) ?? '';
  if (program === 'claude' && matched[0] === 'mcp') {
    const server = object ? `the ${object} MCP server` : 'an MCP server';
    if (verb === 'logout') return `Signs you out of ${server} in this Claude account`;
    if (verb === 'login') return `Signs in to ${server} in this Claude account`;
    if (verb === 'remove') return `Removes ${server} from this Claude account`;
    if (verb === 'reset-project-choices') return "Resets which projects' MCP servers this Claude account trusts";
    return `Adds ${server} to this Claude account`;
  }
  if (program === 'security') return 'Changes the macOS Keychain: its items, passwords or locks';
  if (program === 'git' || program === 'git-credential-osxkeychain')
    return 'Changes a password git keeps for a Git host';
  if (verb === 'logout' || verb === 'revoke' || verb === 'clear') return `Signs you out of ${service}`;
  if (verb === 'login' || verb === 'adduser') return `Signs in to ${service}`;
  if (verb === 'setup-token') return 'Makes a long-lived Claude sign-in token';
  if (verb === 'token') return `Shows or makes a ${service} token`;
  if (verb === 'api-keys' || verb === 'app-keys') return 'Reads or changes Datadog API and app keys';
  return `Changes the ${service} sign-in`;
}

/** `git config --global` on a `credential.` key, and `git clean` that takes ignored files too. */
function gitText(rest: string[], args: Arg[]): string | null {
  if (
    args.some((arg) => arg.word === 'config') &&
    rest.some((word) => word === '--global' || word === '--system') &&
    rest.some((word) => /^credential\./i.test(word))
  )
    return 'Changes the helper git uses to keep Git host passwords';
  const clean = args.find((arg) => !arg.flagValue)?.word === 'clean';
  const force = rest.some((word) => /^-[A-Za-z]*f/.test(word) || word === '--force');
  if (clean && force && rest.some((word) => /^-[A-Za-z]*[xX]/.test(word)))
    return 'Deletes every untracked file in the repo, ignored ones such as .env and local config included';
  return null;
}

/** `sqlite3` on the console's database with SQL that writes, or with SQL it reads from its input. */
function sqliteText(rest: string[], args: Arg[], places: GuardPlaces): string | null {
  const database = args.find((arg) => !arg.flagValue);
  if (database === undefined || !isDatabase(pathOf(database.word, places), places) || rest.includes('-readonly'))
    return null;
  const sql = rest.slice(rest.indexOf(database.word) + 1);
  // No SQL, or SQL from a file: what it runs cannot be read here.
  const unread = sql.length === 0 || sql.some((word) => word.startsWith('<'));
  return unread || SQL_WRITE.test(sql.join(' ')) ? "Writes to the console's database" : null;
}

/** `curl` and the like to the console's own `/api` with a sign-in header, or a delete there. */
function apiText(rest: string[]): string | null {
  const url = rest
    .map((word) =>
      /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(?::\d+)?(\/api(?:[/?#].*)?)$/.exec(word),
    )
    .find((match) => match !== null);
  if (!url) return null;
  const method =
    rest
      .map((word, index) =>
        /^(-X|--request|--method)$/.test(word) ? rest[index + 1] : /^(?:-X|--request=|--method=)(.+)$/.exec(word)?.[1],
      )
      .find((value) => value !== undefined)
      ?.toUpperCase() ?? (rest.includes('DELETE') ? 'DELETE' : 'GET');
  const signedIn = rest.some((word) => /authorization\s*:|^bearer\b|--oauth2-bearer/i.test(word));
  return signedIn || method === 'DELETE' ? `Calls the console's API as you: ${method} ${url[1]}` : null;
}

/** `find` with `-delete` or `-exec rm` on a crucial folder, or `-exec` of a crucial command. */
function findText(rest: string[], places: GuardPlaces, depth: number): string | null {
  const expression = rest.findIndex((word) => /^[-(!]/.test(word));
  const starts = expression === -1 ? rest : rest.slice(0, expression);
  const exec = rest.findIndex((word) => ['-exec', '-execdir', '-ok', '-okdir'].includes(word));
  const ran = exec === -1 ? [] : rest.slice(exec + 1);
  const end = ran.findIndex((word) => word === ';' || word === '+');
  const inner = (end === -1 ? ran : ran.slice(0, end)).filter((word) => word !== '{}');
  const found = inner.length > 0 ? segmentText(inner, places, depth + 1) : null;
  if (found !== null) return found;
  if (!rest.includes('-delete') && !REMOVERS.has(programOf(inner))) return null;
  // A test such as `-name` picks some files: the folder itself stays.
  const everything = !rest.some((word) => FIND_TESTS.test(word));
  for (const start of starts) {
    const target = pathOf(start, places);
    if (isCredentialPath(target, places, true)) return `Deletes sign-in files under ${shown(target, places)}`;
    const deleted = everything ? (dataText(target, places) ?? wholeFolderText(target, places)) : null;
    if (deleted !== null) return deleted;
  }
  return null;
}

/** `claude -p` given `/login` or `/logout` as its prompt, in its own words or piped in. */
function promptText(segments: Segment[]): string | null {
  const printing = segments.some((segment) => {
    const command = commandWords(segment.words);
    return (
      programOf(command) === 'claude' &&
      leadingFlags(command.slice(1)).some((word) => word === '-p' || word === '--print')
    );
  });
  if (!printing) return null;
  const slash = segments
    .flatMap((segment) => segment.words)
    .map((word) => /^\s*\/(login|logout)\b/.exec(word)?.[1])
    .find((verb) => verb !== undefined);
  return slash === undefined ? null : slash === 'logout' ? 'Signs this Claude account out' : 'Signs in to Claude';
}

/** A shell reading its input or a here-string, `eval` or `xargs`: what it runs is text this command holds. */
function runsText(segment: Segment): boolean {
  const command = commandWords(segment.words);
  const program = programOf(command);
  const script = command.some((word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word));
  return (SHELLS.has(program) && !script) || program === 'eval' || program === 'xargs';
}

/** The last word of each pattern, by program: the verbs `mentionText` looks for. */
const VERBS = new Map(
  [...SIGN_IN_COMMANDS].map(([program, patterns]) => [program, patterns.flatMap((pattern) => pattern.slice(-1))]),
);

/** Text that names a guarded program and one of its sign-in verbs, in any order. */
function mentionText(text: string): string | null {
  const words = text.split(/[\s'"`;|&()<>{},=$]+/).map((word) => word.split('/').pop() ?? '');
  for (const [program, verbs] of VERBS) {
    const verb = words.find((word) => word !== program && verbs.some((part) => fits(word, part)));
    if (words.includes(program) && verb !== undefined)
      return `Runs text that may sign in or out of ${SERVICE_NAMES.get(program) ?? program} (${program} … ${verb})`;
  }
  return null;
}

/**
 * The words from the program on: past a function's name, shell keywords, brackets, environment words, `sudo`-like
 * prefixes and their flags, with braces expanded (`{claude,logout}`).
 */
function commandWords(words: string[]): string[] {
  let rest = withoutFunctionName(words)
    .flatMap(braceExpanded)
    .map((word) => word.replace(/^[({]+|[)}]+$/g, ''))
    .filter((word) => word !== '');
  for (;;) {
    const first = rest[0] ?? '';
    if (KEYWORDS.has(first) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(first)) {
      rest = rest.slice(1);
      continue;
    }
    const prefix = first.split('/').pop() ?? '';
    const valueFlags = PREFIXES.get(prefix);
    if (!valueFlags) return rest;
    rest = rest.slice(1);
    for (let flag = rest[0] ?? ''; /^-./.test(flag); flag = rest[0] ?? '') {
      if (flag === '--') {
        rest = rest.slice(1);
        break;
      }
      // `env -S "claude logout"` splits its value into the command.
      const attached = /^-S(.+)$/.exec(flag)?.[1];
      const split = prefix !== 'env' ? undefined : (attached ?? (flag === '-S' ? rest[1] : undefined));
      if (split !== undefined) {
        rest = [...split.split(/\s+/).filter(Boolean), ...rest.slice(attached === undefined ? 2 : 1)];
        break;
      }
      rest = rest.slice(valueFlags.has(flag) ? 2 : 1);
    }
  }
}

/** A function definition's body: `f() { …`, `f () { …`, `function f { …`. */
function withoutFunctionName(words: string[]): string[] {
  if (words[0] === 'function') return words.slice(2);
  if (/\(\)\{?$/.test(words[0] ?? '')) return words.slice(1);
  if (/^\(\)\{?$/.test(words[1] ?? '')) return words.slice(2);
  return words;
}

function braceExpanded(word: string): string[] {
  const match = /^([^{}]*)\{([^{}]*,[^{}]*)\}([^{}]*)$/.exec(word);
  if (!match) return [word];
  const [, before = '', choices = '', after = ''] = match;
  return choices.split(',').map((choice) => `${before}${choice}${after}`);
}

const programOf = (command: string[]) => command[0]?.split('/').pop() ?? '';

/** A package an npm runner starts, as the program it installs: `@anthropic-ai/claude-code@latest` is `claude`. */
function asProgram(words: string[]): string[] {
  const [first = '', ...rest] = words;
  const name = (
    first
      .replace(/(.)@[^/]*$/, '$1')
      .split('/')
      .pop() ?? ''
  ).replace(/^claude-code$/, 'claude');
  return [name, ...rest];
}

type Arg = { word: string; flagValue: boolean };

/** The words that are not flags, each marked when it may be the value of the flag before it. */
function argsOf(words: string[]): Arg[] {
  const args: Arg[] = [];
  let previous = '';
  for (const [index, word] of words.entries()) {
    if (word === '--') {
      args.push(...words.slice(index + 1).map((rest) => ({ word: rest, flagValue: false })));
      break;
    }
    if (!/^-./.test(word)) args.push({ word, flagValue: /^-[^=]+$/.test(previous) && previous !== '--' });
    previous = word;
  }
  return args;
}

/** The flags before the subcommand: `-p` and `--help` count only there, never after it or after `--`. */
function leadingFlags(words: string[]): string[] {
  const lead: string[] = [];
  let previous = '';
  for (const word of words) {
    if (word === '--') break;
    if (!/^-./.test(word) && !(/^-[^=]+$/.test(previous) && previous !== '--')) break;
    lead.push(word);
    previous = word;
  }
  return lead;
}

const fits = (word: string, part: Word): boolean =>
  typeof part === 'string'
    ? part.endsWith('*')
      ? word.startsWith(part.slice(0, -1))
      : word === part
    : part.some((one) => fits(word, one));

/**
 * Where the arguments' match of the pattern ends, passing over words that may be a flag's value (`gh -R o/r auth
 * logout`), or null when they do not open with it.
 */
function matchEnd(args: Arg[], pattern: Word[]): number | null {
  let index = 0;
  for (const part of pattern) {
    for (let arg = args[index]; arg?.flagValue && !fits(arg.word, part); arg = args[index]) index++;
    if (!fits(args[index]?.word ?? '', part)) return null;
    index++;
  }
  return index;
}

/** The paths a part writes with `>` or `>>`. */
function redirectTargets(words: string[]): string[] {
  return words.flatMap((word, index) => {
    const at = word.indexOf('>');
    if (at === -1) return [];
    const target = word.slice(at).replace(/^>+/, '');
    if (target === '') return [words[index + 1] ?? ''];
    // `2>&1` points at another stream.
    return target.startsWith('&') ? [] : [target];
  });
}

/** The commands inside `$(…)` and unescaped backticks, outside single quotes. */
function substitutions(command: string): string[] {
  const found: string[] = [];
  let double = false;
  for (let at = 0; at < command.length; at++) {
    const char = command.charAt(at);
    if (char === '\\') at++;
    else if (char === '"') double = !double;
    else if (char === "'" && !double) at = closingQuote(command, at);
    else if (command.startsWith('$(', at)) {
      const end = closingParen(command, at + 2);
      found.push(command.slice(at + 2, end));
      at = end;
    } else if (char === '`') {
      let end = at + 1;
      while (end < command.length && command.charAt(end) !== '`') end += command.charAt(end) === '\\' ? 2 : 1;
      found.push(command.slice(at + 1, end));
      at = end;
    }
  }
  return found;
}

const closingQuote = (text: string, open: number) => {
  const end = text.indexOf(text.charAt(open), open + 1);
  return end === -1 ? text.length : end;
};

/** The index of the `)` that closes a `$(` whose text starts at `from`. */
function closingParen(text: string, from: number): number {
  let depth = 1;
  for (let at = from; at < text.length; at++) {
    const char = text.charAt(at);
    if (char === '\\') at++;
    else if (char === '"' || char === "'") at = closingQuote(text, at);
    else if (char === '(') depth++;
    else if (char === ')' && --depth === 0) return at;
  }
  return text.length;
}

/** Programs that run the lines of a heredoc fed to them. */
const HEREDOC_RUNNERS = new Set([...SHELLS, 'claude', 'eval', 'xargs', 'source', '.', 'sqlite3']);

/**
 * The command without its heredoc bodies, which are text the program reads, unless a shell, `claude` or `sqlite3` reads
 * them. A heredoc inside `"$(…)"` counts; a body whose closing word never comes stays, as the shell would run those lines.
 */
function withoutHeredocs(command: string): string {
  const lines = command.split('\n');
  const kept: string[] = [];
  // The quote each open `$(` inside double quotes returns to, and the brackets opened inside it.
  const outer: { quote: string | null; depth: number }[] = [];
  let quote: string | null = null;
  let depth = 0;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index++] ?? '';
    kept.push(line);
    const heredocs: { end: string; runs: boolean }[] = [];
    for (let at = 0; at < line.length; at++) {
      const char = line.charAt(at);
      if (quote === "'") {
        if (char === "'") quote = null;
      } else if (char === '\\') at++;
      else if (quote === '"') {
        if (char === '"') quote = null;
        else if (line.startsWith('$(', at)) {
          outer.push({ quote, depth });
          quote = null;
          depth = 0;
          at++;
        }
      } else if (char === '"' || char === "'") quote = char;
      else if (char === '(') depth++;
      else if (char === ')') {
        if (depth > 0) depth--;
        else ({ quote, depth } = outer.pop() ?? { quote, depth });
      } else if (line.startsWith('<<<', at)) at += 2;
      else if (line.startsWith('<<', at)) {
        const heredoc = /^<<-?\s*(['"]?)([A-Za-z_][\w.-]*)\1/.exec(line.slice(at));
        if (heredoc) {
          const owner =
            line
              .slice(0, at)
              .split(/\$\(|[|;&(`]/)
              .pop() ?? '';
          const after = segmentsOf(line.slice(at + heredoc[0].length));
          const runs = [segmentsOf(owner)[0], ...after].some(
            (segment) => segment !== undefined && HEREDOC_RUNNERS.has(programOf(commandWords(segment.words))),
          );
          heredocs.push({ end: heredoc[2] ?? '', runs });
          at += heredoc[0].length - 1;
        }
      }
    }
    for (const { end, runs } of heredocs) {
      const body: string[] = [];
      let closed = false;
      while (index < lines.length && !closed) {
        const next = lines[index++] ?? '';
        closed = next.replace(/^\t+/, '') === end;
        if (!closed) body.push(next);
      }
      if (runs || !closed) kept.push(...body);
    }
  }
  return kept.join('\n');
}

/** A shell word as an absolute path with links resolved: `~` and `$HOME` expanded, relative to the run's folder. */
function pathOf(word: string, places: GuardPlaces): string {
  return realPath(path.resolve(places.workingDir, word.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, places.home)));
}

const lower = (file: string) => realPath(file).toLowerCase();

/** The credential files and folders outside the account folders, in lower case: macOS compares paths without case. */
function credentialPaths({ home, dataDir }: GuardPlaces): string[] {
  return [
    path.join(home, 'Library', 'Keychains'),
    path.join(home, '.ops-console'),
    path.join(home, '.config', 'gh'),
    path.join(home, '.config', 'glab-cli'),
    path.join(home, '.config', 'gcloud'),
    path.join(home, '.aws', 'credentials'),
    path.join(home, '.claude.json'),
    path.join(home, '.claude', '.credentials.json'),
    path.join(home, '.claude', 'settings.json'),
    path.join(home, '.claude', 'settings.local.json'),
    path.join(dataDir, 'claude-home', '.credentials.json'),
    path.join(dataDir, 'claude-home', 'settings.json'),
  ].map(lower);
}

/** A Claude account's sign-in: its credentials, its `.claude.json` and its settings, at the top of its folder. */
const ACCOUNT_FILE = /^(\.credentials\.json|\.claude\.json|settings.*\.json)$/;

/**
 * Whether a path is a credential file or inside a credential folder; for a removal, also a folder that holds one. In the
 * account folders only the sign-in files count, as plans and memory live there too. A path with a glob counts when what
 * it can match reaches one.
 */
function isCredentialPath(file: string, places: GuardPlaces, removal = false): boolean {
  const target = file.toLowerCase();
  const name = path.basename(target);
  if (name === '.claude.json' || target.endsWith('/.claude/.credentials.json')) return true;
  if (path.dirname(target) === lower(path.join(places.home, '.claude')) && /^settings.*\.json$/.test(name)) return true;
  // The Claude Code home every run shares through the Console relay: its settings and sign-in load into every later run.
  if (path.dirname(target) === lower(path.join(places.dataDir, 'claude-home')) && ACCOUNT_FILE.test(name)) return true;
  const accounts = lower(path.join(places.dataDir, 'accounts'));
  if (target.startsWith(`${accounts}/`) && path.relative(accounts, target).split('/').length === 2)
    return ACCOUNT_FILE.test(name);
  const known = credentialPaths(places);
  const glob = target.search(/[*?[]/);
  if (glob !== -1) {
    const prefix = target.slice(0, glob);
    return known.some((item) => item.startsWith(prefix) || prefix.startsWith(`${item}/`));
  }
  const folder = target.endsWith('/') ? target : `${target}/`;
  return known.some((item) => target === item || target.startsWith(`${item}/`) || (removal && item.startsWith(folder)));
}

const isDatabase = (file: string, places: GuardPlaces) =>
  file.toLowerCase() === lower(path.join(places.dataDir, 'state.db'));

/** Whether a path is the daemon's session token file. */
const isTokenFile = (file: string, places: GuardPlaces) =>
  file.toLowerCase() === lower(path.join(places.dataDir, RUNTIME_FILE));

/**
 * What deleting a path does to the console's data: the data folder, or a folder that holds it; one of its parts
 * (`state.db`, `attachments`, `outputs`, `session-worktrees`, `accounts`); or one Session's or account's folder in a
 * part. A glob counts by the folder it lists. Null for anything deeper, such as a file in a Session's worktree.
 */
function dataText(file: string, places: GuardPlaces): string | null {
  const data = lower(places.dataDir);
  const glob = file.search(/[*?[]/);
  const target = (glob === -1 ? file : path.dirname(`${file.slice(0, glob)}x`)).toLowerCase();
  const folder = target.endsWith('/') ? target : `${target}/`;
  if (target === data || `${data}/`.startsWith(folder))
    return "Deletes the console's data folder: its database, Sessions, accounts and files";
  if (!target.startsWith(`${data}/`)) return null;
  const [part = '', child, ...deeper] = path.relative(data, target).split('/');
  const found = DATA_PARTS.get(part.replace(/-(wal|shm|journal)$/, ''));
  if (found === undefined || deeper.length > 0) return null;
  if (child === undefined) return found.all;
  return found.one || null;
}

/** `rm -r` of a whole repo or of the home folder, or of a folder that holds the home folder. */
function wholeFolderText(file: string, places: GuardPlaces): string | null {
  const glob = file.search(/[*?[]/);
  const target = glob === -1 ? file : path.dirname(`${file.slice(0, glob)}x`);
  const home = lower(places.home);
  const folder = target.toLowerCase().endsWith('/') ? target.toLowerCase() : `${target.toLowerCase()}/`;
  if (target.toLowerCase() === home || `${home}/`.startsWith(folder)) return 'Deletes your home folder';
  if (target.toLowerCase() === lower(places.repo ?? places.workingDir) || existsSync(path.join(target, '.git')))
    return `Deletes a whole repo: ${shown(target, places)}`;
  return null;
}
