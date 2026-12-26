import { Agent, type Session, SessionKind } from '@ops-console/shared';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useDeleteSession } from '../lib/queries';
import { useCleanupSettings } from '../lib/storage-cleanup-queries';
import { useConfirmations } from '../settings/general-preferences';

/**
 * Asks before deleting a Session. A repo Session also asks about its worktree: Delete worktree takes it now, Keep
 * worktree leaves the folder on disk. With Remove a Session's worktree when it is deleted on, a repo Session asks no
 * more than any other and sends no answer: the daemon takes the worktree unless it has changes not committed. With
 * Confirm delete off in Settings › General, a Session that does not ask about its worktree goes at once. For a Session
 * on Cursor it says what stays: the console knows no Cursor command that deletes a conversation.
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
  const cleanup = useCleanupSettings();
  const isRepo = session.kind === SessionKind.Repo;
  // Until the rule is read a repo Session waits, so it neither asks a question it should not nor goes at once.
  const ruleKnown = !isRepo || !cleanup.isPending || cleanup.fetchStatus === 'idle';
  const asks = isRepo && cleanup.data?.storage_cleanup.worktree_on_delete !== true;
  const done = { onSuccess: onDone };
  const [confirmations] = useConfirmations();
  const atOnce = ruleKnown && !asks && !confirmations.delete;
  const started = useRef(false);
  // A delete that went at once and failed asks after all, with the error.
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the delete starts once, when it is known to go at once
  useEffect(() => {
    if (!atOnce || started.current) return;
    started.current = true;
    remove.mutate({ id: session.id }, { onSuccess: onDone, onError: () => setFailed(true) });
  }, [atOnce]);
  if (!ruleKnown || (!failed && atOnce)) return null;
  const stays = session.harness === Agent.Cursor && (
    <span className="mt-2 block">
      Cursor keeps its commands’ output and its subagents’ conversations in the Cursor account’s folder until you remove
      that account.
    </span>
  );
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
        {stays}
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
      {stays}
      <span className="mt-2 block">
        This Session is the only one using its worktree. Delete the worktree too? Its branch and commits stay in the
        Repo.
      </span>
    </ConfirmDialog>
  );
}
