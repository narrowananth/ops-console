import { Body, Controller, Get, Inject, Post } from '@nestjs/common';
import {
  type ManageableSetting,
  ManagedPolicyError,
  type PolicyCheckResult,
  type PolicySummary,
  parsePolicyText,
  policyCheckRequestSchema,
  Scope,
} from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { SettingsService } from '../settings/settings.service';
import { ManagedPolicy } from './managed-policy';

/** What the Managed policy locks and limits, for the Settings pages and `ops-console policy`. */
@RequiresScope(Scope.Read)
@Controller('policy')
export class PolicyController {
  constructor(
    @Inject(ManagedPolicy) private readonly policy: ManagedPolicy,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  @Get()
  read(): { data: PolicySummary } {
    return { data: this.policy.summary() };
  }

  @Get('settings')
  manageable(): { data: ManageableSetting[] } {
    return { data: this.settings.manageable() };
  }

  /** A draft checked as a start would check it; nothing is applied. */
  @Post('check')
  check(@Body() body: unknown): { data: PolicyCheckResult } {
    const { text } = parseInput(policyCheckRequestSchema, body, 'body');
    try {
      const document = parsePolicyText(text, 'the draft');
      this.settings.checkManaged(document.settings ?? {}, 'the draft');
      return { data: { ok: true, reason: null } };
    } catch (error) {
      if (error instanceof ManagedPolicyError) return { data: { ok: false, reason: error.reason } };
      throw error;
    }
  }
}
