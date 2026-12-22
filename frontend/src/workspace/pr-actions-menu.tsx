import { changeRequestNoun, PrCapability, PrState, type PullRequestDetail } from '@ops-console/shared';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import {
  useAutoMerge,
  useDeleteBranch,
  useEditPullRequest,
  useRepoStar,
  useRevertPullRequest,
  useSetRepoStar,
  useUpdateBranch,
} from '../lib/pr-host-queries';
import { pullRequestPath } from './links';
import { MergeDialog, writeError } from './pr-merge';

type Asking = 'edit' | 'close' | 'delete-branch' | 'revert' | 'auto-merge' | null;

const MENU_SEP = <hr aria-hidden className="my-1 border-0 border-t border-line" />;

/**
 * The pull request's ⋯ menu: what the host lets the operator do beyond review and merge. Each item shows only when the
 * host offers it and the pull request's state allows it; Close, Delete branch and Revert ask first.
 */
export function PrActionsMenu({ pr, onRequestChanges }: { pr: PullRequestDetail; onRequestChanges: () => void }) {
  const navigate = useNavigate();
  const can = (capability: PrCapability) => pr.capabilities.includes(capability);
  const noun = changeRequestNoun(pr.host);
  const open = pr.state === PrState.Open;
  const [asking, setAsking] = useState<Asking>(null);
  const edit = useEditPullRequest(pr.repo_id, pr.number);
  const update = useUpdateBranch(pr.repo_id, pr.number);
  const remove = useDeleteBranch(pr.repo_id, pr.number);
  const auto = useAutoMerge(pr.repo_id, pr.number);
  const revert = useRevertPullRequest(pr.repo_id, pr.number);
  const star = useRepoStar(pr.repo_id, true);
  const setStar = useSetRepoStar(pr.repo_id);
  const error = writeError(edit.error ?? update.error ?? auto.error ?? setStar.error);
  const ask = (next: Asking, close: () => void) => {
    close();
    edit.reset();
    remove.reset();
    revert.reset();
    setAsking(next);
  };

  return (
    <>
      <MenuButton
        icon
        label="More actions"
        title="More actions"
        width="w-60"
        menuChildren={(close) => (
          <>
            {can(PrCapability.Edit) && (
              <MenuItem title={`Edit the ${noun.long}'s title and description`} onClick={() => ask('edit', close)}>
                Edit title and description
              </MenuItem>
            )}
            {open && can(PrCapability.Draft) && (
              <MenuItem
                title={
                  pr.draft
                    ? 'Mark it ready, so reviewers are asked and it can merge'
                    : 'Mark it a draft, not ready for review yet'
                }
                disabled={edit.isPending}
                onClick={() => {
                  close();
                  edit.mutate({ draft: !pr.draft });
                }}
              >
                {pr.draft ? 'Ready for review' : 'Convert to draft'}
              </MenuItem>
            )}
            {open && can(PrCapability.UpdateBranch) && (
              <MenuItem
                title={`Bring ${pr.base_branch}'s new commits into ${pr.branch} on the host`}
                disabled={update.isPending}
                onClick={() => {
                  close();
                  update.mutate(pr.head_sha);
                }}
              >
                Update branch
              </MenuItem>
            )}
            {open && can(PrCapability.AutoMerge) && (
              <MenuItem
                title={
                  pr.auto_merge
                    ? 'Stop the host merging it on its own'
                    : 'Have the host merge it once checks and reviews pass'
                }
                disabled={auto.isPending}
                onClick={() => {
                  close();
                  if (pr.auto_merge) auto.mutate(null);
                  else setAsking('auto-merge');
                }}
              >
                {pr.auto_merge ? 'Turn off auto-merge' : 'Merge when ready…'}
              </MenuItem>
            )}
            {!pr.is_mine && open && (
              <MenuItem
                title="Say what needs to change. It posts a review on the Git host that asks the author for changes."
                onClick={() => {
                  close();
                  onRequestChanges();
                }}
              >
                Request changes
              </MenuItem>
            )}
            {pr.state === PrState.Merged && (
              <MenuItem
                title={`Open a ${noun.long} that undoes this one's merge on ${pr.base_branch}`}
                onClick={() => ask('revert', close)}
              >
                Revert…
              </MenuItem>
            )}
            {!open && can(PrCapability.DeleteBranch) && (
              <MenuItem title={`Delete ${pr.branch} on the host`} onClick={() => ask('delete-branch', close)}>
                Delete branch…
              </MenuItem>
            )}
            {can(PrCapability.Close) && pr.state !== PrState.Merged && (
              <>
                {MENU_SEP}
                {open ? (
                  <MenuItem title={`Close the ${noun.long} without merging`} onClick={() => ask('close', close)}>
                    Close {noun.short}…
                  </MenuItem>
                ) : (
                  <MenuItem
                    title={`Open the ${noun.long} again`}
                    disabled={edit.isPending}
                    onClick={() => {
                      close();
                      edit.mutate({ state: 'open' });
                    }}
                  >
                    Reopen {noun.short}
                  </MenuItem>
                )}
              </>
            )}
            {star.data !== undefined && (
              <>
                {MENU_SEP}
                <MenuItem
                  title="Star or unstar the repository on the host, as you"
                  disabled={setStar.isPending}
                  onClick={() => {
                    close();
                    setStar.mutate(!star.data);
                  }}
                >
                  {star.data ? 'Unstar repository' : 'Star repository'}
                </MenuItem>
              </>
            )}
          </>
        )}
      >
        <span aria-hidden className="text-base leading-none">
          ⋯
        </span>
      </MenuButton>
      {error && (
        <span role="alert" className="w-full text-right text-xs text-accent-700">
          {error}
        </span>
      )}
      {asking === 'edit' && <EditDialog pr={pr} edit={edit} onClose={() => setAsking(null)} />}
      {asking === 'auto-merge' && <MergeDialog pr={pr} autoOnly onClose={() => setAsking(null)} />}
      {asking === 'close' && (
        <ConfirmDialog
          title={`Close #${pr.number}?`}
          action={`Close ${noun.short}`}
          pending={edit.isPending}
          error={writeError(edit.error)}
          onCancel={() => setAsking(null)}
          onConfirm={() => edit.mutate({ state: 'closed' }, { onSuccess: () => setAsking(null) })}
        >
          It closes on the host without merging. You can reopen it later.
        </ConfirmDialog>
      )}
      {asking === 'delete-branch' && (
        <ConfirmDialog
          title={`Delete ${pr.branch}?`}
          action="Delete branch"
          pending={remove.isPending}
          error={writeError(remove.error)}
          onCancel={() => setAsking(null)}
          onConfirm={() => remove.mutate(undefined, { onSuccess: () => setAsking(null) })}
        >
          The branch is deleted on the host. Commits that were merged stay on {pr.base_branch}.
        </ConfirmDialog>
      )}
      {asking === 'revert' && (
        <ConfirmDialog
          title={`Revert #${pr.number}?`}
          action={`Open revert ${noun.short}`}
          pending={revert.isPending}
          error={writeError(revert.error)}
          onCancel={() => setAsking(null)}
          onConfirm={() =>
            revert.mutate(undefined, {
              onSuccess: (opened) => {
                setAsking(null);
                navigate(pullRequestPath(pr.repo_id, opened.number));
              },
            })
          }
        >
          The console makes a branch from {pr.base_branch} that undoes this merge, pushes it and opens a {noun.long} for
          it. Your checkout is left alone.
        </ConfirmDialog>
      )}
    </>
  );
}

/** Edit the title and description, in a dialog that starts on the title. */
function EditDialog({
  pr,
  edit,
  onClose,
}: {
  pr: PullRequestDetail;
  edit: ReturnType<typeof useEditPullRequest>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(pr.title);
  const [body, setBody] = useState(pr.body);
  const titleField = useRef<HTMLInputElement>(null);
  const changed = title.trim() !== pr.title || body !== pr.body;
  return (
    <ConfirmDialog
      title="Edit title and description"
      action="Save"
      initialFocus={titleField}
      pending={edit.isPending}
      disabled={title.trim() === '' || !changed}
      error={writeError(edit.error)}
      onCancel={onClose}
      onConfirm={() =>
        edit.mutate(
          {
            ...(title.trim() !== pr.title ? { title: title.trim() } : {}),
            ...(body !== pr.body ? { body } : {}),
          },
          { onSuccess: onClose },
        )
      }
    >
      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-xs font-semibold">
          Title
          <input
            ref={titleField}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="rounded-md border border-divider bg-card px-2 py-1.5 text-[13px] font-normal text-text"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold">
          Description
          <textarea
            value={body}
            rows={8}
            onChange={(event) => setBody(event.target.value)}
            className="resize-y rounded-md border border-divider bg-card px-2 py-1.5 font-mono text-xs font-normal text-text"
          />
        </label>
      </div>
    </ConfirmDialog>
  );
}
