import { MAX_AUTO_SETTLE_DAYS, MIN_AUTO_SETTLE_DAYS, type SessionLifecycleSetting } from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { z } from 'zod';
import { Section } from '../app/page';
import { Empty } from '../components/ui/empty';
import { Toggle } from '../components/ui/toggle';
import { useStored } from '../lib/remember';
import { useSessionGroups, useSetSessionGroupsEnabled } from '../lib/session-groups-queries';
import { usePatchSessionLifecycle, useSessionLifecycleSetting } from '../lib/session-lifecycle-queries';
import { WORKING_SECTION_KEY } from '../workspace/sessions-pane';
import { ApprovalGrantsSection, CompactionSection, UsageLimitsSection } from './agent-runtime-sections';
import { ManagedSetting } from './managed-setting';

const FIELD =
  'rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400 disabled:opacity-50';

function Row({ title, text, children }: { title: string; text: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-4 px-5 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{title}</div>
        <div className="text-xs text-neutral-700">{text}</div>
      </div>
      {children}
    </div>
  );
}

/**
 * Session groups on or off for this console (t3code's per-machine switch). Off, Sessions list on their own and agents
 * neither see nor change groups; the groups are kept and show again when it is turned back on.
 */
function GroupsRow() {
  const groups = useSessionGroups();
  const set = useSetSessionGroupsEnabled();
  const enabled = set.isPending ? set.variables : (groups.data?.enabled ?? false);
  return (
    <Row
      title="Session groups"
      text={
        set.isError
          ? `Not saved: ${set.error.message}`
          : 'Keep Sessions with a shared goal together, across Repos. Off, they list on their own and agents leave groups alone; the groups come back when it is on.'
      }
    >
      <ManagedSetting path="session_groups">
        <Toggle
          label="Session groups"
          checked={enabled}
          disabled={groups.isPending}
          onChange={(on) => set.mutate(on)}
        />
      </ManagedSetting>
    </Row>
  );
}

/** Settings › Sessions: the auto-settle rules and the Working section. */
export function SessionsSettingsPane() {
  const setting = useSessionLifecycleSetting();
  const patch = usePatchSessionLifecycle();
  const [workingOn, setWorkingOn] = useStored(WORKING_SECTION_KEY, z.boolean(), true);
  if (setting.isPending) return <Empty>Reading the Session settings…</Empty>;
  if (setting.isError) return <Empty>Could not read the Session settings: {setting.error.message}</Empty>;
  const rules = setting.data;
  const save = (change: Partial<SessionLifecycleSetting>) => patch.mutate({ ...rules, ...change });
  return (
    <div>
      {patch.isError && (
        <p role="alert" className="mt-0 mb-4 text-xs text-accent-700">
          Not saved: {patch.error.message}
        </p>
      )}
      <AutoSettleSection rules={rules} save={save} />
      <Section title="Inbox" sub="How this browser groups the Sessions inbox.">
        <Row
          title="Working section"
          text="Active Sessions whose run is going list under Working. Off, they stay in Active."
        >
          <Toggle label="Working section" checked={workingOn} onChange={setWorkingOn} />
        </Row>
        <GroupsRow />
      </Section>
      <UsageLimitsSection />
      <CompactionSection />
      <ApprovalGrantsSection />
    </div>
  );
}

function AutoSettleSection({
  rules,
  save,
}: {
  rules: SessionLifecycleSetting;
  save: (change: Partial<SessionLifecycleSetting>) => void;
}) {
  const days = rules.auto_settle_after_days;
  const [typed, setTyped] = useState(String(days ?? 7));
  const parsed = Number(typed);
  const valid = Number.isInteger(parsed) && parsed >= MIN_AUTO_SETTLE_DAYS && parsed <= MAX_AUTO_SETTLE_DAYS;
  return (
    <Section
      setting="session_lifecycle"
      title="Auto-settle"
      sub="Every 5 minutes the console settles a Session left alone, or whose pull request finished. Pinned Sessions, a Session you reopened and one set to Never stay."
    >
      <div className="divide-y divide-line">
        <Row
          title="Settle after inactivity"
          text={`Days without a message before a Session settles, ${MIN_AUTO_SETTLE_DAYS} to ${MAX_AUTO_SETTLE_DAYS}.`}
        >
          <div className="flex items-center gap-2">
            <input
              type="number"
              aria-label="Days of inactivity"
              min={MIN_AUTO_SETTLE_DAYS}
              max={MAX_AUTO_SETTLE_DAYS}
              disabled={days === null}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              onBlur={() => valid && parsed !== days && save({ auto_settle_after_days: parsed })}
              className={`${FIELD} w-16`}
            />
            <span className="text-xs text-neutral-700">days</span>
            <Toggle
              label="Settle after inactivity"
              checked={days !== null}
              onChange={(on) => save({ auto_settle_after_days: on ? (valid ? parsed : 7) : null })}
            />
          </div>
          {!valid && days !== null && (
            <p role="alert" className="m-0 w-full text-xs text-accent-700">
              Pick {MIN_AUTO_SETTLE_DAYS} to {MAX_AUTO_SETTLE_DAYS} days.
            </p>
          )}
        </Row>
        <Row
          title="Settle when the pull request merges"
          text="A closed pull request always settles its Session. Off, a merged one leaves it to inactivity."
        >
          <Toggle
            label="Settle when the pull request merges"
            checked={rules.auto_settle_on_merge}
            onChange={(on) => save({ auto_settle_on_merge: on })}
          />
        </Row>
        <Row
          title="Keep Sessions with a pull request"
          text="On, a Session with any pull request is never settled for inactivity."
        >
          <Toggle
            label="Keep Sessions with a pull request"
            checked={rules.auto_settle_keep_pull_requests}
            onChange={(on) => save({ auto_settle_keep_pull_requests: on })}
          />
        </Row>
      </div>
    </Section>
  );
}
