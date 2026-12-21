import {
  type Repo,
  type RepoWorktreeCleanup,
  resolveWorktreeCleanup,
  type WorktreeCleanupRules,
} from '@ops-console/shared';
import { Link } from 'react-router-dom';
import { Section } from '../app/page';
import { Empty } from '../components/ui/empty';
import { useRepos } from '../lib/queries';
import { ascending } from '../lib/sort';
import { useCleanupSettings, usePatchCleanupSettings, usePatchRepoCleanup } from '../lib/storage-cleanup-queries';
import { CleanupRules, RuleRow } from './cleanup-rules';
import { settingsTabPath } from './tabs';
import { WorktreeOptions } from './worktree-options';

type RepoMode = 'inherit' | 'off' | 'custom';

const REPO_MODES: { value: RepoMode; label: string; help: string }[] = [
  { value: 'inherit', label: 'Inherit', help: "Use the console's worktree cleanup settings." },
  { value: 'off', label: 'Off', help: "Keep this Repo's worktrees until you delete them manually." },
  { value: 'custom', label: 'Custom', help: 'Use these rules for this Repo.' },
];

const modeOf = (cleanup: RepoWorktreeCleanup): RepoMode => cleanup?.mode ?? 'inherit';

/**
 * Settings › Worktrees: the Worktree cleanup rules every Repo inherits, and each Repo's own choice. Delete now and its
 * report sit in Storage & privacy › Cleanup rules, with the log retention.
 */
export function WorktreesPane() {
  const settings = useCleanupSettings();
  const patch = usePatchCleanupSettings();
  const repos = useRepos();
  const rules = settings.data?.worktree_cleanup;
  return (
    <div>
      <Section
        title="Cleanup"
        sub={
          <>
            Remove Session worktrees nobody needs. Off by default; runs when the console starts, when a rule changes and
            every hour. A Session with a run going or a terminal open is never touched, and its branch and conversation
            stay: the next run makes the worktree again. Run it now with Delete now in{' '}
            <Link to={settingsTabPath('storage', 'maintenance')}>Storage &amp; privacy › Cleanup rules</Link>.
          </>
        }
      >
        {settings.isError && (
          <p role="alert" className="m-0 px-5 py-3 text-xs text-warn">
            Could not read the cleanup rules: {settings.error.message}
          </p>
        )}
        {patch.isError && (
          <p role="alert" className="m-0 px-5 py-2 text-xs text-warn">
            Could not save: {patch.error.message}
          </p>
        )}
        {rules ? (
          <CleanupRules
            advancedKey="console"
            rules={rules}
            onChange={(next) => patch.mutate({ worktree_cleanup: next })}
          />
        ) : (
          !settings.isError && <p className="m-0 px-5 py-4 text-xs text-neutral-700">Loading…</p>
        )}
      </Section>
      <Section title="Repos" sub="A Repo can follow these rules, keep its worktrees, or use rules of its own.">
        {repos.isError && (
          <p role="alert" className="m-0 px-5 py-3 text-xs text-warn">
            Could not read the Repos: {repos.error.message}
          </p>
        )}
        {repos.isPending && <p className="m-0 px-5 py-4 text-xs text-neutral-700">Loading…</p>}
        {repos.data && repos.data.data.length === 0 && (
          <div className="px-5 py-4">
            <Empty>No Repos yet. Import one on the Repos page.</Empty>
          </div>
        )}
        {repos.data && rules && repos.data.data.length > 0 && (
          <ul className="m-0 list-none divide-y divide-line p-0">
            {ascending(repos.data.data, (repo) => repo.name).map((repo) => (
              <RepoCleanup key={repo.id} repo={repo} global={rules} />
            ))}
          </ul>
        )}
      </Section>
      <WorktreeOptions />
    </div>
  );
}

/** One Repo's Automatic worktree cleanup: Inherit, Off or Custom, and its rules when Custom. */
function RepoCleanup({ repo, global }: { repo: Repo; global: WorktreeCleanupRules }) {
  const patch = usePatchRepoCleanup();
  const mode = modeOf(repo.worktree_cleanup);
  const help = REPO_MODES.find((option) => option.value === mode)?.help ?? '';
  return (
    <li aria-label={`Worktree cleanup for ${repo.name}`}>
      <RuleRow title={repo.name} text={help}>
        <select
          aria-label={`Automatic worktree cleanup for ${repo.name}`}
          value={mode}
          disabled={patch.isPending}
          onChange={(event) => {
            const next = event.target.value as RepoMode;
            patch.mutate({
              id: repo.id,
              worktree_cleanup: next === 'custom' ? { mode: 'custom', rules: {} } : { mode: next },
            });
          }}
          className="rounded-md border border-line bg-surface px-2 py-1 text-xs text-text"
        >
          {REPO_MODES.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </RuleRow>
      {patch.isError && (
        <p role="alert" className="m-0 px-5 pb-3 text-xs text-warn">
          {patch.error.message}
        </p>
      )}
      {repo.worktree_cleanup?.mode === 'custom' && (
        <div className="border-t border-line bg-surface/40">
          <CleanupRules
            advancedKey={repo.id}
            rules={resolveWorktreeCleanup(global, repo.worktree_cleanup)}
            onChange={(rules) => patch.mutate({ id: repo.id, worktree_cleanup: { mode: 'custom', rules } })}
          />
        </div>
      )}
    </li>
  );
}
