import { DiffSource, GIT_ACTION_LABELS, type GitAction } from '@ops-console/shared';
import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import { Button } from '../components/ui/button';
import { Checkbox } from '../components/ui/checkbox';
import { useSessionDiff } from '../lib/queries';
import { useStored } from '../lib/remember';

/** What the operator confirmed: the message, the files kept ticked (all when undefined), and a new branch or not. */
export type CommitChoice = { message: string; file_paths?: string[]; new_branch: boolean };

/** Where the message being written for a checkout's next commit is kept. */
export const commitMessageKey = (sessionId: string, repoId: string | null) =>
  `workspace.commit-message.${sessionId}.${repoId ?? ''}`;

/**
 * Commits what the agent or the operator changed in the checkout, and runs the rest of the chain (push, pull request)
 * after it. Each uncommitted file is listed ticked; the operator unticks what to leave out. A blank message is written
 * from the file names; the typed one is kept until the commit is made. "Commit on new branch" makes a branch first, named by Branch naming;
 * on the default branch with a push in the chain, that is the only way through.
 */
export function CommitDialog({
  sessionId,
  repoId,
  branch,
  action,
  newBranch,
  onRun,
  onClose,
}: {
  sessionId: string;
  /** An Opened Repo; null for the Session's own checkout. */
  repoId: string | null;
  branch: string;
  /** Commit, Commit & push, or Commit, push & PR. */
  action: GitAction;
  /** The work moves to a new branch first: the default-branch dialog said so. */
  newBranch: boolean;
  onRun: (choice: CommitChoice) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [message, setMessage] = useStored(commitMessageKey(sessionId, repoId), z.string(), '', 'typing');
  const changes = useSessionDiff(sessionId, true, { source: DiffSource.Uncommitted, repo_id: repoId });
  const files = changes.data?.files ?? [];
  // Unticked files, by path: a file that appears later is ticked.
  const [left, setLeft] = useState<Set<string>>(new Set());
  const kept = files.filter((file) => !left.has(file.name));

  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    field.current?.focus();
    return () => box.close();
  }, []);

  const go = (new_branch: boolean) => {
    const all = kept.length === files.length;
    onRun({ message, new_branch, ...(all ? {} : { file_paths: kept.map((file) => file.name) }) });
    onClose();
  };
  const toggle = (name: string, on: boolean) =>
    setLeft((now) => {
      const next = new Set(now);
      if (on) next.delete(name);
      else next.add(name);
      return next;
    });
  const label = GIT_ACTION_LABELS[action];
  const nothing = changes.isSuccess && kept.length === 0;

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a modal dialog natively; the click is the backdrop
    <dialog
      data-slot="dialog"
      ref={dialog}
      aria-labelledby="commit-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-auto w-[min(600px,calc(100vw-32px))] rounded-2xl border border-line bg-card p-0 text-text shadow-2xl backdrop:bg-scrim/35"
    >
      <div className="flex flex-col gap-3 px-6 pt-5 pb-4">
        <h2 id="commit-title" className="m-0 font-heading text-lg">
          Commit changes
        </h2>
        <p className="m-0 text-sm text-neutral-700">
          {newBranch
            ? `${branch} is the default branch: the work moves to a new branch first, named by Branch naming. `
            : ''}
          Untick a file to leave it out. Leave the message blank to have one written from the file names.
        </p>
        <div className="flex items-baseline gap-2 text-sm">
          <span className="text-neutral-700">Branch</span>
          <span className="min-w-0 truncate font-mono">{branch}</span>
        </div>
        <fieldset className="m-0 flex flex-col gap-0 rounded-xl border border-line bg-surface/50 p-0">
          <legend className="sr-only">Files to commit</legend>
          <label className="flex items-center gap-2.5 border-b border-line px-3 py-2 text-xs font-semibold">
            <Checkbox
              checked={files.length > 0 && kept.length === files.length}
              indeterminate={kept.length > 0 && kept.length < files.length}
              disabled={files.length === 0}
              onChange={(on) => setLeft(on ? new Set() : new Set(files.map((file) => file.name)))}
            />
            {changes.isPending
              ? 'Reading the changes…'
              : changes.isError
                ? `Could not read the changes: ${changes.error.message}`
                : `${kept.length} of ${files.length} ${files.length === 1 ? 'file' : 'files'}`}
          </label>
          <ul aria-label="Uncommitted files" className="m-0 max-h-56 list-none overflow-y-auto p-0">
            {files.map((file) => (
              <li key={file.name}>
                <label className="flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-xs hover:bg-neutral-200/60">
                  <Checkbox checked={!left.has(file.name)} onChange={(on) => toggle(file.name, on)} />
                  <span className="min-w-0 flex-1 truncate font-mono" title={file.name}>
                    {file.name}
                  </span>
                  <span className="flex-none font-mono">
                    <span className="text-diff-add-text">+{file.additions}</span>{' '}
                    <span className="text-diff-del-text">−{file.deletions}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
        <label className="flex flex-col gap-1.5 text-sm font-semibold">
          Commit message (optional)
          <textarea
            ref={field}
            value={message}
            placeholder="Leave empty to auto-generate"
            rows={3}
            onChange={(event) => setMessage(event.target.value)}
            className="w-full resize-y rounded-lg border border-divider bg-card px-3 py-2 text-sm font-normal text-text outline-none focus:border-accent-400"
          />
        </label>
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-6 py-3">
        <Button className="px-3 py-1.5 text-xs" onClick={onClose}>
          Cancel
        </Button>
        {!newBranch && (
          <Button className="px-3 py-1.5 text-xs" disabled={nothing} onClick={() => go(true)}>
            {label} on new branch
          </Button>
        )}
        <Button variant="primary" className="px-3 py-1.5 text-xs" disabled={nothing} onClick={() => go(newBranch)}>
          {newBranch ? `${label} on new branch` : label}
        </Button>
      </div>
    </dialog>
  );
}
