import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post } from '@nestjs/common';
import {
  type AgentModel,
  accountPatchSchema,
  addAccountSchema,
  type ClaudeAccount,
  signInCodeSchema,
  startLoginSchema,
  type UsageRead,
} from '@ops-console/shared';
import { z } from 'zod';
import { AGENT_DRIVERS_SUPPORTED, modelsOf } from '../agent/drivers/agent-driver';
import { parseInput } from '../common/errors';
import { AccountsService } from './accounts.service';

const idParams = z.object({ id: z.string().min(1) });

@Controller('agent-accounts')
export class AccountsController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @Get()
  list() {
    return this.accounts.list();
  }

  /** The models a Session may pick now: those of each agent with a signed-in account. */
  @Get('models')
  models(): { data: AgentModel[] } {
    const signedIn = new Set(this.accounts.list().data.flatMap((one) => (one.signed_in ? [one.agent] : [])));
    return { data: AGENT_DRIVERS_SUPPORTED.filter((agent) => signedIn.has(agent)).flatMap(modelsOf) };
  }

  @Post()
  async add(@Body() body: unknown) {
    const { agent } = parseInput(addAccountSchema, body ?? {}, 'body');
    return { data: await this.accounts.add(agent) };
  }

  @Patch(':id')
  @HttpCode(200)
  setEnabled(@Param() params: unknown, @Body() body: unknown): { data: ClaudeAccount } {
    const { enabled } = parseInput(accountPatchSchema, body, 'body');
    return { data: this.accounts.setEnabled(parseInput(idParams, params, 'params').id, enabled) };
  }

  @Post(':id/checks')
  @HttpCode(200)
  async check(@Param() params: unknown): Promise<{ data: ClaudeAccount }> {
    return { data: await this.accounts.check(parseInput(idParams, params, 'params').id) };
  }

  /** The operator's Refresh all: reads every signed-in account's usage from Anthropic. */
  @Post('usage-reads')
  @HttpCode(200)
  async readAll(): Promise<{ data: UsageRead }> {
    return { data: await this.accounts.refreshUsage(null) };
  }

  @Post(':id/usage-reads')
  @HttpCode(200)
  async readOne(@Param() params: unknown): Promise<{ data: UsageRead }> {
    return { data: await this.accounts.refreshUsage(parseInput(idParams, params, 'params').id) };
  }

  @Post(':id/logout')
  @HttpCode(200)
  async logout(@Param() params: unknown): Promise<{ data: ClaudeAccount }> {
    return { data: await this.accounts.logout(parseInput(idParams, params, 'params').id) };
  }

  @Post(':id/logins')
  @HttpCode(200)
  async login(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ClaudeAccount }> {
    const { via, api_key } = parseInput(startLoginSchema, body ?? {}, 'body');
    return { data: await this.accounts.startLogin(parseInput(idParams, params, 'params').id, via, api_key) };
  }

  @Post(':id/logins/code')
  @HttpCode(200)
  async submitCode(@Param() params: unknown, @Body() body: unknown): Promise<{ data: ClaudeAccount }> {
    const { code } = parseInput(signInCodeSchema, body, 'body');
    return { data: await this.accounts.submitCode(parseInput(idParams, params, 'params').id, code) };
  }

  @Delete(':id/logins')
  @HttpCode(204)
  async cancelLogin(@Param() params: unknown): Promise<void> {
    await this.accounts.cancelLogin(parseInput(idParams, params, 'params').id);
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
