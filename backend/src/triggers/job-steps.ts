import { type JobPlaybook, type JobSkill, type JobStep, StepStatus } from '@ops-console/shared';
import { and, asc, eq } from 'drizzle-orm';
import { jobSteps } from '../db/schema';
import type { Store, Tx } from '../db/store';
import { parseCopiedSkill } from './triggers.service';

/** A Verification (its Report) or a Fix. */
export type JobRef = { kind: 'report' | 'fix'; id: string };

type StepRow = typeof jobSteps.$inferSelect;

const COLUMN = { report: jobSteps.reportId, fix: jobSteps.fixId } as const;

const toStep = (row: StepRow): JobStep => ({
  title: row.title,
  status: row.status,
  summary: row.summary,
  started_at: row.startedAt,
  finished_at: row.finishedAt,
});

/** The Playbook step rows of a job from before Trigger skills, in order. A Trigger skill's run keeps none. */
function rowsOf(db: Store['db'], job: JobRef): StepRow[] {
  return db.select().from(jobSteps).where(eq(COLUMN[job.kind], job.id)).orderBy(asc(jobSteps.position)).all();
}

/**
 * What a job followed, for its view: the Trigger skill it copied at its start, and for a job from before Trigger
 * skills, its Playbook with the step rows it kept. A job from before that ran again after the upgrade has both.
 */
export function jobView(
  db: Store['db'],
  kind: JobRef['kind'],
  job: { id: string; skill: string | null; playbookName: string | null },
): { skill: JobSkill | null; playbook: JobPlaybook | null } {
  const copied = parseCopiedSkill(job.skill);
  return {
    skill: copied ? { name: copied.name, source: copied.source, steps: [] } : null,
    playbook:
      job.playbookName === null
        ? null
        : { name: job.playbookName, steps: rowsOf(db, { kind, id: job.id }).map(toStep) },
  };
}

/** What the Playbook of a job from before Trigger skills finished, for the brief of its first Trigger skill run. */
export function finishedSteps(db: Store['db'], job: JobRef): string | null {
  const done = rowsOf(db, job).filter((row) => row.status === StepStatus.Done);
  if (done.length === 0) return null;
  const lines = done.map((row) => `- ${row.title}: ${row.summary ?? 'no summary'}`).join('\n');
  return `Before Trigger skills, this job's Playbook finished these steps:\n${lines}\nUse what they found.`;
}

/** A step a job from before Trigger skills left running when the daemon stopped fails as interrupted, as its job does. */
export function interruptSteps(tx: Tx, job: JobRef): void {
  tx.update(jobSteps)
    .set({ status: StepStatus.Failed, summary: 'interrupted', finishedAt: new Date().toISOString() })
    .where(and(eq(COLUMN[job.kind], job.id), eq(jobSteps.status, StepStatus.Running)))
    .run();
}
