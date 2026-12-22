import { type DynamicModule, Module } from '@nestjs/common';
import { McpApprovals } from './approvals';
import { McpClientRegistry } from './client-registry';
import { McpClientsController } from './mcp-clients.controller';
import { McpRoutes } from './mcp-routes';
import { Milestones } from './milestones';
import { SessionTools } from './session-tools';

/**
 * Outside MCP clients (docs/specs/mcp-policy.md): `/mcp` and its tools, the console's OAuth server and approval page,
 * Client tokens and the Milestone feed. Needs the agent module for the Sessions its tools reach.
 */
@Module({})
export class McpClientsModule {
  static forRoot(): DynamicModule {
    return {
      module: McpClientsModule,
      controllers: [McpClientsController],
      providers: [McpClientRegistry, McpApprovals, Milestones, SessionTools, McpRoutes],
    };
  }
}
