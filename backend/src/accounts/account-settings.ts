import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  type AccountEndpointPut,
  type AccountSettings,
  AGENT_MODELS,
  AGENT_NAME,
  Agent,
  agentOf,
  Effort,
  EMPTY_ACCOUNT_SETTINGS,
  ENDPOINT_AGENTS,
  EndpointAuth,
  ErrorCode,
  lockedAccountFields,
  MODEL_PREFIX,
  modelIdSchema,
  PROGRAM_AGENTS,
  runsOnClaudeCode,
  tokenizeCliArgs,
} from '@ops-console/shared';
import { and, asc, eq, max } from 'drizzle-orm';
import { z } from 'zod';
import { AGENT_EFFORTS } from '../agent/drivers/agent-driver';
import { ApiError } from '../common/errors';
import { accountModels, accountVariables, claudeAccounts } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { ManagedPolicy } from '../policy/managed-policy';
import type { AccountRow } from './accounts.service';

/** Where a secret variable's value is kept. */
const secretKey = (accountId: string, name: string) => `account-variable:${accountId}:${name}`;
/** Where an account's Custom endpoint key is kept (ADR 0004). */
export const endpointKey = (accountId: string) => `account-endpoint:${accountId}`;

/** A Custom endpoint as the relay sends to it: the base, how it takes its key, and the key read now. */
export type ResolvedEndpoint = { baseUrl: string; auth: EndpointAuth; key: string | null };

/**
 * Launch arguments the console passes itself, by agent: one typed again would fight the run's own. Claude Code's
 * permission, settings, model and session flags; Codex's config and sandbox flags; Cursor's model and output flags.
 */
const CONSOLE_FLAGS: Partial<Record<Agent, string[]>> = {
  [Agent.Claude]: [
    'model',
    'permission-mode',
    'dangerously-skip-permissions',
    'allowedTools',
    'allowed-tools',
    'disallowedTools',
    'disallowed-tools',
    'mcp-config',
    'strict-mcp-config',
    'settings',
    'setting-sources',
    'resume',
    'continue',
    'session-id',
    'output-format',
    'input-format',
    'print',
    'system-prompt',
    'append-system-prompt',
    'add-dir',
    'plugin-dir',
  ],
  [Agent.Codex]: ['config', 'c', 'cd', 'sandbox', 'ask-for-approval', 'model', 'm', 'profile', 'p'],
  [Agent.Cursor]: ['model', 'output-format', 'print', 'p', 'resume', 'force', 'api-key'],
};

/** The first flag in `tokens` the console sets itself for `agent`'s runs, as typed; null with none. */
export function launchArgsTaken(agent: Agent, tokens: readonly string[]): string | null {
  const taken = CONSOLE_FLAGS[runsOnClaudeCode(agent) ? Agent.Claude : agent] ?? [];
  for (const token of tokens) {
    const name = token.replace(/^-+/, '').split('=')[0] ?? '';
    if (token.startsWith('-') && taken.includes(name)) return token.split('=')[0] ?? token;
  }
  return null;
}

/** Names the console sets for every agent's processes. */
const RESERVED_ALL = ['HOME', 'PATH'];
/** The console's own names: the Console tools bridge's key and runtime file, CLIProxy's key, MCP headers. */
const RESERVED_PREFIX = 'OPS_CONSOLE_';
/** Names the console sets for a run, sign-in or check, by agent. A variable by one of these would be overridden. */
const RESERVED_CLAUDE_CODE = [
  'CLAUDE_CONFIG_DIR',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_RESUME_INTERRUPTED_TURN',
  'CLAUDE_CODE_MCP_STARTUP_WAIT_MS',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'GH_TOKEN',
  'BROWSER',
];
const RESERVED_BY_AGENT: Partial<Record<Agent, string[]>> = {
  [Agent.Codex]: ['CODEX_HOME'],
  [Agent.Cursor]: ['AGENT_CLI_CREDENTIAL_STORE', 'NO_OPEN_BROWSER'],
};

/** Whether the console sets `name` itself for `agent`'s processes. */
export function reservedFor(agent: Agent, name: string): boolean {
  if (name.startsWith(RESERVED_PREFIX) || RESERVED_ALL.includes(name)) return true;
  if (runsOnClaudeCode(agent) && RESERVED_CLAUDE_CODE.includes(name)) return true;
  return RESERVED_BY_AGENT[agent]?.includes(name) ?? false;
}

/** The ids each agent's own models start with, for the error that refuses a Custom model shaped like another's. */
const ID_SHAPE: Partial<Record<Agent, string>> = {
  [Agent.Claude]: 'claude-',
  [Agent.Codex]: 'gpt-, codex- or o and a digit',
  [Agent.Gemini]: 'gemini-',
  [Agent.Grok]: 'grok-',
  [Agent.DeepSeek]: 'deepseek-',
};

const effortsSchema = z.array(z.enum(Effort));

const agentEfforts = (agent: Agent): Effort[] => AGENT_EFFORTS[agent] ?? Object.values(Effort);

/** A Custom model as the picker lists it, with the accounts that list it. */
export type CustomModel = { id: string; agent: Agent; name: string; efforts: Effort[]; accountIds: string[] };

/**
 * Each Agent account's Account settings: its Program, Check timeout, Environment and Custom models
 * (docs/specs/agents-and-accounts.md). A secret variable's value lives in the Keychain and is read when a process starts.
 */
@Injectable()
export class AccountSettingsStore {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(KEYCHAIN) private readonly keychain: Keychain,
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
  ) {}

  /**
   * The row with the Managed policy's pins for its agent: a locked pin replaces the account's Program and Launch
   * arguments, an unlocked one fills them only when empty.
   */
  pinned(row: AccountRow): AccountRow {
    const pin = this.policy.agentPin(row.agent);
    if (pin === null) return row;
    const take = (own: string | null, pinned: string | undefined) =>
      pinned === undefined || (!pin.locked && own !== null) ? own : pinned;
    return { ...row, program: take(row.program, pin.program), launchArgs: take(row.launchArgs, pin.launchArgs) };
  }

  /** Refuses a change to a field the policy locks for the account's agent: `program`, `launch_args`, `variables.<NAME>`. */
  refuseLocked(account: AccountRow, field: string): void {
    const pin = this.policy.agentPin(account.agent);
    if (pin === null || !lockedAccountFields(pin).includes(field)) return;
    throw new ApiError(
      409,
      ErrorCode.SettingLocked,
      `${this.policy.organization} manages ${field.replace('variables.', '')} for every ${AGENT_NAME[account.agent]} account.`,
    );
  }

  /** Every account's settings, by id; an account with none set is missing. */
  all(): Map<string, AccountSettings> {
    const settings = new Map<string, AccountSettings>();
    const of = (id: string) => {
      let one = settings.get(id);
      if (!one) {
        one = { ...EMPTY_ACCOUNT_SETTINGS, variables: [], models: [] };
        settings.set(id, one);
      }
      return one;
    };
    const rows = this.store.db.select().from(claudeAccounts).all();
    const agents = new Map(rows.map((row) => [row.id, row.agent]));
    for (const stored of rows) {
      const row = this.pinned(stored);
      const endpoint =
        row.endpointBaseUrl === null
          ? null
          : {
              base_url: row.endpointBaseUrl,
              auth: row.endpointAuth ?? EndpointAuth.ApiKey,
              has_key: row.endpointHasKey,
            };
      const own = {
        display_name: row.displayName,
        accent_color: row.accentColor,
        program: row.program,
        launch_args: row.launchArgs,
        endpoint,
        check_timeout_s: row.checkTimeoutS,
      };
      if (Object.values(own).every((value) => value === null)) continue;
      Object.assign(of(row.id), own);
    }
    for (const row of this.store.db.select().from(accountVariables).orderBy(asc(accountVariables.position)).all()) {
      of(row.accountId).variables.push({ name: row.name, secret: row.secret, value: row.secret ? null : row.value });
    }
    for (const row of this.store.db.select().from(accountModels).orderBy(asc(accountModels.position)).all()) {
      const agent = agents.get(row.accountId) ?? agentOf(row.model);
      of(row.accountId).models.push({ id: row.model, name: row.name, efforts: this.effortsOf(row.efforts, agent) });
    }
    // A pinned variable shows as the administrator's, its value kept on the server.
    for (const row of rows) {
      for (const variable of this.policy.agentPin(row.agent)?.environment ?? []) {
        const own = of(row.id);
        own.variables = [
          ...own.variables.filter((one) => one.name !== variable.name),
          { name: variable.name, secret: true, value: null },
        ];
      }
    }
    return settings;
  }

  of(accountId: string): AccountSettings {
    return this.all().get(accountId) ?? EMPTY_ACCOUNT_SETTINGS;
  }

  /** Sets or clears the account's Program: an absolute path to a file that runs, for an agent that takes one. */
  async setProgram(account: AccountRow, program: string | null): Promise<void> {
    this.refuseLocked(account, 'program');
    if (program !== null) {
      if (!PROGRAM_AGENTS.includes(account.agent)) {
        throw new ApiError(
          422,
          ErrorCode.InvalidProgram,
          `${AGENT_NAME[account.agent]} runs the program the console ships: it takes no Program`,
        );
      }
      if (!(await runnable(program))) {
        throw new ApiError(422, ErrorCode.InvalidProgram, `${program} is not an absolute path to a file that runs`);
      }
    }
    this.store.write((tx) => {
      tx.update(claudeAccounts).set({ program }).where(eq(claudeAccounts.id, account.id)).run();
    });
  }

  /** The account's Display name and Accent colour: how it shows, nothing it runs with. */
  setIdentity(account: AccountRow, change: { displayName?: string | null; accentColor?: string | null }): void {
    this.store.write((tx) => {
      tx.update(claudeAccounts)
        .set({
          ...(change.displayName !== undefined ? { displayName: change.displayName } : {}),
          ...(change.accentColor !== undefined ? { accentColor: change.accentColor?.toLowerCase() ?? null } : {}),
        })
        .where(eq(claudeAccounts.id, account.id))
        .run();
    });
  }

  /**
   * The account's Launch arguments, as typed. Arguments the console passes itself for the agent are refused, since they
   * would fight the run's own (t3code drops them for Claude; here the operator hears why at save).
   */
  setLaunchArgs(account: AccountRow, args: string | null): void {
    this.refuseLocked(account, 'launch_args');
    if (args !== null) {
      const taken = launchArgsTaken(account.agent, tokenizeCliArgs(args));
      if (taken !== null) {
        throw new ApiError(
          422,
          ErrorCode.ValidationFailed,
          `${taken} is set by the console for ${AGENT_NAME[account.agent]}: leave it out of Launch arguments`,
        );
      }
    }
    this.store.write((tx) => {
      tx.update(claudeAccounts).set({ launchArgs: args }).where(eq(claudeAccounts.id, account.id)).run();
    });
  }

  /**
   * Sets the account's Custom endpoint: the API its runs reach through the Console relay. A key typed now goes to the
   * Keychain; with none typed, a key saved for the same base stays, and one saved for another base is deleted, as a
   * key only goes to the endpoint it was saved for.
   */
  async putEndpoint(account: AccountRow, input: AccountEndpointPut): Promise<void> {
    if (!ENDPOINT_AGENTS.includes(account.agent)) {
      throw new ApiError(
        422,
        ErrorCode.ValidationFailed,
        `${AGENT_NAME[account.agent]} takes no Custom endpoint: its provider has no API the relay can send it to`,
      );
    }
    const base = input.base_url.replace(/\/+$/, '');
    let hasKey = account.endpointHasKey && account.endpointBaseUrl === base;
    if (input.api_key !== undefined) {
      await this.keychain.set(endpointKey(account.id), input.api_key);
      hasKey = true;
    } else if (account.endpointHasKey && !hasKey) {
      await this.keychain.delete(endpointKey(account.id)).catch(() => {});
    }
    this.store.write((tx) => {
      tx.update(claudeAccounts)
        .set({ endpointBaseUrl: base, endpointAuth: input.auth, endpointHasKey: hasKey })
        .where(eq(claudeAccounts.id, account.id))
        .run();
    });
  }

  /** Clears the account's Custom endpoint and deletes its key. */
  async dropEndpoint(account: AccountRow): Promise<void> {
    if (account.endpointHasKey) await this.keychain.delete(endpointKey(account.id)).catch(() => {});
    this.store.write((tx) => {
      tx.update(claudeAccounts)
        .set({ endpointBaseUrl: null, endpointAuth: null, endpointHasKey: false })
        .where(eq(claudeAccounts.id, account.id))
        .run();
    });
  }

  /** The account's Custom endpoint with its key read from the Keychain now; null without one. */
  async endpointFor(account: AccountRow): Promise<ResolvedEndpoint | null> {
    if (account.endpointBaseUrl === null) return null;
    const key = account.endpointHasKey ? await this.keychain.get(endpointKey(account.id)) : null;
    return { baseUrl: account.endpointBaseUrl, auth: account.endpointAuth ?? EndpointAuth.ApiKey, key };
  }

  setCheckTimeout(account: AccountRow, seconds: number | null): void {
    this.store.write((tx) => {
      tx.update(claudeAccounts).set({ checkTimeoutS: seconds }).where(eq(claudeAccounts.id, account.id)).run();
    });
  }

  /** Creates or replaces one variable. A secret's value goes to the Keychain; a plain one to the row. */
  async putVariable(account: AccountRow, name: string, value: string, secret: boolean): Promise<void> {
    this.refuseLocked(account, `variables.${name}`);
    if (reservedFor(account.agent, name)) {
      throw new ApiError(
        422,
        ErrorCode.ReservedVariable,
        `${name} is set by the console for ${AGENT_NAME[account.agent]}: pick another name`,
      );
    }
    const had = this.variable(account.id, name);
    if (secret) await this.keychain.set(secretKey(account.id, name), value);
    this.store.write((tx) => {
      if (had) {
        tx.update(accountVariables)
          .set({ value: secret ? null : value, secret })
          .where(and(eq(accountVariables.accountId, account.id), eq(accountVariables.name, name)))
          .run();
        return;
      }
      const last = tx
        .select({ position: max(accountVariables.position) })
        .from(accountVariables)
        .where(eq(accountVariables.accountId, account.id))
        .get();
      tx.insert(accountVariables)
        .values({
          accountId: account.id,
          name,
          value: secret ? null : value,
          secret,
          position: (last?.position ?? 0) + 1,
        })
        .run();
    });
    if (had?.secret && !secret) await this.keychain.delete(secretKey(account.id, name));
  }

  async deleteVariable(account: AccountRow, name: string): Promise<void> {
    this.refuseLocked(account, `variables.${name}`);
    const had = this.variable(account.id, name);
    if (!had) throw new ApiError(404, ErrorCode.NotFound, `${account.label} has no variable ${name}`);
    this.store.write((tx) => {
      tx.delete(accountVariables)
        .where(and(eq(accountVariables.accountId, account.id), eq(accountVariables.name, name)))
        .run();
    });
    if (had.secret) await this.keychain.delete(secretKey(account.id, name));
  }

  /**
   * Replaces the account's Custom models. Each id is typed as the agent takes it; the console's prefix goes before it
   * where the agent has one. An id shaped like another agent's, or one the agent already offers, is refused.
   */
  putModels(account: AccountRow, models: { id: string; name: string | null; efforts: Effort[] | null }[]): void {
    const agent = account.agent;
    const offered = agentEfforts(agent);
    const rows = models.map((model, index) => {
      const prefix = MODEL_PREFIX[agent] ?? '';
      const id = model.id.startsWith(prefix) ? model.id : `${prefix}${model.id}`;
      if (!modelIdSchema.safeParse(id).success || agentOf(id) !== agent) {
        throw new ApiError(
          422,
          ErrorCode.ValidationFailed,
          `${model.id} is not shaped like a ${AGENT_NAME[agent]} model: its ids start with ${ID_SHAPE[agent] ?? prefix}`,
        );
      }
      if (AGENT_MODELS.some((one) => one.id === id)) {
        throw new ApiError(409, ErrorCode.ModelExists, `${model.id} is already one of ${AGENT_NAME[agent]}'s models`);
      }
      const refused = model.efforts?.find((effort) => !offered.includes(effort));
      if (refused !== undefined) {
        throw new ApiError(422, ErrorCode.ValidationFailed, `${AGENT_NAME[agent]} takes no ${refused} effort`);
      }
      return {
        accountId: account.id,
        model: id,
        name: model.name,
        efforts: model.efforts === null ? null : JSON.stringify(model.efforts),
        position: index + 1,
      };
    });
    this.store.write((tx) => {
      tx.delete(accountModels).where(eq(accountModels.accountId, account.id)).run();
      if (rows.length > 0) tx.insert(accountModels).values(rows).run();
    });
  }

  /**
   * The account's Environment for a process starting now, secrets read from the Keychain at this moment. A secret
   * whose item is gone from the Keychain is left out.
   */
  async envFor(account: AccountRow): Promise<Record<string, string>> {
    const rows = this.store.db
      .select()
      .from(accountVariables)
      .where(eq(accountVariables.accountId, account.id))
      .orderBy(asc(accountVariables.position))
      .all();
    const env: Record<string, string> = {};
    for (const row of rows) {
      const value = row.secret ? await this.keychain.get(secretKey(account.id, row.name)) : row.value;
      if (value !== null) env[row.name] = value;
    }
    const pin = this.policy.agentPin(account.agent);
    for (const variable of pin?.environment ?? []) {
      if (pin?.locked || !(variable.name in env)) env[variable.name] = variable.value;
    }
    return env;
  }

  /** How long a check of the account waits: its Check timeout, else the check's own `fallbackMs`. */
  timeoutMs(account: AccountRow, fallbackMs: number): number {
    return account.checkTimeoutS === null ? fallbackMs : account.checkTimeoutS * 1000;
  }

  /**
   * Reset to defaults: Display name, Accent colour, Program, Launch arguments, Custom endpoint, Check timeout,
   * Environment and Custom models all go back to none. Secret values and the endpoint key leave the Keychain.
   */
  async reset(account: AccountRow): Promise<void> {
    await this.drop(account.id);
    this.store.write((tx) => {
      tx.update(claudeAccounts)
        .set({
          displayName: null,
          accentColor: null,
          program: null,
          launchArgs: null,
          endpointBaseUrl: null,
          endpointAuth: null,
          endpointHasKey: false,
          checkTimeoutS: null,
        })
        .where(eq(claudeAccounts.id, account.id))
        .run();
      tx.delete(accountVariables).where(eq(accountVariables.accountId, account.id)).run();
      tx.delete(accountModels).where(eq(accountModels.accountId, account.id)).run();
    });
  }

  /** The account's secret values and endpoint key leave the Keychain; its rows go with the account's own. */
  async drop(accountId: string): Promise<void> {
    await this.keychain.delete(endpointKey(accountId)).catch(() => {});
    const secrets = this.store.db
      .select({ name: accountVariables.name })
      .from(accountVariables)
      .where(and(eq(accountVariables.accountId, accountId), eq(accountVariables.secret, true)))
      .all();
    for (const { name } of secrets) await this.keychain.delete(secretKey(accountId, name));
  }

  /** Every Custom model, once per id, with the accounts that list it. */
  customModels(): CustomModel[] {
    const rows = this.store.db
      .select({
        accountId: accountModels.accountId,
        model: accountModels.model,
        name: accountModels.name,
        efforts: accountModels.efforts,
        agent: claudeAccounts.agent,
      })
      .from(accountModels)
      .innerJoin(claudeAccounts, eq(claudeAccounts.id, accountModels.accountId))
      .orderBy(asc(claudeAccounts.position), asc(accountModels.position))
      .all();
    const models = new Map<string, CustomModel>();
    for (const row of rows) {
      const kept = models.get(row.model);
      if (kept) {
        kept.accountIds.push(row.accountId);
        continue;
      }
      const prefix = MODEL_PREFIX[row.agent] ?? '';
      models.set(row.model, {
        id: row.model,
        agent: row.agent,
        name: row.name ?? row.model.slice(prefix.length),
        efforts: this.effortsOf(row.efforts, row.agent),
        accountIds: [row.accountId],
      });
    }
    return [...models.values()];
  }

  /**
   * The accounts of `model`'s agent a run on it may not go on: for a Custom model, every one that does not list it.
   * Empty for any other model.
   */
  notServing(model: string | null | undefined): Set<string> {
    if (!model) return new Set();
    const listing = this.store.db
      .select({ accountId: accountModels.accountId })
      .from(accountModels)
      .where(eq(accountModels.model, model))
      .all()
      .map((row) => row.accountId);
    if (listing.length === 0) return new Set();
    const agent = agentOf(model);
    return new Set(
      this.store.db
        .select({ id: claudeAccounts.id })
        .from(claudeAccounts)
        .where(eq(claudeAccounts.agent, agent))
        .all()
        .flatMap((row) => (listing.includes(row.id) ? [] : [row.id])),
    );
  }

  anyCustom(): boolean {
    return this.store.db.select({ model: accountModels.model }).from(accountModels).limit(1).get() !== undefined;
  }

  /** Whether an account lists `model` as a Custom model. */
  isCustom(model: string): boolean {
    return (
      this.store.db
        .select({ model: accountModels.model })
        .from(accountModels)
        .where(eq(accountModels.model, model))
        .get() !== undefined
    );
  }

  private variable(accountId: string, name: string) {
    return this.store.db
      .select()
      .from(accountVariables)
      .where(and(eq(accountVariables.accountId, accountId), eq(accountVariables.name, name)))
      .get();
  }

  private effortsOf(text: string | null, agent: Agent): Effort[] {
    if (text === null) return agentEfforts(agent);
    try {
      return effortsSchema.parse(JSON.parse(text));
    } catch {
      return agentEfforts(agent);
    }
  }
}

/** Whether `program` is an absolute path to a regular file this user may run. */
export async function runnable(program: string): Promise<boolean> {
  if (!path.isAbsolute(program)) return false;
  try {
    if (!(await stat(program)).isFile()) return false;
    await access(program, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
