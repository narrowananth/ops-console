import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Agent, AgentModel } from '@ops-console/shared';
import { AccountsService } from '../../accounts/accounts.service';
import { HarnessRoutes } from '../../accounts/harness/harness-routes';
import { AgentSignIns } from '../../accounts/sign-in/agent-sign-ins';
import { modelsOf } from './agent-driver';
import { CATALOG_WAIT_MS, within } from './codex-models';

/** A read of a provider's model list stays good this long per account and sign-in. */
const LIST_TTL_MS = 10 * 60_000;

/**
 * A harness agent's models for the model picker: its route's list for the agent's run account, kept per account and
 * sign-in for ten minutes. A read that fails, takes over five seconds or lists nothing gives the console's own list.
 */
@Injectable()
export class HarnessModels {
  private readonly logger = new Logger('agent');
  private readonly kept = new Map<string, { key: string; at: number; models: AgentModel[] }>();

  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(AgentSignIns) private readonly signIns: AgentSignIns,
    @Inject(HarnessRoutes) private readonly routes: HarnessRoutes,
  ) {}

  /** The agent's models; none without a signed-in, enabled account. */
  async list(agent: Agent): Promise<AgentModel[]> {
    const route = this.routes.of(agent);
    if (route === null || !this.signIns.handles(agent)) return [];
    let account: ReturnType<AccountsService['forRun']>;
    try {
      account = this.accounts.forRun(agent);
    } catch {
      return [];
    }
    const fallback = modelsOf(agent);
    const tokens = await this.signIns.fresh(agent, account.id).catch(() => null);
    if (tokens === null) return fallback;
    // A new sign-in (a new key) reads the list again.
    const key = createHash('sha256').update(tokens.access_token).digest('hex');
    const kept = this.kept.get(account.id);
    if (kept && kept.key === key && Date.now() - kept.at < LIST_TTL_MS) return kept.models;
    const waitMs = this.accounts.checkWaitMs(account, CATALOG_WAIT_MS);
    const read = await within(route.models(tokens, AbortSignal.timeout(waitMs)), waitMs);
    if (read === null || read.length === 0) {
      this.logger.debug(`models of "${account.label}" not read; listing the console's own`);
      return fallback;
    }
    this.kept.set(account.id, { key, at: Date.now(), models: read });
    return read;
  }

  /** The operator's Refresh, or a sign-in: the next list reads the provider again. */
  forget(accountId: string | null): void {
    if (accountId === null) this.kept.clear();
    else this.kept.delete(accountId);
  }
}
