import {
  type CleanupEntry,
  CleanupEntryKind,
  CleanupOutcome,
  type CleanupReport,
  cleanupOn,
  formatBytes,
  resolveWorktreeCleanup,
} from '@ops-console/shared';
import { Link } from 'react-router-dom';
import { Button, Spinner } from '../components/ui/button';
import { FoldTitle, useFold } from '../components/ui/fold';
import { useRepos } from '../lib/queries';
import {
  useCleanupSettings,
  usePatchCleanupSettings,
  useRunCleanup,
  useStorageCleanup,
} from '../lib/storage-cleanup-queries';
import { sessionPath } from '../workspace/links';
import { DaysRule, RuleRow } from './cleanup-rules';
import { ManagedSetting } from './managed-setting';

const baseName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** The newer of the two reports. */
function latest(automatic: CleanupReport | null, manual: CleanupReport | null): CleanupReport | null {
  if (automatic === null) return manual;
  if (manual === null) return automatic;
  return automatic.finished_at > manual.finished_at ? automatic : manual;
}

const OUTCOME_TEXT: Record<CleanupOutcome, string> = {
  [CleanupOutcome.Removed]: 'Removed',
  [CleanupOutcome.Kept]: 'Kept',
  [CleanupOutcome.Failed]: 'Failed',
};

/** One report row: what, why, where it belongs, and its size. */
function EntryRow({ entry }: { entry: CleanupEntry }) {
  const orphan = entry.session_id === null && entry.kind !== CleanupEntryKind.Logs;
  const tone =
    entry.outcome === CleanupOutcome.Failed
      ? 'text-warn'
      : entry.outcome === CleanupOutcome.Removed
        ? 'text-accent-700'
        : 'text-neutral-700';
  return (
    <li className="flex gap-4 px-5 py-2.5 text-xs" data-outcome={entry.outcome}>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className={`flex-none font-semibold ${tone}`}>{OUTCOME_TEXT[entry.outcome]}</span>
          <span className="truncate font-mono" title={entry.path}>
            {orphan ? entry.path : baseName(entry.path)}
          </span>
        </div>
        <div className="text-neutral-700">{entry.reason}</div>
        <div className="flex flex-wrap gap-x-3 text-neutral-600">
          {entry.repo_name && <span>Repo {entry.repo_name}</span>}
          {entry.branch && <span className="font-mono">Branch {entry.branch}</span>}
          {entry.session_id && (
            <Link to={sessionPath(entry.session_id)}>Session {entry.session_title ?? entry.session_id}</Link>
          )}
        </div>
      </div>
      <div className="flex-none text-right font-mono text-neutral-700">
        {entry.bytes !== null && <div>{formatBytes(entry.bytes)}</div>}
        {entry.files !== null && <div>{entry.files === 1 ? '1 file' : `${entry.files} files`}</div>}
      </div>
    </li>
  );
}

/**
 * Settings › Storage & privacy › Cleanup rules: retention of rotated logs, and Delete now, which runs the
 * Storage cleanup at once and shows what it removed, kept and could not remove.
 */
export function StorageCleanupRows() {
  const settings = useCleanupSettings();
  const patch = usePatchCleanupSettings();
  const state = useStorageCleanup();
  const run = useRunCleanup();
  const repos = useRepos();
  const [folded, toggle] = useFold('storage-cleanup-report');
  const global = settings.data?.worktree_cleanup;
  const anyRule =
    global !== undefined &&
    (cleanupOn(global) ||
      (repos.data?.data ?? []).some((repo) => cleanupOn(resolveWorktreeCleanup(global, repo.worktree_cleanup))) ||
      settings.data?.storage_cleanup.logs_after_days !== null ||
      settings.data?.storage_cleanup.browser_after_days !== null);
  const storage = settings.data?.storage_cleanup;
  const running = run.isPending || state.data?.running === true;
  const report = state.data ? latest(state.data.automatic, state.data.manual) : null;
  const failed = report?.counts.failed ?? 0;
  return (
    <>
      <ManagedSetting path="storage_cleanup" block>
        <DaysRule
          title="Delete old rotated logs"
          text="Rotated daemon trace files older than this go. The file being written stays."
          value={settings.data?.storage_cleanup.logs_after_days ?? null}
          min={1}
          disabled={!settings.data}
          onChange={(logs_after_days) => storage && patch.mutate({ storage_cleanup: { ...storage, logs_after_days } })}
        />
        <DaysRule
          title="Delete old browser data"
          text="A Session's browser panel data (cookies, cache, local storage) unused this long goes; its pages open signed out. A browser that is open keeps its data."
          value={storage?.browser_after_days ?? null}
          min={1}
          disabled={!settings.data}
          onChange={(browser_after_days) =>
            storage && patch.mutate({ storage_cleanup: { ...storage, browser_after_days } })
          }
        />
      </ManagedSetting>
      <RuleRow
        title="Delete now"
        text={
          <>
            Run the worktree cleanup rules and log and browser data retention now, and see what was removed, kept, or
            orphaned. Folders no Session uses are listed and never deleted.
            {report && (
              <span className="mt-1 block" data-testid="cleanup-summary">
                Last run {new Date(report.finished_at).toLocaleString()}. {formatBytes(report.freed_bytes)} recovered.
                {failed > 0 && ` ${failed === 1 ? '1 failure' : `${failed} failures`}.`}
              </span>
            )}
            {state.isError && (
              <span role="alert" className="mt-1 block text-warn">
                Could not read the last cleanup: {state.error.message}
              </span>
            )}
            {run.isError && (
              <span role="alert" className="mt-1 block text-warn">
                {run.error.message}
              </span>
            )}
          </>
        }
      >
        <Button
          className="px-3 py-1.25 text-xs"
          disabled={running || !anyRule}
          title={anyRule ? 'Run the cleanup rules now' : 'Turn on a cleanup rule to use this.'}
          onClick={() => run.mutate()}
        >
          {running && <Spinner />}
          {running ? 'Deleting…' : 'Delete now'}
        </Button>
      </RuleRow>
      {report && (
        <div className="border-t border-line">
          <div className="px-5 py-3">
            <FoldTitle label="Last run" folded={folded} onToggle={toggle}>
              <span className="text-xs font-semibold">
                Last run: {report.counts.removed} removed, {report.counts.kept} kept, {report.counts.failed} failed
              </span>
            </FoldTitle>
          </div>
          {!folded && (
            <section aria-label="Last run">
              {report.entries.length === 0 ? (
                <p className="m-0 px-5 pb-3 text-xs text-neutral-700">Nothing needed cleanup.</p>
              ) : (
                <ul className="m-0 list-none divide-y divide-line p-0">
                  {report.entries.map((entry, at) => (
                    // A path can show twice in one report, as a worktree kept and its leftover logs.
                    // biome-ignore lint/suspicious/noArrayIndexKey: entries have no id and keep their order
                    <EntryRow key={`${entry.path}:${at}`} entry={entry} />
                  ))}
                </ul>
              )}
              {report.omitted > 0 && (
                <p className="m-0 px-5 py-2 text-xs text-neutral-700">
                  {report.omitted === 1 ? '1 more result.' : `${report.omitted} more results.`}
                </p>
              )}
            </section>
          )}
        </div>
      )}
    </>
  );
}
