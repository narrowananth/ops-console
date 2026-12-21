import {
  DEFAULT_SNOOZE_PRESETS,
  MAX_AUTO_SETTLE_DAYS,
  MAX_SNOOZE_PRESETS,
  MIN_AUTO_SETTLE_DAYS,
  resolveSnoozePreset,
  type SessionLifecycleSetting,
  type SnoozePreset,
  snoozePresetId,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { z } from 'zod';
import { Section } from '../app/page';
import { Button } from '../components/ui/button';
import { Empty } from '../components/ui/empty';
import { Toggle } from '../components/ui/toggle';
import { useStored } from '../lib/remember';
import { useSessionGroups, useSetSessionGroupsEnabled } from '../lib/session-groups-queries';
import { usePatchSessionLifecycle, useSessionLifecycleSetting } from '../lib/session-lifecycle-queries';
import { WORKING_SECTION_KEY } from '../workspace/sessions-pane';
import { ApprovalGrantsSection, CompactionSection, UsageLimitsSection } from './agent-runtime-sections';

const FIELD =
  'rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400 disabled:opacity-50';

const DAYS = [
  'today',
  'tomorrow',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
] as const;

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
      <Toggle label="Session groups" checked={enabled} disabled={groups.isPending} onChange={(on) => set.mutate(on)} />
    </Row>
  );
}

/** Settings › Sessions: the auto-settle rules, the snooze presets and the Working section. */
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
      <SnoozeSection presets={rules.snooze_presets} save={(snooze_presets) => save({ snooze_presets })} />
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
      title="Auto-settle"
      sub="Every 5 minutes the console settles a Session left alone, or whose pull request finished. Pinned Sessions, a Session you reopened and one set to Never stay."
    >
      <div className="divide-y divide-line">
        <Row
          title="Settle after inactivity"
          text={`Days without a message before a Session settles, ${MIN_AUTO_SETTLE_DAYS} to ${MAX_AUTO_SETTLE_DAYS}. A snoozed Session waits for its wake.`}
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

/** A preset as the menu words it now. */
const presetLabel = (preset: SnoozePreset) =>
  resolveSnoozePreset(preset, new Date())?.label ??
  (preset.kind === 'at' ? `${preset.day} at ${preset.time}` : `${preset.minutes} minutes`);

function SnoozeSection({ presets, save }: { presets: SnoozePreset[]; save: (presets: SnoozePreset[]) => void }) {
  const [kind, setKind] = useState<'after' | 'at'>('after');
  const [amount, setAmount] = useState('2');
  const [unit, setUnit] = useState<'minutes' | 'hours' | 'days'>('hours');
  const [day, setDay] = useState<(typeof DAYS)[number]>('tomorrow');
  const [time, setTime] = useState('09:00');
  const minutes = Math.round(Number(amount) * { minutes: 1, hours: 60, days: 1440 }[unit]);
  const next: SnoozePreset | null =
    kind === 'after'
      ? Number.isFinite(minutes) && minutes >= 1
        ? { kind: 'after', minutes }
        : null
      : /^([01]\d|2[0-3]):[0-5]\d$/.test(time)
        ? { kind: 'at', day, time }
        : null;
  const known = new Set(presets.map(snoozePresetId));
  const full = presets.length >= MAX_SNOOZE_PRESETS;
  const duplicate = next !== null && known.has(snoozePresetId(next));
  return (
    <Section
      title="Snooze presets"
      sub={`The choices a row's Snooze menu offers, up to ${MAX_SNOOZE_PRESETS}. Custom… and Indefinitely are always there.`}
      aside={
        <Button className="px-3 py-1.25 text-xs" onClick={() => save(DEFAULT_SNOOZE_PRESETS)}>
          Reset to defaults
        </Button>
      }
    >
      <ul aria-label="Snooze presets" className="m-0 list-none divide-y divide-line p-0">
        {presets.map((preset) => (
          <li key={snoozePresetId(preset)} className="flex items-center gap-3 px-5 py-2.5">
            <span className="min-w-0 flex-1 text-[13px]">{presetLabel(preset)}</span>
            <Button
              variant="plain"
              className="px-2 py-1 text-xs"
              aria-label={`Remove ${presetLabel(preset)}`}
              onClick={() => save(presets.filter((one) => snoozePresetId(one) !== snoozePresetId(preset)))}
            >
              Remove
            </Button>
          </li>
        ))}
        {presets.length === 0 && <li className="px-5 py-3 text-xs text-neutral-700">No presets.</li>}
      </ul>
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-5 py-3">
        <select
          aria-label="Preset kind"
          value={kind}
          onChange={(event) => setKind(event.target.value as 'after' | 'at')}
          className={FIELD}
        >
          <option value="after">In</option>
          <option value="at">On a day at</option>
        </select>
        {kind === 'after' ? (
          <>
            <input
              type="number"
              min="1"
              aria-label="Preset amount"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              className={`${FIELD} w-16`}
            />
            <select
              aria-label="Preset unit"
              value={unit}
              onChange={(event) => setUnit(event.target.value as 'minutes' | 'hours' | 'days')}
              className={FIELD}
            >
              <option value="minutes">minutes</option>
              <option value="hours">hours</option>
              <option value="days">days</option>
            </select>
          </>
        ) : (
          <>
            <select
              aria-label="Preset day"
              value={day}
              onChange={(event) => setDay(event.target.value as (typeof DAYS)[number])}
              className={FIELD}
            >
              {DAYS.map((one) => (
                <option key={one} value={one}>
                  {one.charAt(0).toUpperCase() + one.slice(1)}
                </option>
              ))}
            </select>
            <input
              type="time"
              aria-label="Preset time"
              value={time}
              onChange={(event) => setTime(event.target.value)}
              className={FIELD}
            />
          </>
        )}
        <Button
          className="px-3 py-1.25 text-xs"
          disabled={next === null || full || duplicate}
          title={full ? `Up to ${MAX_SNOOZE_PRESETS} presets` : duplicate ? 'Already a preset' : undefined}
          onClick={() => next && save([...presets, next])}
        >
          Add preset
        </Button>
      </div>
    </Section>
  );
}
