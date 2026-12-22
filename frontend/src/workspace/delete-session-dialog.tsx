import { resolveWorktreeCleanup, type Session, SessionKind } from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useDeleteSession, useRepos } from '../lib/queries';
import { useCleanupSettings } from '../lib/storage-cleanup-queries';
import { useConfirmations } from '../settings/general-preferences';

/**
 * Asks before deleting a Session. A repo Session whose Repo does not delete worktrees with deleted Sessions also asks
 * about its worktree: Delete worktree takes it now, Keep worktree leaves the folder on disk. With that rule on, the
 * worktree goes in the next cleanup when nothing keeps it, so there is no second question. With Confirm delete off in
 * Settings › General, a Session with no worktree question goes at once.
 */
export function DeleteSessionDialog({
  session,
  title,
  children,
  onDone,
  onCancel,
}: {
  session: Session;
  title: string;
  children: ReactNode;
  onDone: () => void;
  onCancel: () => void;
}) {
  const remove = useDeleteSession();
  const settings = useCleanupSettings();
  const repos = useRepos();
  const repo = repos.data?.data.find((candidate) => candidate.id === session.repo_id);
  const onDelete =
    settings.data !== undefined &&
    resolveWorktreeCleanup(settings.data.worktree_cleanup, repo?.worktree_cleanup).on_delete;
  const asks = session.kind === SessionKind.Repo && !onDelete;
  const done = { onSuccess: onDone };
  const [confirmations] = useConfirmations();
  // The worktree rule is known once the settings and Repos are read; until then nothing is decided.
  const known = settings.data !== undefined && (session.repo_id === null || repos.data !== undefined);
  const atOnce = known && !asks && !confirmations.delete;
  const started = useRef(false);
  // A delete that went at once and failed asks after all, with the error.
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the delete starts once, when it is known to go at once
  useEffect(() => {
    if (!atOnce || started.current) return;
    started.current = true;
    remove.mutate({ id: session.id }, { onSuccess: onDone, onError: () => setFailed(true) });
  }, [atOnce]);
  if (!failed && (atOnce || (!known && !confirmations.delete))) return null;
  if (!asks) {
    return (
      <ConfirmDialog
        title={title}
        action="Delete"
        pending={remove.isPending}
        error={remove.isError ? remove.error.message : null}
        onConfirm={() => remove.mutate({ id: session.id }, done)}
        onCancel={onCancel}
      >
        {children}
      </ConfirmDialog>
    );
  }
  return (
    <ConfirmDialog
      title={title}
      action="Delete worktree"
      alternative={{
        action: 'Keep worktree',
        onConfirm: () => remove.mutate({ id: session.id, worktree: 'keep' }, done),
      }}
      pending={remove.isPending}
      error={remove.isError ? remove.error.message : null}
      onConfirm={() => remove.mutate({ id: session.id, worktree: 'remove' }, done)}
      onCancel={onCancel}
    >
      {children}
      <span className="mt-2 block">
        This Session is the only one using its worktree. Delete the worktree too? Its branch and commits stay in the
        Repo.
      </span>
    </ConfirmDialog>
  );
}
