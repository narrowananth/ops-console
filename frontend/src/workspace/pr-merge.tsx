import { ErrorCode, PrCapability, PrMergeMethod, type PullRequestDetail } from '@ops-console/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Checkbox } from '../components/ui/checkbox';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Segmented } from '../components/ui/segmented';
import { ApiError } from '../lib/api';
import { useAutoMerge } from '../lib/pr-host-queries';
import { queryKeys, useMergePullRequest } from '../lib/queries';
import { useStartingMergeMethod } from './merge-methods';

export const METHOD_LABEL: Record<PrMergeMethod, string> = {
  [PrMergeMethod.Merge]: 'Merge commit',
  [PrMergeMethod.Squash]: 'Squash',
  [PrMergeMethod.Rebase]: 'Rebase',
};

const METHOD_TIP: Record<PrMergeMethod, string> = {
  [PrMergeMethod.Merge]: 'Keeps every commit and adds a merge commit on the base',
  [PrMergeMethod.Squash]: 'Lands the whole branch as one commit on the base',
  [PrMergeMethod.Rebase]: 'Puts each commit on top of the base, with no merge commit',
};

/** What a refused write says when the pull request moved past the commit the operator read. */
export function writeError(error: Error | null): string | null {
  if (error === null) return null;
  if (error instanceof ApiError && error.code === ErrorCode.HeadMoved) {
    return 'Someone pushed to the branch since you read it. The page now shows the new commit: read it, then try again.';
  }
  return error.message;
}

/**
 * Merge, asked first: the method the repository allows, Delete branch and, for a squash, Remove agent credit. It names
 * the commit the operator read, so a branch pushed to since is refused, not merged. Merge when ready sets auto-merge.
 */
export function MergeDialog({
  pr,
  autoOnly = false,
  onClose,
}: {
  pr: PullRequestDetail;
  /** Only Merge when ready: the pull request cannot merge yet. */
  autoOnly?: boolean;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const merge = useMergePullRequest(pr.repo_id, pr.number);
  const auto = useAutoMerge(pr.repo_id, pr.number);
  const methods = pr.merge_methods.length > 0 ? pr.merge_methods : [PrMergeMethod.Merge];
  // Settings › Diffs › Default merge method, when the repository allows it.
  const starting = useStartingMergeMethod(pr.merge_methods);
  // The operator's pick; until one, the starting method, read again once the settings arrive.
  const [picked, setMethod] = useState<PrMergeMethod | null>(null);
  const method =
    picked ?? (starting !== null && methods.includes(starting) ? starting : (methods[0] ?? PrMergeMethod.Merge));
  const canDelete = pr.capabilities.includes(PrCapability.DeleteBranch);
  const canAuto = pr.capabilities.includes(PrCapability.AutoMerge);
  const [deleteBranch, setDeleteBranch] = useState(canDelete);
  const [dropCredit, setDropCredit] = useState(false);
  // A refusal for a moved head reads the pull request again, so the dialog's next try names the new commit.
  const refused = (error: Error) => {
    if (error instanceof ApiError && error.code === ErrorCode.HeadMoved) {
      void client.invalidateQueries({ queryKey: queryKeys.pullRequest(pr.repo_id, pr.number) });
    }
  };
  const setAuto = () =>
    auto.mutate({ method, expected_head_sha: pr.head_sha }, { onSuccess: onClose, onError: refused });
  return (
    <ConfirmDialog
      title={autoOnly ? `Merge #${pr.number} when ready?` : `Merge #${pr.number}?`}
      action={autoOnly ? 'Merge when ready' : 'Merge'}
      pending={merge.isPending || auto.isPending}
      error={writeError(merge.error ?? auto.error)}
      alternative={canAuto && !autoOnly ? { action: 'Merge when ready', onConfirm: setAuto } : undefined}
      onCancel={onClose}
      onConfirm={() =>
        autoOnly
          ? setAuto()
          : merge.mutate(
              {
                expected_head_sha: pr.head_sha,
                method,
                delete_branch: canDelete && deleteBranch,
                remove_agent_credit: method === PrMergeMethod.Squash && dropCredit,
              },
              { onSuccess: onClose, onError: refused },
            )
      }
    >
      <div className="flex flex-col gap-3">
        <p className="m-0">
          {autoOnly ? 'Once checks and reviews pass, the host merges' : 'Merges'} {pr.branch} into {pr.base_branch} on
          the host at <code className="font-mono text-xs">{pr.head_sha.slice(0, 7)}</code>, the commit you read. If
          someone pushed since, the merge is refused.
        </p>
        {methods.length > 1 && (
          <Segmented
            label="Merge method"
            value={method}
            onChange={setMethod}
            options={methods.map((one) => ({ value: one, label: METHOD_LABEL[one], title: METHOD_TIP[one] }))}
          />
        )}
        {canDelete && !autoOnly && (
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={deleteBranch} onChange={setDeleteBranch} />
            Delete {pr.branch} after the merge
          </label>
        )}
        {method === PrMergeMethod.Squash && !autoOnly && (
          <label
            className="flex items-center gap-2 text-xs"
            title="Leaves Co-Authored-By lines that credit an AI agent out of the squashed commit's message"
          >
            <Checkbox checked={dropCredit} onChange={setDropCredit} />
            Remove agent credit from the message
          </label>
        )}
        {canAuto && !autoOnly && (
          <p className="m-0 text-xs text-neutral-700">
            Merge when ready sets the host to merge it by this method once checks and reviews pass.
          </p>
        )}
      </div>
    </ConfirmDialog>
  );
}
