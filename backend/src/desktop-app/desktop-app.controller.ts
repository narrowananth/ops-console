import { Body, Controller, Get, HttpCode, Inject, Post, Put } from '@nestjs/common';
import {
  type DesktopApp,
  type DesktopAppRequests,
  desktopAppReportSchema,
  requestDesktopAppActionSchema,
} from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { DesktopAppReports } from './desktop-app.service';

/** The Desktop app on the console's machine: it reports its update state; other clients read it and ask for updates. */
@Controller('desktop-app')
export class DesktopAppController {
  constructor(@Inject(DesktopAppReports) private readonly reports: DesktopAppReports) {}

  @Get()
  get(): { data: DesktopApp | null } {
    return { data: this.reports.current() };
  }

  @Put()
  report(@Body() body: unknown): { data: DesktopAppRequests } {
    const { state } = parseInput(desktopAppReportSchema, body, 'body');
    return { data: { actions: this.reports.report(state) } };
  }

  @Post('requests')
  @HttpCode(202)
  request(@Body() body: unknown): { data: { action: string } } {
    const { action } = parseInput(requestDesktopAppActionSchema, body, 'body');
    this.reports.request(action);
    return { data: { action } };
  }
}
