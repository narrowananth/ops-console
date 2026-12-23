import type { ModelInfo } from '@anthropic-ai/claude-agent-sdk';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AGENT_MODELS,
  Agent,
  type AgentModel,
  agentOf,
  capabilitiesOf,
  Effort,
  type ModelCapabilities,
  ultrathinkInPrompt,
} from '@ops-console/shared';
import { AccountsService } from '../../accounts/accounts.service';
import { accountEnv } from '../../claude-cli/claude-cli';
import { AGENT_CONFIG, type AgentConfig } from '../agent-config';
import { modelsOf } from './agent-driver';

/** A read of Claude Code's model list stays good this long. */
const CATALOG_TTL_MS = 60 * 60_000;
/** A failed read is tried again after this long. */
const RETRY_MS = 5 * 60_000;
/** A read waits this long for Claude Code to answer. */
export const CLAUDE_MODELS_WAIT_MS = 25_000;

const SDK_EFFORTS: Record<string, Effort> = {
  low: Effort.Low,
  medium: Effort.Medium,
  high: Effort.High,
  xhigh: Effort.XHigh,
  max: Effort.Max,
};

/** The SDK's 1M-window id for a model: `claude-sonnet-4-6[1m]`. */
const ONE_M = /\[1m\]$/i;

/**
 * The Claude Code models a Session may pick, as Claude Code lists them for the active account (the SDK's
 * `supportedModels()`), with the console's own list kept beside them (t3code's discovered Claude model catalog). An
 * alias row (`sonnet`, `default`) gives its resolved id or is left out; a `[1m]` row marks its model as taking the 1M
 * window. The read happens in the background, at most hourly; until it lands, and when it fails, the console's list
 * serves.
 */
@Injectable()
export class ClaudeModels {
  private readonly logger = new Logger('agent');
  private read: { at: number; models: AgentModel[]; capabilities: Map<string, ModelCapabilities> } | null = null;
  private failedAt = 0;
  private reading: Promise<void> | null = null;

  constructor(
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(AccountsService) private readonly accounts: AccountsService,
  ) {}

  /** The models to offer now; starts a read when the last is old. */
  list(): AgentModel[] {
    this.refreshSoon();
    const own = modelsOf(Agent.Claude).map((one) => ({ ...one, capabilities: this.capabilities(one.id) }));
    if (this.read === null) return own;
    const found = this.read.models.filter((one) => !own.some((mine) => mine.id === one.id));
    return [...own.map((one) => this.read?.models.find((it) => it.id === one.id) ?? one), ...found];
  }

  /** What `model` takes: the console's table, with what Claude Code said of it added. */
  capabilities(model: string): ModelCapabilities {
    const base = model.replace(ONE_M, '');
    const own = capabilitiesOf(base);
    const said = this.read?.capabilities.get(base);
    if (!said) return own;
    return {
      fast: own.fast || said.fast,
      thinking: own.thinking,
      context_1m: own.context_1m || said.context_1m,
      ultracode: own.ultracode,
    };
  }

  /** Reads the list again now, as Refresh on the Accounts page does; resolves when it is read or failed. */
  async refresh(): Promise<void> {
    this.reading ??= this.readNow().finally(() => {
      this.reading = null;
    });
    await this.reading;
  }

  private refreshSoon(): void {
    const now = Date.now();
    const stale = this.read === null || now - this.read.at > CATALOG_TTL_MS;
    if (!stale || now - this.failedAt < RETRY_MS || this.reading !== null) return;
    void this.refresh();
  }

  private async readNow(): Promise<void> {
    let account: ReturnType<AccountsService['forRun']>;
    try {
      account = this.accounts.forRun(Agent.Claude);
    } catch {
      return;
    }
    if (account.endpointBaseUrl !== null) return;
    try {
      const env = accountEnv(this.accounts.configDir(account), await this.accounts.envFor(account));
      const listed = await this.config.sdk.supportedModels(
        { env: Object.fromEntries(Object.entries(env).filter((entry): entry is [string, string] => !!entry[1])) },
        CLAUDE_MODELS_WAIT_MS,
      );
      this.read = { at: Date.now(), ...catalogOf(listed) };
    } catch (error) {
      this.failedAt = Date.now();
      this.logger.debug(
        `Claude Code models not read; listing the console's own: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
}

/** Claude Code's rows as the pickers list them, and what each model takes as Claude Code says. */
export function catalogOf(listed: ModelInfo[]): {
  models: AgentModel[];
  capabilities: Map<string, ModelCapabilities>;
} {
  const capabilities = new Map<string, ModelCapabilities>();
  const models = new Map<string, AgentModel>();
  for (const row of listed) {
    const named = /^claude-/i.test(row.value) ? row.value : (row.resolvedModel ?? '');
    if (!/^claude-/i.test(named) || agentOf(named) !== Agent.Claude) continue;
    const id = named.replace(ONE_M, '');
    const known = capabilities.get(id) ?? { ...capabilitiesOf(id) };
    known.fast ||= row.supportsFastMode === true;
    known.context_1m ||= ONE_M.test(named);
    capabilities.set(id, known);
    if (ONE_M.test(named) && models.has(id)) continue;
    const efforts = (row.supportedEffortLevels ?? []).flatMap((level) => SDK_EFFORTS[level] ?? []);
    const listedName = AGENT_MODELS.find((one) => one.id === id)?.name;
    models.set(id, {
      id,
      agent: Agent.Claude,
      name: listedName ?? row.displayName.replace(/\s*\(1M context\)$/i, ''),
      efforts:
        efforts.length === 0
          ? Object.values(Effort)
          : ultrathinkInPrompt(id, Effort.Ultrathink) || efforts.includes(Effort.Max)
            ? [...efforts, Effort.Ultrathink]
            : efforts,
    });
  }
  return {
    models: [...models.values()].map((one) => ({ ...one, capabilities: capabilities.get(one.id) })),
    capabilities,
  };
}
