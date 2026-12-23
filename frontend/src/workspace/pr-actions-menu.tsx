import { PrCapability, PrState, type PullRequestDetail } from '@ops-console/shared';
import { useState } from 'react';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { useEditPullRequest } from '../lib/pr-host-queries';
import { writeError } from './pr-merge';

/**
 * The pull request's ⋯ menu on an open one: Convert to draft or Ready for review, and Decline (close it unmerged),
 * where the host offers each.
 */
export function PrActionsMenu({ pr }: { pr: PullRequestDetail }) {
  const edit = useEditPullRequest(pr.repo_id, pr.number);
  const [declining, setDeclining] = useState(false);
  const error = writeError(edit.error);
  const draft = pr.capabilities.includes(PrCapability.Draft);
  const close = pr.capabilities.includes(PrCapability.Close);
  if (pr.state !== PrState.Open || (!draft && !close)) return null;
  return (
    <>
      <MenuButton
        icon
        label="More actions"
        title="More actions"
        width="w-60"
        menuChildren={(done) => (
          <>
            {draft && (
              <MenuItem
                title={
                  pr.draft
                    ? 'Mark it ready, so reviewers are asked and it can merge'
                    : 'Mark it a draft, not ready for review yet'
                }
                disabled={edit.isPending}
                onClick={() => {
                  done();
                  edit.mutate({ draft: !pr.draft });
                }}
              >
                {pr.draft ? 'Ready for review' : 'Convert to draft'}
              </MenuItem>
            )}
            {close && (
              <MenuItem
                title="Close it on the Git host without merging. You confirm first."
                disabled={edit.isPending}
                onClick={() => {
                  done();
                  setDeclining(true);
                }}
              >
                Decline…
              </MenuItem>
            )}
          </>
        )}
      >
        <span aria-hidden className="text-base leading-none">
          ⋯
        </span>
      </MenuButton>
      {declining && (
        <ConfirmDialog
          title={`Decline #${pr.number}?`}
          action="Decline"
          pending={edit.isPending}
          onConfirm={() => edit.mutate({ state: 'closed' }, { onSuccess: () => setDeclining(false) })}
          onCancel={() => setDeclining(false)}
        >
          It closes on the Git host without merging. Its branch stays.
        </ConfirmDialog>
      )}
      {error && (
        <span role="alert" className="w-full text-right text-xs text-accent-700">
          {error}
        </span>
      )}
    </>
  );
}
