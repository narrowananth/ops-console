import { randomBytes } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  ActionActor,
  ActionKind,
  ActionOutcome,
  consolePlatform,
  type Environment,
  EnvironmentCapability,
  MachineKind,
} from '@ops-console/shared';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { ActionLogService } from '../action-log/action-log.service';
import { SESSION, type Session } from '../common/session';
import { StaleWhileRevalidate } from '../common/stale-while-revalidate';
import { WsHub } from '../common/ws-hub';
import { nowIso, settings } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { detectedLabelOf, type MachineFacts, machineKindOf } from './machine-facts';

/** Reads the host's facts; the real one runs `scutil`, `hostnamectl` and friends. */
export const MACHINE_FACTS = Symbol('MACHINE_FACTS');
export type ReadMachineFacts = () => Promise<MachineFacts>;

/** Not in the settings registry: only `PATCH /environment` changes it. */
const SETTING_KEY = 'environment';

const storedSchema = z.object({ id: z.string(), label: z.string().nullable() });
type Stored = z.infer<typeof storedSchema>;

/** The host's facts change rarely: a rename of the computer, a new battery. */
const FACTS_MAX_AGE_MS = 10 * 60_000;

/** This console's Environment: a stable id, its label, its Machine kind and what it can do for other consoles. */
@Injectable()
export class EnvironmentIdentity {
  private stored: Stored | null = null;
  private readonly facts: StaleWhileRevalidate<MachineFacts | null>;

  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SESSION) private readonly session: Session,
    @Inject(WsHub) private readonly hub: WsHub,
    @Inject(ActionLogService) private readonly actions: ActionLogService,
    @Inject(MACHINE_FACTS) read: ReadMachineFacts,
  ) {
    this.facts = new StaleWhileRevalidate(read, FACTS_MAX_AGE_MS, null);
  }

  async describe(): Promise<Environment> {
    const facts = await this.facts.get();
    return this.view(facts);
  }

  /** Without waiting on the host: the label the last read found, or the host name before the first. */
  describeNow(): Environment {
    return this.view(this.facts.peek());
  }

  id(): string {
    return this.load().id;
  }

  async rename(label: string | null): Promise<Environment> {
    const stored = this.load();
    this.save({ ...stored, label });
    const described = await this.describe();
    const action = this.actions.start({
      sessionId: null,
      kind: ActionKind.Access,
      target: 'environment',
      command: label === null ? 'environment name reset' : `environment name ${label}`,
      actor: ActionActor.Operator,
    });
    this.actions.finish(action, ActionOutcome.Ok);
    this.hub.publish({
      event: 'environment.renamed',
      at: new Date().toISOString(),
      data: { id: described.id, label: described.label },
    });
    return described;
  }

  private view(facts: MachineFacts | null): Environment {
    const stored = this.load();
    const platform = consolePlatform(process.platform) ?? 'linux';
    const detected = facts === null ? 'This machine' : detectedLabelOf(facts);
    const capabilities = [
      EnvironmentCapability.Delegation,
      EnvironmentCapability.Handoff,
      EnvironmentCapability.EnvironmentTools,
      EnvironmentCapability.Ssh,
      ...(platform === 'win32' ? [EnvironmentCapability.Wsl] : []),
    ];
    return {
      id: stored.id,
      label: stored.label ?? detected,
      detected_label: detected,
      label_set: stored.label !== null,
      version: this.session.version,
      platform,
      machine_kind: facts === null ? MachineKind.Desktop : machineKindOf(facts),
      capabilities,
    };
  }

  private load(): Stored {
    if (this.stored) return this.stored;
    const row = this.store.db.select().from(settings).where(eq(settings.key, SETTING_KEY)).get();
    const parsed = row ? storedSchema.safeParse(JSON.parse(row.value)) : null;
    if (parsed?.success) {
      this.stored = parsed.data;
      return parsed.data;
    }
    const made: Stored = { id: `env_${randomBytes(12).toString('base64url')}`, label: null };
    this.save(made);
    return made;
  }

  private save(next: Stored): void {
    this.stored = next;
    const value = JSON.stringify(next);
    this.store.write((tx) =>
      tx
        .insert(settings)
        .values({ key: SETTING_KEY, value })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: nowIso } })
        .run(),
    );
  }
}
