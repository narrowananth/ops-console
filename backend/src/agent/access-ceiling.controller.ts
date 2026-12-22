import { Controller, Get, Inject } from '@nestjs/common';
import { type AccessCeilingView, Scope } from '@ops-console/shared';
import { ManagedPolicy } from '../policy/managed-policy';
import { RequiresScope } from '../remote/route-scope';

/** The Managed policy's Access ceiling, for the Access mode pickers. */
@RequiresScope(Scope.Read)
@Controller('access-ceiling')
export class AccessCeilingController {
  constructor(@Inject(ManagedPolicy) private readonly policy: ManagedPolicy) {}

  @Get()
  read(): { data: AccessCeilingView } {
    const ceiling = this.policy.accessCeiling();
    return { data: { max_access_mode: ceiling?.max ?? null, message: ceiling?.message ?? null } };
  }
}
