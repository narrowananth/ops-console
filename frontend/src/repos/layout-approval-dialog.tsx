import { type LayoutCommand, PROJECT_FILE_NAME, type Repo } from '@ops-console/shared';
import { useEffect, useRef } from 'react';
import { Button } from '../components/ui/button';
import { CodeBlock } from '../components/ui/code-block';
import { useLayoutApproval } from '../lib/project-file-queries';

const WHAT: Record<LayoutCommand['kind'], string> = {
  create: 'Makes each Session worktree in place of the console',
  remove: 'Runs before the console removes a Session worktree',
};

/**
 * The Repo's Worktree layout commands as its `ops-console.json` writes them, each with Approve or Revoke. An approval is
 * of this exact text on this machine; a change to the file asks again. Agents can never approve.
 */
export function LayoutApprovalDialog({ repo, onClose }: { repo: Repo; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const approval = useLayoutApproval();
  useEffect(() => {
    const box = dialog.current;
    if (!box || box.open) return;
    box.showModal();
    return () => box.close();
  }, []);
  return (
    <dialog
      data-slot="dialog"
      ref={dialog}
      aria-label={`Worktree layout of ${repo.name}`}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="m-auto w-[min(42rem,calc(100vw-2rem))] rounded-xl border border-line bg-card p-0 text-text shadow-xl backdrop:bg-black/30"
    >
      <div className="flex flex-col gap-4 p-5">
        <h2 className="m-0 font-heading text-base">Worktree layout · {repo.name}</h2>
        <p className="m-0 text-xs text-neutral-700">
          {repo.name}'s {PROJECT_FILE_NAME} makes its Session worktrees with these shell commands. They run as you, in
          the Repo's folder, with ten minutes each. Read each one before you approve it: the approval holds for this
          exact text on this machine.
        </p>
        {repo.project_file.layout_denied !== null && (
          <p role="note" className="m-0 text-xs text-warn">
            {repo.project_file.layout_denied} No Session runs these commands, approved or not.
          </p>
        )}
        {repo.project_file.layout.length === 0 && (
          <p className="m-0 text-xs text-neutral-700">The file has no worktreeLayout any more.</p>
        )}
        {repo.project_file.layout.map((command) => (
          <section key={command.kind} aria-label={`worktreeLayout.${command.kind}`} className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <span className="flex-1 text-sm">
                <span className="font-mono font-semibold">worktreeLayout.{command.kind}</span>
                <span className="text-neutral-700"> · {WHAT[command.kind]}</span>
              </span>
              <span
                className={`rounded-full px-2 py-px text-[11px] font-semibold ${command.approved ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn'}`}
              >
                {command.approved ? 'Approved' : 'Not approved'}
              </span>
            </div>
            <CodeBlock
              text={command.command}
              tone="light"
              className="m-0 max-h-48 overflow-auto whitespace-pre-wrap rounded-md border border-line bg-surface p-3 font-mono text-xs"
            />
            <div className="flex justify-end">
              <Button
                variant={command.approved ? 'secondary' : 'primary'}
                className="px-2.5 py-1 text-xs"
                disabled={approval.isPending || (!command.approved && repo.project_file.layout_denied !== null)}
                onClick={() =>
                  approval.mutate({
                    repoId: repo.id,
                    kind: command.kind,
                    command: command.command,
                    approve: !command.approved,
                  })
                }
              >
                {command.approved ? 'Revoke' : 'Approve this text'}
              </Button>
            </div>
          </section>
        ))}
        {approval.isError && (
          <p role="alert" className="m-0 text-xs text-warn">
            {approval.error.message}
          </p>
        )}
        <div className="flex justify-end">
          <Button variant="plain" className="px-2.5 py-1 text-xs" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </dialog>
  );
}
