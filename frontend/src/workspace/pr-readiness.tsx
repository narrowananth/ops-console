import type { PullRequestDetail } from '@ops-console/shared';
import { readinessChecks, type Tone, ToneMark } from './pr-meta';

/** Where on Overview each check is told in full; a card's click scrolls there. */
export type ReadinessTarget = 'checks' | 'conflicts' | 'threads' | 'agent' | 'people';

const DOT: Record<Tone, string> = {
  ok: 'bg-ok',
  bad: 'bg-accent',
  run: 'bg-warn',
  wait: 'bg-neutral-300',
};

/**
 * Ready to merge?: the five merge checks as one row of chips, each its mark and what it says, after the count. A chip's
 * click opens where that check stands on Overview; its tooltip says why.
 */
export function ReadinessStrip({ pr, onJump }: { pr: PullRequestDetail; onJump: (target: ReadinessTarget) => void }) {
  const checks = readinessChecks(pr);
  const passed = checks.filter((one) => one.item.tone === 'ok').length;
  return (
    <section
      aria-label="Merge readiness"
      className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-line bg-card px-3.5 py-2.5 shadow-sm"
    >
      <h3 className="m-0 mr-1 text-[13px] font-bold">Ready to merge?</h3>
      <span className="mr-1.5 flex items-center gap-1.5 text-xs text-neutral-700">
        <span aria-hidden className="flex gap-0.75">
          {checks.map(({ label, item }) => (
            <i key={label} className={`block size-1.5 rounded-full ${DOT[item.tone]}`} />
          ))}
        </span>
        {passed} of {checks.length}
      </span>
      {checks.map(({ label, target, item }) => (
        <button
          key={label}
          type="button"
          aria-label={`${label}: ${item.title}`}
          title={[label, item.detail, item.tip].filter(Boolean).join(' · ')}
          onClick={() => onJump(target)}
          className="flex cursor-pointer items-center gap-1.5 rounded-full border-0 bg-bg py-1 pr-2.5 pl-1.5 text-xs whitespace-nowrap text-neutral-800 transition-colors hover:bg-neutral-200 hover:text-text"
        >
          <ToneMark tone={item.tone} />
          {item.title}
        </button>
      ))}
    </section>
  );
}
