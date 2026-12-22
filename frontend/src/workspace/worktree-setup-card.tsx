import { WorktreeSetupState } from '@ops-console/shared';
import { useState } from 'react';
import { Button, Spinner } from '../components/ui/button';
import { Elapsed } from '../components/ui/elapsed';
import { CloseIcon } from '../components/ui/icons';
import { useCancelWorktreeSetup, useWorktreeSetup } from '../lib/git-queries';

const HEADLINE: Record<WorktreeSetupState, string> = {
  [WorktreeSetupState.Making]: 'Making the worktree',
  [WorktreeSetupState.Setup]: 'Running the Setup script',
  [WorktreeSetupState.Done]: 'Worktree ready',
  [WorktreeSetupState.Failed]: 'Setup failed',
  [WorktreeSetupState.Cancelled]: 'Setup cancelled',
};

/**
 * The Setup card above the composer (docs/specs/git-actions.md 29): the making of the Session worktree, then its Setup
 * script with its last lines and a Cancel that stops it. A finished setup shows nothing; a failed or cancelled one stays
 * until closed.
 */
export function WorktreeSetupCard({ sessionId }: { sessionId: string }) {
  const setup = useWorktreeSetup(sessionId, true);
  const cancel = useCancelWorktreeSetup(sessionId);
  const [closed, setClosed] = useState<string | null>(null);
  const card = setup.data;
  if (!card || card.state === WorktreeSetupState.Done) return null;
  const running = card.state === WorktreeSetupState.Making || card.state === WorktreeSetupState.Setup;
  const key = `${card.started_at}:${card.state}`;
  if (!running && closed === key) return null;
  return (
    <section
      aria-label="Worktree setup"
      className={`mx-4 mb-2 flex flex-col gap-1.5 rounded-xl border px-3 py-2 text-xs ${running ? 'border-line bg-card' : 'border-accent/30 bg-accent-100'}`}
    >
      <div className="flex items-center gap-2">
        {running && <Spinner />}
        <strong className="min-w-0 flex-1 truncate">
          {HEADLINE[card.state]}
          {card.script && <span className="font-normal text-neutral-700"> · {card.script.name}</span>}
        </strong>
        <Elapsed from={card.started_at} to={null} running={running} className="flex-none font-mono text-neutral-600" />
        {card.state === WorktreeSetupState.Setup && (
          <Button
            className="px-2 py-0.5 text-xs"
            disabled={cancel.isPending}
            title="Stop the Setup script. A run waiting on it starts."
            onClick={() => cancel.mutate()}
          >
            Cancel
          </Button>
        )}
        {!running && (
          <button
            type="button"
            aria-label="Close the Setup card"
            onClick={() => setClosed(key)}
            className="flex size-5 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-neutral-600 hover:bg-neutral-200 hover:text-text"
          >
            <CloseIcon />
          </button>
        )}
      </div>
      {card.script && <code className="truncate font-mono text-[11px] text-neutral-700">{card.script.command}</code>}
      {card.lines.length > 0 && (
        <pre className="m-0 max-h-32 overflow-auto rounded-md bg-surface/60 px-2 py-1.5 font-mono text-[11px] leading-4 whitespace-pre-wrap">
          {card.lines.join('\n')}
        </pre>
      )}
      {card.error && (
        <p role="alert" className="m-0 text-accent-700">
          {card.error}
        </p>
      )}
      {cancel.isError && (
        <p role="alert" className="m-0 text-accent-700">
          {cancel.error.message}
        </p>
      )}
    </section>
  );
}
