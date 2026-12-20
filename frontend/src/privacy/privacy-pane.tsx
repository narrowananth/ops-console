import {
  PRIVACY_SETTING,
  PRIVACY_SETTING_DEFAULT,
  type PrivacySetting,
  privacySettingSchema,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { ConfirmDialog } from '../components/ui/confirm-dialog';
import { Dropdown } from '../components/ui/dropdown';
import { formatBytes } from '../lib/bytes';
import {
  useAgentSettings,
  useCleanLeftovers,
  useCompactMonitor,
  useDeleteSessions,
  usePatchSettings,
  useStorage,
} from '../lib/queries';

type Ask = 'leftovers' | 'monitor' | 'ended' | 'all';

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

function Row({ title, text, children }: { title: string; text: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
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
 * Privacy: what the console keeps on this machine, and the ways to delete it: every Session with its files, what no Session
 * holds any more, the Monitor's saved log lines, and what the console cleans up by itself.
 */
export function PrivacyPane() {
  const storage = useStorage();
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  const deleteSessions = useDeleteSessions();
  const cleanLeftovers = useCleanLeftovers();
  const compact = useCompactMonitor();
  const [ask, setAsk] = useState<Ask | null>(null);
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
  const busy = deleteSessions.isPending || cleanLeftovers.isPending || compact.isPending;

  const close = () => {
    setAsk(null);
    setTyped('');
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
  const failure = deleteSessions.error ?? cleanLeftovers.error ?? compact.error;

  return (
    <div className="text-sm">
      <Section
        title="What this machine keeps"
        sub={
          report
            ? `${formatBytes(report.total_bytes)} in all, for ${sessions.total} Sessions${
                sessions.running > 0 ? `, ${sessions.running} with a run going` : ''
              }.`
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
      </Section>

      <Section title="Clean up now" sub="Each asks first. Deleted Sessions and files cannot be brought back.">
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
              className="w-48"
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
          <Row
            title="Delete Sessions that have ended"
            text="Each Session with no run going goes with its worktree, conversation and files. A Session with a run going stays."
          >
            <Button
              className="px-3 py-1.25 text-xs"
              disabled={sessions.total === 0 || busy}
              onClick={() => setAsk('ended')}
            >
              Delete ended Sessions
            </Button>
          </Row>
          <Row
            title="Delete every Session"
            text="Stops each run that is going, then deletes every Session, live or ended, with its worktree, conversation and files."
          >
            <Button
              className="px-3 py-1.25 text-xs text-accent-700"
              disabled={sessions.total === 0 || busy}
              onClick={() => setAsk('all')}
            >
              Delete all Sessions
            </Button>
          </Row>
        </div>
        <p className="m-0 border-t border-line px-5 py-3 text-xs text-neutral-700">
          Usage history is never deleted here. Run details are kept 90 days, then cleared automatically.
        </p>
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
      </Section>

      <Section title="Clean up by itself" sub="Once a day. Both are off until you turn them on.">
        <div className="divide-y divide-line">
          <Row title="Delete ended Sessions" text="With their worktree, conversation and files.">
            <Dropdown
              label="Delete ended Sessions automatically"
              value={
                setting.delete_ended_sessions_after_days === null
                  ? 'off'
                  : String(setting.delete_ended_sessions_after_days)
              }
              options={KEEP_SESSIONS}
              onChange={choose('delete_ended_sessions_after_days')}
              className="w-44"
            />
          </Row>
          <Row title="Clear resolved Alerts’ log lines" text="The Alerts stay; only the saved log lines go.">
            <Dropdown
              label="Clear resolved Alerts’ log lines automatically"
              value={
                setting.clear_resolved_alert_samples_after_days === null
                  ? 'off'
                  : String(setting.clear_resolved_alert_samples_after_days)
              }
              options={KEEP_SAMPLES}
              onChange={choose('clear_resolved_alert_samples_after_days')}
              className="w-44"
            />
          </Row>
        </div>
        {patch.error && (
          <p role="alert" className="m-0 border-t border-line px-5 py-3 text-xs text-accent-700">
            {patch.error.message}
          </p>
        )}
      </Section>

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
          stays. This cannot be undone.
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
            all {sessions.total} Sessions with their worktrees, conversations and files. This cannot be undone.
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
