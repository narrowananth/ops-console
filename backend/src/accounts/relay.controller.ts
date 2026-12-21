import { Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import type { ConsoleRelayView } from '@ops-console/shared';
import { Scope } from '@ops-console/shared';
import { RequiresScope } from '../remote/route-scope';
import { ConsoleRelay } from './console-relay';

/** The Console relay on the Accounts page: its self-check, its fallbacks, and Try relay again. */
@RequiresScope(Scope.Settings)
@Controller('relay')
export class RelayController {
  constructor(@Inject(ConsoleRelay) private readonly relay: ConsoleRelay) {}

  @Get()
  view(): { data: ConsoleRelayView } {
    return { data: this.relay.view() };
  }

  @Post('retry')
  @HttpCode(200)
  async retry(): Promise<{ data: ConsoleRelayView }> {
    return { data: await this.relay.retry() };
  }
}
