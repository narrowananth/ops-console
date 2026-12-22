import { Controller, Get, Inject } from '@nestjs/common';
import { type PolicySummary, Scope } from '@ops-console/shared';
import { RequiresScope } from '../remote/route-scope';
import { ManagedPolicy } from './managed-policy';

/** What the Managed policy locks and limits, for the Settings pages and `ops-console policy show`. */
@RequiresScope(Scope.Read)
@Controller('policy')
export class PolicyController {
  constructor(@Inject(ManagedPolicy) private readonly policy: ManagedPolicy) {}

  @Get()
  read(): { data: PolicySummary } {
    return { data: this.policy.summary() };
  }
}
