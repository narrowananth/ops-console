import { type DynamicModule, Module } from '@nestjs/common';
import { AccountsController } from '../accounts/accounts.controller';
import { AccountsService } from '../accounts/accounts.service';
import { CliProxyController } from '../accounts/cliproxy.controller';
import { CliProxyService } from '../accounts/cliproxy.service';
import { ConsoleRelay, RELAY_CONFIG } from '../accounts/console-relay';
import { RelayController } from '../accounts/relay.controller';
import { USAGE_SOURCE } from '../accounts/usage-source';
import { ActionLogController, ApprovalsController } from '../action-log/action-log.controller';
import { ActionLogService } from '../action-log/action-log.service';
import { ApprovalsService } from '../action-log/approvals.service';
import { JobSteps } from '../playbooks/job-steps';
import { PlaybooksController } from '../playbooks/playbooks.controller';
import { PlaybooksService } from '../playbooks/playbooks.service';
import { SkillPacksController, SkillsController } from '../playbooks/skills.controller';
import { SkillsService } from '../playbooks/skills.service';
import { AccountUsage } from './account-usage';
import { AGENT_CONFIG, type AgentConfig } from './agent-config';
import { Attachments } from './attachments';
import { ConnectionLookup } from './connection-lookup';
import { ConnectionScopes } from './connection-scopes';
import { LocalToolsNote } from './local-tools-note';
import { MessageInterceptors } from './message-interceptors';
import { OutputFiles } from './output-files';
import { ProdWriteRule } from './prod-write-rule';
import { ResumeAtReset } from './resume-at-reset';
import { Retention } from './retention';
import { RunAnalytics } from './run-analytics';
import { RunFailures } from './run-failures';
import { RunInsights } from './run-insights.service';
import { RunReasons } from './run-reasons';
import { RunStepsLog } from './run-steps';
import { RunRegistry } from './runs';
import { AgentRuntime } from './runtime';
import { SessionForks } from './session-forks';
import { SessionKinds } from './session-kinds';
import { AccountUsageController, AgentRunsController, SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { SkillMenuController } from './skill-menu.controller';
import { SkillMenuService } from './skill-menu.service';
import { Transcripts } from './transcripts';

/**
 * The agent runtime, Sessions, Playbooks, Claude accounts, the Action Log and Approvals. Kind specs register a working
 * directory with `SessionKinds` and create Sessions through `SessionsService.create`.
 */
@Module({})
export class AgentModule {
  static forRoot(config: AgentConfig): DynamicModule {
    return {
      module: AgentModule,
      global: true,
      controllers: [
        SessionsController,
        AgentRunsController,
        ActionLogController,
        ApprovalsController,
        AccountsController,
        AccountUsageController,
        CliProxyController,
        RelayController,
        PlaybooksController,
        SkillsController,
        SkillPacksController,
        SkillMenuController,
      ],
      providers: [
        { provide: AGENT_CONFIG, useValue: config },
        { provide: USAGE_SOURCE, useValue: config.usage },
        ...(config.relay ? [{ provide: RELAY_CONFIG, useValue: config.relay }] : []),
        ConsoleRelay,
        RunRegistry,
        SessionKinds,
        MessageInterceptors,
        ConnectionLookup,
        ConnectionScopes,
        ProdWriteRule,
        LocalToolsNote,
        Transcripts,
        SessionForks,
        Attachments,
        OutputFiles,
        ActionLogService,
        ApprovalsService,
        AccountsService,
        CliProxyService,
        SessionsService,
        RunStepsLog,
        Retention,
        RunInsights,
        RunReasons,
        AccountUsage,
        RunFailures,
        RunAnalytics,
        ResumeAtReset,
        AgentRuntime,
        PlaybooksService,
        SkillsService,
        SkillMenuService,
        JobSteps,
      ],
      exports: [
        RunRegistry,
        CliProxyService,
        ConsoleRelay,
        SessionKinds,
        MessageInterceptors,
        ConnectionLookup,
        ConnectionScopes,
        ProdWriteRule,
        LocalToolsNote,
        Attachments,
        OutputFiles,
        SessionsService,
        ActionLogService,
        AgentRuntime,
        AccountsService,
        PlaybooksService,
        SkillsService,
        JobSteps,
      ],
    };
  }
}
