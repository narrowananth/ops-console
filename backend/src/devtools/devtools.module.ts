import { type DynamicModule, Module } from '@nestjs/common';
import { ConnectionGuard } from './connection-guard';
import { DevtoolsSessionsService } from './devtools-sessions.service';

/** Dev tools: `devtools` Sessions scoped to Connections, and the lookup of the Connection behind an MCP server. */
@Module({})
export class DevtoolsModule {
  static forRoot(): DynamicModule {
    return {
      module: DevtoolsModule,
      global: true,
      providers: [ConnectionGuard, DevtoolsSessionsService],
      exports: [DevtoolsSessionsService],
    };
  }
}
