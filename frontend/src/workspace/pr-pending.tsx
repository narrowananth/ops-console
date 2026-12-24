import { type PendingComment, PrReviewEvent, type PullRequestDetail, pendingCommentSchema } from '@ops-console/shared';
import { z } from 'zod';
import { Button, Spinner } from '../components/ui/button';
import { useReviewPullRequest } from '../lib/queries';
import { setStored, useStored, useStoredValue } from '../lib/remember';
import { writeError } from './pr-merge';

const PENDING = z.array(pendingCommentSchema);
const NONE: PendingComment[] = [];

const keyOf = (pr: PullRequestDetail) => `workspace.pr-pending.${pr.repo_id}#${pr.number}`;

/**
 * Line comments the operator added to a review they have not sent: kept in this browser per pull request, so a reload
 * keeps them, and sent together with the review.
 */
export function usePendingReview(pr: PullRequestDetail) {
  const key = keyOf(pr);
  const comments = useStoredValue(key, PENDING, NONE);
  const update = (next: (now: PendingComment[]) => PendingComment[]) => setStored(key, PENDING, NONE, next);
  return {
    comments,
    add: (comment: PendingComment) => update((now) => [...now, comment]),
    remove: (index: number) => update((now) => now.filter((_, at) => at !== index)),
    clear: () => update(() => []),
  };
}

/** One pending comment under its line: what it says, and Remove. */
export function PendingCommentCard({ comment, onRemove }: { comment: PendingComment; onRemove: () => void }) {
  return (
    <div
      role="note"
      aria-label={`Pending comment on line ${comment.line}`}
      className="flex items-start gap-2 rounded-xl border border-dashed border-warn/60 bg-card px-3 py-2 font-body text-[13px]"
    >
      <span className="flex-none rounded-full bg-warn/15 px-1.5 py-px text-[11px] font-semibold text-warn">
        Pending
      </span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap">{comment.body}</span>
      <button
        type="button"
        onClick={onRemove}
        className="flex-none cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 hover:underline"
      >
        Remove
      </button>
    </div>
  );
}

/**
 * The review the operator is writing: its pending line comments and a summary, sent as one review that comments,
 * approves or asks for changes, at the commit they read. Shown while at least one comment waits.
 */
export function PendingReviewBar({ pr }: { pr: PullRequestDetail }) {
  const pending = usePendingReview(pr);
  const review = useReviewPullRequest(pr.repo_id, pr.number);
  const [summary, setSummary] = useStored(
    `workspace.draft.${pr.repo_id}#${pr.number}.summary`,
    z.string(),
    '',
    'typing',
  );
  const count = pending.comments.length;
  if (count === 0) return null;
  const send = (event: PrReviewEvent) =>
    void review
      .mutateAsync({
        event,
        ...(summary.trim() ? { body: summary.trim() } : {}),
        comments: pending.comments,
        expected_head_sha: pr.head_sha,
      })
      .then(
        () => {
          pending.clear();
          setSummary('');
        },
        () => {}, // The bar shows the error.
      );
  const BTN = 'px-2.5 py-1 text-xs';
  const error = writeError(review.error);
  return (
    <section
      aria-label="Pending review"
      className="flex flex-col gap-2 self-stretch rounded-xl border border-warn/50 bg-warn/5 px-3.5 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <strong className="text-[13px]">
          Your review · {count} pending {count === 1 ? 'comment' : 'comments'}
        </strong>
        <span className="text-xs text-neutral-700">They go to the Git host together when you send the review.</span>
      </div>
      <textarea
        aria-label="Review summary"
        value={summary}
        rows={2}
        placeholder="Summary (optional)"
        onChange={(event) => setSummary(event.target.value)}
        className="min-w-0 resize-y rounded-md border border-divider bg-card px-2 py-1 text-xs text-text"
      />
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {error && (
          <span role="alert" className="mr-auto text-xs text-accent-700">
            {error}
          </span>
        )}
        <Button className={BTN} disabled={review.isPending} onClick={pending.clear}>
          Discard
        </Button>
        <Button className={BTN} disabled={review.isPending} onClick={() => send(PrReviewEvent.Comment)}>
          {review.isPending && review.variables?.event === PrReviewEvent.Comment && <Spinner />}
          Send as comments
        </Button>
        {!pr.is_mine && (
          <>
            <Button className={BTN} disabled={review.isPending} onClick={() => send(PrReviewEvent.RequestChanges)}>
              Request changes
            </Button>
            <Button
              variant="primary"
              className={BTN}
              disabled={review.isPending}
              onClick={() => send(PrReviewEvent.Approve)}
            >
              Approve
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
