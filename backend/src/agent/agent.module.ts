import { type DynamicModule, Module } from '@nestjs/common';
import { AccountSettingsStore } from '../accounts/account-settings';
import { AccountsController } from '../accounts/accounts.controller';
import { AccountsService } from '../accounts/accounts.service';
import { ClaudeResetCredits } from '../accounts/claude-reset-credits';
import { CliProxyController } from '../accounts/cliproxy.controller';
import { CliProxyService } from '../accounts/cliproxy.service';
import { ConsoleRelay, RELAY_CONFIG } from '../accounts/console-relay';
import { HarnessRoutes } from '../accounts/harness/harness-routes';
import { RelayController } from '../accounts/relay.controller';
import { AgentSignIns, SIGN_IN_ENDPOINTS } from '../accounts/sign-in/agent-sign-ins';
import { USAGE_SOURCE } from '../accounts/usage-source';
import { ActionLogController, ApprovalsController } from '../action-log/action-log.controller';
import { ActionLogService } from '../action-log/action-log.service';
import { ApprovalsService } from '../action-log/approvals.service';
import { SkillPacksController, SkillsController } from '../skills/skills.controller';
import { SkillsService } from '../skills/skills.service';
import { TextGenerationController } from '../text-generation/text-generation.controller';
import { TextGenerationService } from '../text-generation/text-generation.service';
import { TriggersService } from '../triggers/triggers.service';
import { AccessCeilingController } from './access-ceiling.controller';
import { AccountUsage } from './account-usage';
import { AGENT_CONFIG, type AgentConfig } from './agent-config';
import { AgentPagesController } from './agent-pages.controller';
import { AgentRuntimeSettings } from './agent-runtime-settings';
import { AgentSkills } from './agent-skills';
import { AgentUsageReaders } from './agent-usage-readers';
import { Attachments } from './attachments';
import { ClaudeModeLimits } from './claude-mode-limits';
import { CommandReceipts } from './command-receipts';
import { CompactedCopies } from './compacted-copies';
import { Compaction } from './compaction';
import { ConnectionLookup } from './connection-lookup';
import { ConsoleToolsBridgeController, ConsoleToolsBridges } from './console-tools-bridges';
import { AgentDrivers } from './drivers/agent-drivers';
import { ClaudeDriver } from './drivers/claude-driver';
import { ClaudeModels } from './drivers/claude-models';
import { CodexDriver } from './drivers/codex-driver';
import { CodexModels } from './drivers/codex-models';
import { ConsoleTools } from './drivers/console-tools';
import { CursorDriver } from './drivers/cursor-driver';
import { HarnessModels } from './drivers/harness-models';
import { OperatorWaits } from './drivers/operator-waits';
import { RunHost } from './drivers/run-host';
import { HandoffSettings } from './handoff-settings';
import { HtmlRenders } from './html-renders';
import { LocalToolsNote } from './local-tools-note';
import { McpApps } from './mcp-apps';
import { MessageInterceptors } from './message-interceptors';
import { MessageSearchController, MessageSearchService } from './message-search';
import { OutputFiles } from './output-files';
import { PromptSuggestions } from './prompt-suggestions';
import { ReachableConnections } from './reachable-connections';
import { RepoSessionDefaultsController } from './repo-session-defaults.controller';
import { ResumeAtReset } from './resume-at-reset';
import { Retention } from './retention';
import { RunAnalytics } from './run-analytics';
import { RunFailures } from './run-failures';
import { RunInsights } from './run-insights.service';
import { RunReasons } from './run-reasons';
import { RunStepsLog } from './run-steps';
import { RunRegistry } from './runs';
import { AgentRuntime } from './runtime';
import { SessionCommands } from './session-commands';
import { SessionFanOut } from './session-fan-out';
import { SessionForks } from './session-forks';
import { SessionGroups } from './session-groups';
import { SessionGroupsController } from './session-groups.controller';
import { SessionKinds } from './session-kinds';
import { SessionLifecycle } from './session-lifecycle';
import { AccountUsageController, AgentRunsController, SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { SideChats } from './side-chats';
import { SkillMenuController } from './skill-menu.controller';
import { SkillMenuService } from './skill-menu.service';
import { ToolImages } from './tool-images';
import { Transcripts } from './transcripts';
import { TurnCheckpoints } from './turn-checkpoints';

/**
 * The agent runtime, Sessions, Triggers and Skills, Claude accounts, the Action Log and Approvals. Kind specs register a working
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
        SkillsController,
        SkillPacksController,
        SkillMenuController,
        ConsoleToolsBridgeController,
        TextGenerationController,
        SessionGroupsController,
        AgentPagesController,
        MessageSearchController,
        AccessCeilingController,
        RepoSessionDefaultsController,
      ],
      providers: [
        { provide: AGENT_CONFIG, useValue: config },
        { provide: USAGE_SOURCE, useValue: config.usage },
        ...(config.relay ? [{ provide: RELAY_CONFIG, useValue: config.relay }] : []),
        ...(config.signIns ? [{ provide: SIGN_IN_ENDPOINTS, useValue: config.signIns }] : []),
        AgentSignIns,
        HarnessRoutes,
        ConsoleRelay,
        ClaudeResetCredits,
        RunRegistry,
        CommandReceipts,
        AgentRuntimeSettings,
        CompactedCopies,
        Compaction,
        PromptSuggestions,
        ClaudeModels,
        SessionKinds,
        MessageInterceptors,
        ConnectionLookup,
        ReachableConnections,
        LocalToolsNote,
        Transcripts,
        MessageSearchService,
        TurnCheckpoints,
        SessionForks,
        SessionFanOut,
        SideChats,
        SessionCommands,
        Attachments,
        ClaudeModeLimits,
        ToolImages,
        OutputFiles,
        ActionLogService,
        ApprovalsService,
        AccountsService,
        AccountSettingsStore,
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
        HtmlRenders,
        McpApps,
        ConsoleTools,
        ConsoleToolsBridges,
        RunHost,
        OperatorWaits,
        ClaudeDriver,
        CodexModels,
        CodexDriver,
        CursorDriver,
        HarnessModels,
        AgentDrivers,
        HandoffSettings,
        AgentRuntime,
        SessionLifecycle,
        SessionGroups,
        TriggersService,
        SkillsService,
        SkillMenuService,
        AgentSkills,
        AgentUsageReaders,
        TextGenerationService,
      ],
      exports: [
        RunRegistry,
        CliProxyService,
        ConsoleRelay,
        SessionKinds,
        MessageInterceptors,
        ConnectionLookup,
        ReachableConnections,
        LocalToolsNote,
        Attachments,
        OutputFiles,
        SessionsService,
        ActionLogService,
        AgentRuntime,
        SessionLifecycle,
        SessionGroups,
        AccountsService,
        AccountSettingsStore,
        TriggersService,
        SkillsService,
        TextGenerationService,
        TurnCheckpoints,
      ],
    };
  }
}
