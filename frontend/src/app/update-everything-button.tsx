import { useEffect, useState } from 'react';
import { Button } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { type Part, previewLine, runLine, runsLine, useUpdateEverything } from './update-everything';

const STATUS_TEXT: Record<Part['status'], string> = {
  waiting: 'Waiting',
  updating: 'Updating…',
  downloading: 'Downloading…',
  ready: 'Ready to restart',
  restarting: 'Restarting…',
  done: 'Updated',
  failed: 'Failed',
};

/** Ticks once a second while `on`, for the countdown and the elapsed time. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

function PartRow({ part }: { part: Part }) {
  return (
    <li className="flex items-start justify-between gap-3 py-1">
      <span>
        <span className="font-semibold">{part.label}</span>{' '}
        <span className="font-mono text-neutral-700">
          {part.from ?? '–'} → {part.to}
        </span>
        {part.detail && <span className="block text-xs break-words text-neutral-700">{part.detail}</span>}
      </span>
      <span className={part.status === 'failed' ? 'text-warn' : 'text-neutral-700'}>
        {part.status === 'downloading' && part.progress !== null ? `${part.progress}%` : STATUS_TEXT[part.status]}
      </span>
    </li>
  );
}

/**
 * Update everything, as t3code's sidebar Update: one press updates the agent CLIs that are behind, the daemon and, in
 * the Desktop app, the app itself. Hover says what it would update; the confirm lists each part, what is skipped and
 * why, and the runs a restart interrupts. While it runs it shows progress, Later on the restart countdown, and Retry.
 */
export function UpdateEverythingButton({ wide = false }: { wide?: boolean }) {
  const { plan, run, start, later, restartNow, retry, dismiss } = useUpdateEverything();
  const [open, setOpen] = useState(false);
  const now = useNow(run !== null);
  if (!run && plan.parts.length === 0) return null;
  const failed = run?.parts.some((p) => p.status === 'failed') ?? false;
  const shown = run?.parts ?? plan.parts;
  const runs = runsLine(plan);
  const line = run ? runLine(run, now) : previewLine(plan);
  return (
    <div className={`flex flex-col gap-1.5 ${wide ? '' : 'px-1'}`}>
      <div className="flex items-center gap-1.5">
        <Button
          variant={run ? undefined : 'primary'}
          className="flex-1 px-3 py-1.25 text-xs"
          title={run ? 'Show the progress of each part' : previewLine(plan)}
          onClick={() => setOpen(true)}
        >
          {run ? line : 'Update'}
        </Button>
        {run?.phase === 'countdown' && (
          <Button className="px-3 py-1.25 text-xs" onClick={later}>
            Later
          </Button>
        )}
        {run?.phase === 'postponed' && (
          <Button className="px-3 py-1.25 text-xs" onClick={restartNow}>
            Restart
          </Button>
        )}
        {failed && (
          <Button className="px-3 py-1.25 text-xs" onClick={retry}>
            Retry
          </Button>
        )}
        {run && (run.phase === 'finished' || failed) && (
          <Button className="px-3 py-1.25 text-xs" onClick={dismiss} title="Clear the last update's results">
            Dismiss
          </Button>
        )}
      </div>
      {open && (
        <ConfirmDialog
          title={run ? 'Updating' : `Update ${shown.length} ${shown.length === 1 ? 'part' : 'parts'}?`}
          action={run ? 'Close' : 'Update'}
          dismiss={run ? 'Hide' : 'Cancel'}
          disabled={!run && plan.parts.length === 0}
          onCancel={() => setOpen(false)}
          onConfirm={() => {
            if (!run) start();
            setOpen(false);
          }}
        >
          <ul className="m-0 list-none p-0 text-[13px]">
            {shown.map((part) => (
              <PartRow key={part.id} part={part} />
            ))}
          </ul>
          {!run && plan.skipped.length > 0 && (
            <details className="mt-2 text-xs">
              <summary>{plan.skipped.length} skipped</summary>
              <ul className="m-0 mt-1 pl-4">
                {plan.skipped.map((skip) => (
                  <li key={skip.label}>
                    {skip.label}: {skip.reason}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!run && runs && <p className="m-0 mt-2 text-xs text-neutral-700">{runs}</p>}
          {!run && plan.parts.some((p) => p.id === 'desktop') && (
            <p className="m-0 mt-2 text-xs text-neutral-700">
              The Desktop app restarts last, after a countdown you can put off.
            </p>
          )}
        </ConfirmDialog>
      )}
    </div>
  );
}
