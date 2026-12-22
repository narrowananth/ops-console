import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  Agent,
  agentOf,
  IDLE_COMPACTION_MIN_TOKENS,
  IdleCompaction,
  RunOutcome,
  SessionState,
} from '@ops-console/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { AccountsService } from '../accounts/accounts.service';
import { ConsoleRelay } from '../accounts/console-relay';
import { accountEnv } from '../claude-cli/claude-cli';
import { sessions } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { AGENT_CONFIG, type AgentConfig } from './agent-config';
import { AgentRuntimeSettings } from './agent-runtime-settings';
import { CompactedCopies } from './compacted-copies';
import { RunRegistry } from './runs';
import { AgentRuntime } from './runtime';
import { SessionKinds } from './session-kinds';
import { type SessionRow, SessionsService } from './sessions.service';
import { Transcripts } from './transcripts';

/** Claude Code's prompt cache lives this long after the last request. */
export const PROMPT_CACHE_MS = 5 * 60_000;
/** Idle compaction runs this long before the cache expires (t3code). */
export const IDLE_LEAD_MS = 2 * 60_000;
/** How often idle Sessions are looked at. */
const TICK_MS = 30_000;
/** A compacted copy is prepared at this share of the compaction point. */
export const PREPARE_AT = 0.65;
/** A background compaction gives up after this long. */
const PREPARE_WAIT_MS = 20 * 60_000;

/** Whether the Session's conversation is Claude Code's own, on a Claude model. */
const onClaude = (row: SessionRow): boolean =>
  (row.agent ?? agentOf(row.model)) === Agent.Claude && (row.harness ?? Agent.Claude) === Agent.Claude;

/**
 * Idle and background compaction of Claude Code conversations (t3code's `IdleCompactionService` and
 * `BackgroundCompactionService`).
 *
 * Idle: a Session left idle after a run that ended done, its conversation over `IDLE_COMPACTION_MIN_TOKENS`, gets
 * `/compact` two minutes before its prompt cache expires, as if the operator sent it. Pinned work is not skipped; an
 * archived, settled or snoozed Session, one with a run or a queued message, and one already compacted since are.
 *
 * Background: after a run ends done with the conversation at 65% of its compaction point, a copy of the transcript is
 * compacted beside it. The next run starts on the copy once the conversation reaches 85% of the point, as long as the
 * Session's conversation is still the one the copy was made from and has not changed since.
 */
@Injectable()
export class Compaction implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('compaction');
  private timer: NodeJS.Timeout | undefined;
  /** The runs idle compaction already handled, by Session: its `run_finished_at`. */
  private readonly compacted = new Map<string, string>();
  private readonly preparing = new Set<string>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(AgentRuntimeSettings) private readonly settings: AgentRuntimeSettings,
    @Inject(Transcripts) private readonly transcripts: Transcripts,
    @Inject(SessionKinds) private readonly kinds: SessionKinds,
    @Inject(ConsoleRelay) private readonly relay: ConsoleRelay,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(CompactedCopies) private readonly copies: CompactedCopies,
  ) {
    runtime.afterRuns((row, done) => {
      if (done && this.settings.read().background_compaction) void this.prepare(row.id);
    });
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Idle compaction: sends `/compact` to each Session whose cache expires within the lead time. */
  async tick(now = Date.now()): Promise<string[]> {
    if (this.settings.read().idle_compaction !== IdleCompaction.BeforeCacheExpires) return [];
    const rows = this.store.db
      .select()
      .from(sessions)
      .where(
        and(
          eq(sessions.state, SessionState.Idle),
          eq(sessions.runOutcome, RunOutcome.Done),
          isNull(sessions.archivedAt),
          isNull(sessions.settledAt),
          isNull(sessions.snoozedUntil),
        ),
      )
      .all();
    const started: string[] = [];
    for (const row of rows) {
      if (!onClaude(row) || row.runFinishedAt === null || this.runs.get(row.id)) continue;
      if (this.compacted.get(row.id) === row.runFinishedAt) continue;
      if ((this.sessions.contextOf(row, Agent.Claude) ?? 0) < IDLE_COMPACTION_MIN_TOKENS) continue;
      if (this.sessions.queuedOf([row.id]).get(row.id)?.length) continue;
      const expires = Date.parse(row.runFinishedAt) + PROMPT_CACHE_MS;
      if (now < expires - IDLE_LEAD_MS || now >= expires) continue;
      this.compacted.set(row.id, row.runFinishedAt);
      try {
        this.runtime.send(row.id, '/compact');
        started.push(row.id);
      } catch (error) {
        this.logger.debug(
          `idle compaction of ${row.id} did not start: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
    return started;
  }

  /** Background compaction: prepares a compacted copy of the Session's conversation when it is due. */
  async prepare(sessionId: string): Promise<boolean> {
    if (this.preparing.has(sessionId)) return false;
    const row = this.sessions.get(sessionId);
    if (!onClaude(row) || row.sdkSessionId === null || row.accountId === null) return false;
    const context = this.sessions.contextOf(row, Agent.Claude) ?? 0;
    if (context < PREPARE_AT * this.copies.threshold(row)) return false;
    const kind = this.kinds.get(row.kind);
    if (!kind) return false;
    this.preparing.add(sessionId);
    try {
      const configDir = this.relay.runDir(row.accountId);
      const workingDir = kind.workingDir(row);
      const source = row.sdkSessionId;
      const at = await this.transcripts.lastEntry(source, configDir);
      const copy = await this.transcripts.duplicate(source, workingDir, configDir);
      if (copy === null || at === null) return false;
      const account = this.accounts.get(row.accountId);
      const env = accountEnv(configDir, await this.accounts.envFor(account));
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), PREPARE_WAIT_MS);
      try {
        const prompt = (async function* (): AsyncGenerator<SDKUserMessage> {
          yield {
            type: 'user',
            message: { role: 'user', content: '/compact' },
            parent_tool_use_id: null,
          } as SDKUserMessage;
        })();
        let ok = false;
        for await (const message of this.config.sdk.query(prompt, {
          cwd: workingDir,
          env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => !!entry[1])),
          resume: copy,
          model: row.model,
          settingSources: ['user'],
          allowedTools: [],
          abortController: abort,
        })) {
          if (message.type === 'result') ok = message.subtype === 'success';
        }
        if (!ok) return false;
      } finally {
        clearTimeout(timer);
      }
      // The conversation moved on while the copy was made: the copy is of no use.
      const now = this.sessions.get(sessionId);
      if (now.sdkSessionId !== source || (await this.transcripts.lastEntry(source, configDir)) !== at) return false;
      this.sessions.write(sessionId, { preparedFrom: `${source}|${at}`, preparedCopy: copy });
      // A spare process started on the source would skip the copy: the next run starts its own.
      this.runtime.dropSpares(sessionId);
      return true;
    } catch (error) {
      this.logger.debug(
        `background compaction of ${sessionId} failed: ${error instanceof Error ? error.message : error}`,
      );
      return false;
    } finally {
      this.preparing.delete(sessionId);
    }
  }
}
