import { Inject, Injectable } from '@nestjs/common';
import {
  ErrorCode,
  type JobPlaybook,
  type JobSkill,
  type JobStep,
  type Part,
  type RecordStepInput,
  type RunPurpose,
  StepStatus,
  TRIGGER_LIMITS,
  type Trigger,
} from '@ops-console/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { redact } from '../action-log/redact';
import { failedBecause, type JobRef, type RunSummary, type StepRecorder } from '../agent/runs';
import { AgentRuntime } from '../agent/runtime';
import { SKILL_PLUGIN } from '../agent/skill-plugin';
import { ApiError } from '../common/errors';
import { StartupRecovery } from '../common/recovery';
import { jobSteps } from '../db/schema';
import { type Emit, STORE, type Store, type Tx } from '../db/store';
import { triggerLines } from './trigger-lines';
import { type CopiedSkill, parseCopiedSkill, skillCopies } from './triggers.service';

type StepRow = typeof jobSteps.$inferSelect;

/** Why a job stopped when the operator cancelled it. */
export const CANCELLED = 'cancelled by the operator';

const SKIPPED_BY_OPERATOR = 'Skipped by the operator';
const SKIPPED_WHILE_RUNNING = 'Skipped by the operator while it ran';

/** A step left running when the agent recorded the next one, or when its run ended: the order rule keeps it from ending. */
const NO_OUTCOME = 'The agent went on without recording how this step ended.';

const ENDED: readonly StepStatus[] = [StepStatus.Done, StepStatus.Skipped, StepStatus.Failed];

const COLUMN = { report: jobSteps.reportId, fix: jobSteps.fixId } as const;
const KEY = { report: 'reportId', fix: 'fixId' } as const;

const jobKey = (job: JobRef) => `${job.kind}:${job.id}`;

/** A Playbook step of a job from before Trigger skills keeps its instructions; a Skill step has none. */
const isSkillStep = (row: StepRow) => row.instructions === null;

const sameStep = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' }) === 0;

const toStep = (row: StepRow): JobStep => ({
  title: row.title,
  status: row.status,
  summary: row.summary,
  started_at: row.startedAt,
  finished_at: row.finishedAt,
});

/** Every step row of the job, in order: its Playbook steps from before Trigger skills, then its Skill steps. */
function rowsOf(db: Store['db'], job: JobRef): StepRow[] {
  return db.select().from(jobSteps).where(eq(COLUMN[job.kind], job.id)).orderBy(asc(jobSteps.position)).all();
}

/** A job's Skill steps, in the order of their first record. */
const skillRows = (db: Store['db'], job: JobRef) => rowsOf(db, job).filter(isSkillStep);

/** How a job failed at a step: its number among the Skill steps, its title and why. */
const failedAt = (rows: StepRow[], row: StepRow, why: string) =>
  `Step ${rows.indexOf(row) + 1} · ${row.title} failed: ${why}`;

/**
 * The skill and the steps a job followed, for its view: `skill` from its copy and its Skill steps, `playbook` for a job
 * from before Trigger skills, with the Playbook steps it kept.
 */
export function jobView(
  db: Store['db'],
  kind: JobRef['kind'],
  job: { id: string; skill: string | null; playbookName: string | null },
): { skill: JobSkill | null; playbook: JobPlaybook | null } {
  const rows = rowsOf(db, { kind, id: job.id });
  const copied = parseCopiedSkill(job.skill);
  return {
    skill: copied
      ? { name: copied.name, source: copied.source, steps: rows.filter(isSkillStep).map(toStep) }
      : null,
    playbook:
      job.playbookName === null
        ? null
        : { name: job.playbookName, steps: rows.filter((row) => !isSkillStep(row)).map(toStep) },
  };
}

/** How a job runs its Trigger skill: where, with what the agent is told first, and what it copied at its start. */
export type StepRun = {
  job: JobRef;
  trigger: Trigger.Verify | Trigger.Fix;
  sessionId: string;
  /** The job's context, sent at the start of each run of its skill. */
  brief: string;
  skill: CopiedSkill;
  purpose: RunPurpose;
  cwd?: string;
  /** Starts a new agent conversation for the first run. */
  fresh?: boolean;
  /** False for a folder that holds code no one imported. */
  projectSettings?: boolean;
  onPart?: (part: Part) => void;
  /** True once the job is being cancelled: no further run starts. */
  halted?: () => boolean;
};

/**
 * A job's Skill steps: the agent records each through `record_step` as it follows the job's Trigger skill in one run.
 * A failed record stops the run; the operator's Retry and Skip start a new run from the right step.
 */
@Injectable()
export class JobSteps implements StepRecorder {
  /** The Session each job's skill run runs in, while it runs, so a failed record or Skip can stop it. */
  private readonly running = new Map<string, string>();
  /** Jobs whose running step the operator skipped: their run stops, and a new one starts after that step. */
  private readonly skipped = new Set<string>();

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(StartupRecovery) recovery: StartupRecovery,
  ) {
    runtime.setStepRecorder(this);
    recovery.register('job steps', () => this.recover());
  }

  rows(job: JobRef): StepRow[] {
    return rowsOf(this.store.db, job);
  }

  /**
   * The agent's `record_step`. The first record of a name adds a step after the others; a later one changes that step
   * while it is the newest and has not ended. A failed record stops the run at once.
   */
  record(job: JobRef, input: RecordStepInput): string {
    const summary = input.summary ? redact(input.summary).slice(0, TRIGGER_LIMITS.summary) : null;
    if (input.status !== StepStatus.Running && summary === null) {
      throw new ApiError(409, ErrorCode.InvalidState, `Not recorded: a ${input.status} step needs a summary.`);
    }
    const now = new Date().toISOString();
    const ended = input.status === StepStatus.Running ? null : now;
    this.store.write((tx, emit) => {
      const rows = skillRows(this.store.db, job);
      const newest = rows.at(-1);
      const found = rows.find((row) => sameStep(row.title, input.step));
      if (found && found !== newest) {
        throw new ApiError(
          409,
          ErrorCode.InvalidState,
          `Not recorded. Steps go in order: "${newest?.title}" came after "${found.title}".`,
        );
      }
      if (found && ENDED.includes(found.status)) {
        throw new ApiError(409, ErrorCode.InvalidState, `Not recorded: "${found.title}" already ended ${found.status}.`);
      }
      if (found) {
        const updated = tx
          .update(jobSteps)
          .set({ status: input.status, summary, startedAt: found.startedAt ?? now, finishedAt: ended })
          .where(eq(jobSteps.id, found.id))
          .returning()
          .get();
        if (updated) this.announce(emit, updated);
        return;
      }
      this.endLeftRunning(tx, emit, rows);
      const last = rowsOf(this.store.db, job).at(-1);
      const added = tx
        .insert(jobSteps)
        .values({
          id: crypto.randomUUID(),
          [KEY[job.kind]]: job.id,
          position: (last?.position ?? -1) + 1,
          title: input.step,
          status: input.status,
          summary,
          startedAt: now,
          finishedAt: ended,
        })
        .returning()
        .get();
      this.announce(emit, added);
    });
    if (input.status === StepStatus.Failed) {
      const sessionId = this.running.get(jobKey(job));
      if (sessionId !== undefined) this.runtime.stop(sessionId);
    }
    return 'Recorded.';
  }

  /**
   * Runs the job's Trigger skill from where the job stands, as many runs as the operator's Skips ask for. Resolves with
   * null once a run ended with no failed step, or with the failure message that stops the job.
   */
  async run(options: StepRun): Promise<string | null> {
    const { job } = options;
    const key = jobKey(job);
    let fresh = options.fresh === true;
    for (;;) {
      if (options.halted?.()) return CANCELLED;
      const prompt = `${options.brief}\n\n${this.startLine(job, options.skill)}`;
      let summary: RunSummary;
      this.running.set(key, options.sessionId);
      try {
        summary = await this.runtime.runFor(options.sessionId, prompt, options.onPart ?? null, {
          lines: triggerLines(options.trigger),
          skills: skillCopies(options.skill),
          steps: job,
          purpose: options.purpose,
          fresh,
          ...(options.cwd ? { cwd: options.cwd } : {}),
          ...(options.projectSettings === undefined ? {} : { projectSettings: options.projectSettings }),
        }).finished;
      } catch (error) {
        const failure = error instanceof Error ? error.message : 'the agent could not start';
        summary = { ok: false, stopped: false, text: '', failure };
      } finally {
        this.running.delete(key);
      }
      fresh = false;
      const rows = skillRows(this.store.db, job);
      const failed = rows.find((row) => row.status === StepStatus.Failed);
      if (failed) return failedAt(rows, failed, failed.summary ?? 'no reason given');
      if (this.skipped.delete(key)) continue;
      if (!summary.ok) {
        const why = failedBecause(summary);
        const cut = rows.find((row) => row.status === StepStatus.Running);
        if (!cut) return why;
        this.set(cut, StepStatus.Failed, why);
        return failedAt(rows, cut, why);
      }
      this.store.write((tx, emit) => this.endLeftRunning(tx, emit, rows));
      return null;
    }
  }

  /**
   * What the agent is told to do with the skill: follow it from its first step, or, after a Retry or a Skip, from the
   * step the job stands at, with the steps recorded so far.
   */
  private startLine(job: JobRef, skill: CopiedSkill): string {
    const follow = `Follow the "${SKILL_PLUGIN}:${skill.name}" skill: load it with the Skill tool, work through its steps in order, and record each step with the record_step tool as the skill says. End your turn after its last step; the console then asks for what it needs.`;
    const all = this.rows(job);
    const rows = all.filter(isSkillStep);
    const earlier = all.filter((row) => !isSkillStep(row) && row.status === StepStatus.Done);
    if (rows.length === 0) {
      if (earlier.length === 0) return follow;
      const done = earlier.map((row) => `- ${row.title}: ${row.summary ?? 'no summary'}`).join('\n');
      return `${follow}\n\nBefore Trigger skills, this job's Playbook finished these steps:\n${done}\nStart the skill at its first step, and use what they found.`;
    }
    const listed = rows
      .filter((row) => row.status !== StepStatus.Pending)
      .map((row, index) => `${index + 1}. ${row.title}: ${row.status}${row.summary ? `. ${row.summary}` : ''}`)
      .join('\n');
    const again = rows.findIndex((row) => row.status === StepStatus.Pending);
    const from =
      again === -1
        ? `Start at the step after step ${rows.length}, "${rows.at(-1)?.title}". When the skill has no step after it, end your turn.`
        : `Start at step ${again + 1}, "${rows[again]?.title}", and record it under that title.`;
    return `${follow}\n\nSteps already recorded for this job:\n${listed || '(none)'}\n${from} Do not record the steps above again.`;
  }

  /** The Skill step a failed job stopped on; none when it failed outside its steps. */
  failed(job: JobRef): StepRow | undefined {
    return skillRows(this.store.db, job).find((row) => row.status === StepStatus.Failed);
  }

  /**
   * Skip step N on the failed step: it reads skipped by the operator, its summary keeps why it failed, and the Retry
   * that follows starts a run at the step after it. Refused with `invalid_state` when no step failed.
   */
  skip(tx: Tx, emit: Emit, job: JobRef): void {
    const row = this.failed(job);
    if (!row) throw new ApiError(409, ErrorCode.InvalidState, 'No step failed, so there is no step to skip');
    const summary = `${SKIPPED_BY_OPERATOR}${row.summary ? `: ${row.summary}` : ''}`.slice(0, TRIGGER_LIMITS.summary);
    const updated = tx
      .update(jobSteps)
      .set({ status: StepStatus.Skipped, summary, finishedAt: new Date().toISOString() })
      .where(eq(jobSteps.id, row.id))
      .returning()
      .get();
    if (updated) this.announce(emit, updated);
  }

  /**
   * Skip step N on the running step: its run stops, the step reads skipped by the operator, and a new run starts at the
   * step after it. Refused with `invalid_state` when no step of the job is running, as while the closing turn runs.
   */
  skipRunning(job: JobRef): void {
    const key = jobKey(job);
    const row = skillRows(this.store.db, job).find((step) => step.status === StepStatus.Running);
    const sessionId = this.running.get(key);
    if (!row || sessionId === undefined) {
      throw new ApiError(409, ErrorCode.InvalidState, 'No step is running, so there is no step to skip');
    }
    this.set(row, StepStatus.Skipped, SKIPPED_WHILE_RUNNING);
    this.skipped.add(key);
    this.runtime.stop(sessionId);
  }

  /** Retry from step N: the failed step starts again, as pending, and the steps before it stay as they are. */
  reset(tx: Tx, emit: Emit, job: JobRef): void {
    const rows = tx
      .update(jobSteps)
      .set({ status: StepStatus.Pending, summary: null, startedAt: null, finishedAt: null })
      .where(
        and(
          eq(COLUMN[job.kind], job.id),
          isNull(jobSteps.instructions),
          inArray(jobSteps.status, [StepStatus.Failed, StepStatus.Running]),
        ),
      )
      .returning()
      .all();
    for (const row of rows) this.announce(emit, row);
  }

  /** Ends the steps still running: the agent went on past them. */
  private endLeftRunning(tx: Tx, emit: Emit, rows: StepRow[]): void {
    const now = new Date().toISOString();
    for (const row of rows.filter((step) => step.status === StepStatus.Running)) {
      const updated = tx
        .update(jobSteps)
        .set({ status: StepStatus.Done, summary: row.summary ?? NO_OUTCOME, finishedAt: now })
        .where(eq(jobSteps.id, row.id))
        .returning()
        .get();
      if (updated) this.announce(emit, updated);
    }
  }

  private set(row: StepRow, status: StepStatus, summary: string): void {
    this.store.write((tx, emit) => {
      const updated = tx
        .update(jobSteps)
        .set({ status, summary: redact(summary).slice(0, TRIGGER_LIMITS.summary), finishedAt: new Date().toISOString() })
        .where(eq(jobSteps.id, row.id))
        .returning()
        .get();
      if (updated) this.announce(emit, updated);
    });
  }

  private announce(emit: Emit, row: StepRow): void {
    emit('job_step.updated', {
      report_id: row.reportId,
      fix_id: row.fixId,
      position: row.position,
      title: row.title,
      status: row.status,
      summary: row.summary,
    });
  }

  /** A step running when the daemon stopped failed as interrupted, as its job did. */
  private recover(): void {
    this.store.write((tx, emit) => {
      const rows = tx
        .update(jobSteps)
        .set({ status: StepStatus.Failed, summary: 'interrupted', finishedAt: new Date().toISOString() })
        .where(eq(jobSteps.status, StepStatus.Running))
        .returning()
        .all();
      for (const row of rows) this.announce(emit, row);
    });
  }
}
