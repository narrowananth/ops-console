import { Controller, Get, Inject } from '@nestjs/common';
import type { Health } from '@ops-console/shared';
import { Scope } from '@ops-console/shared';
import { AllowsPending, RequiresScope } from '../remote/route-scope';
import { SESSION, type Session } from './session';

@RequiresScope(Scope.Read)
@Controller('health')
export class HealthController {
  constructor(@Inject(SESSION) private readonly session: Session) {}

  // A device waiting for approval reads it too: the page tells an unreachable console from one that has not let it in yet.
  @Get()
  @AllowsPending()
  get(): { data: Health } {
    return { data: { status: 'ok', version: this.session.version, started_at: this.session.startedAt } };
  }
}
