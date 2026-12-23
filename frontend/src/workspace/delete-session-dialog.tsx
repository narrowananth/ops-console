import { type Session, SessionKind } from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useDeleteSession } from '../lib/queries';
import { useConfirmations } from '../settings/general-preferences';

/**
 * Asks before deleting a Session. A repo Session also asks about its worktree: Delete worktree takes it now, Keep
 * worktree leaves the folder on disk. With Confirm delete off in Settings › General, any other Session goes at once.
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
  const asks = session.kind === SessionKind.Repo;
  const done = { onSuccess: onDone };
  const [confirmations] = useConfirmations();
  const atOnce = !asks && !confirmations.delete;
  const started = useRef(false);
  // A delete that went at once and failed asks after all, with the error.
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the delete starts once, when it is known to go at once
  useEffect(() => {
    if (!atOnce || started.current) return;
    started.current = true;
    remove.mutate({ id: session.id }, { onSuccess: onDone, onError: () => setFailed(true) });
  }, [atOnce]);
  if (!failed && atOnce) return null;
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
