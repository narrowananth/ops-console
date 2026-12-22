import { changeRequestNoun } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { pullRequestOf } from '../app/web-links';
import { BranchIcon, PullRequestIcon } from '../components/ui/icons';
import { usePullRequestPreview } from '../lib/pr-host-queries';
import { useRepos } from '../lib/queries';
import { HoverCard, PULL_COLOUR } from './session-hover-card';

const CHECKS: Record<string, string> = {
  passed: 'Checks passed',
  failed: 'Checks failed',
  running: 'Checks running',
  none: 'No checks',
};

const REVIEW: Record<string, string> = {
  approved: 'Approved',
  changes_requested: 'Changes requested',
  none: 'Not reviewed yet',
};

/** What the hover card of a pull request link says, read from the host when the card opens. */
function PullRequestLinkCard({ url }: { url: string }) {
  const preview = usePullRequestPreview(url, true);
  if (preview.isPending) return <span className="text-neutral-700">Reading the pull request…</span>;
  if (preview.isError) return <span className="text-neutral-700">{preview.error.message}</span>;
  const pr = preview.data;
  const state = pr.draft && pr.state === 'open' ? 'Draft' : `${pr.state[0]?.toUpperCase()}${pr.state.slice(1)}`;
  const colour = PULL_COLOUR[pr.state as keyof typeof PULL_COLOUR] ?? PULL_COLOUR.unknown;
  return (
    <>
      <div className="flex items-start gap-2">
        <span aria-hidden className={`mt-0.5 flex-none [&>svg]:size-3.5 ${colour}`}>
          <PullRequestIcon />
        </span>
        <span className="text-[13px] leading-snug font-medium break-words">{pr.title}</span>
      </div>
      <div className="text-neutral-700">
        {pr.slug} #{pr.number} · {state} {changeRequestNoun(pr.host).long} by {pr.author}
      </div>
      <div className="flex min-w-0 items-center gap-2 text-neutral-800">
        <span aria-hidden className="size-3.5 flex-none text-neutral-600 [&>svg]:size-3.5">
          <BranchIcon />
        </span>
        <span className="min-w-0 truncate font-mono">
          {pr.branch} → {pr.base_branch}
        </span>
      </div>
      <div className="text-neutral-800">
        {CHECKS[pr.checks] ?? pr.checks} · {REVIEW[pr.review_state] ?? pr.review_state}
      </div>
    </>
  );
}

/** A link that names a pull request of an imported Repo shows its card on hover; any other link stays as it is. */
export function PullRequestLinkPreview({ href, children }: { href: string; children: ReactNode }) {
  const repos = useRepos();
  if (pullRequestOf(href, repos.data?.data ?? []) === null) return <>{children}</>;
  return <HoverCard card={() => <PullRequestLinkCard url={href} />}>{children}</HoverCard>;
}
