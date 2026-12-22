import { z } from 'zod';

/**
 * The Project file (docs/specs/repo-project-file.md): a Repo's checked-in `ops-console.json`, t3code's `t3.json` under the
 * console's name, with the same keys.
 */
export const PROJECT_FILE_NAME = 'ops-console.json';

export const PROJECT_FILE_SCHEMA_URL = 'https://opsconsole.org/schema/ops-console.json';

export const MAX_PROJECT_SCRIPTS = 50;
const PATH_MAX = 512;
const COMMAND_MAX = 4096;
/** An Action's id names its command, `script.<id>.run`. */
export const MAX_SCRIPT_ID_LENGTH = 24;

export enum ScriptIcon {
  Play = 'play',
  Test = 'test',
  Lint = 'lint',
  Configure = 'configure',
  Build = 'build',
  Debug = 'debug',
}

/** How a new Session worktree fills git submodules. */
export enum WorktreeSubmodules {
  Recursive = 'recursive',
  TopLevel = 'top-level',
  None = 'none',
}

export const BUILT_IN_WORKTREE_SUBMODULES = WorktreeSubmodules.Recursive;

const trimmed = (max?: number) => {
  const text = z.string().trim().min(1);
  return max === undefined ? text : text.max(max);
};

/** One script of the file, as t3code's `t3.json` writes it. */
export const projectFileScriptSchema = z
  .object({
    name: trimmed().describe('Name shown in the Actions list and the Terminals menu; it also gives the Action its id.'),
    command: trimmed(COMMAND_MAX).describe("Shell command run as a Session process in the Session's worktree."),
    icon: z.enum(ScriptIcon).optional().describe('Icon beside the Action. Defaults to "play".'),
    runOnWorktreeCreate: z
      .boolean()
      .optional()
      .describe('Runs when the console makes a Session worktree of this Repo. Only the first such script runs.'),
    runOnSettle: z
      .boolean()
      .optional()
      .describe("Runs in the Session's worktree each time the Session settles. Only the first such script runs."),
    stopOnSettle: z.boolean().optional().describe("Stops this Action's process when its Session settles."),
    async: z
      .boolean()
      .optional()
      .describe(
        'Only for runOnWorktreeCreate. True (the default) lets the agent start at once; false holds its first run until the script exits.',
      ),
    previewUrl: trimmed().optional().describe("Address the Session's Browser panel opens for this Action."),
    autoOpenPreview: z
      .boolean()
      .optional()
      .describe('Opens the Browser panel at previewUrl as soon as the Action starts.'),
  })
  .describe('An Action every teammate gets in Ops Console.');
export type ProjectFileScript = z.infer<typeof projectFileScriptSchema>;

export const worktreeLayoutSchema = z
  .object({
    create: trimmed(COMMAND_MAX).describe(
      'Shell command that makes the Session worktree in place of the console: it runs in the Repo folder with OPS_CONSOLE_PROJECT_ROOT, OPS_CONSOLE_WORKTREE_ROOT, OPS_CONSOLE_WORKTREE_PROJECT_PATH, OPS_CONSOLE_WORKTREE_BRANCH, OPS_CONSOLE_WORKTREE_BASE and OPS_CONSOLE_WORKTREE_REPOSITORIES set, and must leave a git worktree of the Repo on the branch at OPS_CONSOLE_WORKTREE_PROJECT_PATH. Ten minutes; runs only once the operator approves its exact text.',
    ),
    remove: trimmed(COMMAND_MAX)
      .optional()
      .describe(
        'Shell command run before the console removes the worktree, with the same variables. It must cope with a folder that is partly gone.',
      ),
  })
  .describe("Lets the Repo make and remove a Session's worktree itself.");
export type WorktreeLayout = z.infer<typeof worktreeLayoutSchema>;

export const projectFileSchema = z.object({
  $schema: z.string().optional().describe(`URL of this file's JSON Schema, ${PROJECT_FILE_SCHEMA_URL}.`),
  iconPath: trimmed(PATH_MAX)
    .optional()
    .describe("Repo-relative path of the Repo's icon (svg, png, ico), checked before the usual icon files."),
  worktreeSubmodules: z
    .enum(WorktreeSubmodules)
    .optional()
    .describe(
      'How a new Session worktree fills submodules: "recursive" (the default), "top-level" or "none". The Repo\'s own choice and this machine\'s in Ops Console win over it.',
    ),
  worktreeSparsePatternsPath: trimmed(PATH_MAX)
    .optional()
    .describe(
      'Repo-relative file of git sparse-checkout patterns (non-cone). New worktrees check out only what it matches; a pattern file the branch lacks fails the worktree.',
    ),
  ignoreRepositories: z
    .array(z.string())
    .optional()
    .describe('Repositories inside this folder, as relative paths, that an import of the folder leaves out.'),
  worktreeLayout: worktreeLayoutSchema.optional(),
  worktreeCopy: z
    .array(trimmed(PATH_MAX))
    .max(50)
    .optional()
    .describe(
      'Repo-relative files git ignores, such as ".env", copied from the Repo folder into each new Session worktree. A missing one is skipped.',
    ),
  scripts: z
    .array(projectFileScriptSchema)
    .max(MAX_PROJECT_SCRIPTS)
    .optional()
    .describe('Up to 50 Actions shared with everyone who opens this Repo in Ops Console.'),
});
export type ProjectFile = z.infer<typeof projectFileSchema>;

const KNOWN_KEYS = new Set(Object.keys(projectFileSchema.shape));

export type ParsedProjectFile = { ok: true; file: ProjectFile; unknownKeys: string[] } | { ok: false; error: string };

/**
 * JSON with comments, trailing commas and a byte-order mark taken out, strings left as they are. Anything still broken is
 * left for `JSON.parse` to name.
 */
export function stripLenientJson(text: string): string {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let out = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index] as string;
    const next = source[index + 1];
    if (char === '"') {
      let end = index + 1;
      while (end < source.length && source[end] !== '"') end += source[end] === '\\' ? 2 : 1;
      out += source.slice(index, end + 1);
      index = end + 1;
    } else if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') index++;
    } else if (char === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      index = end === -1 ? source.length : end + 2;
    } else if (char === ',') {
      let ahead = index + 1;
      // A comma whose next real character closes the object or array is a trailing one.
      for (;;) {
        while (ahead < source.length && /\s/.test(source[ahead] as string)) ahead++;
        if (source.startsWith('//', ahead)) {
          while (ahead < source.length && source[ahead] !== '\n') ahead++;
        } else if (source.startsWith('/*', ahead)) {
          const end = source.indexOf('*/', ahead + 2);
          ahead = end === -1 ? source.length : end + 2;
        } else break;
      }
      if (source[ahead] !== '}' && source[ahead] !== ']') out += char;
      index++;
    } else {
      out += char;
      index++;
    }
  }
  return out;
}

const issuePath = (path: readonly PropertyKey[]): string =>
  path.reduce<string>(
    (text, part) => (typeof part === 'number' ? `${text}[${part}]` : text ? `${text}.${String(part)}` : String(part)),
    '',
  );

/** The file's text read into its keys, or the first thing wrong with it, with its place in the file. */
export function parseProjectFile(text: string): ParsedProjectFile {
  let value: unknown;
  try {
    value = JSON.parse(stripLenientJson(text));
  } catch (error) {
    return { ok: false, error: `not JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, error: 'the file must hold one JSON object' };
  }
  const parsed = projectFileSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? issuePath(issue.path) : '';
    return { ok: false, error: `${where ? `${where}: ` : ''}${issue?.message ?? 'invalid'}` };
  }
  const unknownKeys = Object.keys(value).filter((key) => !KNOWN_KEYS.has(key));
  return { ok: true, file: parsed.data, unknownKeys };
}

/** An Action's id from its name, as t3code makes one: lowercase words joined by dashes, at most 24 characters. */
export function scriptIdOf(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (cleaned.length === 0) return 'script';
  if (cleaned.length <= MAX_SCRIPT_ID_LENGTH) return cleaned;
  return cleaned.slice(0, MAX_SCRIPT_ID_LENGTH).replace(/-+$/g, '') || 'script';
}

/** Where an Action comes from: the Repo's Project file, or the Repo's own Actions kept by the console. */
export enum ActionSource {
  ProjectFile = 'ops-console.json',
  Repo = 'repo',
}

export const projectActionSchema = z.object({
  /** `script.<id>.run` runs it. */
  id: z.string(),
  source: z.enum(ActionSource),
  name: z.string(),
  command: z.string(),
  icon: z.enum(ScriptIcon),
  run_on_worktree_create: z.boolean(),
  /** For the Setup script: false holds the Session's first run until it exits. */
  async: z.boolean(),
  run_on_settle: z.boolean(),
  stop_on_settle: z.boolean(),
  preview_url: z.string().nullable(),
  auto_open_preview: z.boolean(),
});
export type ProjectAction = z.infer<typeof projectActionSchema>;

/** A Repo Action the operator keeps in the console, without an id: the name gives it one. */
export const repoActionInputSchema = z.object({
  name: z.string().trim().min(1).max(60),
  command: z.string().trim().min(1).max(COMMAND_MAX),
  icon: z.enum(ScriptIcon).default(ScriptIcon.Play),
  run_on_worktree_create: z.boolean().default(false),
  async: z.boolean().default(true),
  run_on_settle: z.boolean().default(false),
  stop_on_settle: z.boolean().default(false),
  preview_url: z.string().trim().min(1).max(2000).nullable().default(null),
  auto_open_preview: z.boolean().default(false),
});
export type RepoActionInput = z.infer<typeof repoActionInputSchema>;

/** `PUT /repos/:id/actions`: the Repo's own Actions, in order. */
export const repoActionsBodySchema = z.object({
  actions: z.array(repoActionInputSchema).max(MAX_PROJECT_SCRIPTS),
});

/** A file script as an Action. */
export function actionOfScript(script: ProjectFileScript, id: string): ProjectAction {
  return {
    id,
    source: ActionSource.ProjectFile,
    name: script.name,
    command: script.command,
    icon: script.icon ?? ScriptIcon.Play,
    run_on_worktree_create: script.runOnWorktreeCreate ?? false,
    async: script.async ?? true,
    run_on_settle: script.runOnSettle ?? false,
    stop_on_settle: script.stopOnSettle ?? false,
    preview_url: script.previewUrl ?? null,
    auto_open_preview: script.previewUrl ? (script.autoOpenPreview ?? false) : false,
  };
}

/**
 * Every Action of a Repo: its own first, then the file's. An id is unique; a file script whose name gives an id a Repo
 * Action already took is left out, so the Repo's own wins. Two scripts in one list with the same id get `-2`, `-3`.
 */
export function mergeActions(repoActions: RepoActionInput[], fileScripts: ProjectFileScript[]): ProjectAction[] {
  const taken = new Set<string>();
  const unique = (name: string) => {
    const base = scriptIdOf(name);
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base.slice(0, MAX_SCRIPT_ID_LENGTH - String(n).length - 1)}-${n}`;
    taken.add(id);
    return id;
  };
  const own = repoActions.map((action) => ({ ...action, id: unique(action.name), source: ActionSource.Repo }));
  const ownIds = new Set(own.map((action) => action.id));
  const fromFile = fileScripts
    .filter((script) => !ownIds.has(scriptIdOf(script.name)))
    .map((script) => actionOfScript(script, unique(script.name)));
  return [...own, ...fromFile];
}

/** The Setup script: the first Action marked to run on worktree create. t3code runs one. */
export const setupActionOf = (actions: ProjectAction[]): ProjectAction | null =>
  actions.find((action) => action.run_on_worktree_create) ?? null;

/** The Settle script: the first Action marked to run when the Session settles. */
export const settleActionOf = (actions: ProjectAction[]): ProjectAction | null =>
  actions.find((action) => action.run_on_settle) ?? null;

/** Why the console started an Action's process itself. */
export enum ActionRole {
  Setup = 'setup',
  Settle = 'settle',
}

export enum ProjectFileStatus {
  Ok = 'ok',
  Missing = 'missing',
  Invalid = 'invalid',
}

export enum LayoutCommandKind {
  Create = 'create',
  Remove = 'remove',
}

export const layoutCommandSchema = z.object({
  kind: z.enum(LayoutCommandKind),
  command: z.string(),
  /** The operator approved this exact text on this machine. */
  approved: z.boolean(),
});
export type LayoutCommand = z.infer<typeof layoutCommandSchema>;

/** What the Repos page and the Session panel show of a Repo's Project file, read from the Repo's own folder. */
export const repoProjectFileSchema = z.object({
  status: z.enum(ProjectFileStatus),
  /** For `invalid`: the first error with its place in the file (`scripts[2].icon: …`). */
  error: z.string().nullable(),
  unknown_keys: z.array(z.string()),
  script_count: z.number().int(),
  /** The file's scripts as it writes them, for the Repo's Actions list. */
  scripts: z.array(projectFileScriptSchema),
  icon_path: z.string().nullable(),
  worktree_submodules: z.enum(WorktreeSubmodules).nullable(),
  sparse_patterns_path: z.string().nullable(),
  ignore_repositories: z.array(z.string()),
  layout: z.array(layoutCommandSchema),
  /** Why the Managed policy keeps the layout commands from running, approved or not; null when it allows them. */
  layout_denied: z.string().nullable().default(null),
  /** Ignored files copied into each new Session worktree. */
  worktree_copy: z.array(z.string()).default([]),
});
export type RepoProjectFile = z.infer<typeof repoProjectFileSchema>;

export const MISSING_PROJECT_FILE: RepoProjectFile = {
  status: ProjectFileStatus.Missing,
  error: null,
  unknown_keys: [],
  script_count: 0,
  scripts: [],
  icon_path: null,
  worktree_submodules: null,
  sparse_patterns_path: null,
  ignore_repositories: [],
  layout: [],
  layout_denied: null,
  worktree_copy: [],
};

/** `PATCH /settings` key `worktree_submodules`: the machine's choice; null inherits each Repo's file. */
export const WORKTREE_SUBMODULES_SETTING = 'worktree_submodules';
export const worktreeSubmodulesSettingSchema = z.enum(WorktreeSubmodules).nullable();

/** Where a resolved setting came from, first that holds a value: the Repo's override, this machine, the file, built in. */
export enum SettingTier {
  Repo = 'repo',
  Machine = 'machine',
  File = 'file',
  BuiltIn = 'built_in',
}

export function resolveWorktreeSubmodules(
  repo: WorktreeSubmodules | null,
  machine: WorktreeSubmodules | null,
  file: WorktreeSubmodules | null,
): { value: WorktreeSubmodules; from: SettingTier } {
  if (repo !== null) return { value: repo, from: SettingTier.Repo };
  if (machine !== null) return { value: machine, from: SettingTier.Machine };
  if (file !== null) return { value: file, from: SettingTier.File };
  return { value: BUILT_IN_WORKTREE_SUBMODULES, from: SettingTier.BuiltIn };
}

/** `POST /repos/:id/layout-approvals`: the exact text the operator read and approved. */
export const layoutApprovalBodySchema = z.object({
  kind: z.enum(LayoutCommandKind),
  command: z.string().min(1).max(COMMAND_MAX),
});

/** The env a Project file command gets, beside the Session process's own. */
export const PROJECT_ENV = {
  repoRoot: 'OPS_CONSOLE_PROJECT_ROOT',
  worktree: 'OPS_CONSOLE_WORKTREE_PATH',
  sessionId: 'OPS_CONSOLE_SESSION_ID',
  layoutRoot: 'OPS_CONSOLE_WORKTREE_ROOT',
  layoutProjectPath: 'OPS_CONSOLE_WORKTREE_PROJECT_PATH',
  layoutBranch: 'OPS_CONSOLE_WORKTREE_BRANCH',
  layoutBase: 'OPS_CONSOLE_WORKTREE_BASE',
  layoutRepositories: 'OPS_CONSOLE_WORKTREE_REPOSITORIES',
} as const;

/**
 * The usual places of a project's icon, after `iconPath`: t3code's list (`ProjectFaviconResolver`), without the
 * `.icns` files a browser cannot draw.
 */
export const REPO_ICON_CANDIDATES = [
  'favicon.svg',
  'favicon.ico',
  'favicon.png',
  'public/favicon.svg',
  'public/favicon.ico',
  'public/favicon.png',
  'web/public/favicon.svg',
  'web/public/favicon.ico',
  'web/public/favicon.png',
  'app/favicon.ico',
  'app/favicon.png',
  'app/icon.svg',
  'app/icon.png',
  'app/icon.ico',
  'src/favicon.ico',
  'src/favicon.svg',
  'src/app/favicon.ico',
  'src/app/icon.svg',
  'src/app/icon.png',
  'assets/icon.svg',
  'assets/icon.png',
  'assets/logo.svg',
  'assets/logo.png',
  '.idea/icon.svg',
  'web/favicon.png',
  'static/favicon.svg',
  'static/favicon.ico',
  'static/favicon.png',
  'src/lib/assets/favicon.svg',
] as const;

export const REPO_ICON_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

/** The JSON Schema an editor checks `ops-console.json` against; `site/` publishes it at `PROJECT_FILE_SCHEMA_URL`. */
export function projectFileJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(projectFileSchema, { io: 'input' }) as Record<string, unknown>;
  return {
    ...schema,
    $id: PROJECT_FILE_SCHEMA_URL,
    title: 'Ops Console project file',
    description:
      "A Repo's checked-in ops-console.json: Actions, worktree options and folders to leave out of an import.",
  };
}
