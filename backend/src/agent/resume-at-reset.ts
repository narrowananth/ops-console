import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { type Agent, agentOf, RunOutcome, type RunResume } from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { AccountsService } from '../accounts/accounts.service';
import { CliProxyService } from '../accounts/cliproxy.service';
import { claudeAccounts, sessions, settings as settingRows } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { AgentRuntimeSettings } from './agent-runtime-settings';
import { RunRegistry } from './runs';
import { emitSessionUpdated, type SessionRow } from './sessions.service';

/** The agent the Session runs on: its run waits for an account of that agent. */
const agentOfRow = (row: SessionRow): Agent => row.agent ?? agentOf(row.model);

/** A switch of its own that Resume at reset once had; `agent_runtime.auto_resume_limited` replaced it. */
const OLD_SWITCH = 'resume_at_reset';
/** The Sessions waiting to resume at a reset, kept in settings so a restart keeps them. */
export const PENDING_RESUMES = 'pending_resumes';

const pendingSchema = z.record(
  z.string(),
  z.object({
    /** When the first used-up account has room again. */
    resets_at: z.string(),
    /** The run that ended: a new message or a dismiss since then cancels the resume. */
    run_started_at: z.string().nullable(),
    /** The account that frees up then; null when only the run's own limit said when. */
    account_id: z.string().nullable(),
  }),
);
type Pending = z.infer<typeof pendingSchema>;

/** When each Session's run last carried on by itself after a restart (epoch ms), kept so a restart loop stops. */
const RESTART_CONTINUATIONS = 'restart_continuations';
const continuationsSchema = z.record(z.string(), z.array(z.number()));
/** At most this many carry-ons after a restart per Session within the window. */
const CONTINUATIONS = 3;
const CONTINUATION_WINDOW_MS = 5 * 60_000;

/** A minute past the reset, so the window has turned over when the run starts. */
const RESUME_AFTER_MS = 60_000;
/** A resume this long past its reset is dropped: whatever the run was for has moved on. */
const STALE_MS = 24 * 3_600_000;
/** How often the daemon looks for a resume that is due. */
const TICK_MS = 30_000;

/**
 * Resume at reset: a run that ended because every account of its agent was used up starts again on its own once one
 * has room, as Play would. Through CLIProxy the console cannot see the resets, so nothing is armed.
 */
@Injectable()
export class ResumeAtReset implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('resume-at-reset');
  private timer: NodeJS.Timeout | undefined;
  /** Starts the Session's run again, as Play does; the runtime sets it. */
  private resume: ((sessionId: string) => Promise<void>) | null = null;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(CliProxyService) private readonly cliProxy: CliProxyService,
    @Inject(RunRegistry) private readonly runs: RunRegistry,
    @Inject(AgentRuntimeSettings) private readonly runtimeSettings: AgentRuntimeSettings,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    store.write((tx) => tx.delete(settingRows).where(eq(settingRows.key, OLD_SWITCH)).run());
    registry.register({ key: PENDING_RESUMES, schema: pendingSchema, default: {} });
    registry.register({ key: RESTART_CONTINUATIONS, schema: continuationsSchema, default: {} });
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  use(resume: (sessionId: string) => Promise<void>): void {
    this.resume = resume;
  }

  /**
   * The run of `row` ended with every account used up, its limit resetting at `row.runLimitResetsAt`. With Snooze until
   * the reset on, the Session is snoozed until a minute past it; with Auto-resume on, the run is armed to start then.
   */
  arm(row: SessionRow): void {
    if (this.cliProxy.enabled() || row.runLimitResetsAt === null) return;
    if (this.runtimeSettings.read().snooze_limited && Date.parse(row.runLimitResetsAt) > Date.now()) {
      const until = new Date(Date.parse(row.runLimitResetsAt) + RESUME_AFTER_MS).toISOString();
      this.store.write((tx, emit) => {
        const snoozed = tx
          .update(sessions)
          .set({ snoozedAt: new Date().toISOString(), snoozedUntil: until })
          .where(eq(sessions.id, row.id))
          .returning()
          .get();
        if (snoozed) emitSessionUpdated(emit, snoozed);
      });
    }
    if (!this.enabled()) return;
    const first = this.accounts.firstFree(new Date(), agentOfRow(row));
    const account_id = first !== null && first.at <= row.runLimitResetsAt ? first.accountId : null;
    this.write({
      ...this.pending(),
      [row.id]: { resets_at: row.runLimitResetsAt, run_started_at: row.runStartedAt, account_id },
    });
  }

  /**
   * Counts a carry-on after a restart for the Session; false once it had `CONTINUATIONS` within the window. Kept in
   * settings, since a daemon that keeps restarting would forget a count in memory.
   */
  mayContinue(sessionId: string, now = Date.now()): boolean {
    const all = this.settings.get(RESTART_CONTINUATIONS, continuationsSchema);
    const recent = (all[sessionId] ?? []).filter((at) => now - at < CONTINUATION_WINDOW_MS);
    if (recent.length >= CONTINUATIONS) return false;
    this.store.write((tx) => this.settings.set(tx, RESTART_CONTINUATIONS, { ...all, [sessionId]: [...recent, now] }));
    return true;
  }

  /** Don't resume: the Session's run stays ended. */
  cancel(sessionId: string): void {
    const { [sessionId]: _dropped, ...rest } = this.pending();
    this.write(rest);
  }

  /** What the tray says of the ended run of `row`: when it resumes, or that it will not through CLIProxy. */
  viewOf(row: SessionRow, running: boolean): RunResume | null {
    if (running || row.runOutcome !== RunOutcome.RateLimited) return null;
    if (this.cliProxy.enabled()) return { at: null, account: null };
    const entry = this.pending()[row.id];
    if (!entry || !this.enabled() || entry.run_started_at !== row.runStartedAt) return null;
    const account =
      entry.account_id === null
        ? undefined
        : this.store.db.select().from(claudeAccounts).where(eq(claudeAccounts.id, entry.account_id)).get();
    return {
      at: new Date(Date.parse(entry.resets_at) + RESUME_AFTER_MS).toISOString(),
      account: account ? (account.email ?? account.label) : null,
    };
  }

  /**
   * Starts each run whose resume is due at `now`. A run that moved on (a new message, a dismiss, a run going), one
   * overdue by a day, or one with the setting off is dropped. With every account still used up it waits for the next
   * reset, only ever a later one.
   */
  async tick(now = new Date()): Promise<void> {
    for (const [sessionId, entry] of Object.entries(this.pending())) {
      const resetsAt = Date.parse(entry.resets_at);
      if (now.getTime() < resetsAt + RESUME_AFTER_MS) continue;
      const row = this.store.db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
      const moved =
        !row ||
        row.runOutcome !== RunOutcome.RateLimited ||
        row.runStartedAt !== entry.run_started_at ||
        this.runs.get(sessionId) !== undefined;
      if (moved || !this.enabled() || this.cliProxy.enabled() || now.getTime() - resetsAt > STALE_MS) {
        this.cancel(sessionId);
        continue;
      }
      await this.accounts.liveCheck();
      if (this.accounts.roomAt(now, agentOfRow(row)) === null) {
        const next = this.accounts.firstFree(now, agentOfRow(row));
        if (next !== null && next.at > entry.resets_at) {
          this.write({ ...this.pending(), [sessionId]: { ...entry, resets_at: next.at, account_id: next.accountId } });
        } else this.cancel(sessionId);
        continue;
      }
      this.cancel(sessionId);
      await this.resume?.(sessionId).catch((error: unknown) => {
        this.logger.warn(
          `run of session ${sessionId} did not resume: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
  }

  /** Auto-resume, the operator's switch in Settings › Sessions › Usage limits. */
  private enabled(): boolean {
    return this.runtimeSettings.read().auto_resume_limited;
  }

  private pending(): Pending {
    return this.settings.get(PENDING_RESUMES, pendingSchema);
  }

  private write(pending: Pending): void {
    this.store.write((tx, emit) => {
      this.settings.set(tx, PENDING_RESUMES, pending);
      emit('settings.updated', { keys: [PENDING_RESUMES] });
    });
  }
}
