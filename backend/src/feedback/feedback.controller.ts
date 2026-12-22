import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import {
  type FeedbackReport,
  type FeedbackSetting,
  feedbackBodySchema,
  feedbackSettingSchema,
  Scope,
  type TriageFacts,
  type TriageStarted,
  triageBodySchema,
} from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { FeedbackReports } from './feedback-reports';
import { Triage } from './triage';

const idParams = z.object({ id: z.string().min(1) });

/** Feedback reports, kept on this machine, and the mode the agent files them in. */
@RequiresScope(Scope.Settings)
@Controller('feedback')
export class FeedbackController {
  constructor(@Inject(FeedbackReports) private readonly reports: FeedbackReports) {}

  @Get()
  @RequiresScope(Scope.Read)
  list(): { data: FeedbackReport[] } {
    return { data: this.reports.list() };
  }

  /** A report from the console or `ops-console feedback`; nothing is sent. */
  @Post()
  create(@Body() body: unknown): { data: FeedbackReport } {
    const { source, session_id, turns, ...input } = parseInput(feedbackBodySchema, body, 'body');
    return { data: this.reports.record(input, { source, sessionId: session_id, turns }) };
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param() params: unknown): void {
    this.reports.remove(parseInput(idParams, params, 'params').id);
  }

  @Get('setting')
  @RequiresScope(Scope.Read)
  setting(): { data: FeedbackSetting } {
    return { data: this.reports.setting() };
  }

  @Put('setting')
  saveSetting(@Body() body: unknown): { data: FeedbackSetting } {
    return { data: this.reports.saveSetting(parseInput(feedbackSettingSchema, body, 'body')) };
  }
}

/** Triage: a Session whose agent looks into an Ops Console problem with the playbook and this install's facts. */
@RequiresScope(Scope.Sessions)
@Controller('triage')
export class TriageController {
  constructor(@Inject(Triage) private readonly triage: Triage) {}

  @Get('facts')
  facts(): { data: TriageFacts } {
    return { data: { text: this.triage.facts() } };
  }

  @Post()
  async start(@Body() body: unknown): Promise<{ data: TriageStarted }> {
    return { data: await this.triage.start(parseInput(triageBodySchema, body ?? {}, 'body').description) };
  }
}
