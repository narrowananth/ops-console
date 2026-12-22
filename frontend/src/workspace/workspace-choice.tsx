import { type Session, SessionKind, sessionSchema, WorkspaceMode } from '@ops-console/shared';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Segmented } from '../components/ui/segmented';
import { useCommand } from '../keybindings/commands';
import { apiSend } from '../lib/api';
import { useApplySession } from '../lib/session-lifecycle-queries';

const WORKSPACE_LABELS: Record<WorkspaceMode, string> = {
  [WorkspaceMode.Worktree]: 'Session worktree',
  [WorkspaceMode.Folder]: 'Repo folder',
};

/**
 * `composer.workspace`: the open Session's workspace choice, its Session worktree or the Repo folder. Picking the
 * other one and confirming moves the Session; the daemon refuses a running Session or a checkout with changes.
 */
export function WorkspaceChoice({ session, working }: { session: Session; working: boolean }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(session.workspace_mode);
  const apply = useApplySession();
  const move = useMutation({
    mutationFn: (mode: WorkspaceMode) =>
      apiSend('POST', `/sessions/${session.id}/workspace`, { mode }, z.object({ data: sessionSchema })).then(
        (body) => body.data,
      ),
    onSuccess: (moved) => {
      apply(moved);
      setOpen(false);
    },
  });
  useCommand(
    'composer.workspace',
    session.kind === SessionKind.Repo && session.repo_id !== null
      ? () => {
          move.reset();
          setPicked(session.workspace_mode);
          setOpen(true);
        }
      : null,
  );
  if (!open) return null;
  const changed = picked !== session.workspace_mode;
  return (
    <ConfirmDialog
      title="Workspace"
      action={changed ? `Move to the ${WORKSPACE_LABELS[picked]}` : 'Move'}
      disabled={!changed || working}
      pending={move.isPending}
      error={move.isError ? move.error.message : working ? 'Stop the agent before moving the Session.' : null}
      onConfirm={() => move.mutate(picked)}
      onCancel={() => setOpen(false)}
    >
      <div className="flex flex-col gap-2">
        <Segmented<WorkspaceMode>
          label="Where this Session works"
          value={picked}
          onChange={setPicked}
          options={Object.values(WorkspaceMode).map((mode) => ({
            value: mode,
            label: WORKSPACE_LABELS[mode],
            detail: mode === session.workspace_mode ? ' (now)' : undefined,
          }))}
        />
        <p className="m-0">
          {changed
            ? picked === WorkspaceMode.Folder
              ? `${session.branch ?? 'Its branch'} is checked out in the Repo's own folder, which must have no changes.`
              : `The Session moves to a worktree of its own on ${session.branch ?? 'its branch'}; the Repo folder stays as it is.`
            : 'Pick the other workspace to move the Session there.'}
        </p>
      </div>
    </ConfirmDialog>
  );
}
