import { type DynamicModule, Inject, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { AgentRuntime } from '../agent/runtime';
import { FeedbackController, TriageController } from './feedback.controller';
import { FeedbackReports } from './feedback-reports';
import { Triage } from './triage';

/** Hands the agent's `send_feedback` tool its recorder. */
@Injectable()
class FeedbackTool implements OnModuleInit {
  constructor(
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(FeedbackReports) private readonly reports: FeedbackReports,
  ) {}

  onModuleInit(): void {
    this.runtime.setFeedback(this.reports);
  }
}

/** Feedback reports and Triage Sessions (docs/specs/server-remaining.md). Nothing in it sends anything anywhere. */
@Module({})
export class FeedbackModule {
  static forRoot(): DynamicModule {
    return {
      module: FeedbackModule,
      controllers: [FeedbackController, TriageController],
      providers: [FeedbackReports, Triage, FeedbackTool],
      exports: [FeedbackReports],
    };
  }
}
