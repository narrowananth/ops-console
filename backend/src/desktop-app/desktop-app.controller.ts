import { Body, Controller, Get, HttpCode, Inject, Post, Put } from '@nestjs/common';
import {
  type DesktopApp,
  type DesktopAppRequests,
  desktopAppReportSchema,
  requestDesktopAppActionSchema,
  Scope,
} from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { LOOPBACK_ONLY, RequiresScope } from '../remote/route-scope';
import { DesktopAppReports } from './desktop-app.service';

/** The Desktop app on the console's machine: it reports its update state; other clients read it and ask for updates. */
@RequiresScope(Scope.Settings)
@Controller('desktop-app')
export class DesktopAppController {
  constructor(@Inject(DesktopAppReports) private readonly reports: DesktopAppReports) {}

  @Get()
  @RequiresScope(Scope.Read)
  get(): { data: DesktopApp | null } {
    return { data: this.reports.current() };
  }

  @Put()
  @RequiresScope(LOOPBACK_ONLY)
  report(@Body() body: unknown): { data: DesktopAppRequests } {
    const { state } = parseInput(desktopAppReportSchema, body, 'body');
    return { data: { actions: this.reports.report(state) } };
  }

  @Post('requests')
  @RequiresScope(Scope.Updates)
  @HttpCode(202)
  request(@Body() body: unknown): { data: { action: string } } {
    const { action } = parseInput(requestDesktopAppActionSchema, body, 'body');
    this.reports.request(action);
    return { data: { action } };
  }
}
