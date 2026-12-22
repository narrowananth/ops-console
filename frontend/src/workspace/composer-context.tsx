import { type Repo, type Session, SessionKind, WorkspaceMode } from '@ops-console/shared';
import { useAppearance } from '../appearance/settings';
import { useRepoSessions } from '../lib/queries';
import { BranchSwitcher } from './branch-switcher';

/**
 * The strip under a Repo Session's composer: its branch, to switch, and where it works (its Session worktree or the
 * Repo folder). It shows until the first message, and after it too with Settings › Appearance › Keep the branch strip.
 */
export function ComposerContextStrip({
  session,
  repos,
  started,
}: {
  session: Session;
  repos: Repo[];
  /** The Session has a message. */
  started: boolean;
}) {
  const keep = useAppearance((state) => state.settings.keepComposerContext);
  const sessions = useRepoSessions();
  if (session.kind !== SessionKind.Repo || session.repo_id === null || (started && !keep)) return null;
  const repo = repos.find((one) => one.id === session.repo_id);
  const worktree = session.workspace_mode === WorkspaceMode.Worktree;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a row of controls named as one; a fieldset would draw a frame
    <div
      role="group"
      aria-label="Branch and folder"
      data-composer-context
      className="flex min-w-0 items-center gap-2 px-1 text-xs text-neutral-700"
    >
      <BranchSwitcher session={session} all={sessions.data ?? []} repo={repo} opens="up" />
      <span className="min-w-0 truncate" title={session.folder ?? undefined}>
        {worktree ? 'Session worktree' : `${repo?.name ?? 'Repo'} folder`}
      </span>
    </div>
  );
}
