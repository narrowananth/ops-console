import {
  actionOfScript,
  type Repo,
  type RepoActionInput,
  repoActionInputSchema,
  ScriptIcon,
  scriptIdOf,
} from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { ActionIcon } from '../components/ui/action-icon';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { PencilIcon, PlusIcon, TrashIcon } from '../components/ui/icons';
import { Toggle } from '../components/ui/toggle';
import { useSetRepoActions } from '../lib/project-file-queries';

const ICONS = Object.values(ScriptIcon);

const BLANK: RepoActionInput = repoActionInputSchema.parse({ name: 'New action', command: 'echo ready' });

/** What an Action does beyond its command, as short tags. */
function flags(action: RepoActionInput): string[] {
  return [
    action.run_on_worktree_create ? (action.async ? 'setup' : 'setup, agent waits') : null,
    action.run_on_settle ? 'on settle' : null,
    action.stop_on_settle ? 'stops on settle' : null,
    action.preview_url ? `preview ${action.preview_url}${action.auto_open_preview ? ' (opens)' : ''}` : null,
  ].filter((flag) => flag !== null);
}

/**
 * A Repo's Actions: its own, which the console keeps and the operator edits here, then the scripts of its
 * `ops-console.json`, read-only (edit the file to change them). Each runs as `script.<id>.run`.
 */
export function RepoActionsDialog({ repo, onClose }: { repo: Repo; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const save = useSetRepoActions();
  const [actions, setActions] = useState<RepoActionInput[]>(repo.actions);
  const [editing, setEditing] = useState<{ index: number | null; value: RepoActionInput } | null>(null);
  const ownIds = new Set(actions.map((action) => scriptIdOf(action.name)));
  const fileScripts = repo.project_file.scripts;

  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);

  const commit = (next: RepoActionInput[]) => {
    setActions(next);
    save.mutate({ id: repo.id, actions: next });
  };

  return (
    <dialog
      data-slot="dialog"
      ref={dialog}
      aria-label={`Actions of ${repo.name}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(44rem,calc(100vw-2rem))] rounded-xl border border-line bg-card p-0 text-text shadow-xl backdrop:bg-black/30"
    >
      <div className="flex flex-col gap-4 p-5">
        <header className="flex items-center gap-3">
          <h2 className="m-0 flex-1 font-heading text-base">Actions · {repo.name}</h2>
          <Button variant="plain" className="px-2.5 py-1 text-xs" onClick={onClose}>
            Close
          </Button>
        </header>
        <p className="m-0 text-xs text-neutral-700">
          Actions run as Session processes in the Session's worktree. The first marked Setup runs when the console makes
          a worktree; the first marked Settle runs when the Session settles. Bind one to a key as{' '}
          <span className="font-mono">script.&lt;id&gt;.run</span> in Settings › Keybindings.
        </p>
        <section aria-label="This Repo's own Actions" className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <h3 className="m-0 flex-1 text-xs font-semibold uppercase tracking-wide text-neutral-700">This Repo</h3>
            <Button
              className="px-2.5 py-1 text-xs"
              onClick={() => setEditing({ index: null, value: BLANK })}
              disabled={editing !== null}
            >
              <PlusIcon /> Add action
            </Button>
          </div>
          {actions.length === 0 && editing === null && (
            <p className="m-0 text-xs text-neutral-700">None yet. Add one, or check them in as ops-console.json.</p>
          )}
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
            {actions.map((action, index) =>
              editing?.index === index ? null : (
                <li
                  key={action.name}
                  aria-label={action.name}
                  className="flex items-start gap-2.5 rounded-md border border-line px-3 py-2"
                >
                  <ActionIcon icon={action.icon} />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="text-sm font-semibold">
                      {action.name}{' '}
                      <span className="font-mono text-[11px] font-normal text-neutral-700">
                        script.{scriptIdOf(action.name)}.run
                      </span>
                    </span>
                    <code className="truncate font-mono text-xs text-neutral-700">{action.command}</code>
                    {flags(action).length > 0 && (
                      <span className="text-[11px] text-neutral-700">{flags(action).join(' · ')}</span>
                    )}
                  </div>
                  <Button
                    variant="plain"
                    icon
                    aria-label={`Edit ${action.name}`}
                    onClick={() => setEditing({ index, value: action })}
                    disabled={editing !== null}
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    variant="plain"
                    icon
                    aria-label={`Delete ${action.name}`}
                    onClick={() => commit(actions.filter((_, at) => at !== index))}
                  >
                    <TrashIcon />
                  </Button>
                </li>
              ),
            )}
          </ul>
          {editing && (
            <ActionForm
              initial={editing.value}
              taken={actions.filter((_, at) => at !== editing.index).map((action) => action.name.toLowerCase())}
              onCancel={() => setEditing(null)}
              onSave={(value) => {
                const next =
                  editing.index === null
                    ? [...actions, value]
                    : actions.map((action, at) => (at === editing.index ? value : action));
                setEditing(null);
                commit(next);
              }}
            />
          )}
          {save.isError && (
            <p role="alert" className="m-0 text-xs text-warn">
              Could not save: {save.error.message}
            </p>
          )}
        </section>
        <section aria-label="ops-console.json Actions" className="flex flex-col gap-2">
          <h3 className="m-0 text-xs font-semibold uppercase tracking-wide text-neutral-700">ops-console.json</h3>
          {repo.project_file.status === 'invalid' ? (
            <p role="alert" className="m-0 text-xs text-warn">
              ops-console.json is invalid: {repo.project_file.error}
            </p>
          ) : fileScripts.length === 0 ? (
            <p className="m-0 text-xs text-neutral-700">
              {repo.project_file.status === 'missing'
                ? 'This Repo has no ops-console.json.'
                : 'ops-console.json lists no scripts.'}
            </p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {fileScripts.map((script) => {
                const action = actionOfScript(script, scriptIdOf(script.name));
                const replaced = ownIds.has(action.id);
                return (
                  <li
                    key={script.name}
                    aria-label={`${script.name} from ops-console.json`}
                    className={`flex items-start gap-2.5 rounded-md border border-line px-3 py-2 ${replaced ? 'opacity-60' : ''}`}
                  >
                    <ActionIcon icon={action.icon} />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="text-sm font-semibold">
                        {script.name}{' '}
                        <span className="font-mono text-[11px] font-normal text-neutral-700">
                          script.{action.id}.run
                        </span>
                      </span>
                      <code className="truncate font-mono text-xs text-neutral-700">{script.command}</code>
                      <span className="text-[11px] text-neutral-700">
                        {[...flags(action), ...(replaced ? ["replaced by this Repo's own"] : [])].join(' · ')}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </dialog>
  );
}

/** The fields of one Action, saved as a whole. */
function ActionForm({
  initial,
  taken,
  onSave,
  onCancel,
}: {
  initial: RepoActionInput;
  taken: string[];
  onSave: (action: RepoActionInput) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const set = <K extends keyof RepoActionInput>(key: K, next: RepoActionInput[K]) =>
    setValue((current) => ({ ...current, [key]: next }));
  const parsed = repoActionInputSchema.safeParse(value);
  const clash = taken.includes(value.name.trim().toLowerCase());
  const problem = clash
    ? 'Another Action has that name'
    : parsed.success
      ? null
      : (parsed.error.issues[0]?.message ?? 'Check the fields');
  const field = 'rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-text';
  return (
    <form
      aria-label="Action"
      className="flex flex-col gap-3 rounded-lg border border-line bg-surface/40 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (parsed.success && !clash) onSave(parsed.data);
      }}
    >
      <div className="flex gap-2">
        <label className="flex flex-1 flex-col gap-1 text-xs">
          Name
          <input className={field} value={value.name} onChange={(event) => set('name', event.target.value)} />
        </label>
        <div className="flex flex-col gap-1 text-xs">
          <span aria-hidden>Icon</span>
          <Dropdown
            label="Icon"
            className="w-32"
            value={value.icon}
            onChange={(icon) => set('icon', icon)}
            options={ICONS.map((icon) => ({ value: icon, label: icon }))}
          />
        </div>
      </div>
      <label className="flex flex-col gap-1 text-xs">
        Command
        <textarea
          className={`${field} font-mono`}
          rows={2}
          value={value.command}
          onChange={(event) => set('command', event.target.value)}
        />
      </label>
      <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
        <SwitchRow
          label="Run when a worktree is made"
          checked={value.run_on_worktree_create}
          onChange={(on) => set('run_on_worktree_create', on)}
        />
        <SwitchRow
          label="Agent waits for it"
          checked={value.run_on_worktree_create && !value.async}
          disabled={!value.run_on_worktree_create}
          onChange={(on) => set('async', !on)}
        />
        <SwitchRow
          label="Run when the Session settles"
          checked={value.run_on_settle}
          onChange={(on) => set('run_on_settle', on)}
        />
        <SwitchRow
          label="Stop when the Session settles"
          checked={value.stop_on_settle}
          onChange={(on) => set('stop_on_settle', on)}
        />
      </div>
      <div className="flex items-end gap-2">
        <label className="flex flex-1 flex-col gap-1 text-xs">
          Preview address
          <input
            className={field}
            placeholder="http://localhost:3000"
            value={value.preview_url ?? ''}
            onChange={(event) => set('preview_url', event.target.value.trim() === '' ? null : event.target.value)}
          />
        </label>
        <SwitchRow
          label="Open it when the Action starts"
          checked={value.preview_url !== null && value.auto_open_preview}
          disabled={value.preview_url === null}
          onChange={(on) => set('auto_open_preview', on)}
        />
      </div>
      {problem && (
        <p role="alert" className="m-0 text-xs text-warn">
          {problem}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="plain" className="px-2.5 py-1 text-xs" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" className="px-2.5 py-1 text-xs" disabled={problem !== null}>
          Save action
        </Button>
      </div>
    </form>
  );
}

function SwitchRow({
  label,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <span className={`flex items-center justify-between gap-2 ${disabled ? 'opacity-60' : ''}`}>
      {label}
      <Toggle label={label} checked={checked} disabled={disabled} onChange={onChange} />
    </span>
  );
}
