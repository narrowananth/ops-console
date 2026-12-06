import {
  type AlertDetail,
  type JobPlaybook,
  type JobSkill,
  type JobStep,
  StepStatus,
  type Trigger,
  type TriggerView,
} from '@ops-console/shared';
import { Elapsed } from '../components/ui/elapsed';
import { Pathway, PathwayProgress, type PathwayState, type PathwayStep } from '../components/ui/pathway';
import { useTriggers } from '../lib/queries';
import { SourceTag } from './source-tag';

/** A Verification or a Fix: the Trigger skill it followed, or the Playbook of a job from before Trigger skills. */
export type Job = { skill: Pick<JobSkill, 'name' | 'source'> | null; playbook: JobPlaybook | null };

/** The job an Alert started last: its Fix, or its newest Report when that started later; null before either. */
export function lastJob({ latest_report: report, fix }: Pick<AlertDetail, 'latest_report' | 'fix'>): Job | null {
  if (fix && (!report || fix.started_at >= report.started_at)) return fix;
  return report;
}

/** A Trigger as the Triggers page reads it; undefined until the list is read. */
export function useTrigger(trigger: Trigger): TriggerView | undefined {
  return useTriggers().data?.data.find((row) => row.trigger === trigger);
}

/** "Followed <skill>" with its source tag; a job from before Trigger skills names its Playbook. */
export function Followed({ job }: { job: Job }) {
  if (job.skill) {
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
  if (job.playbook) {
    return (
      <span title="This job ran before Trigger skills, on this Playbook." className="text-xs text-neutral-700">
        Playbook: {job.playbook.name}
      </span>
    );
  }
  return null;
}

const STATE: Record<StepStatus, PathwayState> = {
  [StepStatus.Pending]: 'pending',
  [StepStatus.Running]: 'running',
  [StepStatus.Done]: 'done',
  [StepStatus.Skipped]: 'skipped',
  [StepStatus.Failed]: 'failed',
};

/** "5 done, 1 skipped". */
function stepTally(steps: JobStep[]): string {
  const counts = new Map<StepStatus, number>();
  for (const step of steps) counts.set(step.status, (counts.get(step.status) ?? 0) + 1);
  return [...counts].map(([status, count]) => `${count} ${status}`).join(', ');
}

/**
 * The step rows a job from before Trigger skills kept. A job that followed a Trigger skill has none: it runs as one, and
 * its Session holds every turn.
 */
export const playbookRows = (job: Job): JobStep[] => (job.skill ? [] : (job.playbook?.steps ?? []));

/** A job's Playbook step rows, folded and read only; nothing for a job that followed a Trigger skill. */
export function PlaybookSteps({ job }: { job: Job }) {
  const steps = playbookRows(job);
  if (steps.length === 0) return null;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-neutral-700">Playbook steps · {stepTally(steps)}</summary>
      <div className="mt-2">
        <Pathway
          label="Playbook steps"
          steps={steps.map((step, index) => ({
            // The rows never change: the position is their identity.
            key: String(index),
            title: step.title,
            state: STATE[step.status],
            // A skipped step that never ran has no time.
            aside: step.started_at ? (
              <Elapsed from={step.started_at} to={step.finished_at} running={false} />
            ) : undefined,
            children: step.summary ? <span>{step.summary}</span> : undefined,
          }))}
        />
      </div>
    </details>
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
