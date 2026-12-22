import { formatBytes, type Maintenance, RECLAIM_OFFER_BYTES } from '@ops-console/shared';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { z } from 'zod';
import { Section } from '../app/page';
import { Button, Spinner } from '../components/ui/button';
import { Toggle } from '../components/ui/toggle';
import { useMaintenance, useReclaim, useSetKeepAwake } from '../lib/maintenance-queries';
import { useContinueAfterRestart, useUpdates } from '../lib/queries';
import { useStored } from '../lib/remember';
import { BackgroundActivityRows } from './background-activity';
import { ManagedSetting } from './managed-setting';
import { SettingRow } from './setting-row';
import { StorageCleanupRows } from './storage-cleanup';
import { settingsTabPath } from './tabs';

const Row = SettingRow;

function keepAwakeText(keepAwake: Maintenance['keep_awake'] | undefined): string {
  const what = 'Holds off sleep while an agent works, and for a minute after, so a long run is not cut short.';
  if (!keepAwake) return `${what} –`;
  if (!keepAwake.supported) return `${what} This OS has no way to hold sleep off.`;
  return `${what} ${keepAwake.holding ? 'Keeping this machine awake now.' : 'Not holding the machine awake.'}`;
}

function lastReclaim(last: Maintenance['database']['last']): string | null {
  if (last === null) return null;
  const when = new Date(last.finished_at).toLocaleString();
  return last.error === null
    ? `Last reclaim ${when}: ${formatBytes(last.before_bytes)} -> ${formatBytes(last.after_bytes)}.`
    : `Last reclaim ${when} failed: ${last.error}`;
}

/**
 * Settings › General › Background work: what the daemon does while nobody watches (Background activity), keeping the
 * machine awake while agents work, and carrying on runs a restart cut off.
 */
export function BackgroundSection() {
  const maintenance = useMaintenance();
  const setKeepAwake = useSetKeepAwake();
  const updates = useUpdates().data?.data;
  const continueAfterRestart = useContinueAfterRestart();
  const data = maintenance.data;
  return (
    <div id="background" className="mb-8 scroll-mt-6">
      <Section title="Background work" sub="What the console does on its own while agents work and after a restart.">
        {maintenance.isError && (
          <p role="alert" className="m-0 px-5 py-2 text-xs text-warn">
            Could not read the machine's state: {maintenance.error.message}
          </p>
        )}
        <div className="divide-y divide-line">
          <BackgroundActivityRows />
          <Row setting="keep-awake" title="Keep awake while agents work" text={keepAwakeText(data?.keep_awake)}>
            <ManagedSetting path="keep_awake_while_agents_work">
              <Toggle
                label="Keep awake while agents work"
                checked={data?.keep_awake.on ?? true}
                disabled={!data}
                onChange={(on) => setKeepAwake.mutate(on)}
              />
            </ManagedSetting>
          </Row>
          <Row
            setting="continue-after-restart"
            title="Carry on runs after a restart"
            text="After an update, a crash or a reboot, runs the restart cut off carry on by themselves once the console is up. Runs waiting on you do not; after three crashes in a row a run waits for your next message."
          >
            <ManagedSetting path="continue_after_restart">
              <Toggle
                label="Carry on runs after a restart"
                checked={updates?.continue_after_restart ?? true}
                disabled={!updates}
                onChange={(on) => continueAfterRestart.mutate(on)}
              />
            </ManagedSetting>
          </Row>
        </div>
      </Section>
    </div>
  );
}

/**
 * Settings › Storage & privacy › Cleanup rules and Database: log retention and Delete now, which runs it with the worktree
 * rules at once; then the database file, with Reclaim once 1 GiB is free inside it (runs pause and play again after).
 */
export function MaintenanceSection() {
  const maintenance = useMaintenance();
  const reclaim = useReclaim();
  const database = maintenance.data?.database;
  const reclaiming = database?.reclaiming === true || reclaim.isPending;
  const last = database ? lastReclaim(database.last) : null;
  // Dismiss hides the offer in this browser until another 1 GiB is free inside the file.
  const [dismissedAt, setDismissedAt] = useStored('reclaim-dismissed-bytes', z.number().nullable(), null);
  const dismissed =
    database !== undefined && dismissedAt !== null && database.reclaimable_bytes < dismissedAt + RECLAIM_OFFER_BYTES;
  const offered = database?.offered === true && !dismissed;
  return (
    <div id="maintenance" className="mb-8 scroll-mt-6">
      <Section
        title="Cleanup rules"
        sub={
          <>
            They run when the console starts and every hour. The worktree rules are set in{' '}
            <Link to={settingsTabPath('worktrees')}>Worktrees</Link>.
          </>
        }
      >
        <div className="divide-y divide-line">
          <StorageCleanupRows />
        </div>
      </Section>
      <Section title="Database" sub="The console's own SQLite file.">
        {maintenance.isError && (
          <p role="alert" className="m-0 px-5 py-2 text-xs text-warn">
            Could not read the database: {maintenance.error.message}
          </p>
        )}
        <Row
          setting="database"
          title="Database file"
          text={
            <>
              {database
                ? `${formatBytes(database.bytes)}, ${formatBytes(database.reclaimable_bytes)} reclaimable. ${
                    offered
                      ? 'Reclaim gives it back to the disk. Runs pause while it works and play again after.'
                      : database.offered
                        ? 'Reclaim dismissed; it is offered again once another 1 GiB is free.'
                        : 'Nothing needs reclaiming.'
                  }`
                : '–'}
              {last && <span className="mt-1 block">{last}</span>}
              {reclaim.isError && (
                <span role="alert" className="mt-1 block text-warn">
                  {reclaim.error.message}
                </span>
              )}
            </>
          }
        >
          {(offered || reclaiming) && (
            <div className="flex gap-2">
              {!reclaiming && database && (
                <Button
                  className="px-3 py-1.25 text-xs"
                  title="Hide the offer until more space is free"
                  onClick={() => setDismissedAt(database.reclaimable_bytes)}
                >
                  Dismiss
                </Button>
              )}
              <Button
                className="px-3 py-1.25 text-xs"
                disabled={reclaiming}
                title="Rebuild the database file without its free pages"
                onClick={() => reclaim.mutate()}
              >
                {reclaiming && <Spinner />}
                {reclaiming ? 'Reclaiming…' : 'Reclaim'}
              </Button>
            </div>
          )}
        </Row>
      </Section>
    </div>
  );
}
