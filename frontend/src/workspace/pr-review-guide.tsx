import { type PullRequestDetail, ReviewGuideAttention } from '@ops-console/shared';
import { Button, Spinner } from '../components/ui/button';
import { useReviewGuide, useWriteReviewGuide } from '../lib/queries';

const ATTENTION: Record<ReviewGuideAttention, string> = {
  [ReviewGuideAttention.Tradeoff]: 'Trade-off',
  [ReviewGuideAttention.Contract]: 'Contract',
  [ReviewGuideAttention.Product]: 'Product call',
  [ReviewGuideAttention.Risk]: 'Risk',
  [ReviewGuideAttention.Accessibility]: 'Accessibility',
};

/**
 * The Review guide tab: numbered stops through the pull request's diff, each with the files it owns, the one call it
 * asks the maintainer to make and questions about intent. A file opens in Files changed.
 */
export function PrReviewGuide({ pr, onOpenFile }: { pr: PullRequestDetail; onOpenFile: (name: string) => void }) {
  const guide = useReviewGuide(pr.repo_id, pr.number);
  const write = useWriteReviewGuide(pr.repo_id, pr.number);
  const data = guide.data ?? null;
  const writeButton = (label: string) => (
    <Button className="px-3 py-1.5 text-xs" disabled={write.isPending} onClick={() => write.mutate()}>
      {write.isPending && <Spinner />}
      {write.isPending ? 'Writing…' : label}
    </Button>
  );
  return (
    <section aria-label="Review guide" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-2 px-0.5">
        <h3 className="m-0 text-[15px]">Review guide</h3>
        <span className="flex-1 text-xs text-neutral-700">
          {data
            ? data.stale
              ? 'Written for an older head. Write it again for the newest commits.'
              : `${data.stops.length} ${data.stops.length === 1 ? 'stop' : 'stops'} through the diff, in reading order`
            : 'A tour of the change in reading order, written by the text generator that writes pull requests.'}
        </span>
        {!guide.isPending && writeButton(data ? 'Write again' : 'Write guide')}
      </div>
      {write.error && (
        <div role="alert" className="text-xs text-accent-700">
          {write.error.message}
        </div>
      )}
      {guide.isError && (
        <p className="m-0 text-[13px] text-neutral-700">Could not read the guide: {guide.error.message}</p>
      )}
      {data && (
        <ol className={`m-0 flex list-none flex-col gap-2.5 p-0 ${data.stale ? 'opacity-70' : ''}`}>
          {data.stops.map((stop, at) => (
            <li
              key={stop.title}
              aria-label={`Stop ${at + 1}: ${stop.title}`}
              className="flex gap-3 rounded-xl border border-line bg-card px-4 py-3 shadow-sm"
            >
              <span className="mt-0.5 grid size-6 flex-none place-items-center rounded-full bg-neutral-200 font-mono text-[11px] font-semibold">
                {at + 1}
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="text-[13px] font-semibold">{stop.title}</div>
                {stop.summary && <p className="m-0 text-[13px] text-neutral-800">{stop.summary}</p>}
                {stop.attention && (
                  <p className="m-0 rounded-lg bg-accent/10 px-2.5 py-1.5 text-xs">
                    <span className="font-semibold">{ATTENTION[stop.attention.kind]}: </span>
                    {stop.attention.note}
                  </p>
                )}
                {stop.files.length > 0 && (
                  <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                    {stop.files.map((file) => (
                      <li key={file.path} className="flex min-w-0 items-baseline gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => onOpenFile(file.path)}
                          className="cursor-pointer truncate border-0 bg-transparent p-0 font-mono text-accent hover:underline"
                        >
                          {file.path}
                        </button>
                        {file.note && <span className="truncate text-neutral-700">{file.note}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {stop.questions.map((question) => (
                  <p key={question} className="m-0 text-xs text-neutral-700 italic">
                    {question}
                  </p>
                ))}
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
