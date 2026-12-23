import { Inject, Injectable } from '@nestjs/common';
import type { PlannedRestartReason } from '@ops-console/shared';
import { plannedRestartSchema } from '@ops-console/shared';
import { z } from 'zod';
import { STORE, type Store } from '../db/store';
import { RepoSettingsService } from './repo-settings.service';
import { SettingsRegistry } from './settings.registry';
import { SettingsService } from './settings.service';

/** Settings › General › Carry on runs after a restart; on unless the operator turns it off, as t3code's. */
export const CONTINUE_AFTER_RESTART = 'continue_after_restart';
/** The record a stop on purpose leaves for the next start: read and deleted then. */
export const PLANNED_RESTART = 'planned_restart';

const storedPlan = plannedRestartSchema.nullable();

/**
 * Whether runs a restart cut off carry on by themselves, and whether the last stop was planned (an Update, `ops-console
 * stop`, a signal from the Service manager) rather than a crash. A planned stop never counts toward the carry-on cap.
 */
@Injectable()
export class RestartContinuation {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
    @Inject(RepoSettingsService) private readonly repoSettings: RepoSettingsService,
  ) {
    registry.register({ key: CONTINUE_AFTER_RESTART, schema: z.boolean(), default: true });
    registry.register({ key: PLANNED_RESTART, schema: storedPlan, default: null });
  }

  /** The daemon's choice, or a Repo's own for its Sessions. */
  enabled(repoId: string | null = null): boolean {
    return (
      this.repoSettings.override<boolean>(repoId, 'continue_after_restart') ??
      this.settings.get(CONTINUE_AFTER_RESTART, z.boolean())
    );
  }

  /**
   * Records this stop as planned. The first record of a stop wins: an Update records itself before it stops the
   * daemon, and the shutdown that follows keeps that reason. The next start takes the record away.
   */
  markPlanned(reason: PlannedRestartReason, now = new Date()): void {
    if (this.settings.get(PLANNED_RESTART, storedPlan) !== null) return;
    this.store.write((tx) => this.settings.set(tx, PLANNED_RESTART, { at: now.toISOString(), reason }));
  }

  /** The last stop's record, once: it is deleted as it is read. Null after a crash. */
  takePlanned(): z.infer<typeof plannedRestartSchema> | null {
    const plan = this.settings.get(PLANNED_RESTART, storedPlan);
    if (plan !== null) this.store.write((tx) => this.settings.set(tx, PLANNED_RESTART, null));
    return plan;
  }
}
