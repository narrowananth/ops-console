import type { CommandClass } from '@ops-console/shared';

export type ClassedCommand = { tool: LocalCommandTool; commandClass: CommandClass; command: string };

type LocalCommandTool = 'docker' | 'kubectl' | 'helm' | 'terraform';

/** Subcommands by class. A two-word entry (`context ls`) matches the first two words after the tool and its flags. */
const LISTS: Record<LocalCommandTool, { read: string[]; write: string[]; destructive: string[] }> = {
  docker: {
    read: [
      'ps',
      'images',
      'logs',
      'inspect',
      'info',
      'version',
      'stats',
      'top',
      'port',
      'diff',
      'history',
      'search',
      'events',
      'context ls',
      'context list',
      'context show',
      'context inspect',
      'image ls',
      'image list',
      'image inspect',
      'image history',
      'container ls',
      'container list',
      'container inspect',
      'container logs',
      'container top',
      'container stats',
      'container port',
      'container diff',
      'network ls',
      'network list',
      'network inspect',
      'volume ls',
      'volume list',
      'volume inspect',
      'system df',
      'system info',
      'manifest inspect',
      'compose ps',
      'compose logs',
      'compose config',
      'compose ls',
      'compose images',
      'compose top',
      'compose version',
    ],
    write: [
      'run',
      'exec',
      'start',
      'stop',
      'restart',
      'pause',
      'unpause',
      'build',
      'buildx',
      'pull',
      'push',
      'tag',
      'cp',
      'create',
      'login',
      'logout',
      'compose up',
      'compose build',
      'compose pull',
      'compose push',
      'compose start',
      'compose stop',
      'compose restart',
      'compose exec',
      'compose run',
      'compose create',
    ],
    destructive: [
      'rm',
      'rmi',
      'kill',
      'image rm',
      'image prune',
      'container rm',
      'container prune',
      'container kill',
      'volume rm',
      'volume prune',
      'network rm',
      'network prune',
      'system prune',
      'context rm',
      'compose down',
      'compose rm',
      'compose kill',
    ],
  },
  kubectl: {
    read: [
      'get',
      'describe',
      'logs',
      'top',
      'explain',
      'api-resources',
      'api-versions',
      'version',
      'cluster-info',
      'events',
      'diff',
      'wait',
      'auth can-i',
      'rollout status',
      'rollout history',
      'config view',
      'config get-contexts',
      'config current-context',
      'config get-clusters',
    ],
    write: [
      'apply',
      'create',
      'patch',
      'label',
      'annotate',
      'scale',
      'set',
      'expose',
      'run',
      'exec',
      'cp',
      'edit',
      'autoscale',
      'cordon',
      'uncordon',
      'taint',
      'port-forward',
      'attach',
      'debug',
      'replace',
      'rollout restart',
      'rollout pause',
      'rollout resume',
      'config use-context',
      'config set-context',
      'config set',
    ],
    destructive: [
      'delete',
      'drain',
      'rollout undo',
      'config delete-context',
      'config delete-cluster',
      'config delete-user',
    ],
  },
  helm: {
    read: [
      'list',
      'ls',
      'status',
      'get',
      'show',
      'search',
      'template',
      'lint',
      'history',
      'version',
      'env',
      'repo list',
      'plugin list',
    ],
    write: ['install', 'upgrade', 'pull', 'package', 'dependency', 'repo add', 'repo update', 'repo remove'],
    destructive: ['uninstall', 'delete', 'rollback'],
  },
  terraform: {
    read: [
      'version',
      'validate',
      'plan',
      'show',
      'output',
      'providers',
      'graph',
      'fmt',
      'init',
      'get',
      'state list',
      'state show',
      'workspace list',
      'workspace show',
    ],
    write: [
      'import',
      'taint',
      'untaint',
      'refresh',
      'workspace new',
      'workspace select',
      'state mv',
      'state pull',
      'state push',
    ],
    destructive: ['apply', 'destroy', 'state rm', 'force-unlock', 'workspace delete'],
  },
};

/** Flags that take their value as the next word, so the value is not read as the subcommand. */
const VALUE_FLAGS: Record<LocalCommandTool, Set<string>> = {
  docker: new Set([
    '-H',
    '--host',
    '-c',
    '--context',
    '--config',
    '-l',
    '--log-level',
    '-f',
    '--file',
    '-p',
    '--project-name',
    '--profile',
    '--env-file',
    '--project-directory',
  ]),
  kubectl: new Set([
    '-n',
    '--namespace',
    '--context',
    '--cluster',
    '--kubeconfig',
    '--user',
    '-s',
    '--server',
    '--as',
    '--as-group',
    '--token',
    '-l',
    '--selector',
    '-o',
    '--output',
    '-c',
    '--container',
  ]),
  helm: new Set([
    '-n',
    '--namespace',
    '--kube-context',
    '--kubeconfig',
    '--kube-apiserver',
    '--kube-token',
    '--registry-config',
    '--repository-config',
    '--repository-cache',
  ]),
  terraform: new Set([]),
};

const TOOL_OF: Record<string, LocalCommandTool> = {
  docker: 'docker',
  'docker-compose': 'docker',
  kubectl: 'kubectl',
  helm: 'helm',
  terraform: 'terraform',
  tofu: 'terraform',
};

/** A word before the tool that does not change what the tool does. */
const PREFIXES = new Set(['sudo', 'env', 'command', 'time', 'nohup', 'exec', 'builtin']);
/** A word that runs the text after it as a command. */
const WRAPPERS = new Set(['sh', 'bash', 'zsh', 'dash', 'xargs', 'watch', 'eval', 'ssh', 'timeout', 'script']);
const TOOL_WORD = /(?:^|[^\w-])(?:docker(?:-compose)?|kubectl|helm|terraform|tofu)(?![\w-])/;
const SEVERITY: Record<CommandClass, number> = { read: 0, write: 1, destructive: 2 };

export type Segment = { words: string[]; raw: string };

/** The command split at `|`, `||`, `&`, `&&`, `;` and new lines outside quotes, each part as its words with the quotes removed. */
export function segmentsOf(command: string): Segment[] {
  const segments: Segment[] = [];
  let words: string[] = [];
  let word = '';
  let raw = '';
  let quote: '"' | "'" | null = null;
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push(word);
    word = '';
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length > 0 || raw.trim() !== '') segments.push({ words, raw: raw.trim() });
    words = [];
    raw = '';
  };
  for (let index = 0; index < command.length; index++) {
    const char = command.charAt(index);
    if (quote) {
      raw += char;
      if (char === quote) quote = null;
      else if (char === '\\' && quote === '"') {
        index++;
        word += command.charAt(index);
        raw += command.charAt(index);
      } else word += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      inWord = true;
      raw += char;
    } else if (char === '\\') {
      index++;
      word += command.charAt(index);
      raw += `\\${command.charAt(index)}`;
      inWord = true;
    } else if (char === '|' || char === '&' || char === ';' || char === '\n') {
      endSegment();
      // `||` and `&&` are one operator; `2>&1` and `&>` are redirections, not a new command.
      if ((char === '|' || char === '&') && command.charAt(index + 1) === char) index++;
    } else if (/\s/.test(char)) {
      endWord();
      raw += char;
    } else {
      word += char;
      raw += char;
      inWord = true;
    }
  }
  endSegment();
  return segments;
}

/** A part's words past the environment words and prefixes before the tool, and the tool's name without its path. */
export function unwrapped(segment: Segment): { words: string[]; first: string } {
  let words = segment.words;
  while (words.length > 0 && (PREFIXES.has(words[0] ?? '') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? ''))) {
    words = words.slice(1);
  }
  return { words, first: words[0]?.split('/').pop() ?? '' };
}

/** The first two words after the tool, past its flags and their values. */
function subcommand(tool: LocalCommandTool, rest: string[]): string[] {
  const valueFlags = VALUE_FLAGS[tool];
  const words: string[] = [];
  for (let index = 0; index < rest.length && words.length < 2; index++) {
    const word = rest[index] ?? '';
    if (word === '--') break;
    if (word.startsWith('-')) {
      if (!word.includes('=') && valueFlags.has(word)) index++;
      continue;
    }
    words.push(word);
  }
  return words;
}

function classOfWords(tool: LocalCommandTool, rest: string[], compose: boolean): CommandClass {
  if (rest.includes('--help')) return 'read';
  const found = subcommand(tool, rest);
  const words = compose ? ['compose', ...found] : found;
  if (words.length === 0) return 'read';
  const lists = LISTS[tool];
  const two = words.slice(0, 2).join(' ');
  for (const name of ['destructive', 'write', 'read'] as const) {
    const list = lists[name];
    if (list.includes(two) || list.includes(words[0] ?? '')) {
      // `kubectl replace --force` deletes and recreates; `terraform plan -destroy` only plans.
      if (tool === 'kubectl' && name === 'write' && rest.includes('--force') && words[0] === 'replace')
        return 'destructive';
      return name;
    }
  }
  return 'destructive';
}

/**
 * The most severe class among the `docker`, `kubectl`, `helm`, `terraform` and `tofu` commands in a shell command, or
 * null when it holds none. A command that runs another (`sh -c`, `xargs`, `$(…)`, backticks) and names one of these tools is
 * destructive: its words cannot be read. A subcommand no list names is destructive, so a new one asks until it is listed.
 */
export function classifyToolCommand(command: string): ClassedCommand | null {
  let found: ClassedCommand | null = null;
  const note = (tool: LocalCommandTool, commandClass: CommandClass, text: string) => {
    if (!found || SEVERITY[commandClass] > SEVERITY[found.commandClass]) found = { tool, commandClass, command: text };
  };
  const substituted = /\$\(|`/.test(command) && TOOL_WORD.test(command);
  for (const segment of segmentsOf(command)) {
    const { words, first } = unwrapped(segment);
    const tool = TOOL_OF[first];
    if (tool) {
      note(tool, classOfWords(tool, words.slice(1), first === 'docker-compose'), segment.raw);
    } else if (WRAPPERS.has(first) && TOOL_WORD.test(segment.raw)) {
      const named = segment.raw.match(TOOL_WORD)?.[0].replace(/[^\w-]/g, '') ?? '';
      note(TOOL_OF[named] ?? 'docker', 'destructive', segment.raw);
    }
  }
  if (substituted && !found) {
    const named = command.match(TOOL_WORD)?.[0].replace(/[^\w-]/g, '') ?? '';
    note(TOOL_OF[named] ?? 'docker', 'destructive', command);
  }
  return found;
}

/** The flag that names the Kubernetes context a command runs against, by tool. */
const CONTEXT_FLAG = { kubectl: '--context', helm: '--kube-context' } as const;

export type ChangeTarget = { tool: 'kubectl' | 'helm'; context: string | null; command: string };

/**
 * The `kubectl` and `helm` parts of a shell command that write or delete, each with the context its flag names, or null
 * when it names none and the current context applies. A part that wraps another command is not read here: it already
 * asks as a destructive command.
 */
export function changeTargets(command: string): ChangeTarget[] {
  const targets: ChangeTarget[] = [];
  for (const segment of segmentsOf(command)) {
    const { words, first } = unwrapped(segment);
    const tool = TOOL_OF[first];
    if (tool !== 'kubectl' && tool !== 'helm') continue;
    const rest = words.slice(1);
    if (classOfWords(tool, rest, false) === 'read') continue;
    const flag = CONTEXT_FLAG[tool];
    let context: string | null = null;
    for (let index = 0; index < rest.length && rest[index] !== '--'; index++) {
      const word = rest[index] ?? '';
      if (word === flag) context = rest[++index] ?? null;
      else if (word.startsWith(`${flag}=`)) context = word.slice(flag.length + 1);
    }
    targets.push({ tool, context, command: segment.raw });
  }
  return targets;
}
