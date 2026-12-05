import type { AgentRun } from '@ops-console/shared';
import { useRunControls } from '../lib/queries';
import { Pill } from './run-controls';
import { clock } from './run-look';

/**
 * Resume at reset: when a run that ended with every account used up starts again, with Resume now (Play) and Don't
 * resume; or that it will not through CLIProxy, whose resets the console cannot see.
 */
export function ResumeLine({ run }: { run: AgentRun }) {
  const controls = useRunControls(run.session.id);
  if (!run.resume) return null;
  if (run.resume.at === null) {
    return (
      <span className="mt-0.5 block text-[11px] text-neutral-700">
        Does not resume on its own: CLIProxy picks the account, and its resets do not show here.
      </span>
    );
  }
  const failed = controls.resume.error ?? controls.cancelResume.error;
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-neutral-800">
      <span>
        Resumes at {clock(run.resume.at)} when {run.resume.account ?? 'an account'} frees up
      </span>
      <Pill className="py-0.5" disabled={controls.resume.isPending} onClick={() => controls.resume.mutate()}>
        Resume now
      </Pill>
      <Pill
        className="py-0.5"
        disabled={controls.cancelResume.isPending}
        onClick={() => controls.cancelResume.mutate()}
      >
        Don't resume
      </Pill>
      {failed && (
        <span role="alert" className="text-accent-700">
          {failed.message}
        </span>
      )}
    </span>
  );
}
