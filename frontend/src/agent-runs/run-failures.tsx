import {
  AGENT_NAME,
  type Agent,
  accountNameOf,
  CLIPROXY_ACCOUNT_ID,
  type RunFailure,
  UsageRange,
} from '@ops-console/shared';
import { Link } from 'react-router-dom';
import { AgentBadge } from '../components/ui/agent-badge';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { useAgentAccounts, useRunFailures } from '../lib/queries';
import { useAddress } from '../lib/remember';
import { ascending } from '../lib/sort';
import { sessionPath } from '../workspace/links';
import { CLASS_FILTERS, ClassBadge, classesOf, ErrorText, RemovedChip } from './failure-look';
import { phraseOf, RangePicker, rangeOf } from './range-picker';
import { clock } from './run-look';

const DAY_MS = 86_400_000;

/** `2:14 PM` for today, `Mon 9:15 AM` within the week, `Nov 3, 9:15 AM` before. */
function when(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  if (at.getTime() >= midnight.getTime()) return clock(iso);
  if (at.getTime() >= midnight.getTime() - 6 * DAY_MS) {
    return `${at.toLocaleDateString([], { weekday: 'short' })} ${clock(iso)}`;
  }
  return `${at.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock(iso)}`;
}

const th = 'px-3 py-2 text-left text-[10px] font-bold tracking-wide text-neutral-700 uppercase whitespace-nowrap';
const td = 'px-3 py-2 align-top text-xs';
/** The account filter's value for every account; the address holds none. */
const ALL_ACCOUNTS = 'all';
const chip =
  'inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-text bg-text px-3 py-1 text-xs font-semibold text-card';

/** Where a failure happened: the subagent that failed, or the one whose step the run failed on. */
function whereOf(failure: RunFailure): string {
  if (failure.agent_id === null) return '—';
  return `${failure.agent_type ?? 'subagent'} · ${failure.agent_id}`;
}

function FailureRow({
  failure,
  account,
}: {
  failure: RunFailure;
  account: { name: string; removed: boolean; agent?: Agent };
}) {
  return (
    <tr data-testid="failure-row" className="border-t border-line first:border-t-0">
      <td className={`${td} font-mono whitespace-nowrap`} title={new Date(failure.at).toLocaleString()}>
        {when(failure.at)}
      </td>
      <td className={`${td} max-w-56`}>
        {failure.session_exists ? (
          <Link
            to={sessionPath(failure.session_id)}
            title="Open the Session that failed"
            className="block truncate text-text"
          >
            {failure.session_title}
          </Link>
        ) : (
          <span title={`${failure.session_title} (deleted)`} className="block truncate text-neutral-700">
            Deleted Session
          </span>
        )}
        <span className="block text-[10.5px] text-neutral-700">
          {failure.source === 'subagent' ? 'a subagent failed' : 'the run failed'}
        </span>
      </td>
      <td className={`${td} max-w-40`} title={account.name}>
        <span className="flex items-center gap-2">
          <span className="truncate">{account.name}</span>
          {account.agent && <AgentBadge agent={account.agent} />}
          {account.removed && <RemovedChip />}
        </span>
      </td>
      <td className={td}>
        <ClassBadge failureClass={failure.failure_class} />
      </td>
      <td className={`${td} w-full min-w-64`}>
        <div className="flex items-start gap-2">
          <ErrorText message={failure.message} />
        </div>
        {failure.code && <span className="font-mono text-[10.5px] text-neutral-700">{failure.code}</span>}
      </td>
      <td className={`${td} font-mono whitespace-nowrap`}>{failure.failed_tool ?? '—'}</td>
      <td className={`${td} font-mono whitespace-nowrap`}>{whereOf(failure)}</td>
      <td className={`${td} whitespace-nowrap`}>
        {failure.retryable === null ? '—' : failure.retryable ? 'May work' : 'No'}
      </td>
      <td className={`${td} font-mono whitespace-nowrap`}>{failure.resets_at ? when(failure.resets_at) : '—'}</td>
    </tr>
  );
}

/**
 * Every failed run and failed subagent the console kept for 90 days, newest first, each linked to the Session that
 * failed. The filters live in the address, so the Failed tile and the Usage page can open the table already narrowed.
 */
export function FailuresView() {
  const [address, setAddress] = useAddress('range', 'account', 'class', 'type', 'source');
  const range = rangeOf(address.range);
  const list = useAgentAccounts().data;
  const accounts = list?.data ?? [];
  const removed = list?.meta.removed ?? [];
  const classId = CLASS_FILTERS.some((one) => one.id === address.class) ? (address.class ?? 'all') : 'all';
  const query = useRunFailures({
    range,
    account: address.account,
    classes: classesOf(classId).join(',') || null,
    agentType: address.type,
    source: address.source === 'subagent' || address.source === 'run' ? address.source : null,
  });
  const rows = query.data?.pages.flatMap((page) => page.data) ?? [];
  const filtered = address.account !== null || classId !== 'all' || address.type !== null || address.source !== null;
  return (
    <section aria-label="Failures">
      <div className="mb-3 flex flex-wrap items-center gap-2.5">
        <Dropdown
          label="Account"
          compact
          className="w-48"
          listClassName="w-64"
          value={address.account ?? ALL_ACCOUNTS}
          options={[
            { value: ALL_ACCOUNTS, label: 'All accounts' },
            ...ascending(accounts, (one) => one.email ?? one.label).map((one) => ({
              value: one.id,
              label: one.email ?? one.label,
              // Accounts of several agents can share an email: the agent tells them apart.
              description: AGENT_NAME[one.agent],
            })),
            { value: CLIPROXY_ACCOUNT_ID, label: 'CLIProxy' },
            { value: 'none', label: 'Not attributed' },
          ]}
          onChange={(value) => setAddress({ account: value === ALL_ACCOUNTS ? null : value })}
        />
        <Dropdown
          label="Class"
          compact
          className="w-44"
          listClassName="w-56"
          value={classId}
          options={CLASS_FILTERS.map((one) => ({ value: one.id, label: one.label }))}
          onChange={(value) => setAddress({ class: value === 'all' ? null : value })}
        />
        {address.type !== null && (
          <button
            type="button"
            title="Show every subagent type again"
            aria-label={`Subagent type ${address.type}, remove this filter`}
            onClick={() => setAddress({ type: null, source: null })}
            className={chip}
          >
            Subagent: {address.type} <span aria-hidden>×</span>
          </button>
        )}
        {address.source !== null && address.type === null && (
          <button
            type="button"
            title="Show failed runs and failed subagents again"
            aria-label={`Only ${address.source === 'subagent' ? 'failed subagents' : 'failed runs'}, remove this filter`}
            onClick={() => setAddress({ source: null })}
            className={chip}
          >
            Only {address.source === 'subagent' ? 'subagents' : 'runs'} <span aria-hidden>×</span>
          </button>
        )}
        <span className="flex-1" />
        <RangePicker value={range} onChange={(next) => setAddress({ range: next === UsageRange.Week ? null : next })} />
      </div>

      {query.isPending && <p className="m-0 px-1 text-[13px] text-neutral-700">Reading the failures…</p>}
      {query.isError && (
        <div
          role="alert"
          className="flex items-center gap-3 rounded-lg border border-accent-300 bg-accent-100 px-4 py-2.5 text-xs text-accent-700"
        >
          <span className="flex-1">
            <strong>Could not read the failures:</strong> {query.error.message}
          </span>
          <Button className="px-3 py-1.25 text-xs" onClick={() => void query.refetch()}>
            Try again
          </Button>
        </div>
      )}
      {query.isSuccess && rows.length === 0 && (
        <p className="rounded-xl border border-line bg-card px-4 py-6 text-center text-[13px] text-neutral-700 shadow-sm">
          {filtered
            ? `No failures match these filters ${phraseOf(range)}.`
            : `No run or subagent failed ${phraseOf(range)}. The console keeps failures for 90 days.`}
        </p>
      )}
      {rows.length > 0 && (
        <>
          <div className="overflow-x-auto rounded-xl border border-line bg-card shadow-sm">
            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-line">
                  <th className={th}>Time</th>
                  <th className={th}>Session</th>
                  <th className={th}>Account</th>
                  <th className={th}>Class</th>
                  <th className={th}>Message</th>
                  <th className={th}>Failed tool</th>
                  <th className={th}>Subagent</th>
                  <th className={th}>Retry</th>
                  <th className={th}>Resets</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((failure) => (
                  <FailureRow
                    key={`${failure.source}:${failure.id}`}
                    failure={failure}
                    account={{
                      ...accountNameOf(failure.account_id, accounts, removed),
                      agent: accounts.find((one) => one.id === failure.account_id)?.agent,
                    }}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-2.5 flex items-center gap-3 px-1 text-xs text-neutral-700">
            <span className="flex-1">
              {rows.length} {rows.length === 1 ? 'failure' : 'failures'} shown. A row stays after its Session is
              deleted.
            </span>
            {query.hasNextPage && (
              <Button
                className="px-3 py-1.25 text-xs"
                disabled={query.isFetchingNextPage}
                onClick={() => void query.fetchNextPage()}
              >
                {query.isFetchingNextPage ? 'Reading…' : 'Show more'}
              </Button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
