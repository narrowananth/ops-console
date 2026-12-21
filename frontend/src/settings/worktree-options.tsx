import {
  PROJECT_FILE_NAME,
  type Repo,
  resolveWorktreeSubmodules,
  SettingTier,
  WorktreeSubmodules,
} from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import {
  usePatchRepoSubmodules,
  usePatchWorktreeSubmodules,
  useWorktreeSubmodulesSetting,
} from '../lib/project-file-queries';
import { useRepos } from '../lib/queries';
import { ascending } from '../lib/sort';
import { LayoutApprovalDialog } from '../repos/layout-approval-dialog';
import { RuleRow } from './cleanup-rules';

const MODES: { value: WorktreeSubmodules; label: string }[] = [
  { value: WorktreeSubmodules.Recursive, label: 'Recursive' },
  { value: WorktreeSubmodules.TopLevel, label: 'Top level only' },
  { value: WorktreeSubmodules.None, label: 'Skip' },
];

const labelOf = (value: WorktreeSubmodules) => MODES.find((mode) => mode.value === value)?.label ?? value;

const FROM: Record<SettingTier, string> = {
  [SettingTier.Repo]: "this Repo's choice",
  [SettingTier.Machine]: "this machine's choice",
  [SettingTier.File]: PROJECT_FILE_NAME,
  [SettingTier.BuiltIn]: 'the default',
};

const select = 'rounded-md border border-line bg-surface px-2 py-1 text-xs text-text';

/**
 * Settings › Worktrees: how new Session worktrees fill submodules, for this machine and for each Repo, with where each
 * Repo's value comes from (its choice, this machine's, its `ops-console.json`, the default); and the Repos whose file
 * lays out worktrees with commands, each with its approval.
 */
export function WorktreeOptions() {
  const machine = useWorktreeSubmodulesSetting();
  const patch = usePatchWorktreeSubmodules();
  const repos = useRepos();
  const list = ascending(repos.data?.data ?? [], (repo) => repo.name);
  const withLayout = list.filter((repo) => repo.project_file.layout.length > 0);
  return (
    <>
      <Section
        title="Submodules"
        sub={`How a new Session worktree checks out git submodules. A Repo's own choice wins, then this machine's, then the Repo's ${PROJECT_FILE_NAME}, then Recursive.`}
      >
        <RuleRow title="This machine" text={`Inherit leaves it to each Repo's ${PROJECT_FILE_NAME}.`}>
          <select
            aria-label="Submodules on this machine"
            className={select}
            value={machine.data ?? 'inherit'}
            disabled={machine.isPending || patch.isPending}
            onChange={(event) =>
              patch.mutate(event.target.value === 'inherit' ? null : (event.target.value as WorktreeSubmodules))
            }
          >
            <option value="inherit">Inherit</option>
            {MODES.map((mode) => (
              <option key={mode.value} value={mode.value}>
                {mode.label}
              </option>
            ))}
          </select>
        </RuleRow>
        {patch.isError && (
          <p role="alert" className="m-0 px-5 pb-3 text-xs text-warn">
            Could not save: {patch.error.message}
          </p>
        )}
        <ul className="m-0 list-none divide-y divide-line border-t border-line p-0">
          {list.map((repo) => (
            <RepoSubmodules key={repo.id} repo={repo} machine={machine.data ?? null} />
          ))}
        </ul>
      </Section>
      <Section
        title="Worktree layout"
        sub={`Repos whose ${PROJECT_FILE_NAME} makes Session worktrees with its own commands. Each runs only once you approve its exact text here; a Session an agent starts uses it only in Full access.`}
      >
        {withLayout.length === 0 ? (
          <p className="m-0 px-5 py-4 text-xs text-neutral-700">No Repo lays out its worktrees.</p>
        ) : (
          <ul className="m-0 list-none divide-y divide-line p-0">
            {withLayout.map((repo) => (
              <LayoutRow key={repo.id} repo={repo} />
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}

function RepoSubmodules({ repo, machine }: { repo: Repo; machine: WorktreeSubmodules | null }) {
  const patch = usePatchRepoSubmodules();
  const resolved = resolveWorktreeSubmodules(repo.worktree_submodules, machine, repo.project_file.worktree_submodules);
  return (
    <li aria-label={`Submodules for ${repo.name}`}>
      <RuleRow title={repo.name} text={`${labelOf(resolved.value)}, from ${FROM[resolved.from]}.`}>
        <select
          aria-label={`Submodules for ${repo.name}`}
          className={select}
          value={repo.worktree_submodules ?? 'inherit'}
          disabled={patch.isPending}
          onChange={(event) =>
            patch.mutate({ id: repo.id, value: event.target.value as WorktreeSubmodules | 'inherit' })
          }
        >
          <option value="inherit">Inherit</option>
          {MODES.map((mode) => (
            <option key={mode.value} value={mode.value}>
              {mode.label}
            </option>
          ))}
        </select>
      </RuleRow>
      {patch.isError && (
        <p role="alert" className="m-0 px-5 pb-3 text-xs text-warn">
          {patch.error.message}
        </p>
      )}
    </li>
  );
}

function LayoutRow({ repo }: { repo: Repo }) {
  const [open, setOpen] = useState(false);
  const pending = repo.project_file.layout.filter((command) => !command.approved).length;
  return (
    <li aria-label={`Worktree layout of ${repo.name}`}>
      <RuleRow
        title={repo.name}
        text={pending === 0 ? 'Every command approved.' : `${pending} command${pending === 1 ? '' : 's'} to approve.`}
      >
        <Button className="px-2.5 py-1 text-xs" onClick={() => setOpen(true)}>
          Review
        </Button>
      </RuleRow>
      {open && <LayoutApprovalDialog repo={repo} onClose={() => setOpen(false)} />}
    </li>
  );
}
