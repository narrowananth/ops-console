import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AlertActor,
  AlertEventKind,
  AlertStatus,
  branchList,
  ConnectorId,
  ErrorCode,
  FIX_STAGES,
  type Fix,
  FixStage,
  FixStatus,
  GitHost,
  PrState,
  RunPurpose,
  SessionKind,
  Severity,
  Trigger,
} from '@ops-console/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { redact } from '../action-log/redact';
import { failedBecause, type RunSummary, STOPPED } from '../agent/runs';
import { AgentRuntime } from '../agent/runtime';
import { parseAgentJson } from '../common/agent-json';
import { ApiError } from '../common/errors';
import { StartupRecovery } from '../common/recovery';
import { ConnectorsService } from '../connectors/connectors.service';
import { alerts, fixes, reports, repos, reviews, routes, services, sessions } from '../db/schema';
import { type Emit, STORE, type Store, type Tx } from '../db/store';
import { type CodeBase, cloneUrl, codeBaseStep, GIT, Git, GitFailed, parseRemote } from '../repos/git';
import { everyMinutes, Scheduler } from '../scheduler/scheduler';
import { finishedSteps, interruptSteps, jobView } from '../triggers/job-steps';
import { followSkill, triggerLines } from '../triggers/trigger-lines';
import { type CopiedSkill, parseCopiedSkill, skillCopies, TriggersService } from '../triggers/triggers.service';
import { AnonymousSessionsService } from '../workspace/anonymous-sessions.service';
import { PullRequestOpeningService } from '../workspace/pull-request-opening.service';
import { PullRequestsService } from '../workspace/pull-requests.service';
import { WorkspaceSessionsService } from '../workspace/workspace-sessions.service';
import { AlertSessions } from './alert-sessions';
import { AlertsService } from './alerts.service';
import { LOG_READERS, type LogReaders } from './log-reader';
import { logSourceRule } from './log-source-brief';
import { logSourceRoute } from './log-source-config';
import { type AlertRow, type FixRow, type ReportRow, type ReviewRow, type ServiceRow, toFix } from './mappers';
import { PROD_PARITY_ASK, recheck } from './prod-parity';

const ticketSchema = z.object({ key: z.string().min(1), url: z.string().min(1) });
const descriptionSchema = z.object({ description: z.string().trim().min(1) });
const okSchema = z.object({ ok: z.literal(true) });

const JSON_ONLY = 'Answer with one JSON block and nothing after it.';

/** What the PR stage's turn says about a Fix the work showed cannot go on. */
const CANNOT_GO_ON =
  'When your work showed this Fix cannot go on (an existing pull request already fixes it, or the tests still fail), commit nothing and answer in plain words with why, in place of the JSON.';

/** Why a Fix stopped when the operator cancelled it. */
const CANCELLED = 'cancelled by the operator';

/** A stage's failure: it names what went wrong; the Fix stays at that stage for a retry. */
class StageFailed extends Error {}

/** Where the PR stage reads, pushes and opens from. */
type PrPlace = { dir: string; repoId: string | null; remote: { host: GitHost; slug: string | null }; fallback: string };

type Context = {
  fix: FixRow;
  alert: AlertRow;
  service: ServiceRow;
  report: ReportRow;
  review: ReviewRow;
  sessionId: string;
  slug: string;
  /** What the Recheck found when this run of the Fix started: one line for the agent's brief. */
  recheckLine: string;
  /** Set until the Fix's first agent turn, which starts a new conversation in the checkout (Behavior 26). */
  fresh: boolean;
};

/** Why a Fix has no ticket when the Fix Trigger's Jira ticket setting is off. */
export const NO_TICKET_SETTING = "the Fix Trigger's Jira ticket setting is off";

@Injectable()
export class FixesService {
  private readonly logger = new Logger('monitor');
  private checking = false;
  /** Fixes being cancelled: their run starts no further stage or agent turn. */
  private readonly cancelling = new Set<string>();
  /** The run of each Fix going now, so Cancel can wait for it to end. */
  private readonly running = new Map<string, Promise<void>>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(AlertsService) private readonly alerts: AlertsService,
    @Inject(AlertSessions) private readonly sessions: AlertSessions,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(ConnectorsService) private readonly connectors: ConnectorsService,
    @Inject(WorkspaceSessionsService) private readonly workspace: WorkspaceSessionsService,
    @Inject(AnonymousSessionsService) private readonly anonymous: AnonymousSessionsService,
    @Inject(PullRequestsService) private readonly pulls: PullRequestsService,
    @Inject(PullRequestOpeningService) private readonly opening: PullRequestOpeningService,
    @Inject(GIT) private readonly git: Git,
    @Inject(TriggersService) private readonly triggers: TriggersService,
    @Inject(LOG_READERS) private readonly readers: LogReaders,
    @Inject(Scheduler) scheduler: Scheduler,
    @Inject(StartupRecovery) recovery: StartupRecovery,
  ) {
    recovery.register('monitor fixes', () => this.recover());
    scheduler.register({
      name: 'monitor-pr-watch',
      nextSlot: everyMinutes(5),
      run: () => this.checkPullRequests(),
      lastRunAt: () => null,
    });
    this.pulls.onRefreshed(() => void this.checkPullRequests());
  }

  get(id: string): Fix {
    return this.view(this.row(id));
  }

  view(row: FixRow): Fix {
    return toFix(row, jobView(this.store.db, 'fix', row));
  }

  /**
   * The Fix a confirmed Review starts, holding the copy of the Fix Trigger's skill, Helper skills, Branch and Jira
   * ticket setting as they are now (Behavior 13).
   */
  insert(tx: Tx, reviewId: string): FixRow {
    const copy = this.triggers.copyFor(Trigger.Fix);
    return tx
      .insert(fixes)
      .values({
        id: crypto.randomUUID(),
        reviewId,
        skill: JSON.stringify(copy.skill),
        branches: copy.branches,
        jiraTicket: copy.jiraTicket,
      })
      .returning()
      .get();
  }

  row(id: string): FixRow {
    const row = this.store.db.select().from(fixes).where(eq(fixes.id, id)).get();
    if (!row) throw new ApiError(404, ErrorCode.NotFound, 'no such Fix');
    return row;
  }

  /** Runs in the background from the first stage; `fix.advanced` reports each step. */
  begin(fixId: string): void {
    this.detach(fixId, true);
  }

  /** Runs a failed Fix again from the stage it failed at; at the Skill stage the run starts over. */
  retry(id: string): Fix {
    const fix = this.row(id);
    if (fix.status !== FixStatus.Failed) throw new ApiError(409, ErrorCode.InvalidState, `the Fix is ${fix.status}`);
    // A Fix that failed before its first agent turn still owes the new conversation (Behavior 26).
    const unstarted = fix.jiraKey === null && (fix.stage === FixStage.Ticket || fix.stage === FixStage.Branch);
    const row = this.store.write((tx, emit) => {
      const updated = tx
        .update(fixes)
        .set({ status: FixStatus.Running, errorMessage: null, startedAt: new Date().toISOString(), finishedAt: null })
        .where(eq(fixes.id, id))
        .returning()
        .get() as FixRow;
      this.announce(tx, emit, updated);
      return updated;
    });
    this.detach(id, unstarted);
    return this.view(row);
  }

  /** A run nobody awaits must not reject: a store closed by shutdown ends it, and recovery fails the Fix on the next start. */
  private detach(fixId: string, fresh: boolean): void {
    const going: Promise<void> = this.run(fixId, fresh)
      .catch((error) =>
        this.logger.warn(`fix ${fixId} stopped: ${error instanceof Error ? error.message : String(error)}`),
      )
      .finally(() => {
        if (this.running.get(fixId) === going) this.running.delete(fixId);
      });
    this.running.set(fixId, going);
  }

  /**
   * Cancels a running or failed Fix that has no pull request: stops its run, puts its uncommitted changes on the stash,
   * checks out the source branch, deletes the Fix branch, and takes the Alert back to `verified` for a new Review. The
   * Jira ticket, if any, is left as it is.
   */
  async cancel(id: string): Promise<Fix> {
    const fix = this.row(id);
    if (fix.prNumber !== null && fix.status !== FixStatus.Abandoned) {
      throw new ApiError(
        409,
        ErrorCode.InvalidState,
        'The Fix opened a pull request; close it on the Git host to abandon the Fix',
      );
    }
    if (fix.status !== FixStatus.Running && fix.status !== FixStatus.Failed) {
      throw new ApiError(409, ErrorCode.InvalidState, `the Fix is ${fix.status}`);
    }
    if (this.cancelling.has(id)) throw new ApiError(409, ErrorCode.InvalidState, 'The Fix is already being cancelled');
    const found = this.found(id);
    const place = await this.placeOf(fix, found.service);
    this.cancelling.add(id);
    try {
      await this.halt(fix);
      const branch = place ? await this.restore(this.row(id), place) : null;
      const row = this.store.write((tx, emit) => {
        const now = new Date().toISOString();
        const updated = tx
          .update(fixes)
          .set({ status: FixStatus.Abandoned, finishedAt: now })
          .where(eq(fixes.id, id))
          .returning()
          .get() as FixRow;
        if (branch && place?.sessionId) {
          tx.update(sessions).set({ branch }).where(eq(sessions.id, place.sessionId)).run();
        }
        tx.update(reviews).set({ undoneAt: now }).where(eq(reviews.id, fix.reviewId)).run();
        this.alerts.transition(
          tx,
          found.alert.id,
          AlertStatus.Verified,
          AlertEventKind.Abandoned,
          AlertActor.Operator,
          {
            cancelled: true,
          },
        );
        this.announce(tx, emit, updated);
        emit('alert.reviewed', { alert_id: found.alert.id, decision: 'undone' });
        return updated;
      });
      return this.view(row);
    } finally {
      this.cancelling.delete(id);
    }
  }

  /** Stops the Fix's agent run until its run ends; a turn that starts between two checks is stopped on the next. */
  private async halt(fix: FixRow): Promise<void> {
    for (;;) {
      const going = this.running.get(fix.id);
      if (!going) return;
      const sessionId = this.row(fix.id).sessionId;
      if (sessionId && this.runtime.busy(sessionId)) this.runtime.stop(sessionId);
      await Promise.race([going, new Promise((resolve) => setTimeout(resolve, 100))]);
    }
  }

  /**
   * Where the Fix's branch lives: the Session's clone, or the Session's own worktree of the Service's Repo. A worktree
   * has no branch checked out for the Repo's default branch, so going back to it is a detached HEAD.
   */
  private async placeOf(
    fix: FixRow,
    service: ServiceRow,
  ): Promise<{ dir: string; fallback: string; sessionId: string | null; detached: boolean } | null> {
    const session = fix.sessionId
      ? this.store.db.select().from(sessions).where(eq(sessions.id, fix.sessionId)).get()
      : undefined;
    if (session?.kind === SessionKind.Anonymous) {
      return { dir: this.anonymous.folder(session.id), fallback: 'main', sessionId: session.id, detached: false };
    }
    const source = this.sessions.sourceOf(service);
    if (source.kind !== 'repo') return null;
    return {
      dir: session ? await this.workspace.ensure(session) : source.repo.path,
      fallback: source.repo.defaultBranch,
      sessionId: session?.id ?? null,
      detached: session !== undefined,
    };
  }

  /** Back to the source branch with the Fix's work on the stash; the branch the checkout is on after. */
  private async restore(
    fix: FixRow,
    place: { dir: string; fallback: string; detached: boolean },
  ): Promise<string | null> {
    if (!fix.branch) return null;
    const listed = branchList(fix.branches ?? '');
    try {
      let current = await this.git.currentBranch(place.dir);
      if (current === fix.branch) {
        if (await this.git.isDirty(place.dir)) {
          await this.git.stash(place.dir, `ops-console: cancelled Fix ${fix.branch}`);
        }
        const fallback = (await this.git.defaultBranch(place.dir)) ?? place.fallback;
        const base = await this.git.codeBase(place.dir, listed.length > 0 ? listed : [place.fallback, fallback]);
        if (place.detached) await this.git.checkoutDetached(place.dir, base.ref);
        else await this.git.checkout(place.dir, base.branch, false);
        current = base.branch;
      }
      if ((await this.git.branches(place.dir)).some((candidate) => candidate.name === fix.branch)) {
        await this.git.deleteBranch(place.dir, fix.branch);
      }
      return current;
    } catch (error) {
      const message = error instanceof GitFailed && error.message ? error.message : 'git failed';
      throw new ApiError(
        502,
        ErrorCode.UpstreamFailed,
        `The Fix was stopped, but its branch was not undone: ${message}`,
      );
    }
  }

  private async run(fixId: string, fresh: boolean): Promise<void> {
    try {
      const context = await this.context(fixId, fresh);
      for (const stage of FIX_STAGES.slice(FIX_STAGES.indexOf(context.fix.stage))) {
        if (this.cancelling.has(fixId)) throw new StageFailed(CANCELLED);
        this.setStage(fixId, stage);
        await this.stage(stage, context);
      }
      this.finishFix(fixId);
    } catch (error) {
      const message = error instanceof StageFailed || error instanceof ApiError ? error.message : 'the Fix failed';
      if (!(error instanceof StageFailed || error instanceof ApiError)) {
        this.logger.error(`fix ${fixId} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      this.fail(fixId, message);
    }
  }

  private found(fixId: string) {
    const found = this.store.db
      .select({ fix: fixes, alert: alerts, report: reports, review: reviews, service: services })
      .from(fixes)
      .innerJoin(reviews, eq(reviews.id, fixes.reviewId))
      .innerJoin(reports, eq(reports.id, reviews.reportId))
      .innerJoin(alerts, eq(alerts.id, reports.alertId))
      .innerJoin(routes, eq(routes.id, alerts.routeId))
      .innerJoin(services, eq(services.id, routes.serviceId))
      .where(eq(fixes.id, fixId))
      .get();
    if (!found) throw new StageFailed('the Fix lost its Alert');
    return found;
  }

  private async context(fixId: string, fresh: boolean): Promise<Context> {
    const found = this.found(fixId);
    const sessionId = await this.sessions.ensure(found.alert, found.service);
    if (found.fix.sessionId !== sessionId) {
      this.store.write((tx) => tx.update(fixes).set({ sessionId }).where(eq(fixes.id, fixId)).run());
    }
    const { connector, sourceQuery } = found.alert;
    const checked = await recheck(this.readers[connector], connector, sourceQuery);
    return { ...found, sessionId, slug: found.report.slug ?? 'fix', recheckLine: checked.line, fresh };
  }

  private async stage(stage: FixStage, context: Context): Promise<void> {
    if (stage === FixStage.Ticket) return this.ticket(context);
    if (stage === FixStage.Branch) return this.branch(context);
    if (stage === FixStage.Steps) return this.followSkill(context);
    return this.pullRequest(context);
  }

  /**
   * One run of the Fix Trigger skill on the Fix branch. A Fix from before Trigger skills copies the skill now, and its
   * brief carries what its Playbook finished.
   */
  private async followSkill(context: Context): Promise<void> {
    if (context.fix.skill === null) {
      const { skill } = this.triggers.copyFor(Trigger.Fix);
      this.store.write((tx) =>
        tx
          .update(fixes)
          .set({ skill: JSON.stringify(skill) })
          .where(eq(fixes.id, context.fix.id))
          .run(),
      );
      context.fix = this.row(context.fix.id);
    }
    const skill = this.skillOf(context) as CopiedSkill;
    const earlier = finishedSteps(this.store.db, { kind: 'fix', id: context.fix.id });
    await this.turn(
      context,
      [
        `${this.brief(context)}\nWork on branch ${context.fix.branch}.`,
        earlier,
        `${followSkill(skill.name)} End your turn after its last step: the console then asks for the commit and the pull request's description.`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    );
  }

  /** The Trigger skill the Fix copied; null for a Fix from before Trigger skills that has not reached it. */
  private skillOf(context: Context): CopiedSkill | null {
    return parseCopiedSkill(context.fix.skill);
  }

  private brief(context: Context): string {
    const jira = context.fix.jiraKey ? `Jira: ${context.fix.jiraKey}. ` : '';
    const rule = logSourceRule(context.alert.connector, logSourceRoute(this.store.db, context.alert.connector));
    return `Fix for Alert "${context.alert.title}" on ${context.service.name}.
${jira}Root cause: ${context.report.rootCause}. Proposed fix: ${context.report.proposedFix}.
${context.recheckLine}\n${rule}`;
  }

  /** Jira is optional: with it the Fix makes a ticket and names the branch after its key. */
  private jiraUp(): boolean {
    try {
      this.connectors.require(ConnectorId.Jira);
      return true;
    } catch {
      return false;
    }
  }

  private takeFresh(context: Context): boolean {
    const fresh = context.fresh;
    context.fresh = false;
    return fresh;
  }

  /** One agent run in the Alert's Session, with the Fix Trigger's lines and the skills the Fix copied. */
  private async turn(context: Context, prompt: string): Promise<RunSummary> {
    if (this.cancelling.has(context.fix.id)) throw new StageFailed(CANCELLED);
    const skill = this.skillOf(context);
    let finished: Promise<RunSummary>;
    try {
      finished = this.runtime.runFor(context.sessionId, prompt, null, {
        lines: triggerLines(Trigger.Fix),
        skills: skill ? skillCopies(skill) : [],
        fresh: this.takeFresh(context),
        purpose: RunPurpose.Fix,
      }).finished;
    } catch (error) {
      throw new StageFailed(error instanceof Error ? error.message : 'the agent could not start');
    }
    const summary = await finished;
    if (!summary.ok) throw new StageFailed(failedBecause(summary));
    return summary;
  }

  /** One agent run whose answer must carry the stage's JSON. */
  private async ask<T extends z.ZodType>(context: Context, prompt: string, schema: T): Promise<z.infer<T>> {
    const parsed = parseAgentJson((await this.turn(context, prompt)).text, schema);
    if (!parsed) throw new StageFailed('the agent did not answer as asked');
    return parsed;
  }

  /**
   * The ticket exists after this stage, once: a retry finds the key and skips it (Behavior 22). With the Fix
   * Trigger's Jira ticket setting off (the default), Jira not connected, or the ticket not made, there is no ticket
   * and the branch is `fix/<slug>`; the Fix goes on, and keeps why. Only the operator's Stop fails the stage.
   */
  private async ticket(context: Context): Promise<void> {
    if (context.fix.jiraKey || context.fix.branch) return;
    if (!context.fix.jiraTicket) return this.noTicket(context, NO_TICKET_SETTING);
    if (!this.jiraUp()) return this.noTicket(context, null);
    try {
      await this.createTicket(context);
    } catch (error) {
      if (error instanceof StageFailed && (error.message === STOPPED || error.message === CANCELLED)) throw error;
      const reason = error instanceof Error && error.message ? error.message : 'Jira failed';
      this.logger.warn(`fix ${context.fix.id} goes on without a ticket: ${reason}`);
      this.noTicket(context, reason);
    }
  }

  private noTicket(context: Context, reason: string | null): void {
    const branch = `fix/${context.slug}`;
    this.store.write((tx, emit) => {
      const row = tx
        .update(fixes)
        .set({ branch, ticketSkipped: reason?.slice(0, 500) ?? null })
        .where(eq(fixes.id, context.fix.id))
        .returning()
        .get() as FixRow;
      this.announce(tx, emit, row);
    });
    context.fix = this.row(context.fix.id);
  }

  private async createTicket(context: Context): Promise<void> {
    const jira = (await this.connectors.get(ConnectorId.Jira)).config as {
      project_key: string;
      issue_types: { bug: string; improvement: string };
    };
    const kind = context.review.kind ?? 'bug';
    const issueType = jira.issue_types[kind];
    const priority = context.alert.severity === Severity.High ? 'High' : 'Medium';
    const created = await this.ask(
      context,
      `Create a Jira issue through the Atlassian MCP server. Project ${jira.project_key}, issue type "${issueType}", priority ${priority}, summary "${context.alert.title}". Put this Report in the description:

${context.report.markdown ?? context.report.rootCause}

Change nothing else. ${JSON_ONLY}

\`\`\`json
{ "key": "ABC-123", "url": "https://example.atlassian.net/browse/ABC-123" }
\`\`\``,
      ticketSchema,
    );
    const branch = `${created.key}-${context.slug}`;
    this.store.write((tx, emit) => {
      const row = tx
        .update(fixes)
        .set({ jiraKey: created.key, jiraUrl: created.url, branch })
        .where(eq(fixes.id, context.fix.id))
        .returning()
        .get() as FixRow;
      this.alerts.record(tx, context.alert.id, AlertEventKind.TicketCreated, AlertActor.Agent, {
        jira_key: created.key,
        jira_url: created.url,
      });
      this.announce(tx, emit, row);
    });
    context.fix = this.row(context.fix.id);
  }

  private async branch(context: Context): Promise<void> {
    const branch = context.fix.branch;
    if (!branch) throw new StageFailed('the Fix has no branch name');
    const session = this.store.db.select().from(sessions).where(eq(sessions.id, context.sessionId)).get();
    if (session?.kind === SessionKind.Anonymous) {
      const dir = this.anonymous.folder(context.sessionId);
      const exists = (await this.git.branches(dir)).some((candidate) => candidate.name === branch);
      const base = exists ? null : await this.base(context, dir, (await this.git.defaultBranch(dir)) ?? 'main');
      await this.anonymous.checkout(context.sessionId, branch, base?.sha);
      return;
    }
    const source = this.sessions.sourceOf(context.service);
    if (source.kind !== 'repo') throw new StageFailed('the Fix Session lost its Repo');
    const exists = (await this.git.branches(source.repo.path)).some((candidate) => candidate.name === branch);
    const base = exists ? null : await this.base(context, source.repo.path, source.repo.defaultBranch);
    await this.workspace.checkout(context.sessionId, branch, !exists, base?.sha);
  }

  /**
   * A new Fix branch starts from the newest commit of the first branch in the Fix Trigger's Branch that origin has,
   * the Repo's default branch when blank; the local branch stands in when origin cannot be reached.
   */
  private async base(context: Context, dir: string, fallback: string): Promise<CodeBase> {
    const listed = branchList(context.fix.branches ?? '');
    try {
      const base = await this.git.codeBase(dir, listed.length > 0 ? listed : [fallback]);
      this.logger.log(`fix ${context.fix.id} branches from ${codeBaseStep(base)}`);
      return base;
    } catch (error) {
      throw new StageFailed(error instanceof GitFailed && error.message ? error.message : 'git failed');
    }
  }

  /**
   * The console's commit turn, then the push and the pull request. A Fix branch with no commit beyond its base opens
   * no pull request: the Fix fails with what the agent said last, which names why it could not go on.
   */
  private async pullRequest(context: Context): Promise<void> {
    const key = context.fix.jiraKey;
    const prefix = key ? `${key}: ` : '';
    let fix = this.row(context.fix.id);
    if (fix.prNumber === null) {
      const branch = fix.branch;
      if (!branch) throw new StageFailed('the Fix has no branch name');
      const place = await this.prPlace(context);
      const summary = await this.turn(
        context,
        `${this.brief(context)}\n\nCommit the work${key ? ` with a message that starts with "${key}:"` : ''} on branch ${branch}. Do not push and do not open a pull request: the console does both. Write the pull request's description.\n\n${this.prMaterial(context, fix)}\n\n${CANNOT_GO_ON}\n\n${JSON_ONLY}\n\n\`\`\`json\n{ "description": "markdown" }\n\`\`\``,
      );
      const written = parseAgentJson(summary.text, descriptionSchema);
      const base = await this.base(context, place.dir, place.fallback);
      if ((await this.git.commitsAhead(place.dir, base.branch, branch)) === 0) {
        const said = summary.text.trim();
        throw new StageFailed(written === null && said ? redact(said) : `the agent made no commit on ${branch}`);
      }
      if (!written) throw new StageFailed('the agent did not answer as asked');
      const opened = await this.publish(
        context,
        place,
        base,
        branch,
        `${prefix}${context.alert.title}`,
        written.description,
      );
      fix = this.store.write(
        (tx) =>
          tx
            .update(fixes)
            .set({ prNumber: opened.number, prUrl: opened.url })
            .where(eq(fixes.id, fix.id))
            .returning()
            .get() as FixRow,
      );
    }
    if (key) {
      const jira = (await this.connectors.get(ConnectorId.Jira)).config as { in_review_status: string };
      await this.ask(
        context,
        `Move Jira issue ${key} to "${jira.in_review_status}" through the Atlassian MCP server and link ${fix.prUrl} on it. Change nothing else. ${JSON_ONLY}\n\n\`\`\`json\n{ "ok": true }\n\`\`\``,
        okSchema,
      );
    }
    this.store.write((tx, emit) => {
      this.alerts.transition(tx, context.alert.id, AlertStatus.PrOpen, AlertEventKind.PrOpened, AlertActor.Agent, {
        pr_number: fix.prNumber,
        pr_url: fix.prUrl,
      });
      this.announce(tx, emit, fix);
    });
  }

  /** Where the Fix branch is pushed from: the Session's clone, or the Session's worktree of the Service's Repo. */
  private async prPlace(context: Context): Promise<PrPlace> {
    const session = this.store.db.select().from(sessions).where(eq(sessions.id, context.sessionId)).get();
    if (session?.kind === SessionKind.Anonymous) {
      const dir = this.anonymous.folder(context.sessionId);
      return {
        dir,
        repoId: null,
        remote: parseRemote(await this.git.originUrl(dir)),
        fallback: (await this.git.defaultBranch(dir)) ?? 'main',
      };
    }
    const source = this.sessions.sourceOf(context.service);
    if (source.kind !== 'repo') throw new StageFailed('the Fix Session lost its Repo');
    return {
      dir: session ? await this.workspace.ensure(session) : source.repo.path,
      repoId: source.repo.id,
      remote: { host: source.repo.host, slug: source.repo.remoteSlug },
      fallback: source.repo.defaultBranch,
    };
  }

  /** The console pushes the Fix branch and opens its pull request; the agent only committed and wrote the text. */
  private async publish(context: Context, place: PrPlace, base: CodeBase, branch: string, title: string, body: string) {
    try {
      return await this.opening.publish({
        sessionId: context.sessionId,
        dir: place.dir,
        repoId: place.repoId,
        remote: place.remote,
        branch,
        base: base.branch,
        title,
        body,
      });
    } catch (error) {
      throw new StageFailed(error instanceof Error && error.message ? error.message : 'the pull request did not open');
    }
  }

  /** What the pull request's description is written from: the Report, what an older Playbook finished, the links. */
  private prMaterial(context: Context, fix: FixRow): string {
    const earlier = finishedSteps(this.store.db, { kind: 'fix', id: fix.id });
    const links = [
      fix.jiraUrl && `- Jira: ${fix.jiraUrl}`,
      `- Alert: "${context.alert.title}" on ${context.service.name}`,
    ];
    return `Write the description by the console's pull request description rule, in depth, from this material, from what you did in this Fix and from the diff of the branch. It covers the issue summary, the root cause, the implementation, the affected services, the testing evidence (what ran, what was mocked, what was not verified), regression considerations, the log evidence and related pull requests. End it with a "Prod parity" section of ${PROD_PARITY_ASK}; for Data and Dependencies, say what this Fix's tests mocked.

The Report:
${context.report.markdown ?? `Root cause: ${context.report.rootCause}. Proposed fix: ${context.report.proposedFix}.`}
${earlier ? `\n${earlier}\n` : ''}
Links:
${links.filter(Boolean).join('\n')}`;
  }

  private setStage(fixId: string, stage: FixStage): void {
    this.store.write((tx, emit) => {
      const current = tx.select().from(fixes).where(eq(fixes.id, fixId)).get() as FixRow;
      const row = tx.update(fixes).set({ stage }).where(eq(fixes.id, fixId)).returning().get() as FixRow;
      if (current.stage !== stage) {
        const alertId = this.alertOf(tx, fixId);
        this.alerts.record(tx, alertId, AlertEventKind.FixAdvanced, AlertActor.Agent, { stage });
      }
      this.announce(tx, emit, row);
    });
  }

  private finishFix(fixId: string): void {
    this.store.write((tx, emit) => {
      const row = tx
        .update(fixes)
        .set({ status: FixStatus.Done, finishedAt: new Date().toISOString() })
        .where(eq(fixes.id, fixId))
        .returning()
        .get() as FixRow;
      this.announce(tx, emit, row);
    });
  }

  private fail(fixId: string, message: string): void {
    this.store.write((tx, emit) => {
      const row = tx
        .update(fixes)
        .set({ status: FixStatus.Failed, errorMessage: message.slice(0, 500), finishedAt: new Date().toISOString() })
        .where(eq(fixes.id, fixId))
        .returning()
        .get();
      if (row) this.announce(tx, emit, row);
    });
  }

  private alertOf(tx: Tx, fixId: string): string {
    const found = tx
      .select({ id: reports.alertId })
      .from(fixes)
      .innerJoin(reviews, eq(reviews.id, fixes.reviewId))
      .innerJoin(reports, eq(reports.id, reviews.reportId))
      .where(eq(fixes.id, fixId))
      .get();
    return (found as { id: string }).id;
  }

  private announce(tx: Tx, emit: Emit, fix: FixRow): void {
    emit('fix.advanced', {
      fix_id: fix.id,
      alert_id: this.alertOf(tx, fix.id),
      stage: fix.stage,
      status: fix.status,
      jira_key: fix.jiraKey,
      pr_number: fix.prNumber,
    });
  }

  /** Reads the PR of every `pr_open` Fix: merged resolves the Alert, closed unmerged abandons the Fix (Behavior 24). */
  async checkPullRequests(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const open = this.store.db
        .select({ fix: fixes, alert: alerts, service: services, repo: repos })
        .from(fixes)
        .innerJoin(reviews, eq(reviews.id, fixes.reviewId))
        .innerJoin(reports, eq(reports.id, reviews.reportId))
        .innerJoin(alerts, eq(alerts.id, reports.alertId))
        .innerJoin(routes, eq(routes.id, alerts.routeId))
        .innerJoin(services, eq(services.id, routes.serviceId))
        .leftJoin(repos, eq(repos.id, services.repoId))
        .where(and(eq(alerts.status, AlertStatus.PrOpen), isNull(reviews.undoneAt)))
        .all();
      for (const { fix, alert, service, repo } of open) {
        // A Fix made in a clone has no Repo: its host and slug come from the Service's Git URL.
        const remote = repo
          ? { host: repo.host, slug: repo.remoteSlug }
          : parseRemote(service.repoUrl ? cloneUrl(service.repoUrl) : null);
        if (fix.prNumber === null || remote.slug === null || remote.host === GitHost.Local) continue;
        const adapter = this.pulls.adapterFor(remote.host);
        if (!adapter) continue;
        try {
          const { pr } = await adapter.get(remote.slug, fix.prNumber);
          if (pr.state === PrState.Merged) this.resolve(fix, alert);
          else if (pr.state === PrState.Closed) this.abandon(fix, alert);
        } catch (error) {
          this.logger.warn(
            `PR ${remote.slug}#${fix.prNumber} not read: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    } finally {
      this.checking = false;
    }
  }

  private resolve(fix: FixRow, alert: AlertRow): void {
    this.store.write((tx, emit) => {
      this.alerts.transition(
        tx,
        alert.id,
        AlertStatus.Resolved,
        AlertEventKind.Resolved,
        AlertActor.Operator,
        {
          pr_number: fix.prNumber,
        },
        { resolvedAt: new Date().toISOString() },
      );
      emit('alert.resolved', { alert_id: alert.id });
    });
  }

  private abandon(fix: FixRow, alert: AlertRow): void {
    const now = new Date().toISOString();
    this.store.write((tx, emit) => {
      const row = tx
        .update(fixes)
        .set({ status: FixStatus.Abandoned, finishedAt: now })
        .where(eq(fixes.id, fix.id))
        .returning()
        .get() as FixRow;
      tx.update(reviews).set({ undoneAt: now }).where(eq(reviews.id, fix.reviewId)).run();
      this.alerts.transition(tx, alert.id, AlertStatus.Verified, AlertEventKind.Abandoned, AlertActor.Operator, {
        pr_number: fix.prNumber,
      });
      this.announce(tx, emit, row);
      emit('alert.reviewed', { alert_id: alert.id, decision: 'undone' });
    });
  }

  /** Start-up recovery: a Fix left `running` failed at its stage (Behavior 26). */
  private recover(): void {
    for (const fix of this.store.db.select().from(fixes).where(eq(fixes.status, FixStatus.Running)).all()) {
      this.fail(fix.id, 'interrupted');
      this.store.write((tx) => interruptSteps(tx, { kind: 'fix', id: fix.id }));
    }
  }
}
