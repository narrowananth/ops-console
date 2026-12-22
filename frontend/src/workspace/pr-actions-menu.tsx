import { PrCapability, PrState, type PullRequestDetail } from '@ops-console/shared';
import { MenuButton, MenuItem } from '../browser/menu-button';
import { useEditPullRequest } from '../lib/pr-host-queries';
import { writeError } from './pr-merge';

/** The pull request's ⋯ menu: Convert to draft, or Ready for review, where the host offers it on an open one. */
export function PrActionsMenu({ pr }: { pr: PullRequestDetail }) {
  const edit = useEditPullRequest(pr.repo_id, pr.number);
  const error = writeError(edit.error);
  if (pr.state !== PrState.Open || !pr.capabilities.includes(PrCapability.Draft)) return null;
  return (
    <>
      <MenuButton
        icon
        label="More actions"
        title="More actions"
        width="w-60"
        menuChildren={(close) => (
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
    </>
  );
}
