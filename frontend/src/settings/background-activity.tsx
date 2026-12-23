import {
  type BackgroundActivity,
  type BackgroundActivitySetting,
  type BackgroundKnobs,
  BackgroundProfile,
  normalizeBackground,
  PauseReason,
} from '@ops-console/shared';
import { Dropdown } from '../components/ui/dropdown';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { useBackgroundActivity, useCleanupSettings, usePatchCleanupSettings } from '../lib/storage-cleanup-queries';
import { ManagedSetting } from './managed-setting';
import { SettingRow, SettingsFold } from './setting-row';

const PROFILES: { value: BackgroundProfile; label: string; title: string }[] = [
  {
    value: BackgroundProfile.Balanced,
    label: 'Balanced',
    title: 'Fetch every 30 seconds, check agents every 5 minutes, pause when locked or in Low Power Mode',
  },
  {
    value: BackgroundProfile.Performance,
    label: 'Performance',
    title: 'Fetch every 15 seconds, check agents every minute, pause only when locked',
  },
  {
    value: BackgroundProfile.BatterySaver,
    label: 'Battery saver',
    title: 'No background fetch, check agents every 15 minutes, pause when locked, in Low Power Mode or on battery',
  },
];

const PROFILE_NAME: Record<BackgroundProfile, string> = {
  [BackgroundProfile.Balanced]: 'Balanced',
  [BackgroundProfile.Performance]: 'Performance',
  [BackgroundProfile.BatterySaver]: 'Battery saver',
};

const REASON_TEXT: Record<PauseReason, string> = {
  [PauseReason.Locked]: 'this machine is locked',
  [PauseReason.LowPower]: 'it is in Low Power Mode',
  [PauseReason.OnBattery]: 'it is on battery',
};

const FETCH_OPTIONS = [
  { value: 0, label: 'Off' },
  { value: 15, label: '15 s' },
  { value: 30, label: '30 s' },
  { value: 60, label: '1 min' },
  { value: 300, label: '5 min' },
];
const PROVIDER_OPTIONS = [
  { value: 0, label: 'Off' },
  { value: 1, label: '1 min' },
  { value: 5, label: '5 min' },
  { value: 15, label: '15 min' },
];

const POWER_ACTIVE_OPTIONS = [
  { value: 15, label: '15 s' },
  { value: 30, label: '30 s' },
  { value: 60, label: '1 min' },
  { value: 300, label: '5 min' },
];
const POWER_IDLE_OPTIONS = [
  { value: 120, label: '2 min' },
  { value: 300, label: '5 min' },
  { value: 600, label: '10 min' },
  { value: 1800, label: '30 min' },
];

const repos = (count: number) => (count === 1 ? '1 Repo' : `${count} Repos`);

/** What the daemon is doing in the background now, in a line. */
function statusText(activity: BackgroundActivity | undefined): string {
  if (!activity) return '–';
  if (activity.paused.length > 0) {
    return `Paused: ${activity.paused.map((reason) => REASON_TEXT[reason]).join(', and ')}.`;
  }
  const fetching =
    activity.knobs.git_fetch_interval_seconds === 0
      ? 'Background fetch is off.'
      : activity.fetching_repo_ids.length === 0
        ? 'No Repo is open in a visible tab, so nothing is fetched.'
        : `Fetching ${repos(activity.fetching_repo_ids.length)} open in a visible tab.`;
  return `Running. ${fetching}`;
}

/** A choice from a short list of values, for the Advanced knobs. */
function Choice({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: number;
  options: { value: number; label: string }[];
  onChange: (value: number) => void;
}) {
  // A value set elsewhere that the list lacks still shows.
  const all = options.some((option) => option.value === value)
    ? options
    : [...options, { value, label: String(value) }];
  return (
    <Dropdown
      label={label}
      className="min-w-40"
      value={String(value)}
      onChange={(picked) => onChange(Number(picked))}
      options={all.map((option) => ({ value: String(option.value), label: option.label }))}
    />
  );
}

/**
 * Background activity in Settings › General › Background work: a profile, what the daemon does now, and under Advanced the
 * knobs that override the profile.
 */
export function BackgroundActivityRows() {
  const settings = useCleanupSettings();
  const activity = useBackgroundActivity();
  const patch = usePatchCleanupSettings();
  const setting = settings.data?.background_activity;
  const data = activity.data;
  const knobs = data?.knobs;
  const save = (next: BackgroundActivitySetting) => patch.mutate({ background_activity: normalizeBackground(next) });
  const override = (change: Partial<BackgroundKnobs>) => {
    if (!setting) return;
    save({ profile: setting.profile, overrides: { ...setting.overrides, ...change } });
  };
  const custom = setting ? Object.keys(normalizeBackground(setting).overrides).length > 0 : false;
  const notReported = 'This OS doesn’t report it';
  const pauseRow = (
    title: string,
    knob: 'pause_when_locked' | 'pause_on_low_power' | 'pause_on_battery',
    id: string,
  ) => {
    const detects =
      knob === 'pause_when_locked'
        ? data?.detects.locked
        : knob === 'pause_on_low_power'
          ? data?.detects.low_power
          : data?.detects.on_battery;
    return (
      <SettingRow
        setting={id}
        title={title}
        text={detects === false ? notReported : 'Background fetch and agent checks wait.'}
      >
        <Toggle
          label={title}
          checked={knobs?.[knob] ?? false}
          disabled={!knobs || detects === false}
          title={detects === false ? notReported : undefined}
          onChange={(on) => override({ [knob]: on })}
        />
      </SettingRow>
    );
  };
  return (
    <ManagedSetting path="background_activity" block>
      <SettingRow
        setting="background-activity"
        title="Background activity"
        text={
          <>
            How often the console fetches Repos open in a visible tab and checks the agents' sign-ins and usage.{' '}
            <span data-testid="background-status">{statusText(data)}</span>
            {activity.isError && (
              <span role="alert" className="mt-1 block text-warn">
                Could not read background activity: {activity.error.message}
              </span>
            )}
            {patch.isError && (
              <span role="alert" className="mt-1 block text-warn">
                Could not save: {patch.error.message}
              </span>
            )}
          </>
        }
      >
        <div className="flex flex-col items-end gap-1">
          <Segmented
            label="Background activity"
            hideLabel
            options={PROFILES}
            value={setting?.profile ?? BackgroundProfile.Balanced}
            onChange={(profile) => save({ profile, overrides: {} })}
          />
          {custom && setting && (
            <span className="text-xs text-neutral-700">
              Custom{' '}
              <button
                type="button"
                className="cursor-pointer border-0 bg-transparent p-0 text-xs text-accent-700 underline"
                onClick={() => save({ profile: setting.profile, overrides: {} })}
              >
                Reset to {PROFILE_NAME[setting.profile]}
              </button>
            </span>
          )}
        </div>
      </SettingRow>
      <SettingsFold label="Background activity advanced">
        <div className="divide-y divide-line border-t border-line">
          {pauseRow('Pause when this machine is locked', 'pause_when_locked', 'pause-locked')}
          {pauseRow('Pause in Low Power Mode', 'pause_on_low_power', 'pause-low-power')}
          {pauseRow('Pause on battery', 'pause_on_battery', 'pause-battery')}
          <SettingRow
            setting="pause-client-low-power"
            title="Pause for a browser low on battery"
            text="A tab in a browser running on battery at 20% or less fetches nothing in the background. Browsers without a battery reading never count as low."
          >
            <Toggle
              label="Pause for a browser low on battery"
              checked={knobs?.pause_on_client_low_power ?? false}
              disabled={!knobs}
              onChange={(pause_on_client_low_power) => override({ pause_on_client_low_power })}
            />
          </SettingRow>
          <SettingRow
            setting="git-fetch-interval"
            title="Git fetch interval"
            text="How often a Repo open in a visible tab is fetched from origin."
          >
            {knobs && (
              <Choice
                label="Git fetch interval"
                value={knobs.git_fetch_interval_seconds}
                options={FETCH_OPTIONS}
                onChange={(git_fetch_interval_seconds) => override({ git_fetch_interval_seconds })}
              />
            )}
          </SettingRow>
          <SettingRow
            setting="agent-check-interval"
            title="Agent check interval"
            text="How often the agents' sign-ins and usage are read. Off reads them only at sign-in and while a run goes."
          >
            {knobs && (
              <Choice
                label="Agent check interval"
                value={knobs.provider_check_minutes}
                options={PROVIDER_OPTIONS}
                onChange={(provider_check_minutes) => override({ provider_check_minutes })}
              />
            )}
          </SettingRow>
          <SettingRow
            setting="power-active-interval"
            title="Power reading interval"
            text="How often the machine's lock, Low Power Mode and battery are read while it is in use."
          >
            {knobs && (
              <Choice
                label="Power reading interval"
                value={knobs.power_active_seconds}
                options={POWER_ACTIVE_OPTIONS}
                onChange={(power_active_seconds) => override({ power_active_seconds })}
              />
            )}
          </SettingRow>
          <SettingRow
            setting="power-idle-interval"
            title="Power reading interval while locked"
            text="How often they are read while the machine is locked."
          >
            {knobs && (
              <Choice
                label="Power reading interval while locked"
                value={knobs.power_idle_seconds}
                options={POWER_IDLE_OPTIONS}
                onChange={(power_idle_seconds) => override({ power_idle_seconds })}
              />
            )}
          </SettingRow>
        </div>
      </SettingsFold>
    </ManagedSetting>
  );
}
