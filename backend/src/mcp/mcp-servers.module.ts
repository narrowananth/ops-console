import { type DynamicModule, Module } from '@nestjs/common';
import { HOSTED_CONFIG, HostedSignIns } from './hosted-sign-ins';
import { McpServersController } from './mcp-servers.controller';
import { ConnectionServers, MCP_CONFIG, type McpConfig, McpServersService } from './mcp-servers.service';
import { PROBE } from './probe';
import { SIGN_IN_CHECKS } from './sign-in-checks';

/** The MCP Servers in Settings › Integrations: the list across every Claude account, and add, edit, authenticate, disable and remove. */
@Module({})
export class McpServersModule {
  static forRoot(config: McpConfig): DynamicModule {
    return {
      module: McpServersModule,
      global: true,
      controllers: [McpServersController],
      providers: [
        { provide: MCP_CONFIG, useValue: config },
        { provide: PROBE, useValue: config.probe },
        { provide: HOSTED_CONFIG, useValue: config.hosted ?? null },
        HostedSignIns,
        ConnectionServers,
        McpServersService,
        { provide: SIGN_IN_CHECKS, useExisting: McpServersService },
      ],
      exports: [McpServersService, ConnectionServers, MCP_CONFIG, SIGN_IN_CHECKS],
    };
  }
}
