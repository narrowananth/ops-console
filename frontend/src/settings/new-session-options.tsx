import { BRANCH_NAMING_DEFAULT, BranchNamingMode, branchNamingSchema, WorkspaceMode } from '@ops-console/shared';
import { useEffect, useState } from 'react';
import { ACCESS_MODES } from '../agents/options';
import { Section } from '../app/page';
import { Dropdown } from '../components/ui/dropdown';
import {
  useBranchNaming,
  useDefaultWorkspaceMode,
  useSetBranchNaming,
  useSetDefaultWorkspaceMode,
} from '../lib/git-queries';
import { useAgentSettings, usePatchSettings } from '../lib/queries';
import { RuleRow } from './cleanup-rules';

const WORKSPACES = [
  {
    value: WorkspaceMode.Worktree,
    label: 'Worktree',
    description: 'A Session worktree of its own; your folder stays as it is',
  },
  { value: WorkspaceMode.Folder, label: 'Repo folder', description: "The Repo's own folder, on the branch it has" },
];

const NAMINGS = [
  { value: BranchNamingMode.Prefix, label: 'Prefix', description: 'Every branch starts with the prefix below' },
  {
    value: BranchNamingMode.Semantic,
    label: 'Semantic',
    description: "feat/, fix/, docs/, refactor/, test/, perf/ or chore/, from the commit message's type or first word",
  },
];

/**
 * Settings › Worktrees: where a new Session works and with what Access mode, when its Repo sets nothing, and how the
 * branches the console makes are named (docs/specs/git-actions.md 14, 15, 23).
 */
export function NewSessionOptions() {
  const workspace = useDefaultWorkspaceMode();
  const setWorkspace = useSetDefaultWorkspaceMode();
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  const naming = useBranchNaming();
  const setNaming = useSetBranchNaming();
  const current = naming.data ?? BRANCH_NAMING_DEFAULT;
  const [prefix, setPrefix] = useState(current.prefix);
  useEffect(() => setPrefix(current.prefix), [current.prefix]);
  const typed = branchNamingSchema.safeParse({ mode: current.mode, prefix });
  const defaults = settings.data?.data.session_defaults;
  const error = setWorkspace.error ?? patch.error ?? setNaming.error;
  return (
    <>
      <Section
        title="New Sessions"
        sub="What a new Session in a Repo starts with when the Repo's own settings leave it to the console. A Repo's card can set its own."
      >
        <RuleRow
          title="Workspace"
          text="A Session worktree keeps the agent out of your own folder. The Repo folder works in your checkout."
        >
          <Dropdown<WorkspaceMode>
            label="Default workspace"
            className="min-w-40"
            value={workspace.data ?? WorkspaceMode.Worktree}
            options={WORKSPACES}
            onChange={(mode) => setWorkspace.mutate(mode)}
          />
        </RuleRow>
        {defaults && (
          <RuleRow
            title="Access mode"
            text="What the agent may do without asking. Same setting as Accounts › Default access."
          >
            <Dropdown
              label="Default access mode"
              className="min-w-40"
              value={defaults.access_mode}
              options={ACCESS_MODES}
              onChange={(access_mode) => patch.mutate({ session_defaults: { ...defaults, access_mode } })}
            />
          </RuleRow>
        )}
      </Section>
      <Section
        title="Branch naming"
        sub="How the branches the console makes are named: Commit on new branch, and moving work off the default branch."
      >
        <RuleRow title="Naming" text="A fixed prefix, or one picked from what the commit says it does.">
          <Dropdown<BranchNamingMode>
            label="Branch naming"
            className="min-w-40"
            value={current.mode}
            options={NAMINGS}
            onChange={(mode) => setNaming.mutate({ mode, prefix: current.prefix })}
          />
        </RuleRow>
        {current.mode === BranchNamingMode.Prefix && (
          <RuleRow title="Prefix" text="Letters, digits, . _ - and /, ending in / or -. Empty for none.">
            <input
              aria-label="Branch prefix"
              value={prefix}
              spellCheck={false}
              placeholder="none"
              onChange={(event) => setPrefix(event.target.value)}
              onBlur={() => typed.success && prefix !== current.prefix && setNaming.mutate(typed.data)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && typed.success) setNaming.mutate(typed.data);
              }}
              className="w-40 rounded-md border border-divider bg-card px-2.5 py-1.5 font-mono text-[13px] text-text outline-none focus:border-accent-400"
            />
          </RuleRow>
        )}
        {!typed.success && (
          <p role="alert" className="m-0 px-5 pb-3 text-xs text-accent-700">
            Letters, digits, . _ - and /, ending in / or -, such as ops/ or team-.
          </p>
        )}
        {error && (
          <p role="alert" className="m-0 px-5 pb-3 text-xs text-accent-700">
            Could not save: {error.message}
          </p>
        )}
      </Section>
    </>
  );
}
