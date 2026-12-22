import { z } from 'zod';

/** A Git action: one step, or a chain run in one go. */
export enum GitAction {
  Commit = 'commit',
  Push = 'push',
  CreatePr = 'create_pr',
  CommitPush = 'commit_push',
  CommitPushPr = 'commit_push_pr',
  Pull = 'pull',
}

/** Whether `action` starts with a commit, pushes, or opens a pull request. */
export const gitActionSteps = (action: GitAction) => ({
  commit: action === GitAction.Commit || action === GitAction.CommitPush || action === GitAction.CommitPushPr,
  push: action === GitAction.Push || action === GitAction.CommitPush || action === GitAction.CommitPushPr,
  pullRequest: action === GitAction.CreatePr || action === GitAction.CommitPushPr,
});

/** The label a Git action has on its button. */
export const GIT_ACTION_LABELS: Record<GitAction, string> = {
  [GitAction.Commit]: 'Commit',
  [GitAction.Push]: 'Push',
  [GitAction.CreatePr]: 'Create PR',
  [GitAction.CommitPush]: 'Commit & push',
  [GitAction.CommitPushPr]: 'Commit, push & PR',
  [GitAction.Pull]: 'Pull',
};

/** `POST /sessions/:id/git-actions`. */
export const gitActionRequestSchema = z.strictObject({
  /** The client's own id for the action; progress events carry it. */
  action_id: z.string().trim().min(1).max(100).optional(),
  action: z.enum(GitAction),
  /** An Opened Repo of the Session; omitted for the Session's own checkout. */
  repo_id: z.string().min(1).optional(),
  message: z.string().trim().max(2000).optional(),
  /** Only these files, as `git status` names them; omitted commits every change. */
  file_paths: z.array(z.string().min(1).max(4096)).min(1).max(5000).optional(),
  /** Commit on a new branch, named by Branch naming, made from the current one; the Session follows it. */
  new_branch: z.boolean().default(false),
  /** The branch the operator saw; the action stops when the checkout is on another. */
  expected_branch: z.string().trim().min(1).optional(),
  /** The pull request's text; omitted writes it as Create PR's form does. */
  pull_request: z
    .strictObject({
      title: z.string().trim().min(1),
      description: z.string(),
      base_branch: z.string().trim().min(1),
    })
    .optional(),
});

export type GitActionRequest = z.input<typeof gitActionRequestSchema>;
export type GitActionInput = z.infer<typeof gitActionRequestSchema>;

export const gitActionResultSchema = z.object({
  action: z.enum(GitAction),
  /** The branch the checkout is on when the action ends. */
  branch: z.string(),
  commit: z.object({ sha: z.string(), message: z.string(), files: z.number().int() }).nullable(),
  pushed: z.boolean(),
  pull_request: z.object({ number: z.number().int(), url: z.string(), created: z.boolean() }).nullable(),
  pulled: z.object({ from: z.string().nullable(), to: z.string().nullable() }).nullable(),
});

export type GitActionResult = z.infer<typeof gitActionResultSchema>;

/** The step a Git action is on. */
export enum GitActionPhase {
  Branch = 'branch',
  Install = 'install',
  Commit = 'commit',
  Push = 'push',
  PullRequest = 'pull_request',
  Pull = 'pull',
}

export enum GitActionProgressKind {
  Started = 'started',
  Phase = 'phase',
  Output = 'output',
  Finished = 'finished',
  Failed = 'failed',
}

/** WebSocket `git_action.progressed`: one step of a running Git action. */
export const gitActionProgressSchema = z.object({
  session_id: z.string(),
  action_id: z.string(),
  /** The Opened Repo the action runs in; null for the Session's own checkout. */
  repo_id: z.string().nullable(),
  action: z.enum(GitAction),
  kind: z.enum(GitActionProgressKind),
  phase: z.enum(GitActionPhase).nullable(),
  /** What the step does, as the progress card shows it, or why the action failed. */
  label: z.string().nullable(),
  stream: z.enum(['stdout', 'stderr']).nullable(),
  /** One line of hook or install output. */
  text: z.string().nullable(),
  result: gitActionResultSchema.nullable(),
});

export type GitActionProgress = z.infer<typeof gitActionProgressSchema>;

/** `GET /sessions/:id/push-hooks`: the `pre-push` hook a push would run, and whether the operator approved it. */
export const pushHooksSchema = z.object({
  repo_id: z.string(),
  digest: z.string(),
  approved: z.boolean(),
  files: z.array(z.object({ path: z.string(), text: z.string() })),
});

export type PushHooks = z.infer<typeof pushHooksSchema>;

export const pushHookApprovalSchema = z.strictObject({ digest: z.string().regex(/^[0-9a-f]{64}$/) });

/** Where a Session in a Repo works. */
export enum WorkspaceMode {
  /** A Session worktree under the data folder. */
  Worktree = 'worktree',
  /** The Repo's own folder, on the branch it has checked out. */
  Folder = 'folder',
}

/** `PATCH /settings` key `default_workspace_mode`: where a new Session works when its Repo sets nothing. */
export const DEFAULT_WORKSPACE_MODE_SETTING = 'default_workspace_mode';

export const defaultWorkspaceModeSchema = z.enum(WorkspaceMode);

/** `POST /sessions/:id/workspace`: moves the Session to its worktree or to the Repo folder. */
export const moveWorkspaceSchema = z.strictObject({ mode: z.enum(WorkspaceMode) });

/** How the console names the branches it makes: a fixed prefix, or one picked from the commit's type. */
export enum BranchNamingMode {
  Prefix = 'prefix',
  Semantic = 'semantic',
}

/** `PATCH /settings` key `branch_naming`. */
export const BRANCH_NAMING_SETTING = 'branch_naming';

export const branchNamingSchema = z.object({
  mode: z.enum(BranchNamingMode),
  /** Letters, digits, `.`, `_`, `-` and `/`, ending in `/` or `-`; empty for none. */
  prefix: z
    .string()
    .trim()
    .max(40)
    .regex(/^(?:[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*[/-])?$/, 'letters, digits, . _ - and /, ending in / or -'),
});

export type BranchNaming = z.infer<typeof branchNamingSchema>;

export const BRANCH_NAMING_DEFAULT: BranchNaming = { mode: BranchNamingMode.Prefix, prefix: 'ops/' };

/** The type words Semantic branch naming reads from a commit message, and the prefix each gives. */
const SEMANTIC_PREFIXES: [RegExp, string][] = [
  [/^(feat|feature|add|adds|added|implement|introduce|new)\b/i, 'feat/'],
  [/^(fix|fixes|fixed|bug|bugfix|hotfix|repair|correct|resolve)\b/i, 'fix/'],
  [/^(docs?|documentation|readme)\b/i, 'docs/'],
  [/^(refactor|restructure|rename|move|extract|simplify|clean)\b/i, 'refactor/'],
  [/^(test|tests|spec)\b/i, 'test/'],
  [/^(perf|speed|optimi[sz]e)\b/i, 'perf/'],
];

/** The prefix a new branch gets: the set one, or with Semantic the one the message's type or first word gives. */
export function branchPrefixFor(naming: BranchNaming, message: string): string {
  if (naming.mode === BranchNamingMode.Prefix) return naming.prefix;
  const conventional = /^(\w+)(?:\([^)]*\))?!?:/.exec(message.trim());
  const word = conventional?.[1] ?? message.trim();
  for (const [pattern, prefix] of SEMANTIC_PREFIXES) if (pattern.test(word)) return prefix;
  return 'chore/';
}

/** What the Git actions row needs to pick its one-click action. */
export type GitStatusForAction = {
  uncommitted: number;
  ahead: number;
  behind: number;
  hasUpstream: boolean;
  hasOpenPullRequest: boolean;
  /** The branch has commits its base lacks and no pull request is open. */
  canOpenPullRequest: boolean;
  onDefaultBranch: boolean;
  /** The checkout's Repo is on a Git host the console opens pull requests on. */
  hostSupported: boolean;
};

export type QuickGitAction = { action: GitAction; label: string } | { action: null; label: string; hint: string };

/** The Git actions row's one-click action, as t3code's quick action picks it. */
export function quickGitAction(status: GitStatusForAction): QuickGitAction {
  const { uncommitted, ahead, behind, hasUpstream, hasOpenPullRequest, onDefaultBranch, hostSupported } = status;
  const run = (action: GitAction, label = GIT_ACTION_LABELS[action]): QuickGitAction => ({ action, label });
  if (uncommitted > 0) {
    if (behind > 0 || !hostSupported) return run(GitAction.Commit);
    if (hasOpenPullRequest || onDefaultBranch) return run(GitAction.CommitPush);
    return run(GitAction.CommitPushPr);
  }
  if (ahead > 0 && behind > 0) return run(GitAction.Pull, 'Pull (diverged)');
  if (behind > 0) return run(GitAction.Pull);
  if (!hostSupported)
    return { action: null, label: 'Commit', hint: 'origin is not on a Git host the console pushes to' };
  if (onDefaultBranch) return { action: null, label: 'Commit', hint: 'Nothing to commit on the default branch' };
  if (ahead > 0 || (!hasUpstream && status.canOpenPullRequest)) {
    return hasOpenPullRequest ? run(GitAction.Push) : run(GitAction.CreatePr, 'Push & create PR');
  }
  if (status.canOpenPullRequest) return run(GitAction.CreatePr);
  return { action: null, label: 'Commit', hint: 'The branch is up to date' };
}

/** Where the making of a Session worktree stands, for the Setup card. */
export enum WorktreeSetupState {
  /** The console is making the worktree. */
  Making = 'making',
  /** The worktree is made and its Setup script runs. */
  Setup = 'setup',
  Done = 'done',
  Failed = 'failed',
  Cancelled = 'cancelled',
}

/** `GET /sessions/:id/worktree-setup` and WebSocket `worktree_setup.changed`. */
export const worktreeSetupSchema = z.object({
  session_id: z.string(),
  state: z.enum(WorktreeSetupState),
  /** When the console began making the worktree. */
  started_at: z.string(),
  /** The Setup script's Session process; null before it starts, or for a Repo with none. */
  script: z
    .object({ process_id: z.string(), name: z.string(), command: z.string(), exit_code: z.number().int().nullable() })
    .nullable(),
  /** The script's last lines of output. */
  lines: z.array(z.string()),
  /** Why making the worktree failed. */
  error: z.string().nullable(),
});

export type WorktreeSetup = z.infer<typeof worktreeSetupSchema>;
