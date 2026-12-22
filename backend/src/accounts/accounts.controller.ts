import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import {
  AGENT_MODELS,
  Agent,
  type AgentModel,
  accountEndpointPutSchema,
  accountModelsPutSchema,
  accountPatchSchema,
  accountVariableNameSchema,
  accountVariablePutSchema,
  addAccountSchema,
  agentOf,
  type ClaudeAccount,
  cancelLoginQuerySchema,
  capabilitiesOf,
  claimResetCreditSchema,
  Effort,
  HARNESS_AGENTS,
  type ResetCreditOutcome,
  Scope,
  signInCodeSchema,
  startLoginSchema,
  type UsageRead,
} from '@ops-console/shared';
import { z } from 'zod';
import { AGENT_DRIVERS_SUPPORTED, AGENT_EFFORTS, modelsOf } from '../agent/drivers/agent-driver';
import { ClaudeModels } from '../agent/drivers/claude-models';
import { CodexModels } from '../agent/drivers/codex-models';
import { HarnessModels } from '../agent/drivers/harness-models';
import { parseInput } from '../common/errors';
import { RequiresScope, TakesSecret } from '../remote/route-scope';
import { AccountSettingsStore } from './account-settings';
import { AccountsService } from './accounts.service';
import { ClaudeResetCredits } from './claude-reset-credits';
import { CliProxyService } from './cliproxy.service';

const idParams = z.object({ id: z.string().min(1) });
const variableParams = z.object({ id: z.string().min(1), name: accountVariableNameSchema });

/**
 * CLIProxy's models as the pickers list them: each under the agent whose ids it has, Antigravity's (owned by
 * `antigravity`) with the console's `antigravity-` before them. An id no agent names, and DeepSeek's, are left out:
 * DeepSeek does not run through CLIProxy.
 */
export function proxiedModels(served: { id: string; owner: string }[]): AgentModel[] {
  return served.flatMap(({ id, owner }) => {
    const antigravity = owner === 'antigravity';
    const own = antigravity ? `antigravity-${id}` : id;
    const agent = antigravity ? Agent.Antigravity : agentOf(own);
    if (agent === Agent.DeepSeek || agent === Agent.Cursor || (agent === Agent.Claude && !own.startsWith('claude-')))
      return [];
    const listed = AGENT_MODELS.find((one) => one.id === own);
    return [{ id: own, agent, name: listed?.name ?? id, efforts: AGENT_EFFORTS[agent] ?? Object.values(Effort) }];
  });
}

/** Each model with the Model options it takes: what its list said, else the console's own table. */
const withCapabilities = (models: AgentModel[]): AgentModel[] =>
  models.map((one) => ({ ...one, capabilities: one.capabilities ?? capabilitiesOf(one.id) }));

@RequiresScope(Scope.Accounts)
@Controller('agent-accounts')
export class AccountsController {
  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(CodexModels) private readonly codexModels: CodexModels,
    @Inject(ClaudeModels) private readonly claudeModels: ClaudeModels,
    @Inject(HarnessModels) private readonly harnessModels: HarnessModels,
    @Inject(CliProxyService) private readonly cliProxy: CliProxyService,
    @Inject(AccountSettingsStore) private readonly settings: AccountSettingsStore,
    @Inject(ClaudeResetCredits) private readonly resetCredits: ClaudeResetCredits,
  ) {}

  @Get()
  list() {
    return this.accounts.list();
  }

  /**
   * The models a Session may pick now: those of each agent with a signed-in account. Codex's come from its own catalog
   * for the active ChatGPT account, a harness agent's from its provider's list; Claude Code's from Claude Code's own list
   * beside the console's. Each names the Model options it takes.
   */
  @Get('models')
  async models(): Promise<{ data: AgentModel[] }> {
    const custom = this.settings.customModels();
    const customById = new Map(custom.map((one) => [one.id, one]));
    const marked = (models: AgentModel[]): AgentModel[] =>
      models.map((one) => {
        const listed = customById.get(one.id);
        return listed
          ? { ...one, custom: true, account_ids: listed.accountIds }
          : { ...one, custom: false, account_ids: null };
      });
    // Through CLIProxy, the models its accounts serve, for every agent that runs through it: a Custom model shows only
    // when CLIProxy names it.
    if (this.cliProxy.enabled()) return { data: withCapabilities(marked(proxiedModels(await this.cliProxy.models()))) };
    const accounts = this.accounts.list().data;
    const signedIn = new Set(accounts.flatMap((one) => (one.signed_in ? [one.agent] : [])));
    const signedInIds = new Set(accounts.flatMap((one) => (one.signed_in ? [one.id] : [])));
    const lists = await Promise.all(
      AGENT_DRIVERS_SUPPORTED.filter((agent) => signedIn.has(agent)).map((agent) =>
        agent === Agent.Codex
          ? this.codexModels.list()
          : HARNESS_AGENTS.includes(agent)
            ? this.harnessModels.list(agent)
            : agent === Agent.Claude
              ? this.claudeModels.list()
              : modelsOf(agent),
      ),
    );
    const listed = marked(lists.flat());
    const ids = new Set(listed.map((one) => one.id));
    // Each Custom model a signed-in account lists, under its agent, after the agent's own.
    const added = custom.flatMap((one): AgentModel[] =>
      ids.has(one.id) || !one.accountIds.some((id) => signedInIds.has(id))
        ? []
        : [
            {
              id: one.id,
              agent: one.agent,
              name: one.name,
              efforts: one.efforts,
              custom: true,
              account_ids: one.accountIds,
            },
          ],
    );
    const order = (agent: Agent) => AGENT_DRIVERS_SUPPORTED.indexOf(agent);
    return { data: withCapabilities([...listed, ...added].sort((a, b) => order(a.agent) - order(b.agent))) };
  }

  @Post()
  async add(@Body() body: unknown) {
    const { agent, display_name } = parseInput(addAccountSchema, body ?? {}, 'body');
    return { data: await this.accounts.add(agent, display_name) };
  }

  @Patch(':id')
  @HttpCode(200)
  async patch(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ClaudeAccount }> {
    const patch = parseInput(accountPatchSchema, body, 'body');
    return { data: await this.accounts.patch(parseInput(idParams, params, 'params').id, patch) };
  }

  /** Creates or replaces one Environment variable of the account; a secret's value goes to the Keychain. */
  @Put(':id/variables/:name')
  @TakesSecret(['secret'])
  @HttpCode(200)
  async putVariable(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ClaudeAccount }> {
    const { id, name } = parseInput(variableParams, params, 'params');
    const { value, secret } = parseInput(accountVariablePutSchema, body, 'body');
    await this.settings.putVariable(this.accounts.get(id), name, value, secret);
    return { data: this.accounts.settingsChanged(id) };
  }

  @Delete(':id/variables/:name')
  @HttpCode(204)
  async deleteVariable(@Param() params: unknown): Promise<void> {
    const { id, name } = parseInput(variableParams, params, 'params');
    await this.settings.deleteVariable(this.accounts.get(id), name);
    this.accounts.settingsChanged(id);
  }

  /** Sets the account's Custom endpoint, which its runs reach through the Console relay; a typed key goes to the Keychain. */
  @Put(':id/endpoint')
  @TakesSecret(['api_key'])
  @HttpCode(200)
  async putEndpoint(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ClaudeAccount }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.accounts.putEndpoint(id, parseInput(accountEndpointPutSchema, body, 'body')) };
  }

  /** Clears the account's Custom endpoint and deletes its key. */
  @Delete(':id/endpoint')
  @HttpCode(200)
  async dropEndpoint(@Param() params: unknown): Promise<{ data: ClaudeAccount }> {
    return { data: await this.accounts.dropEndpoint(parseInput(idParams, params, 'params').id) };
  }

  /** Replaces the account's Custom models. */
  @Put(':id/models')
  @HttpCode(200)
  putModels(@Param() params: unknown, @Body() body: unknown): { data: ClaudeAccount } {
    const { id } = parseInput(idParams, params, 'params');
    const { models } = parseInput(accountModelsPutSchema, body, 'body');
    this.settings.putModels(this.accounts.get(id), models);
    return { data: this.accounts.settingsChanged(id) };
  }

  /** The operator's Check all: every signed-in account's sign-in, Claude Code's usage after it. */
  @Post('checks')
  @HttpCode(200)
  async checkAll(): Promise<{ data: ClaudeAccount[] }> {
    this.codexModels.forget(null);
    this.harnessModels.forget(null);
    void this.claudeModels.refresh();
    return { data: await this.accounts.checkAll() };
  }

  /** Reset to defaults: clears every Account setting of the account. */
  @Delete(':id/settings')
  @HttpCode(200)
  async resetSettings(@Param() params: unknown): Promise<{ data: ClaudeAccount }> {
    return { data: await this.accounts.resetSettings(parseInput(idParams, params, 'params').id) };
  }

  @Post(':id/checks')
  @HttpCode(200)
  async check(@Param() params: unknown): Promise<{ data: ClaudeAccount }> {
    const { id } = parseInput(idParams, params, 'params');
    this.codexModels.forget(id);
    this.harnessModels.forget(id);
    void this.claudeModels.refresh();
    return { data: await this.accounts.check(id) };
  }

  /** The operator's Refresh all: reads every signed-in account's usage from Anthropic. */
  @Post('usage-reads')
  @HttpCode(200)
  async readAll(): Promise<{ data: UsageRead }> {
    this.codexModels.forget(null);
    this.harnessModels.forget(null);
    void this.claudeModels.refresh();
    return { data: await this.accounts.refreshUsage(null) };
  }

  @Post(':id/usage-reads')
  @HttpCode(200)
  async readOne(@Param() params: unknown): Promise<{ data: UsageRead }> {
    const { id } = parseInput(idParams, params, 'params');
    this.codexModels.forget(id);
    this.harnessModels.forget(id);
    return { data: await this.accounts.refreshUsage(id) };
  }

  /** Claims one of a Claude account's reset credits; the account's usage is read again after a claim. */
  @Post(':id/reset-credits')
  @HttpCode(200)
  async claimResetCredit(
    @Param() params: unknown,
    @Body() body: unknown,
  ): Promise<{ data: { outcome: ResetCreditOutcome } }> {
    const { id } = parseInput(idParams, params, 'params');
    const { credit_id } = parseInput(claimResetCreditSchema, body, 'body');
    return { data: { outcome: await this.resetCredits.claim(id, credit_id) } };
  }

  @Post(':id/logout')
  @HttpCode(200)
  async logout(@Param() params: unknown): Promise<{ data: ClaudeAccount }> {
    return { data: await this.accounts.logout(parseInput(idParams, params, 'params').id) };
  }

  @Post(':id/logins')
  @TakesSecret(['api_key', 'client_secret'])
  @HttpCode(200)
  async login(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ClaudeAccount }> {
    const { via, api_key, client_secret } = parseInput(startLoginSchema, body ?? {}, 'body');
    const id = parseInput(idParams, params, 'params').id;
    return { data: await this.accounts.startLogin(id, via, { apiKey: api_key, clientSecret: client_secret }) };
  }

  @Post(':id/logins/code')
  @HttpCode(200)
  async submitCode(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ClaudeAccount }> {
    const { code } = parseInput(signInCodeSchema, body, 'body');
    return { data: await this.accounts.submitCode(parseInput(idParams, params, 'params').id, code) };
  }

  @Delete(':id/logins')
  @HttpCode(204)
  async cancelLogin(@Param() params: unknown, @Query() query: unknown): Promise<void> {
    const { keep } = parseInput(cancelLoginQuerySchema, query ?? {}, 'query');
    await this.accounts.cancelLogin(parseInput(idParams, params, 'params').id, keep === 'true');
  }

  @Post(':id/activate')
  @HttpCode(200)
  activate(@Param() params: unknown): { data: ClaudeAccount } {
    return { data: this.accounts.activate(parseInput(idParams, params, 'params').id) };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param() params: unknown): Promise<void> {
    await this.accounts.remove(parseInput(idParams, params, 'params').id);
  }
}
