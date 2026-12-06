import {
  type JobPlaybook,
  type JobSkill,
  type JobStep,
  StepStatus,
  type Trigger,
  type TriggerView,
} from '@ops-console/shared';
import { Button, Spinner } from '../components/ui/button';
import { Elapsed } from '../components/ui/elapsed';
import { Pathway, PathwayProgress, type PathwayState, type PathwayStep } from '../components/ui/pathway';
import { useTriggers } from '../lib/queries';
import { SourceTag } from './source-tag';

/** A Verification or a Fix: the Trigger skill it followed, or the Playbook of a job from before Trigger skills. */
export type Job = { skill: JobSkill | null; playbook: JobPlaybook | null };

/** The job's step rows: the Skill steps the agent recorded, or the rows a job from before kept. */
export const jobRows = (job: Job): JobStep[] => job.skill?.steps ?? job.playbook?.steps ?? [];

/** A Trigger as the Triggers page reads it; undefined until the list is read. */
export function useTrigger(trigger: Trigger): TriggerView | undefined {
  return useTriggers().data?.data.find((row) => row.trigger === trigger);
}

/** "Followed <skill>" with its source tag; a job from before Trigger skills names its Playbook. */
export function Followed({ job }: { job: Job }) {
  if (job.skill) {
    return (
      <span
        title="The Trigger skill this job follows. Its text was copied when the job started."
        className="inline-flex items-center gap-1.5 text-xs"
      >
        <span className="text-neutral-700">Followed</span>
        <b className="font-mono">{job.skill.name}</b>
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
export function stepTally(steps: JobStep[]): string {
  const counts = new Map<StepStatus, number>();
  for (const step of steps) counts.set(step.status, (counts.get(step.status) ?? 0) + 1);
  return [...counts].map(([status, count]) => `${count} ${status}`).join(', ');
}

/** 1-based number of the step that failed, if one did. */
export function failedStep(job: Job | null): number | null {
  const index = job ? jobRows(job).findIndex((step) => step.status === StepStatus.Failed) : -1;
  return index === -1 ? null : index + 1;
}

/** A job's step rows as a path, each with its status and the agent's summary. */
export function JobSteps({ steps }: { steps: JobStep[] }) {
  return <Pathway label="Skill steps" steps={stepPath(steps)} />;
}

const stepPath = (steps: JobStep[], skip: RunningSkip = null): PathwayStep[] =>
  steps.map((step, index) => ({
    // A row keeps its place once recorded: the position is its identity.
    key: String(index),
    title: step.title,
    state: STATE[step.status],
    // A skipped step that never ran has no time.
    aside: step.started_at ? (
      <Elapsed from={step.started_at} to={step.finished_at} running={step.status === StepStatus.Running} />
    ) : undefined,
    children:
      skip && step.status === StepStatus.Running ? (
        <span className="flex flex-col items-start gap-1.5">
          {step.summary && <span>{step.summary}</span>}
          <SkipStep
            step={index + 1}
            running
            pending={skip.isPending}
            disabled={skip.isPending}
            onSkip={() => skip.mutate()}
          />
          {skip.error && (
            <span role="alert" className="text-xs text-accent-700">
              {skip.error.message}
            </span>
          )}
        </span>
      ) : step.summary ? (
        <span>{step.summary}</span>
      ) : undefined,
  }));

/** A Verification's or an Agent Review's status as a path state; both say `running`, `ready` or `failed`. */
export const runState = (status: string): PathwayState =>
  status === 'ready' ? 'done' : status === 'failed' ? 'failed' : status === 'running' ? 'running' : 'pending';

/**
 * A whole job as a path under a progress bar: the steps the agent recorded so far, then the console's own closing
 * turn. Steps are not known before the agent records them, so the closing turn reads to do until the job is done.
 */
export function JobPath({
  job,
  status,
  closing,
  skip = null,
}: {
  job: Job;
  status: string;
  /** The console's closing turn, such as "Write the Report". */
  closing: string;
  /** Skip step on the running step. */
  skip?: RunningSkip;
}) {
  const state = runState(status);
  const rows = jobRows(job);
  const steps = stepPath(rows, state === 'running' ? skip : null);
  const last: PathwayState =
    state === 'done'
      ? 'done'
      : state === 'failed' && rows.every((step) => step.status !== StepStatus.Failed)
        ? 'failed'
        : 'pending';
  steps.push({ key: 'closing', title: closing, state: last });
  return (
    <div className="flex flex-col gap-3">
      {state !== 'done' && <PathwayProgress steps={steps} />}
      {rows.length === 0 && (
        <p className="m-0 text-xs text-neutral-700">
          {state === 'running' ? 'No steps recorded yet. Each one shows here as the agent records it.' : 'No steps recorded'}
        </p>
      )}
      <Pathway label="Skill steps" steps={steps} />
    </div>
  );
}

/**
 * Passes over a step: a failed one, or the running one, whose run stops. It reads skipped by the operator, and the
 * job goes on from the next one. `small` matches the small Retry beside it; without it, the full-size one.
 */
export function SkipStep({
  step,
  disabled,
  onSkip,
  running = false,
  pending = false,
  small = true,
}: {
  step: number;
  disabled: boolean;
  onSkip: () => void;
  running?: boolean;
  pending?: boolean;
  small?: boolean;
}) {
  return (
    <Button
      className={small ? 'px-2.5 py-1 text-xs' : undefined}
      title={
        running
          ? `Stop step ${step} where it is, mark it skipped and go on from the next one.`
          : `Mark step ${step} skipped and go on from the next one. That step does not run again.`
      }
      disabled={disabled}
      onClick={onSkip}
    >
      {pending && <Spinner />}
      Skip step {step}
    </Button>
  );
}

/** Skip step on a job's running step; null when nothing can skip it. */
export type RunningSkip = { isPending: boolean; error: Error | null; mutate: () => void } | null;
