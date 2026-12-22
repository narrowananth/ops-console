import { ISSUE_PAGE_TRACKERS, issueRef, issueReferences, issueTrackerPlace } from '@ops-console/shared';
import { Link } from 'react-router-dom';
import { useIssueTracker } from '../lib/palette-queries';
import { issuePath } from './issue-parts';

/**
 * The issues a pull request names in its title, description or branch, on its Repo's tracker, each a chip that opens it
 * on the Issues page. Nothing shows for a Repo whose tracker the Issues page does not read.
 */
export function PrIssueChips({
  repoId,
  title,
  body,
  branch,
}: {
  repoId: string;
  title: string;
  body: string;
  branch: string;
}) {
  const tracker = useIssueTracker(repoId).data ?? null;
  const place = tracker === null ? null : issueTrackerPlace(tracker);
  if (place === null || !ISSUE_PAGE_TRACKERS.includes(place.kind)) return null;
  const keys = issueReferences(place.kind, place.scope, title, body, branch);
  if (keys.length === 0) return null;
  return (
    <ul aria-label="Issues" className="m-0 flex list-none flex-wrap items-center gap-1.5 p-0">
      {keys.map((key) => (
        <li key={key}>
          <Link
            to={issuePath(repoId, key)}
            title={`Open ${issueRef(place.kind, key)} on the Issues page`}
            className="inline-flex items-center gap-1 rounded-full border border-line bg-card px-2 py-0.5 font-mono text-xs text-text no-underline hover:bg-neutral-200"
          >
            <svg
              width="11"
              height="11"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              aria-hidden
            >
              <circle cx="8" cy="8" r="5.75" />
              <circle cx="8" cy="8" r="1.25" fill="currentColor" />
            </svg>
            {issueRef(place.kind, key)}
          </Link>
        </li>
      ))}
    </ul>
  );
}
