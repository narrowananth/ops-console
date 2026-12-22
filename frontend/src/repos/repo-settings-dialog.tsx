import {
  ACCENT_COLOR,
  ACCENT_SWATCHES,
  type AccessMode,
  type Repo,
  type RepoPatch,
  WorkspaceMode,
} from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ACCESS_MODES } from '../agents/options';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { Toggle } from '../components/ui/toggle';
import { useUpdateRepo } from '../lib/git-queries';
import { useRepos } from '../lib/queries';
import { ascending } from '../lib/sort';
import { RepoBadge } from './repo-badge';

const INHERIT = 'inherit';
const NONE = '';

const FIELD =
  'min-w-0 rounded-md border border-divider bg-card px-2.5 py-1.5 text-[13px] text-text outline-none focus:border-accent-400';

/** One setting: its name and what it does on the left, the control on the right. */
function Line({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 py-2.5">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
  );
}

/**
 * A Repo's own settings (docs/specs/git-actions.md 21-24): its name and look, pin, hide and Repo group, Auto-pull, and
 * the workspace and Access mode New Session starts it with. Each change saves at once.
 */
export function RepoSettingsDialog({ repo, onClose }: { repo: Repo; onClose: () => void }) {
  const update = useUpdateRepo();
  const all = useRepos().data?.data ?? [];
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(repo.name);
  const [icon, setIcon] = useState(repo.icon ?? '');
  const [color, setColor] = useState(repo.color ?? '');
  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);
  const save = (patch: RepoPatch) => update.mutate({ id: repo.id, patch });
  const colorValid = color === '' || ACCENT_COLOR.test(color);
  const groups = ascending([...new Set(all.flatMap((one) => one.group_name ?? []))], (group) => group);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      ref={dialog}
      aria-labelledby="repo-settings-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto w-[min(620px,calc(100vw-32px))] rounded-2xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <div className="flex flex-col gap-1 px-6 pt-5 pb-3">
        <div className="flex items-center gap-3">
          <RepoBadge repo={repo} size="lg" />
          <h2 id="repo-settings-title" className="m-0 font-heading text-lg">
            {repo.name} settings
          </h2>
        </div>
        <section aria-label="Look" className="flex flex-col divide-y divide-line">
          <Line title="Name" text="How the console shows the Repo. The folder keeps its name.">
            <form
              className="flex gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                if (name.trim() && name.trim() !== repo.name) save({ name: name.trim() });
              }}
            >
              <input
                aria-label="Repo name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                className={`${FIELD} w-44 font-mono`}
              />
              <Button
                type="submit"
                className="px-2.5 py-1 text-xs"
                disabled={!name.trim() || name.trim() === repo.name}
              >
                Rename
              </Button>
            </form>
          </Line>
          <Line title="Colour" text="The badge's colour in the Sessions list and on the Repo card.">
            <fieldset aria-label="Repo colour" className="m-0 flex flex-wrap items-center gap-1.5 border-0 p-0">
              {ACCENT_SWATCHES.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  aria-pressed={repo.color === swatch}
                  aria-label={swatch}
                  onClick={() => {
                    setColor(swatch);
                    save({ color: swatch });
                  }}
                  className={`size-5 cursor-pointer rounded-full border-2 ${repo.color === swatch ? 'border-text' : 'border-transparent'}`}
                  style={{ backgroundColor: swatch }}
                />
              ))}
              <input
                aria-label="Repo colour as #RRGGBB"
                value={color}
                placeholder="#RRGGBB"
                onChange={(event) => setColor(event.target.value.trim())}
                onBlur={() => colorValid && color !== (repo.color ?? '') && save({ color: color || null })}
                className={`${FIELD} w-24 font-mono`}
              />
            </fieldset>
          </Line>
          {!colorValid && <p className="m-0 text-xs text-accent-700">A colour as #RRGGBB, such as #30a46c.</p>}
          <Line title="Icon" text="An emoji or up to two letters on the badge. Empty shows the Repo's initials.">
            <input
              aria-label="Repo icon"
              value={icon}
              maxLength={8}
              placeholder="🚀"
              onChange={(event) => setIcon(event.target.value)}
              onBlur={() => icon.trim() !== (repo.icon ?? '') && save({ icon: icon.trim() || null })}
              className={`${FIELD} w-20 text-center`}
            />
          </Line>
        </section>
        <section aria-label="Organise" className="flex flex-col divide-y divide-line border-t border-line">
          <Line title="Pin" text="Pinned Repos come first on the Repos page, in New Session and in the Repo filter.">
            <Toggle label="Pin" checked={repo.pinned_at !== null} onChange={(pinned) => save({ pinned })} />
          </Line>
          <Line
            title="Hide"
            text="A hidden Repo stays on the Repos page and keeps its Sessions, but New Session and the Repo filter leave it out."
          >
            <Toggle label="Hide" checked={repo.hidden_at !== null} onChange={(hidden) => save({ hidden })} />
          </Line>
          <Line title="Repo group" text="Repos that share a group list under one heading. Type a name for a new one.">
            <Dropdown<string>
              label="Repo group"
              value={repo.group_name ?? NONE}
              options={[{ value: NONE, label: 'No group' }, ...groups.map((group) => ({ value: group, label: group }))]}
              searchable
              create={{
                label: (typed) => `New group ${typed}`,
                onCreate: (typed) => save({ group_name: typed }),
              }}
              onChange={(group) => save({ group_name: group || null })}
              className="min-w-40"
            />
          </Line>
          <Line
            title="Auto-pull"
            text="After each background fetch, moves the Repo folder forward to origin's default branch, when it is on that branch with no changes."
          >
            <Toggle label="Auto-pull" checked={repo.auto_pull} onChange={(auto_pull) => save({ auto_pull })} />
          </Line>
        </section>
        <section aria-label="New Session defaults" className="flex flex-col divide-y divide-line border-t border-line">
          <Line title="Workspace" text="Where a new Session in this Repo works.">
            <Dropdown<string>
              label="Default workspace"
              value={repo.default_workspace_mode ?? INHERIT}
              options={[
                { value: INHERIT, label: 'Same as Settings', description: 'Settings › Worktrees' },
                { value: WorkspaceMode.Worktree, label: 'Worktree', description: 'A Session worktree of its own' },
                { value: WorkspaceMode.Folder, label: 'Repo folder', description: "The Repo's own folder" },
              ]}
              onChange={(next) => save({ default_workspace_mode: next === INHERIT ? null : (next as WorkspaceMode) })}
              className="min-w-40"
            />
          </Line>
          <Line title="Access mode" text="What the agent may do without asking, in a new Session here.">
            <Dropdown<string>
              label="Default access mode"
              value={repo.default_access_mode ?? INHERIT}
              options={[
                { value: INHERIT, label: 'Same as Settings', description: "Settings › Accounts' default access" },
                ...ACCESS_MODES,
              ]}
              onChange={(next) => save({ default_access_mode: next === INHERIT ? null : (next as AccessMode) })}
              className="min-w-40"
            />
          </Line>
        </section>
        {update.isError && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {update.error.message}
          </p>
        )}
      </div>
      <div className="flex justify-end border-t border-line px-6 py-3">
        <Button className="px-3 py-1.5 text-xs" onClick={onClose}>
          Done
        </Button>
      </div>
    </dialog>
  );
}
