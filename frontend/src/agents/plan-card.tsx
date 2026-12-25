import { InteractionMode, planBody, planTitle } from '@ops-console/shared';
import { useState } from 'react';
import { z } from 'zod';
import { Button, Spinner } from '../components/ui/button';
import { Markdown } from '../components/ui/markdown';
import { copyLabel, useCopy } from '../lib/clipboard';
import { useApprovePlan, useRepoSessions, useSavePlan } from '../lib/queries';
import { useStored } from '../lib/remember';

/** A plan this long folds to its first lines until the operator expands it (t3code's limits). */
const FOLD_CHARS = 900;
const FOLD_LINES = 20;
const PREVIEW_LINES = 10;

/** The operator's change to a plan, and the plan it changes: another plan in the Session shows as proposed. */
const EDITED = z.object({ from: z.string(), plan: z.string() }).nullable();
type Edited = z.infer<typeof EDITED>;

/** The first `PREVIEW_LINES` lines with text, and `...` when more follow. */
function preview(markdown: string): string {
  const kept: string[] = [];
  let shown = 0;
  for (const line of markdown.split(/\r?\n/)) {
    if (line.trim() !== '' && shown === PREVIEW_LINES) return `${kept.join('\n').trimEnd()}\n\n...`;
    kept.push(line);
    if (line.trim() !== '') shown++;
  }
  return kept.join('\n');
}

/**
 * The plan the agent proposed in plan mode. Approve takes the Session out of plan mode and sends the plan for the agent
 * to carry out; Edit changes the plan first; Copy puts it on the clipboard; Save writes it to the Session's output
 * folder.
 */
export function PlanCard({ text, sessionId }: { text: string; sessionId: string | null }) {
  const [edited, setEdited] = useStored<Edited>(`workspace.plan.${sessionId ?? ''}`, EDITED, null, 'typing');
  const plan = edited?.from === text ? edited.plan : text;
  const [editing, setEditing] = useState(edited?.from === text);
  const [expanded, setExpanded] = useState(false);
  const [copied, copy] = useCopy();
  const approve = useApprovePlan(sessionId ?? '');
  const save = useSavePlan(sessionId ?? '');
  // Approve takes the Session out of plan mode, so a plan of a Session still in it waits for the operator.
  const mode = useRepoSessions().data?.find((one) => one.id === sessionId)?.interaction_mode;
  const title = planTitle(plan) ?? 'Proposed plan';
  const folds = plan.length > FOLD_CHARS || plan.split(/\r?\n/, FOLD_LINES + 1).length > FOLD_LINES;
  const folded = folds && !expanded && !editing;
  const blank = plan.trim() === '';
  const failed = approve.error ?? save.error;

  return (
    <section
      aria-label="Proposed plan"
      data-asking={mode === InteractionMode.Plan ? '' : undefined}
      className="flex flex-col gap-2.5 rounded-lg border border-line bg-surface px-3.5 py-3"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex-none rounded-full bg-accent-100 px-2 text-xs font-semibold text-accent-700">Plan</span>
        <h3 className="m-0 min-w-0 truncate text-sm font-semibold text-text">{title}</h3>
      </div>
      {editing ? (
        <textarea
          aria-label="Edit the plan"
          value={plan}
          onChange={(event) => setEdited(event.target.value === text ? null : { from: text, plan: event.target.value })}
          rows={Math.min(24, Math.max(6, plan.split('\n').length + 1))}
          className="w-full resize-y rounded-md border border-divider bg-bg p-2.5 font-mono text-xs text-text outline-none focus:border-accent-400"
        />
      ) : (
        <Markdown source={folded ? preview(planBody(plan)) : planBody(plan)} />
      )}
      {folds && !editing && (
        <button
          type="button"
          onClick={() => setExpanded((now) => !now)}
          className="self-start cursor-pointer rounded-md border-0 bg-transparent px-0 text-xs font-semibold text-accent hover:underline"
        >
          {expanded ? 'Collapse plan' : 'Expand plan'}
        </button>
      )}
      {sessionId !== null && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            disabled={blank || approve.isPending || approve.isSuccess}
            title="Leave plan mode and have the agent carry out this plan"
            onClick={() => approve.mutate(plan)}
          >
            {approve.isPending && <Spinner />}
            {approve.isSuccess ? 'Approved' : 'Approve'}
          </Button>
          <Button
            variant="plain"
            aria-pressed={editing}
            disabled={approve.isSuccess}
            title={editing ? 'Show the plan as text again' : 'Change the plan before you approve or save it'}
            onClick={() => setEditing((now) => !now)}
          >
            {editing ? 'Done' : 'Edit'}
          </Button>
          <Button variant="plain" disabled={blank} title="Copy the plan as Markdown" onClick={() => copy(plan)}>
            {copyLabel(copied, 'Copy')}
          </Button>
          <Button
            variant="plain"
            disabled={blank || save.isPending}
            title="Save the plan as a Markdown file in this Session's output folder"
            onClick={() => save.mutate(plan)}
          >
            {save.isPending && <Spinner />}
            Save
          </Button>
          {save.isSuccess && !save.isPending && (
            <span className="text-xs text-neutral-700">Saved as {save.data.name}</span>
          )}
          {failed && (
            <span role="alert" className="text-xs text-accent-700">
              {failed.message}
            </span>
          )}
        </div>
      )}
    </section>
  );
}
