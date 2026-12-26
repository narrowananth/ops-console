import type { SessionCheckpoints } from '@ops-console/shared';
import { useEffect, useRef } from 'react';
import { dropWhileAsking } from '../appearance/theme-css';
import { Button, Spinner } from '../components/ui/button';

/**
 * Whether Revert files too can put the files back to just before `messageId`: a ready Turn checkpoint before its turn,
 * and no other Session working in the folder. `why` says what stops it.
 */
export function fileRestore(
  checkpoints: SessionCheckpoints | undefined,
  messageId: string,
): { ok: boolean; why: string | null } {
  if (checkpoints === undefined) return { ok: false, why: 'Reading the Turn checkpoints…' };
  if (checkpoints.meta.files_restore_refused) return { ok: false, why: checkpoints.meta.files_restore_refused };
  const turn = checkpoints.data.find((row) => row.message_id === messageId);
  const before = turn ? checkpoints.data.find((row) => row.ordinal === turn.ordinal - 1) : undefined;
  if (before?.status !== 'ready') {
    return {
      ok: false,
      why: 'No Turn checkpoint before this message holds the files: the folder is not a git repository, or the turn ran before checkpoints.',
    };
  }
  return { ok: true, why: null };
}

/**
 * Edit from here (T3 Code's rewind): the conversation goes back to just before the message, which returns to the
 * composer. Revert and keep changes leaves the files; Revert files too puts them back as the checkpoint before the
 * message held them, the operator's own edits since included. Focus starts on Cancel.
 */
export function RewindDialog({
  restore,
  pending,
  error,
  onRewind,
  onCancel,
}: {
  restore: { ok: boolean; why: string | null };
  pending: boolean;
  error: string | null;
  onRewind: (restoreFiles: boolean) => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    dropWhileAsking();
    box.showModal();
    cancel.current?.focus();
    return () => box.close();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      data-slot="dialog"
      ref={dialog}
      role="alertdialog"
      aria-labelledby="rewind-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onCancel();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !pending) onCancel();
      }}
      className="m-auto w-[min(480px,calc(100vw-32px))] rounded-xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <div className="flex flex-col gap-2 px-5 pt-5 pb-4 text-[13px] text-neutral-700">
        <h2 id="rewind-title" className="m-0 font-heading text-base text-text">
          Edit from here?
        </h2>
        <p className="m-0">
          The conversation goes back to just before this message, which returns to the box to edit. Later messages leave
          the conversation and the agent’s history. What the agent did outside the folder is not undone.
        </p>
        <p className="m-0">
          <strong className="text-text">Revert files too</strong> also puts the files back as they were before this
          message, your own edits since included.
        </p>
        {!restore.ok && restore.why && <p className="m-0 text-xs">Revert files too is off: {restore.why}</p>}
        {error && (
          <p role="alert" className="m-0 text-xs text-accent-700">
            {error}
          </p>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-line bg-surface/40 px-5 py-3">
        <Button ref={cancel} className="px-3 py-1.5 text-xs" disabled={pending} onClick={onCancel}>
          Cancel
        </Button>
        <Button className="px-3 py-1.5 text-xs" disabled={pending} onClick={() => onRewind(false)}>
          Revert and keep changes
        </Button>
        <Button
          variant="primary"
          className="px-3 py-1.5 text-xs"
          disabled={pending || !restore.ok}
          title={restore.ok ? 'Put the files back as they were before this message' : (restore.why ?? undefined)}
          onClick={() => onRewind(true)}
        >
          {pending && <Spinner />}
          Revert files too
        </Button>
      </div>
    </dialog>
  );
}
