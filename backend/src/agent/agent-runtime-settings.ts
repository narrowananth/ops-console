import { Inject, Injectable } from '@nestjs/common';
import {
  AGENT_RUNTIME_DEFAULTS,
  AGENT_RUNTIME_SETTING,
  type AgentRuntimeSetting,
  agentRuntimeSettingSchema,
  MODEL_PREFERENCES,
  type ModelPreferences,
  modelPreferencesSchema,
  NO_MODEL_PREFERENCES,
} from '@ops-console/shared';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';

/**
 * The `agent_runtime` setting (limits, compaction, prompt suggestions) and `model_preferences` (favourite, hidden and
 * ordered models), registered once for the services that read them.
 */
@Injectable()
export class AgentRuntimeSettings {
  private readonly changed: (() => void)[] = [];

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({
      key: AGENT_RUNTIME_SETTING,
      schema: agentRuntimeSettingSchema,
      default: AGENT_RUNTIME_DEFAULTS,
      onChange: () => {
        for (const listener of this.changed) listener();
      },
    });
    registry.register({ key: MODEL_PREFERENCES, schema: modelPreferencesSchema, default: NO_MODEL_PREFERENCES });
  }

  read(): AgentRuntimeSetting {
    return this.settings.get(AGENT_RUNTIME_SETTING, agentRuntimeSettingSchema);
  }

  modelPreferences(): ModelPreferences {
    return this.settings.get(MODEL_PREFERENCES, modelPreferencesSchema);
  }

  /** Runs `listener` after the operator changes the setting. */
  onChange(listener: () => void): void {
    this.changed.push(listener);
  }
}
