import { Body, Controller, Get, HttpCode, Inject, Post, Put } from '@nestjs/common';
import {
  ONEPASSWORD_ACCOUNT_SETTING,
  Scope,
  type SecretCheckResult,
  type SecretsOverview,
  secretAccountBodySchema,
  secretCheckBodySchema,
} from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { SettingsService } from '../settings/settings.service';
import { SECRET_PARTS, type SecretParts } from './secret-parts';

/** Settings › Secrets: the Secret providers on this machine, where references are used, and a Secret check. */
@RequiresScope(Scope.Settings)
@Controller('secrets')
export class SecretsController {
  constructor(
    @Inject(SECRET_PARTS) private readonly parts: SecretParts,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  @Get()
  async overview(): Promise<{ data: SecretsOverview }> {
    return { data: { providers: [await this.parts.onePassword.status()], uses: this.parts.keychain.uses() } };
  }

  /** The 1Password account `op` reads from; empty for 1Password's default. */
  @Put('onepassword-account')
  saveAccount(@Body() body: unknown): { data: { account: string } } {
    const { account } = parseInput(secretAccountBodySchema, body, 'body');
    this.settings.update({ [ONEPASSWORD_ACCOUNT_SETTING]: account });
    return { data: { account } };
  }

  /** Reads `reference` afresh and says whether it resolved; the secret itself never leaves the daemon. */
  @Post('checks')
  @HttpCode(200)
  async check(@Body() body: unknown): Promise<{ data: SecretCheckResult }> {
    const { reference } = parseInput(secretCheckBodySchema, body, 'body');
    return { data: await this.parts.resolver.check(reference) };
  }
}
