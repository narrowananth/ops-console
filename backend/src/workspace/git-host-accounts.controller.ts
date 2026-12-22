import { Body, Controller, Delete, Get, HttpCode, Inject, Optional, Param, Post, Put } from '@nestjs/common';
import { createGitHostAccountSchema, type GitHostAccount, type HostSignIn, Scope } from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope, TakesSecret } from '../remote/route-scope';
import { ReposService } from '../repos/repos.service';
import { GitHostAccountsService } from './git-host-accounts.service';

const idParams = z.object({ id: z.string().min(1) });
const tokenSchema = z.strictObject({ token: z.string().trim().min(8).max(500) });

/** Settings › Git hosts: the accounts pull requests are read and written with, beyond each host CLI's own sign-in. */
@RequiresScope(Scope.Settings)
@Controller('git-host-accounts')
export class GitHostAccountsController {
  constructor(
    @Inject(GitHostAccountsService) private readonly accounts: GitHostAccountsService,
    @Optional() @Inject(ReposService) private readonly repos?: ReposService,
  ) {}

  @Get()
  list(): { data: GitHostAccount[]; meta: { next_cursor: null } } {
    return { data: this.accounts.list(), meta: { next_cursor: null } };
  }

  /** A self-hosted server's Repos read as that host once it has an account, so the Repos are read again. */
  @Post()
  @TakesSecret(['token'])
  @HttpCode(201)
  async create(@Body() body: unknown): Promise<{ data: HostSignIn }> {
    const signIn = await this.accounts.create(parseInput(createGitHostAccountSchema, body, 'body'));
    void this.repos?.syncRemotes().catch(() => undefined);
    return { data: signIn };
  }

  @Post(':id/check')
  @HttpCode(200)
  async check(@Param() params: unknown): Promise<{ data: GitHostAccount }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.accounts.check(id) };
  }

  @Post(':id/sign-in')
  @HttpCode(200)
  async signIn(@Param() params: unknown): Promise<{ data: HostSignIn }> {
    const { id } = parseInput(idParams, params, 'params');
    return { data: await this.accounts.signInAgain(id) };
  }

  @Put(':id/token')
  @TakesSecret(['token'])
  async replaceToken(@Param() params: unknown, @Body() body: unknown): Promise<{ data: GitHostAccount }> {
    const { id } = parseInput(idParams, params, 'params');
    const { token } = parseInput(tokenSchema, body, 'body');
    return { data: await this.accounts.replaceToken(id, token) };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param() params: unknown): Promise<void> {
    const { id } = parseInput(idParams, params, 'params');
    await this.accounts.remove(id);
  }
}
