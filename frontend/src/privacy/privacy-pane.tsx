import {
  PRIVACY_SETTING,
  PRIVACY_SETTING_DEFAULT,
  type PrivacySetting,
  privacySettingSchema,
  type WorktreeEntry,
} from '@ops-console/shared';
import { useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { formatBytes } from '../lib/bytes';
import {
  useAgentSettings,
  useCleanLeftovers,
  useCleanWorktrees,
  useCompactMonitor,
  useDeleteSessions,
  usePatchSettings,
  useStopWorktreeProcesses,
  useStorage,
  useWorktrees,
} from '../lib/queries';
import { ascending } from '../lib/sort';
import { SettingRow } from '../settings/setting-row';

type Ask = 'leftovers' | 'monitor' | 'ended' | 'all' | 'worktrees' | 'stop';

/** The word the operator types before every Session, live ones too, is deleted. */
const CONFIRM_WORD = 'DELETE';

const MONITOR_DAYS = [
  { value: '7', label: 'Older than 7 days' },
  { value: '30', label: 'Older than 30 days' },
  { value: '90', label: 'Older than 90 days' },
  { value: '0', label: 'Every resolved Alert' },
];

const KEEP_SESSIONS = [
  { value: 'off', label: 'Off', description: 'Sessions stay until you delete them.' },
  { value: '7', label: 'After 7 days', description: 'Sessions with no run, last used over 7 days ago.' },
  { value: '30', label: 'After 30 days', description: 'Sessions with no run, last used over 30 days ago.' },
  { value: '90', label: 'After 90 days', description: 'Sessions with no run, last used over 90 days ago.' },
  { value: '180', label: 'After 180 days', description: 'Sessions with no run, last used over 180 days ago.' },
];

const KEEP_SAMPLES = [
  { value: 'off', label: 'Off', description: 'Alerts keep their saved log lines.' },
  { value: '7', label: 'After 7 days', description: 'Resolved Alerts last seen over 7 days ago.' },
  { value: '30', label: 'After 30 days', description: 'Resolved Alerts last seen over 30 days ago.' },
  { value: '90', label: 'After 90 days', description: 'Resolved Alerts last seen over 90 days ago.' },
];

const Row = SettingRow;

/** The last part of a worktree's path: a Session id, or `agent-…` for a Subagent's. */
const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** `1 worktree`, `3 worktrees`. */
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const processes = (n: number) => count(n, 'process', 'processes');

/** Why a kept worktree stays, in words. */
function keptBecause(entry: WorktreeEntry): string {
  switch (entry.reason) {
    case 'run_going':
      return 'A run is going in it.';
    case 'uncommitted_changes':
      return 'It has changes that are not committed.';
    case 'in_use':
      return `Used by ${processes(entry.processes)}.`;
    case 'unique_commits':
      return 'It is on commits no branch holds; removing it would lose them.';
    case 'recently_changed':
      return 'Changed in the last hour.';
    case 'rule_unmet':
      return 'Production does not hold its commits and no merged pull request names them.';
    case 'holds_kept_worktree':
      return 'A worktree inside it stays, and removing this one would take it too.';
    case 'git_refused':
      return `Git would not remove it${entry.detail ? `: ${entry.detail}` : '.'}`;
    default:
      return 'Kept.';
  }
}

/** A kept worktree worth a look: its folder, branch and why it stays, and Stop processes when processes hold it. */
function KeptWorktree({ entry, busy, onStop }: { entry: WorktreeEntry; busy: boolean; onStop: () => void }) {
  const name = folderName(entry.path);
  return (
    <li aria-label={name} className="flex items-center gap-4 px-5 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="truncate font-mono text-xs font-semibold" title={entry.path}>
            {name}
          </span>
          <span className="font-mono text-[11px] text-neutral-600">{entry.branch ?? 'detached'}</span>
        </div>
        <div className="text-xs text-neutral-700">{keptBecause(entry)}</div>
      </div>
      {entry.reason === 'in_use' && (
        <Button className="px-3 py-1 text-xs" disabled={busy} onClick={onStop}>
          Stop processes
        </Button>
      )}
    </li>
  );
}

/** One kind of data: its name, a bar as long as its share of the largest, its size, and what no Session holds. */
function Usage({
  label,
  bytes,
  leftover,
  widest,
}: {
  label: string;
  bytes: number;
  leftover: number | null;
  widest: number;
}) {
  return (
    <li aria-label={label} className="flex items-center gap-4 px-5 py-3">
      <span className="w-44 flex-none font-semibold">{label}</span>
      <span aria-hidden className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-neutral-200">
        <span
          className="block h-full rounded-full bg-accent"
          style={{ width: `${widest === 0 ? 0 : Math.max(bytes > 0 ? 2 : 0, (bytes / widest) * 100)}%` }}
        />
      </span>
      <span className="w-24 flex-none text-right font-mono text-xs">{formatBytes(bytes)}</span>
      <span className="w-40 flex-none text-xs text-neutral-700">
        {leftover !== null && leftover > 0 ? `${formatBytes(leftover)} belong to no Session` : ''}
      </span>
    </li>
  );
}

/**
 * The data half of Settings › Storage & privacy: what the console keeps on this machine, then each kind with its ways to
 * delete it, now or by itself: Sessions, then the files and log lines runs and the Monitor leave behind.
 */
export function PrivacyPane() {
  const storage = useStorage();
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  const deleteSessions = useDeleteSessions();
  const cleanLeftovers = useCleanLeftovers();
  const compact = useCompactMonitor();
  const worktrees = useWorktrees();
  const cleanWorktrees = useCleanWorktrees();
  const stopProcesses = useStopWorktreeProcesses();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [stopping, setStopping] = useState<WorktreeEntry | null>(null);
  const [typed, setTyped] = useState('');
  const [days, setDays] = useState('30');
  const [done, setDone] = useState<string | null>(null);

  const parsed = privacySettingSchema.safeParse(settings.data?.data[PRIVACY_SETTING]);
  const setting: PrivacySetting = parsed.success ? parsed.data : PRIVACY_SETTING_DEFAULT;
  const choose = (key: keyof PrivacySetting) => (value: string) =>
    patch.mutate({ privacy: { ...setting, [key]: value === 'off' ? null : Number(value) } });

  const report = storage.data;
  const sessions = report?.sessions ?? { total: 0, running: 0 };
  const leftover = (report?.items ?? []).reduce((sum, item) => sum + (item.leftover_bytes ?? 0), 0);
  const widest = Math.max(0, ...(report?.items ?? []).map((item) => item.bytes));
  const sampled = report?.alerts ?? { resolved_with_samples: 0, resolved_sample_bytes: 0 };
  const listed = worktrees.data?.worktrees ?? [];
  const removable = listed.filter((entry) => entry.action === 'remove');
  const removableBytes = removable.reduce((sum, entry) => sum + (entry.bytes ?? 0), 0);
  // A live Session's worktree is the Session itself; the rest are the ones to look at.
  const kept = ascending(
    listed.filter((entry) => entry.action === 'keep' && entry.reason !== 'session_exists'),
    (entry) => folderName(entry.path),
  );
  const busy =
    deleteSessions.isPending ||
    cleanLeftovers.isPending ||
    compact.isPending ||
    cleanWorktrees.isPending ||
    stopProcesses.isPending;

  const close = () => {
    setAsk(null);
    setTyped('');
    setStopping(null);
  };
  const confirm = () => {
    const finished = (text: string) => {
      setDone(text);
      close();
    };
    if (ask === 'leftovers') {
      cleanLeftovers.mutate(undefined, {
        onSuccess: (result) => finished(`Cleared ${result.folders} folders, freed ${formatBytes(result.freed_bytes)}.`),
      });
    } else if (ask === 'monitor') {
      compact.mutate(
        { older_than_days: Number(days) },
        {
          onSuccess: (result) =>
            finished(`Cleared the log lines of ${result.alerts} Alerts, freed ${formatBytes(result.freed_bytes)}.`),
        },
      );
    } else if (ask === 'worktrees') {
      cleanWorktrees.mutate(undefined, {
        onSuccess: (result) =>
          finished(
            `Removed ${count(result.removed, 'worktree', 'worktrees')}, up to ${formatBytes(result.freed_bytes)}.`,
          ),
      });
    } else if (ask === 'stop' && stopping) {
      const name = folderName(stopping.path);
      stopProcesses.mutate(
        { path: stopping.path },
        { onSuccess: (result) => finished(`Stopped ${processes(result.stopped)} in ${name}.`) },
      );
    } else if (ask === 'ended' || ask === 'all') {
      deleteSessions.mutate(
        { scope: ask },
        {
          onSuccess: (result) =>
            finished(
              `Deleted ${result.deleted} Sessions, freed ${formatBytes(result.freed_bytes)}${
                result.skipped > 0 ? `. ${result.skipped} would not stop and were left.` : '.'
              }`,
            ),
        },
      );
    }
  };
  const failure =
    deleteSessions.error ?? cleanLeftovers.error ?? compact.error ?? cleanWorktrees.error ?? stopProcesses.error;

  return (
    <div className="text-sm">
      <Section
        setting="privacy"
        title="What this machine keeps"
        sub={
          report
            ? `${formatBytes(report.total_bytes)} in all, for ${sessions.total} Sessions${
                sessions.running > 0 ? `, ${sessions.running} with a run going` : ''
              }. Usage history stays for good; run details go after 90 days.`
            : 'Measuring what the console has saved.'
        }
        aside={
          <Button className="px-3 py-1 text-xs" disabled={storage.isFetching} onClick={() => void storage.refetch()}>
            {storage.isFetching && <Spinner />}
            Measure again
          </Button>
        }
      >
        {storage.isError ? (
          <p role="alert" className="m-0 px-5 py-4 text-xs text-accent-700">
            Could not measure: {storage.error.message}
          </p>
        ) : !report ? (
          <p className="m-0 px-5 py-4 text-xs text-neutral-700">Reading…</p>
        ) : (
          <ul aria-label="What the console keeps" className="m-0 list-none divide-y divide-line p-0">
            {report.items.map((item) => (
              <Usage
                key={item.id}
                label={item.label}
                bytes={item.bytes}
                leftover={item.leftover_bytes}
                widest={widest}
              />
            ))}
          </ul>
        )}
        {done && (
          <p role="status" className="m-0 border-t border-line px-5 py-3 text-xs text-neutral-700">
            {done}
          </p>
        )}
        {failure && (
          <p role="alert" className="m-0 border-t border-line px-5 py-3 text-xs text-accent-700">
            {failure.message}
          </p>
        )}
        {patch.error && (
          <p role="alert" className="m-0 border-t border-line px-5 py-3 text-xs text-accent-700">
            {patch.error.message}
          </p>
        )}
      </Section>

      <Section
        title="Sessions"
        sub="A deleted Session goes with its worktree, conversation and files, and cannot be brought back."
      >
        <div className="divide-y divide-line">
          <Row title="Ended Sessions" text="Every Session with no run going. Asks first.">
            <Button
              className="px-3 py-1.25 text-xs"
              disabled={sessions.total === 0 || busy}
              onClick={() => setAsk('ended')}
            >
              Delete ended Sessions
            </Button>
          </Row>
          <Row
            setting="privacy"
            title="Delete ended Sessions by itself"
            text="Checked once a day. Off until you pick an age."
          >
            <Dropdown
              label="Delete ended Sessions automatically"
              value={
                setting.delete_ended_sessions_after_days === null
                  ? 'off'
                  : String(setting.delete_ended_sessions_after_days)
              }
              options={KEEP_SESSIONS}
              onChange={choose('delete_ended_sessions_after_days')}
              className="min-w-40"
            />
          </Row>
          <Row title="Delete every Session" text="Stops each run that is going first. Asks you to type DELETE.">
            <Button
              className="px-3 py-1.25 text-xs text-accent-700"
              disabled={sessions.total === 0 || busy}
              onClick={() => setAsk('all')}
            >
              Delete all Sessions
            </Button>
          </Row>
        </div>
      </Section>

      <Section title="Files and logs" sub="What runs and the Monitor leave behind. Each Clear asks first.">
        <div className="divide-y divide-line">
          <Row
            title="Clear what no Session holds"
            text={
              leftover > 0
                ? `${formatBytes(leftover)} of attached files, agent files and Session folders belong to a Session that is gone.`
                : 'Nothing is left behind by a deleted Session.'
            }
          >
            <Button
              className="px-3 py-1.25 text-xs"
              disabled={leftover === 0 || busy}
              onClick={() => setAsk('leftovers')}
            >
              Clear {leftover > 0 ? formatBytes(leftover) : ''}
            </Button>
          </Row>
          <Row
            title="Shrink the Monitor’s saved log lines"
            text={
              sampled.resolved_with_samples > 0
                ? `${sampled.resolved_with_samples} resolved Alerts hold ${formatBytes(sampled.resolved_sample_bytes)} of log lines. The Alerts stay; open Alerts keep theirs.`
                : 'No resolved Alert holds log lines.'
            }
          >
            <Dropdown
              label="Resolved Alerts to clear"
              value={days}
              options={MONITOR_DAYS}
              onChange={setDays}
              className="min-w-40"
              disabled={sampled.resolved_with_samples === 0}
            />
            <Button
              className="px-3 py-1.25 text-xs"
              disabled={sampled.resolved_with_samples === 0 || busy}
              onClick={() => setAsk('monitor')}
            >
              Clear
            </Button>
          </Row>
          <Row title="Clear resolved Alerts’ log lines by itself" text="Checked once a day. Off until you pick an age.">
            <Dropdown
              label="Clear resolved Alerts’ log lines automatically"
              value={
                setting.clear_resolved_alert_samples_after_days === null
                  ? 'off'
                  : String(setting.clear_resolved_alert_samples_after_days)
              }
              options={KEEP_SAMPLES}
              onChange={choose('clear_resolved_alert_samples_after_days')}
              className="min-w-40"
            />
          </Row>
        </div>
      </Section>

      <Section
        title="Worktrees"
        sub="Session and Subagent worktrees. A removed worktree's branch and its commits stay in the Repo."
      >
        <div className="divide-y divide-line">
          <Row
            title="Remove worktrees nothing needs"
            text={
              worktrees.isError ? (
                <span role="alert" className="text-accent-700">
                  Could not read the worktrees: {worktrees.error.message}
                </span>
              ) : !worktrees.data ? (
                'Reading the worktrees…'
              ) : removable.length > 0 ? (
                `${count(removable.length, 'worktree holds', 'worktrees hold')} ${formatBytes(removableBytes)}. Removing may free less, because copied packages share disk blocks.`
              ) : (
                'No worktree is ready to remove.'
              )
            }
          >
            <Button
              className="px-3 py-1.25 text-xs"
              disabled={removable.length === 0 || busy}
              onClick={() => setAsk('worktrees')}
            >
              Remove
            </Button>
          </Row>
          {kept.length > 0 && (
            <ul aria-label="Kept worktrees" className="m-0 list-none divide-y divide-line p-0">
              {kept.map((entry) => (
                <KeptWorktree
                  key={entry.path}
                  entry={entry}
                  busy={busy}
                  onStop={() => {
                    setStopping(entry);
                    setAsk('stop');
                  }}
                />
              ))}
            </ul>
          )}
        </div>
      </Section>

      {ask === 'worktrees' && (
        <ConfirmDialog
          title="Remove the worktrees nothing needs?"
          action="Remove"
          pending={cleanWorktrees.isPending}
          onConfirm={confirm}
          onCancel={close}
        >
          Removes {count(removable.length, 'worktree', 'worktrees')} ({formatBytes(removableBytes)}
          ). Their branches and commits stay in the Repo. A worktree with changes, or one in use, stays.
        </ConfirmDialog>
      )}
      {ask === 'stop' && stopping && (
        <ConfirmDialog
          title={`Stop the processes in ${folderName(stopping.path)}?`}
          action="Stop processes"
          pending={stopProcesses.isPending}
          onConfirm={confirm}
          onCancel={close}
        >
          Stops the {processes(stopping.processes)} working inside this worktree, such as a dev server or a watcher.
          What they have not saved is lost.
        </ConfirmDialog>
      )}
      {ask === 'leftovers' && (
        <ConfirmDialog
          title="Clear what no Session holds?"
          action="Clear"
          pending={cleanLeftovers.isPending}
          onConfirm={confirm}
          onCancel={close}
        >
          Deletes {formatBytes(leftover)} of attached files, agent files and Session folders that belong to a Session
          that is gone. No Session uses them.
        </ConfirmDialog>
      )}
      {ask === 'monitor' && (
        <ConfirmDialog
          title="Clear the Monitor’s saved log lines?"
          action="Clear"
          pending={compact.isPending}
          onConfirm={confirm}
          onCancel={close}
        >
          Clears the log lines of resolved Alerts ({MONITOR_DAYS.find((one) => one.value === days)?.label.toLowerCase()}
          ). The Alerts, their counts and history stay, and the database file shrinks. The console waits a moment while
          it does.
        </ConfirmDialog>
      )}
      {ask === 'ended' && (
        <ConfirmDialog
          title="Delete the Sessions that have ended?"
          action="Delete"
          pending={deleteSessions.isPending}
          onConfirm={confirm}
          onCancel={close}
        >
          Deletes every Session with no run going, with its worktree, conversation and files. A Session with a run going
          stays. This cannot be undone. Cursor keeps its commands’ output and its subagents’ conversations in the Cursor
          account’s folder until you remove that account.
        </ConfirmDialog>
      )}
      {ask === 'all' && (
        <ConfirmDialog
          title="Delete every Session?"
          action="Delete everything"
          pending={deleteSessions.isPending}
          disabled={typed !== CONFIRM_WORD}
          onConfirm={confirm}
          onCancel={close}
        >
          <p className="m-0">
            Stops {sessions.running > 0 ? `the ${sessions.running} runs going` : 'any run that is going'}, then deletes
            all {sessions.total} Sessions with their worktrees, conversations and files. This cannot be undone. Cursor
            keeps its commands’ output and its subagents’ conversations in the Cursor account’s folder until you remove
            that account.
          </p>
          <label className="mt-3 flex flex-col gap-1 text-xs font-semibold">
            Type {CONFIRM_WORD} to confirm
            <input
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              spellCheck={false}
              autoComplete="off"
              className="w-full border border-divider bg-card px-2 py-1.5 font-mono text-[13px] font-normal text-text"
            />
          </label>
        </ConfirmDialog>
      )}
    </div>
  );
}
