import { Inject, Injectable } from '@nestjs/common';
import {
  type AccessMode,
  AGENT_NAME,
  agentOf,
  applyRepoOverrides,
  DEFAULT_MODEL_OPTIONS,
  type Effort,
  ErrorCode,
  type Harness,
  harnessesFor,
  harnessOf,
  type ModelId,
  type ModelOptions,
  modelOptionsSchema,
  type Page,
  type PrAction,
  type QueuedMessage,
  RunOutcome,
  SESSION_DEFAULTS,
  type Session,
  type SessionDefaults,
  SessionKind,
  type SessionPatch,
  SessionState,
  type SpawnRole,
  type Subagent,
  sessionDefaultsSchema,
  type sessionListQuerySchema,
  subagentSchema,
  type WorkspaceMode,
} from '@ops-console/shared';
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, max, min, or, type SQL, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError, validationFailed } from '../common/errors';
import { afterCursor, toPage } from '../common/pagination';
import {
  clearedConversations,
  queuedMessages,
  repos,
  sessionPullRequests,
  sessionRounds,
  sessions,
} from '../db/schema';
import { type Emit, STORE, type Store } from '../db/store';
import { ManagedPolicy } from '../policy/managed-policy';
import { RepoSettingsService } from '../settings/repo-settings.service';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { refuseAboveCeiling, withinCeiling } from './access-ceiling';
import { supportsOf } from './drivers/agent-driver';
import { goalOf } from './goals';
import { mentionedRepoNames } from './repo-mentions';
import { RunRegistry } from './runs';
import { type RemoveOptions, SessionKinds } from './session-kinds';
import { type Round, roundOf } from './session-rounds';

const SESSION_DEFAULTS_KEY = 'session_defaults';
export const NEW_SESSION_TITLE = 'New session';

/** Runs that ended unfinished stay in the Running tray until the operator dismisses them. */
const KEPT_OUTCOMES = [
  RunOutcome.Stopped,
  RunOutcome.Paused,
  RunOutcome.Failed,
  RunOutcome.RateLimited,
  RunOutcome.SignedOut,
  RunOutcome.Interrupted,
];

export type SessionRow = typeof sessions.$inferSelect;

/** A turn is running, or waits on the operator. */
export const turnRunning = (state: SessionState): boolean =>
  state === SessionState.Working || state === SessionState.WaitingInput || state === SessionState.WaitingApproval;

/** A pull request the console opened for a Session. */
export type OpenedPullRequest = Session['pull_requests'][number];

export type NewSession = {
  kind: SessionKind;
  model?: ModelId;
  effort?: Effort;
  access_mode?: AccessMode;
  repoId?: string;
  branch?: string;
  /** The pull request whose code the Session works on: a `pr_review` or PR Session, or one a Fix button made. */
  prNumber?: number;
  /** A PR Session: the button its first Round was started from, the pull request's head commit it works at, and what it keeps. */
  prAction?: { action: PrAction; headSha: string; threads: string | null };
  /** The Session whose agent started this one, and the `spawn_sessions` call that did. */
  spawnedBy?: { sessionId: string; callId: string; role?: SpawnRole };
  /** A side chat: the Session it asks beside. */
  sideChatOf?: string;
  /** A `repo` Session: its Session worktree (the default) or the Repo folder. */
  workspaceMode?: WorkspaceMode;
};

/** How much of a Spawned Session's result its starting Session's batch card shows. */
const RESULT_PREVIEW = 280;

/**
 * What a Session's other tables say of it: the Session that spawned it and those it spawned, its side chats' Session
 * and its own, and the button its Round was started from.
 */
type SessionLinks = Pick<Session, 'spawned_by' | 'spawned' | 'side_chat_of' | 'side_chats' | 'pr_action'>;
const noLinks = (): SessionLinks => ({
  spawned_by: null,
  spawned: [],
  side_chat_of: null,
  side_chats: [],
  pr_action: null,
});

/**
 * `pullRequests` are the Session's own, newest first, from `SessionsService.pullRequestsOf`; `queued` its Queued
 * messages, oldest first.
 */

export function toSession(row: SessionRow, pullRequests: OpenedPullRequest[], queued: QueuedMessage[] = []): Session {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    model: row.model,
    effort: row.effort,
    access_mode: row.accessMode,
    interaction_mode: row.interactionMode,
    model_options: modelOptionsOf(row),
    account_id: row.accountId,
    agent: row.agent,
    harness: harnessOf(row.harness, row.agent ?? agentOf(row.model)),
    harnesses: harnessesFor(row.agent ?? agentOf(row.model)),
    supports: supportsOf(harnessOf(row.harness, row.agent ?? agentOf(row.model)), row.agent ?? agentOf(row.model)),
    repo_id: row.repoId,
    branch: row.branch,
    pr_number: row.prNumber,
    pr_action: null,
    pull_request: pullRequestOnBranch(row, pullRequests),
    pull_requests: pullRequests,
    alert_id: row.alertId,
    extra_repo_ids: extraRepoIds(row),
    workspace_mode: row.workspaceMode,
    folder: null,
    state: row.state,
    last_message_preview: row.lastMessagePreview,
    last_error: null,
    created_at: row.createdAt,
    last_active_at: row.lastActiveAt,
    queued_messages: queued,
    spawned_by: null,
    spawned: [],
    subagents: subagentsOf(row),
    pinned_at: row.pinnedAt,
    pin_order: row.pinOrder,
    active_order: row.activeOrder,
    settled_at: row.settledAt,
    settled_by: row.settledBy,
    reopened_at: row.reopenedAt,
    archived_at: row.archivedAt,
    unread: unreadOf(row),
    can_mark_unread: hasReadableTurn(row),
    auto_settle: row.autoSettle,
    side_chat_of: null,
    side_chats: [],
    goal: goalOf(row.goal),
  };
}

/** Whether the Session's last finished turn can read as unread: it ended on its own, not by Stop or Pause. */
export function hasReadableTurn(row: Pick<SessionRow, 'runFinishedAt' | 'runOutcome' | 'state'>): boolean {
  return (
    row.runFinishedAt !== null &&
    row.state !== SessionState.Working &&
    row.runOutcome !== RunOutcome.Stopped &&
    row.runOutcome !== RunOutcome.Paused
  );
}

/** A readable turn finished after the operator last saw the Session, or it was marked unread. */
export function unreadOf(row: Pick<SessionRow, 'runFinishedAt' | 'runOutcome' | 'state' | 'readAt'>): boolean {
  if (!hasReadableTurn(row)) return false;
  return row.readAt === null || row.readAt < (row.runFinishedAt ?? '');
}

/** The Session's Model options as the operator set them; the defaults for a row with none or one that cannot be read. */
export function modelOptionsOf(row: Pick<SessionRow, 'modelOptions'>): ModelOptions {
  if (row.modelOptions === null) return DEFAULT_MODEL_OPTIONS;
  try {
    return modelOptionsSchema.parse(JSON.parse(row.modelOptions));
  } catch {
    return DEFAULT_MODEL_OPTIONS;
  }
}

/** Refuses what an archived Session may not take: messages and lifecycle changes. */
export function refuseArchived(row: SessionRow, what: 'messages' | 'changes'): void {
  if (row.archivedAt === null) return;
  throw new ApiError(
    409,
    ErrorCode.InvalidState,
    what === 'messages'
      ? 'the Session is archived and cannot receive messages. Unarchive it first.'
      : 'the Session is archived. Unarchive it first.',
  );
}

/** The newest pull request the Session opened from the branch it is on now. */
function pullRequestOnBranch(row: SessionRow, pullRequests: OpenedPullRequest[]): Session['pull_request'] {
  const found = pullRequests.find((pull) => pull.branch === row.branch);
  return found ? { number: found.number, url: found.url } : null;
}

/** The subagents the Session's latest run started, as the run kept them. */
const contextTokensSchema = z.record(z.string(), z.number().int().nonnegative());

/** What each program's store held for the Session, as its last run reported it. */
function contextTokensOf(row: SessionRow): Record<string, number> {
  if (row.contextTokens === null) return {};
  try {
    return contextTokensSchema.parse(JSON.parse(row.contextTokens));
  } catch {
    return {};
  }
}

export function subagentsOf(row: SessionRow): Subagent[] {
  if (row.runSubagents === null) return [];
  try {
    const parsed = z.array(subagentSchema).safeParse(JSON.parse(row.runSubagents));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/** The other Repos the operator opened to the Session's agent. */
export function extraRepoIds(row: SessionRow): string[] {
  if (row.extraRepoIds === null) return [];
  try {
    const ids: unknown = JSON.parse(row.extraRepoIds);
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function emitSessionUpdated(emit: Emit, row: SessionRow): void {
  emit('session.updated', {
    session_id: row.id,
    title: row.title,
    state: row.state,
    account_id: row.accountId,
    branch: row.branch,
  });
}

/** Hears of a deleted Session: its row, and the agent's own stores of the conversations `/clear` closed. */
type RemovedListener = (
  id: string,
  row: SessionRow,
  cleared: Pick<SessionRow, 'sdkSessionId' | 'codexThreadId'>[],
) => Promise<void> | void;

@Injectable()
export class SessionsService {
  /** Why each Session's last run failed; a restart or the next run clears it. */
  private readonly failures = new Map<string, string>();
  private readonly removedListeners: RemovedListener[] = [];
  /**
   * The model a Session that names none starts on, from the defaults' model, moved to the active account's agent;
   * Accounts sets it.
   */
  private defaultModel: (model: ModelId) => ModelId = (model) => model;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(RepoSettingsService) private readonly repoSettings: RepoSettingsService,
  ) {
    registry.register({ key: SESSION_DEFAULTS_KEY, schema: sessionDefaultsSchema, default: SESSION_DEFAULTS });
    kinds.useOwners((id) => this.store.db.select().from(sessions).where(eq(sessions.id, id)).get() ?? null);
  }

  /** The model the Session defaults name. */
  defaultsModel(): ModelId {
    return this.settings.get(SESSION_DEFAULTS_KEY, sessionDefaultsSchema).model;
  }

  /** The Session defaults with a Repo's own model, effort and access mode over them. */
  defaultsFor(repoId: string | null): SessionDefaults {
    const defaults = this.settings.get(SESSION_DEFAULTS_KEY, sessionDefaultsSchema);
    return applyRepoOverrides(SESSION_DEFAULTS_KEY, defaults, this.repoSettings.overrides(repoId));
  }

  /** `pick` gives the model of a Session that names none: the active account's agent's (Accounts). */
  useDefaultModel(pick: (model: ModelId) => ModelId): void {
    this.defaultModel = pick;
  }

  /**
   * The creation step each kind's `POST /sessions` calls: settings the request leaves out come from the defaults, and
   * the model from the active account's agent.
   */
  create(input: NewSession): SessionRow {
    checkKindFields(input);
    if (input.access_mode !== undefined) refuseAboveCeiling(this.policy, input.access_mode);
    if (input.model !== undefined) this.policy.refuseAgent(agentOf(input.model));
    const repoId = input.repoId ?? null;
    const defaults = this.defaultsFor(repoId);
    return this.store.write((tx) => {
      const row = tx
        .insert(sessions)
        .values({
          id: crypto.randomUUID(),
          kind: input.kind,
          title: NEW_SESSION_TITLE,
          model: input.model ?? this.defaultModel(defaults.model),
          effort: input.effort ?? defaults.effort,
          accessMode: input.access_mode ?? withinCeiling(this.policy, defaults.access_mode),
          repoId: input.repoId ?? null,
          branch: input.branch ?? null,
          prNumber: input.prNumber ?? null,
          spawnedBySessionId: input.spawnedBy?.sessionId ?? null,
          spawn: input.spawnedBy ? { callId: input.spawnedBy.callId, role: input.spawnedBy.role ?? null } : null,
          sideChatOf: input.sideChatOf ?? null,
          ...(input.workspaceMode ? { workspaceMode: input.workspaceMode } : {}),
        })
        .returning()
        .get();
      if (input.prAction)
        tx.insert(sessionRounds)
          .values({ sessionId: row.id, ...input.prAction })
          .run();
      return row;
    });
  }

  get(id: string): SessionRow {
    const row = this.store.db.select().from(sessions).where(eq(sessions.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such session');
    return row;
  }

  /** The Session's current Round; null for any Session but a PR Session. */
  round(id: string): Round | null {
    return roundOf(this.store.db, id);
  }

  list(query: z.infer<typeof sessionListQuerySchema>): Page<Session> {
    const filters: (SQL | undefined)[] = [
      query.kind === undefined ? undefined : eq(sessions.kind, query.kind),
      query.q ? matching(query.q, query.archived === 'true') : undefined,
      query.archived === 'true' ? isNotNull(sessions.archivedAt) : isNull(sessions.archivedAt),
      // Kept with a removed Repo: they come back when the operator imports it again.
      sql`(${sessions.repoId} is null or ${sessions.repoId} not in (select ${repos.id} from ${repos} where ${repos.removedAt} is not null))`,
    ];
    // The archived list is newest archived first; the inbox, last active first.
    const archived = query.archived === 'true';
    const time = archived ? sessions.archivedAt : sessions.lastActiveAt;
    const after = afterCursor(query.cursor);
    if (after !== undefined) {
      const [at = '', id = ''] = after.split('|');
      filters.push(or(lt(time, at), and(eq(time, at), lt(sessions.id, id))));
    }
    const rows = this.store.db
      .select()
      .from(sessions)
      .where(and(...filters))
      .orderBy(desc(time), desc(sessions.id))
      .limit(query.limit + 1)
      .all();
    const pulls = this.pullRequestsOf(rows.map((row) => row.id));
    const queued = this.queuedOf(rows.map((row) => row.id));
    const links = this.linksOf(rows);
    return toPage(
      rows.map((row) =>
        this.view(row, pulls.get(row.id) ?? [], queued.get(row.id) ?? [], links.get(row.id) ?? noLinks()),
      ),
      query.limit,
      (row) => `${archived ? row.archived_at : row.last_active_at}|${row.id}`,
    );
  }

  /** The Sessions the Running tray lists: a run going now, or one that ended unfinished and was not dismissed. */
  runRows(): SessionRow[] {
    return this.store.db
      .select()
      .from(sessions)
      .where(
        and(
          or(
            inArray(sessions.state, [SessionState.Working, SessionState.WaitingInput, SessionState.WaitingApproval]),
            inArray(sessions.runOutcome, KEPT_OUTCOMES),
          ),
          sql`(${sessions.repoId} is null or ${sessions.repoId} not in (select ${repos.id} from ${repos} where ${repos.removedAt} is not null))`,
        ),
      )
      .orderBy(desc(sessions.lastActiveAt), desc(sessions.id))
      .all();
  }

  /** Takes an ended run out of the tray. Refused with `session_busy` while the Session's run is going. */
  dismissRun(id: string): void {
    this.get(id);
    if (this.runs.get(id)) throw new ApiError(409, ErrorCode.SessionBusy, "the session's run is still going");
    this.write(id, { runOutcome: null });
  }

  /** Takes every ended run out of the tray; runs going stay. Returns how many left. */
  dismissEndedRuns(): number {
    return this.store.write((tx, emit) => {
      const rows = tx
        .update(sessions)
        .set({ runOutcome: null })
        .where(
          and(
            inArray(sessions.runOutcome, KEPT_OUTCOMES),
            sql`${sessions.state} not in ('working', 'waiting_input', 'waiting_approval')`,
          ),
        )
        .returning()
        .all();
      for (const row of rows) emitSessionUpdated(emit, row);
      return rows.length;
    });
  }

  /** The tokens `store`'s conversation held for the Session at its last run's last request; null when none reported. */
  contextOf(row: SessionRow, store: Harness): number | null {
    return contextTokensOf(row)[store] ?? null;
  }

  /** Keeps what `store`'s conversation holds now, as the run's last request reported it, for the next handoff's room. */
  noteContext(id: string, store: Harness, tokens: number): void {
    const row = this.get(id);
    const held = contextTokensOf(row);
    if (held[store] === tokens) return;
    this.write(id, { contextTokens: JSON.stringify({ ...held, [store]: tokens }) });
  }

  /** Remembers why a Session's run failed, or forgets it with `null`. */
  setFailure(id: string, message: string | null): void {
    if (message === null) this.failures.delete(id);
    else this.failures.set(id, message);
  }

  /** Where the Session's agent works; null for a kind with no folder, or one whose Repo is gone. */
  private folderOf(row: SessionRow): string | null {
    try {
      return this.kinds.get(row.kind)?.workingDir(row) ?? null;
    } catch {
      return null;
    }
  }

  /** The Session with its folder, its last error and the Sessions it spawned or was spawned by. */
  view(
    row: SessionRow,
    pullRequests: OpenedPullRequest[] = this.pullRequestsFor(row.id),
    queued: QueuedMessage[] = this.queuedFor(row.id),
    links: SessionLinks = this.linksOf([row]).get(row.id) ?? noLinks(),
  ): Session {
    return {
      ...toSession(row, pullRequests, queued),
      folder: this.folderOf(row),
      last_error: this.failures.get(row.id) ?? null,
      ...links,
    };
  }

  /** The pull requests the console opened for each Session, newest first; a Session with none has no entry. One read. */
  pullRequestsOf(ids: string[]): Map<string, OpenedPullRequest[]> {
    const rows = this.store.db
      .select()
      .from(sessionPullRequests)
      .where(inArray(sessionPullRequests.sessionId, ids))
      .orderBy(desc(sessionPullRequests.createdAt), sql`${sessionPullRequests}.rowid desc`)
      .all();
    const byId = new Map<string, OpenedPullRequest[]>();
    for (const { sessionId, number, url, branch } of rows) {
      byId.set(sessionId, [...(byId.get(sessionId) ?? []), { number, url, branch }]);
    }
    return byId;
  }

  pullRequestsFor(id: string): OpenedPullRequest[] {
    return this.pullRequestsOf([id]).get(id) ?? [];
  }

  /** The Queued messages of each Session, oldest first; a Session with none has no entry. One read. */
  queuedOf(ids: string[]): Map<string, QueuedMessage[]> {
    const rows = this.store.db
      .select()
      .from(queuedMessages)
      .where(inArray(queuedMessages.sessionId, ids))
      .orderBy(asc(queuedMessages.position), asc(queuedMessages.createdAt))
      .all();
    const byId = new Map<string, QueuedMessage[]>();
    for (const { sessionId, id, text, createdAt } of rows) {
      byId.set(sessionId, [...(byId.get(sessionId) ?? []), { id, text, created_at: createdAt }]);
    }
    return byId;
  }

  queuedFor(id: string): QueuedMessage[] {
    return this.queuedOf([id]).get(id) ?? [];
  }

  /** Adds a Queued message at the end of the Session's queue, or at its front, and sends `session.updated`. */
  enqueue(id: string, text: string, at: 'end' | 'front' = 'end'): QueuedMessage {
    return this.store.write((tx, emit) => {
      const row = tx.select().from(sessions).where(eq(sessions.id, id)).get();
      if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such session');
      const ends = tx
        .select({ low: min(queuedMessages.position), high: max(queuedMessages.position) })
        .from(queuedMessages)
        .where(eq(queuedMessages.sessionId, id))
        .get();
      const position = at === 'front' ? (ends?.low ?? 1) - 1 : (ends?.high ?? -1) + 1;
      const message = { id: crypto.randomUUID(), text, created_at: new Date().toISOString() };
      tx.insert(queuedMessages)
        .values({ id: message.id, sessionId: id, text, position, createdAt: message.created_at })
        .run();
      emitSessionUpdated(emit, row);
      return message;
    });
  }

  /** Changes a Queued message's text in its place. 404 once it has left the queue. */
  editQueued(id: string, messageId: string, text: string): QueuedMessage {
    return this.store.write((tx, emit) => {
      const changed = tx
        .update(queuedMessages)
        .set({ text })
        .where(and(eq(queuedMessages.sessionId, id), eq(queuedMessages.id, messageId)))
        .returning()
        .get();
      if (!changed) throw new ApiError(404, ErrorCode.NotFound, 'that message is no longer queued');
      const row = tx.select().from(sessions).where(eq(sessions.id, id)).get();
      if (row) emitSessionUpdated(emit, row);
      return { id: changed.id, text: changed.text, created_at: changed.createdAt };
    });
  }

  /**
   * Moves a Queued message before another, or to the end when `beforeId` is null; the queue is numbered again in its
   * new order. 404 when either has left the queue.
   */
  moveQueued(id: string, messageId: string, beforeId: string | null): void {
    this.store.write((tx, emit) => {
      const order = tx
        .select({ id: queuedMessages.id })
        .from(queuedMessages)
        .where(eq(queuedMessages.sessionId, id))
        .orderBy(asc(queuedMessages.position), asc(queuedMessages.createdAt))
        .all()
        .map((one) => one.id);
      if (!order.includes(messageId) || (beforeId !== null && !order.includes(beforeId)))
        throw new ApiError(404, ErrorCode.NotFound, 'that message is no longer queued');
      // Before itself is where it is.
      if (beforeId === messageId) return;
      const rest = order.filter((one) => one !== messageId);
      const at = beforeId === null ? rest.length : rest.indexOf(beforeId);
      rest.splice(at, 0, messageId);
      for (const [position, one] of rest.entries())
        tx.update(queuedMessages).set({ position }).where(eq(queuedMessages.id, one)).run();
      const row = tx.select().from(sessions).where(eq(sessions.id, id)).get();
      if (row) emitSessionUpdated(emit, row);
    });
  }

  /** Takes a Queued message out of the queue; the one taken, or null when it was not there. */
  dequeue(id: string, messageId: string): QueuedMessage | null {
    return this.store.write((tx, emit) => {
      const gone = tx
        .delete(queuedMessages)
        .where(and(eq(queuedMessages.sessionId, id), eq(queuedMessages.id, messageId)))
        .returning()
        .get();
      if (!gone) return null;
      const row = tx.select().from(sessions).where(eq(sessions.id, id)).get();
      if (row) emitSessionUpdated(emit, row);
      return { id: gone.id, text: gone.text, created_at: gone.createdAt };
    });
  }

  /** Empties the Session's queue. */
  clearQueue(id: string): void {
    this.store.write((tx, emit) => {
      const gone = tx.delete(queuedMessages).where(eq(queuedMessages.sessionId, id)).returning().all();
      const row = gone.length > 0 ? tx.select().from(sessions).where(eq(sessions.id, id)).get() : undefined;
      if (row) emitSessionUpdated(emit, row);
    });
  }

  /** Adds a pull request to the Session's list and sends `session.updated`; one already in the list stays as it is. */
  rememberPullRequest(id: string, pull: OpenedPullRequest): void {
    this.store.write((tx, emit) => {
      tx.insert(sessionPullRequests)
        .values({ sessionId: id, ...pull, createdAt: new Date().toISOString() })
        .onConflictDoNothing()
        .run();
      const row = tx.select().from(sessions).where(eq(sessions.id, id)).get();
      if (row) emitSessionUpdated(emit, row);
    });
  }

  /** The Side chats of a Session, oldest first. */
  sideChatsOf(id: string): SessionRow[] {
    return this.store.db.select().from(sessions).where(eq(sessions.sideChatOf, id)).orderBy(sessions.createdAt).all();
  }

  /**
   * For each Session, the Session that spawned it and those it spawned, with where each stands, and its side chats'
   * Session and its own side chats (docs/specs/composer-and-conversation.md), and its Round's button; a Session with none
   * has no entry. A fixed number of reads however many Sessions.
   */
  private linksOf(rows: SessionRow[]): Map<string, SessionLinks> {
    const ids = rows.map((row) => row.id);
    const parentIds = rows.flatMap((row) => [row.spawnedBySessionId, row.sideChatOf].filter((id) => id !== null));
    const parents = new Map(
      this.store.db
        .select({ id: sessions.id, title: sessions.title })
        .from(sessions)
        .where(inArray(sessions.id, parentIds))
        .all()
        .map((parent) => [parent.id, parent]),
    );
    const children = this.store.db
      .select({ row: sessions, repoName: repos.name })
      .from(sessions)
      .leftJoin(repos, eq(repos.id, sessions.repoId))
      .where(inArray(sessions.spawnedBySessionId, ids))
      .orderBy(sessions.createdAt)
      .all();
    const sideChats = this.store.db
      .select({
        id: sessions.id,
        title: sessions.title,
        state: sessions.state,
        runStartedAt: sessions.runStartedAt,
        sideChatOf: sessions.sideChatOf,
      })
      .from(sessions)
      .where(inArray(sessions.sideChatOf, ids))
      .orderBy(sessions.createdAt)
      .all();
    const rounds = this.store.db
      .select({ sessionId: sessionRounds.sessionId, action: sessionRounds.action })
      .from(sessionRounds)
      .where(inArray(sessionRounds.sessionId, ids))
      .all();
    const pulls = this.pullRequestsOf(children.map(({ row: child }) => child.id));
    const links = new Map<string, SessionLinks>();
    const own = (id: string): SessionLinks => {
      const found = links.get(id) ?? noLinks();
      links.set(id, found);
      return found;
    };
    for (const row of rows) {
      const spawnedBy = row.spawnedBySessionId === null ? undefined : parents.get(row.spawnedBySessionId);
      if (spawnedBy) own(row.id).spawned_by = spawnedBy;
      const chatOf = row.sideChatOf === null ? undefined : parents.get(row.sideChatOf);
      if (chatOf) own(row.id).side_chat_of = chatOf;
    }
    for (const round of rounds) own(round.sessionId).pr_action = round.action;
    for (const chat of sideChats) {
      if (chat.sideChatOf === null) continue;
      own(chat.sideChatOf).side_chats.push({
        id: chat.id,
        title: chat.title,
        state: chat.state,
        used: chat.runStartedAt !== null,
      });
    }
    for (const { row: child, repoName } of children) {
      if (child.spawnedBySessionId === null) continue;
      own(child.spawnedBySessionId).spawned.push({
        id: child.id,
        title: child.title,
        call_id: child.spawn?.callId ?? null,
        repo_name: repoName,
        branch: child.branch,
        state: child.state,
        run_outcome: child.runOutcome,
        pull_request: toSession(child, pulls.get(child.id) ?? []).pull_request,
        role: child.spawn?.role ?? null,
        result_preview: child.spawn?.result?.slice(0, RESULT_PREVIEW) ?? null,
        delivered: child.spawn?.resultAt !== undefined && child.spawn.deliveredAt !== undefined,
      });
    }
    return links;
  }

  /** Model, effort, Access mode and interaction mode apply from the Session's next run. */
  update(id: string, patch: SessionPatch): SessionRow {
    const row = this.get(id);
    // Every field is checked before any is written.
    if (patch.access_mode !== undefined) refuseAboveCeiling(this.policy, patch.access_mode);
    // A move to an agent the Managed policy leaves out is refused; moving away from one is how a Session carries on.
    if (patch.model !== undefined) this.policy.refuseAgent(agentOf(patch.model));
    const extraRepos =
      patch.extra_repo_ids === undefined ? {} : { extraRepoIds: this.checkedExtraRepos(row, patch.extra_repo_ids) };
    // A run keeps its agent to its end: another agent's model waits for the run to end.
    if (patch.model !== undefined && this.runs.get(id) && agentOf(patch.model) !== (row.agent ?? agentOf(row.model))) {
      throw new ApiError(
        409,
        ErrorCode.SessionBusy,
        "the session's run is still going; pick another agent's model once it ends",
      );
    }
    // The program changes between runs only, to one that can carry the Session's agent (relay-shared-accounts).
    const nextAgent = patch.model === undefined ? (row.agent ?? agentOf(row.model)) : agentOf(patch.model);
    if (patch.harness !== undefined) {
      if (this.runs.get(id)) {
        throw new ApiError(
          409,
          ErrorCode.SessionBusy,
          "the session's run is still going; change the program once it ends",
        );
      }
      if (!harnessesFor(nextAgent).includes(patch.harness)) {
        throw new ApiError(
          422,
          ErrorCode.ValidationFailed,
          `${AGENT_NAME[patch.harness]} cannot run ${AGENT_NAME[nextAgent]}'s models`,
        );
      }
    }
    const values = {
      ...extraRepos,
      ...(patch.harness === undefined ? {} : { harness: patch.harness }),
      ...(patch.title === undefined ? {} : { title: patch.title }),
      // The Session moves to the agent the model names from its next run (docs/specs/composer-and-conversation.md).
      ...(patch.model === undefined
        ? {}
        : { model: patch.model, ...(row.agent === null ? {} : { agent: agentOf(patch.model) }) }),
      ...(patch.effort === undefined ? {} : { effort: patch.effort }),
      ...(patch.model_options === undefined
        ? {}
        : { modelOptions: JSON.stringify({ ...modelOptionsOf(row), ...patch.model_options }) }),
      ...(patch.access_mode === undefined ? {} : { accessMode: patch.access_mode }),
      ...(patch.auto_settle === undefined ? {} : { autoSettle: patch.auto_settle }),
      ...(patch.interaction_mode === undefined ? {} : { interactionMode: patch.interaction_mode }),
    };
    if (patch.auto_settle !== undefined) refuseArchived(row, 'changes');
    if (Object.keys(values).length > 0) return this.write(id, values);
    return row;
  }

  /**
   * The Session's other Repos once the imported Repos its operator's message tags with `&name` are added, after the ones
   * it has; null when that adds none. The Session's own Repo and a removed one are not added, nor one that `before`, the
   * message's text before an edit, tags too.
   */
  withRepoMentions(row: SessionRow, text: string, before = ''): string[] | null {
    const had = mentionedRepoNames(before);
    const names = mentionedRepoNames(text).filter((name) => !had.includes(name));
    if (names.length === 0) return null;
    const known = this.store.db
      .select({ id: repos.id, name: repos.name })
      .from(repos)
      .where(isNull(repos.removedAt))
      .all();
    // One removed since it was opened is left out: a Session takes no removed Repo.
    const have = extraRepoIds(row).filter((id) => known.some((repo) => repo.id === id));
    const added = known
      .filter((repo) => names.includes(repo.name) && repo.id !== row.repoId && !have.includes(repo.id))
      .sort((a, b) => names.indexOf(a.name) - names.indexOf(b.name))
      .map((repo) => repo.id);
    return added.length === 0 ? null : [...have, ...added];
  }

  /** The ids as the column stores them: each an imported Repo other than the Session's own, once, in the order given. */
  private checkedExtraRepos(row: SessionRow, ids: string[]): string | null {
    const known = new Set(
      this.store.db
        .select({ id: repos.id })
        .from(repos)
        .where(isNull(repos.removedAt))
        .all()
        .map((repo) => repo.id),
    );
    const missing = ids.find((id) => !known.has(id));
    if (missing !== undefined) throw new ApiError(404, ErrorCode.NotFound, 'no such repo');
    const kept = [...new Set(ids)].filter((id) => id !== row.repoId);
    return kept.length === 0 ? null : JSON.stringify(kept);
  }

  setState(id: string, state: SessionState): SessionRow {
    return this.write(id, { state });
  }

  /** Writes the row and sends `session.updated`. */
  write(id: string, values: Partial<Omit<SessionRow, 'id'>>): SessionRow {
    return this.store.write((tx, emit) => {
      const row = tx.update(sessions).set(values).where(eq(sessions.id, id)).returning().get();
      if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such session');
      emitSessionUpdated(emit, row);
      return row;
    });
  }

  /** Runs after a Session is deleted, for what lives outside the database: browser tabs, processes, the transcript. */
  onRemoved(listener: RemovedListener): void {
    this.removedListeners.push(listener);
  }

  /** Action Log rows and Approvals lose their `session_id`; the transcript is deleted by a listener. */
  remove(id: string, options: RemoveOptions = {}): void {
    const row = this.get(id);
    if (this.runs.get(id)) throw new ApiError(409, ErrorCode.SessionBusy, "the session's run is still going");
    // Its side chats go with it, each as its own delete does (docs/specs/composer-and-conversation.md).
    const sideChats = this.sideChatsOf(id);
    if (sideChats.some((chat) => this.runs.get(chat.id))) {
      throw new ApiError(409, ErrorCode.SessionBusy, "a side chat's run is still going");
    }
    for (const chat of sideChats) this.remove(chat.id);
    // The transcripts of conversations `/clear` closed, which go with the Session.
    const cleared = this.store.db
      .select({ sdkSessionId: clearedConversations.sdkSessionId, codexThreadId: clearedConversations.codexThreadId })
      .from(clearedConversations)
      .where(eq(clearedConversations.sessionId, id))
      .all();
    // Read first: it goes with the Session.
    const round = this.round(id);
    this.store.write((tx) => tx.delete(sessions).where(eq(sessions.id, id)).run());
    void this.kinds
      .get(row.kind)
      ?.removed?.(row, options, round)
      .catch(() => {});
    for (const listener of this.removedListeners) void Promise.resolve(listener(id, row, cleared)).catch(() => {});
  }
}

/**
 * A `repo` Session has a Repo and a branch, or, as a PR action Session, a Repo and a pull request; a `pr_review` Session a Repo and a pull request; an `anonymous` Session
 * may have a branch; others none of these.
 */
function checkKindFields(input: NewSession): void {
  const hasRepo = input.repoId !== undefined;
  const hasBranch = input.branch !== undefined;
  const hasPr = input.prNumber !== undefined;
  const ok =
    input.kind === SessionKind.Repo
      ? input.prAction !== undefined
        ? hasRepo && hasPr && !hasBranch
        : hasRepo && hasBranch
      : input.kind === SessionKind.PrReview
        ? hasRepo && hasPr && !hasBranch
        : input.kind === SessionKind.Anonymous
          ? !hasRepo && !hasPr
          : !hasRepo && !hasBranch && !hasPr;
  if (!ok) throw validationFailed(`invalid fields for a ${input.kind} session`);
}

/**
 * A search of the Session list: the title; in the Archive also the branch and the Repo's name and folder, as Settings › Archive
 * lists them.
 */
function matching(q: string, archived: boolean): SQL {
  const title = sql`instr(lower(${sessions.title}), lower(${q})) > 0`;
  if (!archived) return title;
  return sql`(${title} or instr(lower(coalesce(${sessions.branch}, '')), lower(${q})) > 0 or ${sessions.repoId} in (select ${repos.id} from ${repos} where instr(lower(${repos.name}), lower(${q})) > 0 or instr(lower(${repos.path}), lower(${q})) > 0))`;
}
