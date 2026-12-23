import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Agent, type AgentModel, agentOf, Effort } from '@ops-console/shared';
import { z } from 'zod';
import { AccountsService } from '../../accounts/accounts.service';
import { AgentSignIns } from '../../accounts/sign-in/agent-sign-ins';
import { DATA_DIR } from '../../common/data-dir';
import { AGENT_CONFIG, type AgentConfig } from '../agent-config';
import { modelsOf } from './agent-driver';
import {
  type ChatgptTokens,
  CodexAppServer,
  type CodexCommand,
  codexHome,
  EPHEMERAL_AUTH,
  openSession,
  pinnedCodex,
} from './codex-app-server';

/** Codex's reasoning efforts, lowest first. */
const CODEX_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];

/** The console's effort each Codex effort matches; Codex's `none` and `minimal` have none. */
const CONSOLE_EFFORT: Record<string, Effort> = {
  low: Effort.Low,
  medium: Effort.Medium,
  high: Effort.High,
  xhigh: Effort.XHigh,
};

/** The Codex effort a console effort asks for; Codex's efforts top out at `xhigh`. */
const CODEX_EFFORT: Record<Effort, string> = {
  [Effort.Low]: 'low',
  [Effort.Medium]: 'medium',
  [Effort.High]: 'high',
  [Effort.XHigh]: 'xhigh',
  [Effort.Max]: 'xhigh',
  [Effort.Ultrathink]: 'xhigh',
};

/** One model of Codex's catalog: its id for a thread, the name it shows and the efforts it takes (Codex's names). */
export type CodexModel = { id: string; name: string; efforts: string[]; isDefault: boolean };

const modelListSchema = z.object({
  data: z.array(
    z.object({
      model: z.string(),
      displayName: z.string(),
      hidden: z.boolean(),
      supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })),
      isDefault: z.boolean().optional(),
    }),
  ),
  nextCursor: z.string().nullable().optional(),
});

const skillsListSchema = z.object({
  data: z.array(
    z.object({
      skills: z.array(
        z.object({
          name: z.string(),
          description: z.string(),
          shortDescription: z.string().nullable().optional(),
          enabled: z.boolean(),
        }),
      ),
    }),
  ),
});

/** Pages of `model/list` read at most; the catalog fits in one. */
const MAX_PAGES = 5;

/**
 * The models the signed-in account may run, from the app-server's own `model/list` (its catalog for the account's
 * plan): hidden ones and ids the console cannot tell apart from another agent's left out.
 */
export async function readCatalog(server: CodexAppServer): Promise<CodexModel[]> {
  const models: CodexModel[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const listed = modelListSchema.parse(await server.request('model/list', { cursor, includeHidden: false }));
    for (const one of listed.data) {
      if (one.hidden || agentOf(one.model) !== Agent.Codex) continue;
      models.push({
        id: one.model,
        name: one.displayName,
        efforts: one.supportedReasoningEfforts.map((effort) => effort.reasoningEffort),
        isDefault: one.isDefault ?? false,
      });
    }
    cursor = listed.nextCursor ?? null;
    if (cursor === null) break;
  }
  return models;
}

/** The model as the pickers list it, with the console's efforts it takes. */
export const toAgentModel = (model: CodexModel): AgentModel => ({
  id: model.id,
  agent: Agent.Codex,
  name: model.name,
  efforts: model.efforts.flatMap((effort) => CONSOLE_EFFORT[effort] ?? []),
});

/** The effort the model takes that is nearest the Session's, the higher on a tie; the asked one when the model lists none. */
export function nearestEffort(effort: Effort, supported: string[]): string {
  const wanted = CODEX_EFFORT[effort];
  if (supported.length === 0 || supported.includes(wanted)) return wanted;
  const rank = (name: string) => CODEX_EFFORTS.indexOf(name);
  return [...supported].sort(
    (a, b) => Math.abs(rank(a) - rank(wanted)) - Math.abs(rank(b) - rank(wanted)) || rank(b) - rank(a),
  )[0] as string;
}

/** A read of the catalog waits this long, then falls back to the console's own list. */
export const CATALOG_WAIT_MS = 5_000;
/** A catalog read stays good this long per account and sign-in. */
const CATALOG_TTL_MS = 10 * 60_000;

/** Waits on `work` at most `ms`; null when it took longer or failed. */
export async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([work.catch(() => null), late]).finally(() => clearTimeout(timer));
}

/**
 * The Codex models for the model picker: the active ChatGPT account's catalog from the app-server, kept per account
 * and sign-in for ten minutes. A read that fails or takes over five seconds gives the console's own list for the
 * account's plan instead.
 */
@Injectable()
export class CodexModels {
  private readonly logger = new Logger('agent');
  private readonly kept = new Map<string, { key: string; at: number; models: AgentModel[] }>();

  constructor(
    @Inject(AGENT_CONFIG) private readonly config: AgentConfig,
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(AgentSignIns) private readonly signIns: AgentSignIns,
  ) {}

  /** The Codex CLI the catalog is read with. */
  launch(): CodexCommand {
    return this.config.codex ?? pinnedCodex();
  }

  /** The active Codex account's models; none without a signed-in, enabled account. */
  async list(): Promise<AgentModel[]> {
    let account: ReturnType<AccountsService['forRun']>;
    try {
      account = this.accounts.forRun(Agent.Codex);
    } catch {
      return [];
    }
    const fallback = modelsOf(Agent.Codex, account.plan);
    const tokens = await this.signIns.fresh(Agent.Codex, account.id).catch(() => null);
    if (tokens === null || tokens.account_id === null) return fallback;
    // A new sign-in (new tokens) reads the catalog again.
    const key = createHash('sha256').update(tokens.access_token).digest('hex');
    const kept = this.kept.get(account.id);
    if (kept && kept.key === key && Date.now() - kept.at < CATALOG_TTL_MS) return kept.models;
    const waitMs = this.accounts.checkWaitMs(account, CATALOG_WAIT_MS);
    const read = await within(
      this.read(
        { accessToken: tokens.access_token, accountId: tokens.account_id, plan: tokens.plan },
        await this.accounts.envFor(account),
        waitMs,
      ),
      waitMs,
    );
    if (read === null || read.length === 0) {
      this.logger.debug(`Codex models of "${account.label}" not read; listing the console's own`);
      return fallback;
    }
    const models = read.map(toAgentModel);
    this.kept.set(account.id, { key, at: Date.now(), models });
    return models;
  }

  /** The operator's Refresh, or a sign-in: the next list reads the catalog again. */
  forget(accountId: string | null): void {
    if (accountId === null) this.kept.clear();
    else this.kept.delete(accountId);
  }

  private read(tokens: ChatgptTokens, env: Record<string, string>, waitMs: number): Promise<CodexModel[]> {
    return this.withServer(tokens, env, waitMs, readCatalog);
  }

  /**
   * Codex's own skills for `folder` (`skills/list`): the user's, the Repo's and its plugins', as Codex finds them.
   * Disabled ones are left out. Needs no sign-in.
   */
  async skills(folder: string, waitMs: number): Promise<{ name: string; description: string }[]> {
    const listed = await this.withServer(null, {}, waitMs, async (server) =>
      skillsListSchema.parse(await server.request('skills/list', { cwds: [folder] })),
    );
    return listed.data.flatMap((entry) =>
      entry.skills
        .filter((skill) => skill.enabled)
        .map((skill) => ({ name: skill.name, description: skill.shortDescription ?? skill.description })),
    );
  }

  /** Runs `work` on an app-server of its own, as `tokens`' account when given, and closes it after or at `waitMs`. */
  async withServer<T>(
    tokens: ChatgptTokens | null,
    env: Record<string, string>,
    waitMs: number,
    work: (server: CodexAppServer) => Promise<T>,
  ): Promise<T> {
    const server = CodexAppServer.start(this.launch(), await codexHome(this.dataDir), [EPHEMERAL_AUTH], env);
    // A read that hangs ends with the wait, not with the daemon.
    setTimeout(() => server.close(), waitMs).unref();
    try {
      await openSession(server, tokens);
      return await work(server);
    } finally {
      server.close();
    }
  }
}
