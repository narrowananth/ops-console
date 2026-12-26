import {
  type AccessMode,
  type Effort,
  MAX_AUTO_SETTLE_DAYS,
  MIN_AUTO_SETTLE_DAYS,
  type Repo,
  type RepoSettingId,
} from '@ops-console/shared';
import { type ReactNode, useState } from 'react';
import { ACCESS_MODES, EFFORTS, useModelOptions } from '../agents/options';
import { Section } from '../app/page';
import { Dropdown } from '../components/ui/dropdown';
import { Toggle } from '../components/ui/toggle';
import { ManagedSetting } from './managed-setting';
import { SettingRow } from './setting-row';
import { useRepoSetting } from './setting-values';

/**
 * The scoped rows of a tab shown for one Repo (docs/specs/settings-and-appearance.md): each control shows the value in force in
 * the Repo, its own or inherited, and a change saves the Repo's own value. One the Managed policy locks takes none.
 */

function Failed({ error }: { error: Error | null }) {
  return error ? (
    <p role="alert" className="m-0 px-5 pb-3 text-xs text-accent-700">
      Not saved: {error.message}
    </p>
  ) : null;
}

function ToggleRow({
  repo,
  id,
  setting,
  title,
  text,
}: {
  repo: Repo;
  id: RepoSettingId;
  setting: string;
  title: string;
  text: ReactNode;
}) {
  const scoped = useRepoSetting(repo.id, id);
  return (
    <>
      <SettingRow setting={setting} title={title} text={text}>
        <ManagedSetting path={id}>
          <Toggle
            label={title}
            checked={scoped.resolved?.value === true}
            disabled={scoped.resolved === null}
            onChange={(on) => scoped.set(on)}
          />
        </ManagedSetting>
      </SettingRow>
      <Failed error={scoped.error} />
    </>
  );
}

/** Settings › General for a Repo: Carry on runs after a restart. */
export function RepoBackgroundSection({ repo }: { repo: Repo }) {
  return (
    <Section title="Background work" sub="What the console does after a restart, for this Repo's Sessions.">
      <ToggleRow
        repo={repo}
        id="continue_after_restart"
        setting="continue-after-restart"
        title="Carry on runs after a restart"
        text="After an update, a crash or a reboot, this Repo's runs the restart cut off carry on by themselves."
      />
    </Section>
  );
}

/** Settings › Accounts for a Repo: the model, effort and Access mode its new Sessions start with. */
export function RepoSessionDefaultsSection({ repo }: { repo: Repo }) {
  const model = useRepoSetting(repo.id, 'session_defaults.model');
  const effort = useRepoSetting(repo.id, 'session_defaults.effort');
  const access = useRepoSetting(repo.id, 'session_defaults.access_mode');
  const models = useModelOptions(null, false).filter((one) => !one.disabled);
  const current = typeof model.resolved?.value === 'string' ? model.resolved.value : '';
  const offered = models.some((one) => one.value === current)
    ? models
    : [...models, { value: current, label: current || 'None', disabled: true }];
  return (
    <Section title="Defaults for new sessions" sub="What a new Session in this Repo starts with.">
      <div className="divide-y divide-line">
        <SettingRow setting="default-model" title="Default model" text="Model this Repo's new Sessions start with.">
          <ManagedSetting path="session_defaults.model">
            <Dropdown
              label="Default model"
              className="w-52"
              value={current}
              options={offered}
              onChange={(value) => model.set(value)}
            />
          </ManagedSetting>
        </SettingRow>
        <SettingRow setting="default-effort" title="Default effort" text="How much the agent thinks before acting.">
          <ManagedSetting path="session_defaults.effort">
            <Dropdown<Effort>
              label="Default effort"
              className="w-52"
              value={effort.resolved?.value as Effort}
              options={EFFORTS}
              onChange={(value) => effort.set(value)}
            />
          </ManagedSetting>
        </SettingRow>
        <SettingRow
          setting="default-access"
          title="Default access"
          text="What the agent may do without asking in this Repo's new Sessions."
        >
          <ManagedSetting path="session_defaults.access_mode">
            <Dropdown<AccessMode>
              label="Default access"
              className="w-52"
              value={access.resolved?.value as AccessMode}
              options={ACCESS_MODES}
              onChange={(value) => access.set(value)}
            />
          </ManagedSetting>
        </SettingRow>
      </div>
      <Failed error={model.error ?? effort.error ?? access.error} />
    </Section>
  );
}

const FIELD =
  'w-16 rounded-md border border-divider bg-card px-2 py-1 text-xs text-text outline-none focus:border-accent-400 disabled:opacity-50';

/** Settings › Sessions for a Repo: the auto-settle rules its Sessions follow. */
export function RepoAutoSettleSection({ repo }: { repo: Repo }) {
  const days = useRepoSetting(repo.id, 'session_lifecycle.auto_settle_after_days');
  const value = typeof days.resolved?.value === 'number' ? days.resolved.value : null;
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? String(value ?? 7);
  const parsed = Number(shown);
  const valid = Number.isInteger(parsed) && parsed >= MIN_AUTO_SETTLE_DAYS && parsed <= MAX_AUTO_SETTLE_DAYS;
  return (
    <Section title="Auto-settle" sub="When this Repo's Sessions settle by themselves.">
      <div className="divide-y divide-line">
        <SettingRow
          setting="settle-after-days"
          title="Settle after inactivity"
          text={`Days without a message before a Session settles, ${MIN_AUTO_SETTLE_DAYS} to ${MAX_AUTO_SETTLE_DAYS}.`}
        >
          <ManagedSetting path="session_lifecycle.auto_settle_after_days">
            <div className="flex items-center gap-2">
              <input
                type="number"
                aria-label="Days of inactivity"
                min={MIN_AUTO_SETTLE_DAYS}
                max={MAX_AUTO_SETTLE_DAYS}
                disabled={value === null}
                value={shown}
                onChange={(event) => setTyped(event.target.value)}
                onBlur={() => {
                  if (valid && parsed !== value) days.set(parsed);
                  setTyped(null);
                }}
                className={FIELD}
              />
              <span className="text-xs text-neutral-700">days</span>
              <Toggle
                label="Settle after inactivity"
                checked={value !== null}
                onChange={(on) => days.set(on ? (valid ? parsed : 7) : null)}
              />
            </div>
          </ManagedSetting>
        </SettingRow>
        <ToggleRow
          repo={repo}
          id="session_lifecycle.auto_settle_on_merge"
          setting="settle-on-merge"
          title="Settle when the pull request merges"
          text="A closed pull request always settles its Session. Off, a merged one leaves it to inactivity."
        />
        <ToggleRow
          repo={repo}
          id="session_lifecycle.auto_settle_keep_pull_requests"
          setting="settle-keep-pull-requests"
          title="Keep Sessions with a pull request"
          text="On, a Session with any pull request is never settled for inactivity."
        />
      </div>
      <Failed error={days.error} />
    </Section>
  );
}
