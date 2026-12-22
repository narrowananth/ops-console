import { Inject, Injectable } from '@nestjs/common';
import {
  AccessMode,
  ActionActor,
  ActionKind,
  ActionOutcome,
  type CreateDelegation,
  type Delegation,
  ENVIRONMENT_TOOL_CONCURRENCY,
  type EnvironmentSession,
  EnvironmentTool,
  type EnvironmentToolCall,
  ErrorCode,
  lowerAccess,
  type Message,
  Scope,
  SessionKind,
  SessionState,
  WRITE_ENVIRONMENT_TOOLS,
} from '@ops-console/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { AgentRuntime } from '../agent/runtime';
import { SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { linkDelegations, repos, sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import type { Principal } from '../remote/principal';
import { matchRepos, type RepoFacts } from '../workspace/repo-join.service';
import { EnvironmentIdentity } from './environment-identity';

/** A reply cut to this many characters in what the Environment tools return. */
const REPLY_CHARS = 4000;
/** `read_session` with no limit gives this many replies. */
const DEFAULT_REPLIES = 3;

/** The Access mode a forwarded call may run at: its header's, which no Session here exceeds. */
export function accessLimitOf(header: string | string[] | undefined): AccessMode {
  const value = Array.isArray(header) ? header[0] : header;
  // A call with no header comes from an older console or a script: it gets the most careful mode.
  return z
    .enum(AccessMode)
    .catch(AccessMode.Supervised)
    .parse(value ?? AccessMode.Supervised);
}

/** The text of a message: its text parts, joined. */
export function messageText(message: Message): string {
  return message.parts
    .flatMap((part) =>
      part.kind === 'text' ? [part.text] : part.kind === 'code' ? [`\`\`\`\n${part.text}\n\`\`\``] : [],
    )
    .join('\n')
    .trim();
}

/**
 * What this console does for another that linked to it: starts a Delegated task's Session, answers the Environment
 * tools its agent forwards, and tells it what it is. A Link that holds fewer than every Scope changes only the Sessions
 * it started here (Linked-environment fencing); a forwarded call never runs above the calling Session's Access mode.
 */
@Injectable()
export class EnvironmentHost {
  private readonly inFlight = new Map<string, number>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(ActionLogService) private readonly actions: ActionLogService,
    @Inject(EnvironmentIdentity) private readonly identity: EnvironmentIdentity,
  ) {}

  /** Starts a Session in one of this console's Repos with the task another console's agent delegated. */
  delegate(principal: Principal, input: CreateDelegation, limit: AccessMode): Delegation {
    const repo = this.repoOf(input.repo);
    const defaults = this.sessions.defaultsFor(repo.id);
    const access = lowerAccess(defaults.access_mode, limit);
    const session = this.sessions.create({
      kind: SessionKind.Repo,
      repoId: repo.id,
      branch: repo.defaultBranch,
      access_mode: access,
    });
    if (principal.kind === 'device') {
      const deviceId = principal.device.id;
      this.store.write((tx) => tx.insert(linkDelegations).values({ sessionId: session.id, deviceId }).run());
    }
    const note = `This task was delegated from the Session "${input.from.session}" on ${input.from.environment}. Its agent follows this Session from there and reads your replies: end with a short summary of what you did and where it is (branch, commit, pull request). Ask the operator here when you need a decision.`;
    try {
      this.runtime.send(session.id, `${input.task}\n\n${note}`);
    } catch (error) {
      const why = error instanceof Error ? error.message : 'the run did not start';
      this.sessions.setFailure(session.id, why);
      this.sessions.write(session.id, { state: SessionState.Failed });
    }
    this.log(principal, `delegate to ${repo.name} at ${access}`, repo.name);
    return { session_id: session.id, repo: repo.name, access_mode: access };
  }

  /** Runs one Environment tool for another console's agent. */
  async call(
    principal: Principal,
    tool: EnvironmentTool,
    input: EnvironmentToolCall,
    limit: AccessMode,
  ): Promise<unknown> {
    const key = principal.kind === 'device' ? principal.device.id : 'loopback';
    const running = this.inFlight.get(key) ?? 0;
    if (running >= ENVIRONMENT_TOOL_CONCURRENCY) {
      throw new ApiError(
        429,
        ErrorCode.RateLimited,
        `${ENVIRONMENT_TOOL_CONCURRENCY} calls from that link already run here; try again in a moment`,
      );
    }
    this.inFlight.set(key, running + 1);
    try {
      return await this.run(principal, tool, input, limit);
    } finally {
      this.inFlight.set(key, (this.inFlight.get(key) ?? 1) - 1);
    }
  }

  private async run(principal: Principal, tool: EnvironmentTool, input: EnvironmentToolCall, limit: AccessMode) {
    if (WRITE_ENVIRONMENT_TOOLS.includes(tool) && input.session_id !== undefined)
      this.fence(principal, input.session_id);
    switch (tool) {
      case EnvironmentTool.ReadEnvironment: {
        const environment = await this.identity.describe();
        const running = this.sessions.runRows().filter((row) => row.state === SessionState.Working).length;
        return { ...environment, running_sessions: running };
      }
      case EnvironmentTool.ListRepos:
        return this.store.db
          .select()
          .from(repos)
          .where(isNull(repos.removedAt))
          .all()
          .map((row) => ({ name: row.name, path: row.path, remote: row.remoteSlug }));
      case EnvironmentTool.ListSessions: {
        const rows = this.store.db.select().from(sessions).orderBy(desc(sessions.lastActiveAt)).limit(50).all();
        const own = this.fenced(principal) ? this.ownSessions(principal) : null;
        return Promise.all(
          rows
            .filter((row) => row.sideChatOf === null && (own === null || own.has(row.id)))
            .slice(0, 30)
            .map((row) => this.sessionView(row.id, 0)),
        );
      }
      case EnvironmentTool.ReadSession: {
        const id = this.needSession(input);
        if (this.fenced(principal)) this.fence(principal, id);
        return this.sessionView(id, input.limit ?? DEFAULT_REPLIES);
      }
      case EnvironmentTool.SendMessage: {
        const id = this.needSession(input);
        if (input.text === undefined) throw new ApiError(400, ErrorCode.ValidationFailed, 'send_message needs text');
        const row = this.sessions.get(id);
        if (row.accessMode !== lowerAccess(row.accessMode, limit)) {
          // The calling Session may not drive one that runs with more access than it has.
          throw new ApiError(
            403,
            ErrorCode.AccessAboveLimit,
            `That Session runs in ${row.accessMode}, above the calling Session's ${limit}`,
          );
        }
        if (this.runtime.busy(id)) this.runtime.queue(id, input.text);
        else this.runtime.send(id, input.text);
        this.log(principal, `send_message to ${row.title}`, row.title);
        return { sent: true };
      }
      case EnvironmentTool.StopSession: {
        const id = this.needSession(input);
        this.runtime.stop(id);
        this.log(principal, `stop_session ${this.sessions.get(id).title}`, id);
        return { stopped: true };
      }
    }
  }

  /** What another console's agent sees of a Session: its state, newest replies and any question it waits on. */
  async sessionView(id: string, replies: number): Promise<EnvironmentSession> {
    const row = this.sessions.get(id);
    const messages = replies > 0 ? await this.runtime.messages(id) : [];
    const agent = messages.filter((message) => message.role === 'agent' && message.status !== 'streaming');
    const question =
      this.runtime
        .questions(id)[0]
        ?.questions.map((one) => one.text)
        .join('\n') ?? null;
    const repo = row.repoId === null ? null : this.store.db.select().from(repos).where(eq(repos.id, row.repoId)).get();
    return {
      id: row.id,
      title: row.title,
      state: row.state,
      repo: repo?.name ?? null,
      access_mode: row.accessMode,
      replied: agent.length > 0 || row.runOutcome !== null,
      replies: (replies > 0 ? agent.slice(-replies) : []).map((message) => messageText(message).slice(0, REPLY_CHARS)),
      question: question || null,
      last_active_at: row.lastActiveAt,
    };
  }

  /** The Repo a delegation or a handoff names: by its name, path or Git URL, exactly one. */
  repoOf(query: string): RepoFacts {
    const rows = this.store.db.select().from(repos).where(isNull(repos.removedAt)).all();
    const found = matchRepos(query, rows);
    if (found.length === 0) {
      const names = rows.map((row) => row.name).join(', ') || 'none';
      throw new ApiError(404, ErrorCode.NotFound, `No Repo here matches "${query}". Repos here: ${names}`);
    }
    if (found.length > 1) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        `"${query}" matches ${found.length} Repos here: ${found.map((row) => `${row.name} (${row.path})`).join(', ')}`,
      );
    }
    return found[0] as RepoFacts;
  }

  /** A Link below every Scope: it changes only what it started here. */
  private fenced(principal: Principal): boolean {
    return (
      principal.kind === 'device' && !Object.values(Scope).every((scope) => principal.device.scopes.includes(scope))
    );
  }

  private ownSessions(principal: Principal): Set<string> {
    if (principal.kind !== 'device') return new Set();
    const rows = this.store.db
      .select({ id: linkDelegations.sessionId })
      .from(linkDelegations)
      .where(eq(linkDelegations.deviceId, principal.device.id))
      .all();
    return new Set(rows.map((row) => row.id));
  }

  private fence(principal: Principal, sessionId: string): void {
    this.sessions.get(sessionId);
    if (!this.fenced(principal) || principal.kind !== 'device') return;
    const own = this.store.db
      .select()
      .from(linkDelegations)
      .where(and(eq(linkDelegations.sessionId, sessionId), eq(linkDelegations.deviceId, principal.device.id)))
      .get();
    if (!own) {
      throw new ApiError(
        403,
        ErrorCode.ScopeMissing,
        'This link reaches only the Sessions it started here. Link with every Scope to reach the others.',
      );
    }
  }

  private needSession(input: EnvironmentToolCall): string {
    if (input.session_id === undefined) throw new ApiError(400, ErrorCode.ValidationFailed, 'Give session_id');
    return input.session_id;
  }

  private log(principal: Principal, command: string, target: string): void {
    const action = this.actions.start({
      sessionId: null,
      kind: ActionKind.Query,
      target,
      command: `${principal.kind === 'device' ? principal.device.name : 'linked console'}: ${command}`,
      actor: ActionActor.Agent,
    });
    this.actions.finish(action, ActionOutcome.Ok);
  }
}
