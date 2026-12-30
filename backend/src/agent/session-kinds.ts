import type { Session, SessionKind } from '@ops-console/shared';
import type { Round } from './session-rounds';
import type { SessionRow } from './sessions.service';

/** What `DELETE /sessions/:id?worktree=` asked for. */
export type RemoveOptions = { worktree?: 'remove' | 'keep' };

export type SessionKindHandler = {
  /** Where the agent runs for this Session. */
  workingDir: (session: SessionRow) => string;
  /** Makes ready what the Session's own runs need, such as its worktree, before each run; a throw fails the run. */
  prepare?: (session: SessionRow) => Promise<void>;
  /**
   * Brings the Session's code up to date from its Git host. It runs while the run starts, and no tool of the run
   * starts before it ends, so the agent reads the newest code and a reply that needs no tool does not wait for it.
   * Never rejects.
   */
  refresh?: (session: SessionRow) => Promise<void>;
  /**
   * Runs after the Session is deleted, to take away what it kept. `worktree` is the operator's answer to whether the
   * worktree goes too; undefined when nobody asked. `round` is the Round it had. Its errors are ignored.
   */
  removed?: (session: SessionRow, options: RemoveOptions, round: Round | null) => Promise<void>;
  /** `pr_review` Sessions take no messages from the operator. */
  acceptsMessages: boolean;
  /**
   * `POST /sessions` for this kind. A kind without it is made by the backend only. `prNumber` names the pull request
   * whose code the Session works on, which no request body can.
   */
  create?: (body: unknown, prNumber?: number) => Promise<Session> | Session;
  /** Runs after each run ends, such as reading which branch the agent worked on. Its errors are ignored. */
  afterRun?: (session: SessionRow, run: { startedAt: string; workingDir: string }) => Promise<void>;
  /** Appended to Claude Code's system prompt on this kind's runs. */
  instructions?: string;
  /** Appended on the operator's chat runs: the Connections every run reaches; null when none has access. */
  connectionsNote?: () => string | null;
  /** Where the Session works on an Opened Repo: its Opened Repo worktree when it has one; `repoPath` otherwise. */
  openedRepoFolder?: (session: SessionRow, repoId: string, repoPath: string) => string;
};

/**
 * Each kind's spec registers its handler; a kind with none cannot run. A side chat works in its Session's folder, so its
 * folder, preparation, refresh and after-run read that Session's row, and deleting it takes nothing of the folder away
 * (docs/specs/composer-and-conversation.md).
 */
export class SessionKinds {
  private readonly handlers = new Map<SessionKind, SessionKindHandler>();
  private readonly retries = new Map<SessionKind, (session: SessionRow) => Promise<void>>();
  private rowOf: (id: string) => SessionRow | null = () => null;

  /** How a side chat's Session is read; set once by the Sessions service. */
  useOwners(rowOf: (id: string) => SessionRow | null): void {
    this.rowOf = rowOf;
  }

  /** The Session whose folder `session` works in: itself, or for a side chat the Session it asks beside. */
  owner(session: SessionRow): SessionRow {
    let row = session;
    for (let depth = 0; row.sideChatOf !== null && depth < 16; depth++) {
      const parent = this.rowOf(row.sideChatOf);
      if (parent === null) break;
      row = parent;
    }
    return row;
  }

  register(kind: SessionKind, handler: SessionKindHandler): void {
    if (this.handlers.has(kind)) throw new Error(`session kind ${kind} is registered twice`);
    const { workingDir, prepare, refresh, afterRun, removed, openedRepoFolder } = handler;
    this.handlers.set(kind, {
      ...handler,
      workingDir: (session) => workingDir(this.owner(session)),
      ...(openedRepoFolder
        ? { openedRepoFolder: (session, repoId, repoPath) => openedRepoFolder(this.owner(session), repoId, repoPath) }
        : {}),
      ...(prepare ? { prepare: (session) => prepare(this.owner(session)) } : {}),
      ...(refresh ? { refresh: (session) => refresh(this.owner(session)) } : {}),
      ...(afterRun ? { afterRun: (session, run) => afterRun(this.owner(session), run) } : {}),
      ...(removed
        ? {
            removed: (session, options, round) =>
              session.sideChatOf === null ? removed(session, options, round) : Promise.resolve(),
          }
        : {}),
    });
  }

  get(kind: SessionKind): SessionKindHandler | undefined {
    return this.handlers.get(kind);
  }

  /** The folder `session` works in for the Opened Repo `repoId`: its Opened Repo worktree, or `repoPath`. */
  openedRepoFolder(session: SessionRow, repoId: string, repoPath: string): string {
    return this.handlers.get(session.kind)?.openedRepoFolder?.(session, repoId, repoPath) ?? repoPath;
  }

  /** How a kind that takes no messages runs its last run again; throws to refuse. */
  registerRetry(kind: SessionKind, retry: (session: SessionRow) => Promise<void>): void {
    this.retries.set(kind, retry);
  }

  retryOf(kind: SessionKind): ((session: SessionRow) => Promise<void>) | undefined {
    return this.retries.get(kind);
  }

  private readonly notes: ((session: SessionRow) => string | null)[] = [];

  /** Adds a line about the Session to the operator's chat runs, such as the Setup script the worktree started. */
  addNote(note: (session: SessionRow) => string | null): void {
    this.notes.push(note);
  }

  /** The notes about this Session; undefined when none has anything to say. */
  notesFor(session: SessionRow): string | undefined {
    const lines = this.notes.map((note) => note(session)).filter((line) => line !== null);
    return lines.length > 0 ? lines.join('\n\n') : undefined;
  }
}
