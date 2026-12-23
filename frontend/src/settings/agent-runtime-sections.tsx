import { AGENT_RUNTIME_DEFAULTS, type AgentRuntimeSetting } from '@ops-console/shared';
import { Section } from '../app/page';
import { Toggle } from '../components/ui/toggle';
import { useAgentSettings, usePatchSettings } from '../lib/queries';
import { SettingRow, type SettingRowProps } from './setting-row';

const Row = (props: SettingRowProps) => <SettingRow wrap {...props} />;

/** The `agent_runtime` setting and a way to change one field of it; the rest stay. */
function useRuntimeSetting(): {
  setting: AgentRuntimeSetting;
  save: (change: Partial<AgentRuntimeSetting>) => void;
  error: string | null;
} {
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  const setting = settings.data?.data.agent_runtime ?? AGENT_RUNTIME_DEFAULTS;
  return {
    setting,
    save: (change) => patch.mutate({ agent_runtime: { ...setting, ...change } }),
    error: patch.isError ? patch.error.message : null,
  };
}

/** Settings › Sessions › Usage limits: Auto-resume for a run a usage limit stopped. */
export function UsageLimitsSection() {
  const { setting, save, error } = useRuntimeSetting();
  return (
    <Section
      setting="agent_runtime"
      title="Usage limits"
      sub="What happens to a Session whose run every account's usage limit stopped."
    >
      <div className="divide-y divide-line">
        {error && (
          <p role="alert" className="m-0 px-5 pt-3 text-xs text-accent-700">
            Not saved: {error}
          </p>
        )}
        <Row
          setting="auto-resume"
          title="Auto-resume"
          text="The run starts again a minute after the limit resets. You can cancel it on each run in the Running tray."
        >
          <Toggle
            label="Auto-resume"
            checked={setting.auto_resume_limited}
            onChange={(on) => save({ auto_resume_limited: on })}
          />
        </Row>
      </div>
    </Section>
  );
}
