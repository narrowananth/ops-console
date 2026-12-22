import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import {
  conversationImportSchema,
  type PastWork,
  Scope,
  type WelcomeImportResult,
  type WelcomeState,
  welcomeImportSchema,
} from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { WelcomeService } from './welcome.service';

/** Welcome: the first-run page that finds the agent CLIs' past work and brings it in. */
@RequiresScope(Scope.Settings)
@Controller('welcome')
export class WelcomeController {
  constructor(@Inject(WelcomeService) private readonly welcome: WelcomeService) {}

  @Get()
  state(): { data: WelcomeState } {
    return { data: this.welcome.state() };
  }

  @Post('complete')
  @HttpCode(200)
  complete(): { data: WelcomeState } {
    return { data: this.welcome.complete() };
  }

  @Get('past-work')
  async pastWork(): Promise<{ data: PastWork }> {
    return { data: await this.welcome.pastWork() };
  }

  @Post('import')
  @HttpCode(200)
  async import(@Body() body: unknown): Promise<{ data: WelcomeImportResult }> {
    return { data: await this.welcome.import(parseInput(welcomeImportSchema, body, 'body')) };
  }

  /** The past conversations picked one by one, each a Session in its folder's Repo. */
  @Post('import-conversations')
  @HttpCode(200)
  async importConversations(@Body() body: unknown): Promise<{ data: WelcomeImportResult }> {
    return { data: await this.welcome.importConversations(parseInput(conversationImportSchema, body, 'body')) };
  }
}
