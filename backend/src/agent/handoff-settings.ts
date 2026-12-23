import { Inject, Injectable } from '@nestjs/common';
import { HANDOFF_TOKENS_SETTING, handoffTokensSchema } from '@ops-console/shared';
import { z } from 'zod';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { DEFAULT_WINDOW, HANDOFF_TOKENS_DEFAULT } from './handoff';

/** Each model's context window, the last one a run reported for it. */
const MODEL_WINDOWS = 'model_windows';
const windowsSchema = z.record(z.string(), z.number().int().positive());

/** Handoff size and the windows runs report, which a handoff fits (docs/specs/composer-and-conversation.md). */
@Injectable()
export class HandoffSettings {
  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: HANDOFF_TOKENS_SETTING, schema: handoffTokensSchema, default: HANDOFF_TOKENS_DEFAULT });
    registry.register({ key: MODEL_WINDOWS, schema: windowsSchema, default: {} });
  }

  /** Handoff size, in tokens. */
  cap(): number {
    return this.settings.get(HANDOFF_TOKENS_SETTING, handoffTokensSchema);
  }

  /** The model's context window as a run last reported it; 128,000 when none has. */
  windowOf(model: string): number {
    return this.settings.get(MODEL_WINDOWS, windowsSchema)[model] ?? DEFAULT_WINDOW;
  }

  /** Keeps the window a run reported for `model`, when it changed. */
  noteWindow(model: string, window: number): void {
    if (!Number.isInteger(window) || window <= 0) return;
    const windows = this.settings.get(MODEL_WINDOWS, windowsSchema);
    if (windows[model] === window) return;
    this.settings.update({ [MODEL_WINDOWS]: { ...windows, [model]: window } });
  }
}
