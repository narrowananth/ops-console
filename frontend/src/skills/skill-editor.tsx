import { EDITOR_PASTE_LIMIT, SKILL_LIMITS, type Skill, TRIGGER_LABELS } from '@ops-console/shared';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Hint } from '../components/ui/tip';
import { usePasteLimit } from '../lib/paste-limit';
import { useDeleteSkill, useSaveSkill, useTriggers } from '../lib/queries';
import { triggersUsing, triggerWords } from '../triggers/labels';
import type { Draft } from './drafts';

const small = 'px-2.5 py-1 text-xs';
const field =
  'w-full rounded-md border border-divider bg-card px-2.5 py-1.5 text-text outline-none focus:border-accent-400';

function Count({ used, limit }: { used: number; limit: number }) {
  return (
    <span
      title="Characters used, out of the most this field holds"
      className="ml-auto font-mono text-xs text-neutral-700"
    >
      {used} / {limit}
    </span>
  );
}

/** The open Skill: name, description, instructions, the Triggers using it, and Save while there are edits. */
export function SkillEditor(props: {
  skill: Skill;
  working: Draft;
  dirty: boolean;
  onChange: (next: Draft) => void;
  onDiscard: () => void;
  onSaved: () => void;
  onDeleted: () => void;
}) {
  const { skill, working, onChange } = props;
  const save = useSaveSkill();
  const remove = useDeleteSkill();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const descriptionPaste = usePasteLimit(EDITOR_PASTE_LIMIT, 'reject');
  const instructionsPaste = usePasteLimit(EDITOR_PASTE_LIMIT, 'reject');
  const { runs, helps } = triggersUsing(useTriggers().data?.data ?? [], skill.id);
  // A Skill made from a Playbook at the upgrade keeps its whole text, even past the limit, until it is shortened.
  const tooLong = working.instructions.length > SKILL_LIMITS.instructions;

  return (
    <section aria-label="Skill" className="flex min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="flex w-full max-w-180 flex-col gap-5 px-7 py-6">
        <div className="flex flex-wrap items-center gap-2">
          <input
            aria-label="Name"
            value={working.name}
            maxLength={SKILL_LIMITS.name}
            onChange={(event) => onChange({ ...working, name: event.target.value })}
            className="min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-1.5 py-1 font-mono text-lg font-semibold text-text outline-none hover:border-divider focus:border-accent-400"
          />
          <Button
            className={`${small} text-accent-700`}
            title="Delete this Skill. A Trigger that runs it goes back to its built-in Trigger skill, and a Trigger that holds it as a Helper skill loses it. Asks first."
            onClick={() => setConfirmDelete(true)}
          >
            Delete
          </Button>
        </div>
        {confirmDelete && (
          <ConfirmDialog
            title={`Delete ${skill.name}?`}
            action="Delete"
            pending={remove.isPending}
            error={remove.error?.message}
            onConfirm={() => remove.mutate(skill.id, { onSuccess: props.onDeleted })}
            onCancel={() => {
              remove.reset();
              setConfirmDelete(false);
            }}
          >
            {runs.length > 0 &&
              (runs.length === 1
                ? `${triggerWords(runs)} runs it and goes back to its built-in Trigger skill. `
                : `${triggerWords(runs)} run it and go back to their built-in Trigger skills. `)}
            {helps.length > 0 &&
              `${triggerWords(helps)} ${helps.length === 1 ? 'holds' : 'hold'} it as a Helper skill and will lose it. `}
            {runs.length + helps.length > 0 && 'Jobs and Rounds already running keep their copy. '}
            This can't be undone.
          </ConfirmDialog>
        )}
        <div className="-mt-3 px-1.5 text-xs text-neutral-700">
          Lowercase letters, digits and hyphens. Renaming it renames it on every Trigger that runs or holds it.
        </div>

        <p role="note" className="m-0 rounded-lg border border-warn/50 px-3 py-2 text-xs text-neutral-700">
          Do not put secrets, connection strings or customer data in a Skill: the agent can read its text.
        </p>

        <section aria-label="Description">
          <div className="mb-1.5 flex items-baseline gap-2">
            <h2 className="m-0 text-sm">Description</h2>
            <Hint text="The agent reads this on every turn and decides from it whether a step needs the Skill. Say when to use it." />
            <span className="text-xs text-neutral-700">When the agent should use this Skill</span>
            <Count used={working.description.length} limit={SKILL_LIMITS.description} />
          </div>
          <textarea
            aria-label="Description"
            value={working.description}
            maxLength={SKILL_LIMITS.description}
            onPaste={descriptionPaste.onPaste}
            onChange={(event) => {
              descriptionPaste.clear();
              onChange({ ...working, description: event.target.value });
            }}
            className={`${field} field-sizing-content max-h-[30vh] min-h-16 resize-y overflow-y-auto text-[13px] leading-relaxed`}
          />
          {descriptionPaste.over && (
            <p role="alert" className="m-0 mt-1 text-xs text-accent-700">
              The limit is {EDITOR_PASTE_LIMIT.toLocaleString()} characters at once. The paste was not added.
            </p>
          )}
        </section>

        <section aria-label="Instructions">
          <div className="mb-1.5 flex items-baseline gap-2">
            <h2 className="m-0 text-sm">Instructions</h2>
            <Hint text="Markdown. A Trigger that runs this Skill follows it; a Trigger that holds it as a Helper skill loads it only when the work needs it." />
            <span className="text-xs text-neutral-700">The method itself, in Markdown</span>
            <Count used={working.instructions.length} limit={SKILL_LIMITS.instructions} />
          </div>
          <textarea
            aria-label="Instructions"
            value={working.instructions}
            maxLength={SKILL_LIMITS.instructions}
            onPaste={instructionsPaste.onPaste}
            onChange={(event) => {
              instructionsPaste.clear();
              onChange({ ...working, instructions: event.target.value });
            }}
            className={`${field} field-sizing-content max-h-[50vh] min-h-48 resize-y overflow-y-auto font-mono text-xs leading-relaxed`}
          />
          {instructionsPaste.over && (
            <p role="alert" className="m-0 mt-1 text-xs text-accent-700">
              The limit is {EDITOR_PASTE_LIMIT.toLocaleString()} characters at once. The paste was not added.
            </p>
          )}
          {tooLong && (
            <p role="note" className="m-0 mt-1 rounded-lg border border-warn/50 px-3 py-2 text-xs text-neutral-800">
              These instructions are {working.instructions.length.toLocaleString()} characters, over the{' '}
              {SKILL_LIMITS.instructions.toLocaleString()} a Custom Skill holds. The Skill came from a Playbook and runs
              whole as it is. Shorten it to {SKILL_LIMITS.instructions.toLocaleString()} before you next save it.
            </p>
          )}
        </section>

        <section aria-label="Used by">
          <h2 className="m-0 mb-1.5 text-sm">Used by</h2>
          {runs.length + helps.length === 0 ? (
            <p className="m-0 text-xs text-neutral-700">
              No Trigger runs or holds this Skill. Give it to one on the Triggers page.
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
              {[
                ...runs.map((trigger) => ({ trigger, role: 'Trigger skill' })),
                ...helps.map((trigger) => ({ trigger, role: 'Helper skill' })),
              ].map(({ trigger, role }) => (
                <li key={`${role}:${trigger}`}>
                  <Link
                    to={`/triggers?trigger=${trigger}`}
                    title="Open this Trigger"
                    className="rounded-full border border-line bg-card px-2.5 py-0.5 text-xs whitespace-nowrap text-text no-underline hover:border-accent-300 hover:bg-accent-100 hover:text-accent-900"
                  >
                    {TRIGGER_LABELS[trigger].label} · {role}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {props.dirty && (
        <div className="sticky bottom-0 mt-auto flex flex-col gap-1 border-t border-line bg-card px-7 py-2.5">
          <div className="flex items-center gap-2">
            <span className="text-xs text-neutral-700">Unsaved edits</span>
            <span className="flex-1" />
            <Button
              className={small}
              title="Throw the edits away and go back to the saved Skill"
              disabled={save.isPending}
              onClick={() => {
                save.reset();
                props.onDiscard();
              }}
            >
              Discard
            </Button>
            <Button
              variant="primary"
              className={small}
              disabled={save.isPending || tooLong}
              title={
                tooLong
                  ? `Shorten the instructions to ${SKILL_LIMITS.instructions.toLocaleString()} characters first`
                  : undefined
              }
              onClick={() => save.mutate({ id: skill.id, patch: working }, { onSuccess: props.onSaved })}
            >
              {save.isPending && <Spinner />}
              Save
            </Button>
          </div>
          {save.error && (
            <p role="alert" className="m-0 text-right text-xs text-accent-700">
              {save.error.message}
            </p>
          )}
        </div>
      )}
    </section>
  );
}
