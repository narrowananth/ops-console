import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  AccessMode,
  ActionRole,
  ActionSource,
  ErrorCode,
  PROJECT_ENV,
  PROJECT_FILE_NAME,
  ProcessState,
  type ProjectAction,
  type Script,
  SessionKind,
  type SessionProcess,
  settleActionOf,
  setupActionOf,
  TabOpener,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { SessionKinds } from '../agent/session-kinds';
import { SessionLifecycle } from '../agent/session-lifecycle';
import type { SessionRow } from '../agent/sessions.service';
import { SessionsService } from '../agent/sessions.service';
import { BrowserService } from '../browser/browser.service';
import { ApiError } from '../common/errors';
import { repos } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { ProjectFileService } from '../repos/project-file.service';
import { WorkspaceSessionsService, type WorktreeMade } from '../workspace/workspace-sessions.service';
import { ACTION_SCRIPT_PREFIX, type ActionRunner, ProcessesService } from './processes.service';

type RepoRow = typeof repos.$inferSelect;

/** The Actions of a Session's Repo, with what the Session panel says when the file cannot be read. */
export type SessionActions = { actions: ProjectAction[]; error: string | null };

/**
 * Whether the console starts scripts by itself from the Project file in the Session's worktree: for an operator's Session,
 * or an agent's in Full access. Sessions on a pull request's code, an Alert's Verification and Fix, and runs below Full
 * access that an agent started get none.
 */
const startsFileScripts = (session: SessionRow): boolean =>
  session.kind === SessionKind.Repo &&
  session.prNumber === null &&
  session.alertId === null &&
  (session.spawnedBySessionId === null || session.accessMode === AccessMode.Full);

/**
 * Runs a Repo's Actions as Session processes (docs/specs/repos-and-worktrees.md): the Setup script when the console makes
 * a Session worktree, the Settle script when the Session settles, and any Action the operator runs from the Session
 * panel, the Terminals dock or its `script.<id>.run` command.
 */
@Injectable()
export class ProjectScriptsService implements ActionRunner {
  /** Settle scripts run one at a time across the console, as t3code runs them. */
  private settleQueue: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(ProcessesService) private readonly processes: ProcessesService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Optional() @Inject(ProjectFileService) private readonly projectFile?: ProjectFileService,
    @Optional() @Inject(WorkspaceSessionsService) private readonly workspace?: WorkspaceSessionsService,
    @Optional() @Inject(SessionLifecycle) lifecycle?: SessionLifecycle,
    @Optional() @Inject(BrowserService) private readonly browser?: BrowserService,
  ) {
    processes.setActionRunner(this);
    kinds.addNote((session) => this.note(session.id));
    this.workspace?.onWorktreeMade((made) => this.worktreeMade(made));
    lifecycle?.onSettled((row) => {
      void this.settled(row).catch(() => undefined);
    });
  }

  /** The Session Repo's Actions, read from its worktree's file now. */
  async list(sessionId: string): Promise<SessionActions> {
    const session = this.sessions.get(sessionId);
    const repo = this.repoOf(session);
    if (repo === null) return { actions: [], error: null };
    const folder = await this.folderOf(session);
    return this.actionsOf(repo, folder);
  }

  /** The Actions as the Terminals dock's script menu lists them, first. */
  async scriptsFor(session: SessionRow, folder: string): Promise<{ scripts: Script[]; error: string | null }> {
    const repo = this.repoOf(session);
    if (repo === null || folder !== this.kinds.get(session.kind)?.workingDir(session))
      return { scripts: [], error: null };
    const { actions, error } = await this.actionsOf(repo, folder);
    return {
      scripts: actions.map((action) => ({
        id: `${ACTION_SCRIPT_PREFIX}${action.id}`,
        source: action.source === ActionSource.ProjectFile ? PROJECT_FILE_NAME : 'Repo actions',
        name: action.name,
        run: action.command,
        command: action.command,
        icon: action.icon,
      })),
      error,
    };
  }

  /** Runs one Action in the Session's worktree, as the Session process named after it. */
  async run(sessionId: string, actionId: string, startedBy: TabOpener = TabOpener.Operator): Promise<SessionProcess> {
    const { actions } = await this.list(sessionId);
    const action = actions.find((one) => one.id === actionId);
    if (!action) throw new ApiError(404, ErrorCode.NotFound, `the Session's Repo has no Action ${actionId}`);
    return this.start(this.sessions.get(sessionId), action, null, startedBy);
  }

  /** The Setup script, when the console made a worktree for a Session that `startsFileScripts`. */
  private worktreeMade({ session, dir }: WorktreeMade): void {
    if (!startsFileScripts(session)) return;
    const work = (async () => {
      const repo = this.repoOf(session);
      if (repo === null) return;
      const { actions } = await this.actionsOf(repo, dir);
      const setup = setupActionOf(actions);
      if (setup === null) return;
      const started = await this.start(session, setup, ActionRole.Setup, TabOpener.Operator, dir);
      if (!setup.async) await this.processes.exited(started.id);
    })();
    // A Setup script that does not run async holds the Session's runs until it exits.
    if (this.workspace)
      this.workspace.holdRuns(
        session.id,
        work.catch(() => undefined),
      );
    void work.catch(() => undefined);
  }

  /**
   * Stops the Session processes whose Action stops on settle, then runs the Settle script in the worktree, one settle at a
   * time across the console. A Settle script that exits 0 leaves no terminal; one that fails stays for the operator. A
   * Session that gets no script of the Project file still runs a Settle Action the operator made for the Repo.
   */
  private async settled(row: SessionRow): Promise<void> {
    if (row.kind !== SessionKind.Repo || !this.processes.offers(row.id)) return;
    await this.processes.stopOnSettle(row.id);
    const repo = this.repoOf(row);
    const dir = await this.workspace?.existingWorktree(row.id);
    if (repo === null || !dir) return;
    const { actions } = await this.actionsOf(repo, dir);
    const settle = settleActionOf(
      startsFileScripts(row) ? actions : actions.filter((action) => action.source === ActionSource.Repo),
    );
    if (settle === null) return;
    const next = this.settleQueue.then(async () => {
      const started = await this.start(row, settle, ActionRole.Settle, TabOpener.Operator, dir);
      const code = await this.processes.exited(started.id);
      if (code === 0) await this.processes.remove(started.id);
    });
    this.settleQueue = next.catch(() => undefined);
    await next;
  }

  private async start(
    session: SessionRow,
    action: ProjectAction,
    role: ActionRole | null,
    startedBy: TabOpener,
    folder?: string,
  ): Promise<SessionProcess> {
    const repo = this.repoOf(session);
    const dir = folder ?? (await this.folderOf(session));
    const process = await this.processes.start(
      session.id,
      {
        name: action.name,
        command: action.command,
        folder: dir,
        env: {
          [PROJECT_ENV.repoRoot]: repo?.path ?? dir,
          [PROJECT_ENV.worktree]: dir,
          [PROJECT_ENV.sessionId]: session.id,
          NO_COLOR: '1',
          FORCE_COLOR: '0',
        },
        actionId: action.id,
        ...(role === null ? {} : { role }),
        stopOnSettle: action.stop_on_settle,
        previewUrl: action.preview_url,
      },
      startedBy,
    );
    if (action.preview_url && action.auto_open_preview && process.state === ProcessState.Running) {
      void this.browser?.openAddress(session.id, action.preview_url).catch(() => undefined);
    }
    return process;
  }

  /** What the agent is told of the worktree's Setup script, under Session folders; null when none started. */
  note(sessionId: string): string | null {
    const setups = this.processes.setupStates(sessionId);
    if (setups.length === 0) return null;
    const lines = setups.map((process) => {
      const state =
        process.state === ProcessState.Running
          ? 'still running'
          : process.exit_code === 0
            ? 'finished'
            : `ended with exit code ${process.exit_code ?? 'unknown'}`;
      return `- ${process.name} (\`${process.command}\`): ${state}. Read its output with process_output name "${process.name}".`;
    });
    return [
      `The console ran the Repo's Setup script from ${PROJECT_FILE_NAME} when it made this worktree. Do not run it again or start a second copy of what it starts:`,
      ...lines,
    ].join('\n');
  }

  private async folderOf(session: SessionRow): Promise<string> {
    if (session.kind === SessionKind.Repo && this.workspace) return this.workspace.ensure(this.kinds.owner(session));
    const kind = this.kinds.get(session.kind);
    if (!kind) throw new ApiError(409, ErrorCode.BrowserNotAvailable, 'This Session has no terminals');
    return kind.workingDir(session);
  }

  /** None where the Repos module is not started, as in a test of processes alone. */
  private actionsOf(repo: RepoRow, folder: string): Promise<SessionActions> {
    return this.projectFile?.actions(repo, folder) ?? Promise.resolve({ actions: [], error: null });
  }

  private repoOf(session: SessionRow): RepoRow | null {
    if (session.repoId === null) return null;
    return this.store.db.select().from(repos).where(eq(repos.id, session.repoId)).get() ?? null;
  }
}
