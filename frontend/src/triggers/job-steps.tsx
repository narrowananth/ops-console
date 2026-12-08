import type { AlertDetail, JobSkill, Trigger, TriggerView } from '@ops-console/shared';
import { Pathway, PathwayProgress, type PathwayState, type PathwayStep } from '../components/ui/pathway';
import { useTriggers } from '../lib/queries';
import { SourceTag } from './source-tag';

/** A Verification or a Fix: the Trigger skill it followed; null on a job from before Trigger skills. */
export type Job = { skill: JobSkill | null };

/** The job an Alert started last: its Fix, or its newest Report when that started later; null before either. */
export function lastJob({ latest_report: report, fix }: Pick<AlertDetail, 'latest_report' | 'fix'>): Job | null {
  if (fix && (!report || fix.started_at >= report.started_at)) return fix;
  return report;
}

/** A Trigger as the Triggers page reads it; undefined until the list is read. */
export function useTrigger(trigger: Trigger): TriggerView | undefined {
  return useTriggers().data?.data.find((row) => row.trigger === trigger);
}

/** "Followed <skill>" with its source tag; nothing for a job from before Trigger skills. */
export function Followed({ job }: { job: Job }) {
  if (!job.skill) return null;
  return (
    <span
      title="The Trigger skill this job followed. Its text was copied when the job started."
      className="inline-flex items-center gap-1.5 text-xs"
    >
      {/* The spaces keep the words apart for a screen reader; the gap lays them out. */}
      <span className="text-neutral-700">Followed</span> <b className="font-mono">{job.skill.name}</b>{' '}
      <SourceTag source={job.skill.source} />
    </span>
  );
}

/** A Verification's or an Agent Review's status as a path state; both say `running`, `ready` or `failed`. */
export const runState = (status: string): PathwayState =>
  status === 'ready' ? 'done' : status === 'failed' ? 'failed' : status === 'running' ? 'running' : 'pending';

/**
 * A whole job as a path under a progress bar: the agent's run of its Trigger skill, then the console's own closing
 * turn, which waits until the run is done.
 */
export function JobPath({
  job,
  status,
  closing,
}: {
  job: Job;
  status: string;
  /** The console's closing turn, such as "Write the Report". */
  closing: string;
}) {
  const state = runState(status);
  const steps: PathwayStep[] = [
    { key: 'skill', title: job.skill ? `Follow ${job.skill.name}` : 'Read the code', state },
    { key: 'closing', title: closing, state: state === 'done' ? 'done' : 'pending' },
  ];
  return (
    <div className="flex flex-col gap-3">
      {state !== 'done' && <PathwayProgress steps={steps} />}
      <Pathway label="Progress" steps={steps} />
    </div>
  );
}
