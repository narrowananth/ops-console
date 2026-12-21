import { PROJECT_FILE_NAME, type Repo } from '@ops-console/shared';
import { useState } from 'react';
import { AttachmentViewer } from '../components/ui/attachment-viewer';
import { RepoIcon } from '../components/ui/brand-icon';
import { useProjectFileText, useRepoIcon } from '../lib/project-file-queries';
import { LayoutApprovalDialog } from './layout-approval-dialog';
import { RepoActionsDialog } from './repo-actions-dialog';

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;

/** The Repo's own icon (the file's `iconPath`, then the usual places), else its Git host's. */
export function RepoAvatar({ repo }: { repo: Repo }) {
  const icon = useRepoIcon(repo.id, repo.project_file.icon_path);
  if (icon.data) {
    return <img src={icon.data} alt="" className="size-9 flex-none rounded-lg object-contain" />;
  }
  return <RepoIcon host={repo.host} size="lg" />;
}

/**
 * What the Repo card says of the Repo's `ops-console.json` and its Actions: the scripts with a View link, the error of
 * an invalid file, keys it does not know, and a Worktree layout that waits for approval.
 */
export function ProjectFileLine({ repo }: { repo: Repo }) {
  const file = repo.project_file;
  const [viewing, setViewing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [approving, setApproving] = useState(false);
  const text = useProjectFileText(repo.id, viewing);
  const pending = file.layout.filter((command) => !command.approved);
  const link = 'cursor-pointer border-0 bg-transparent p-0 text-xs text-accent underline-offset-2 hover:underline';
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {file.status === 'ok' && (
          <span>
            <span className="font-mono">{PROJECT_FILE_NAME}</span>: {plural(file.script_count, 'script')}{' '}
            <button type="button" className={link} onClick={() => setViewing(true)}>
              View
            </button>
          </span>
        )}
        {file.status === 'invalid' && (
          <span role="alert" className="text-warn">
            {PROJECT_FILE_NAME} is invalid: {file.error}{' '}
            <button type="button" className={link} onClick={() => setViewing(true)}>
              View
            </button>
          </span>
        )}
        <button
          type="button"
          className={link}
          title="This Repo's Actions: its own and its ops-console.json's"
          onClick={() => setEditing(true)}
        >
          Actions{repo.actions.length > 0 ? ` (${repo.actions.length} own)` : ''}
        </button>
      </div>
      {file.unknown_keys.length > 0 && (
        <span className="text-neutral-700">
          Keys the console does not read: <span className="font-mono">{file.unknown_keys.join(', ')}</span>
        </span>
      )}
      {pending.length > 0 && (
        <span className="text-warn">
          Its worktree layout needs your approval before Sessions can start.{' '}
          <button type="button" className={link} onClick={() => setApproving(true)}>
            Review
          </button>
        </span>
      )}
      {viewing && text.data && (
        <AttachmentViewer viewed={{ name: text.data.name, text: text.data.text }} onClose={() => setViewing(false)} />
      )}
      {viewing && text.isError && (
        <span role="alert" className="text-warn">
          Could not read it: {text.error.message}
        </span>
      )}
      {editing && <RepoActionsDialog repo={repo} onClose={() => setEditing(false)} />}
      {approving && <LayoutApprovalDialog repo={repo} onClose={() => setApproving(false)} />}
    </div>
  );
}
