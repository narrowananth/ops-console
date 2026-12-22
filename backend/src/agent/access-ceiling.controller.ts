import { Controller, Get } from '@nestjs/common';
import { type AccessCeilingView, Scope } from '@ops-console/shared';
import { RequiresScope } from '../remote/route-scope';
import { readAccessCeiling } from '../updates/policy';

/** The Managed policy's Access ceiling, for the Access mode pickers. */
@RequiresScope(Scope.Read)
@Controller('access-ceiling')
export class AccessCeilingController {
  @Get()
  read(): { data: AccessCeilingView } {
    const ceiling = readAccessCeiling();
    return { data: { max_access_mode: ceiling?.max ?? null, message: ceiling?.message ?? null } };
  }
}
