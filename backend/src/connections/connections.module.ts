import { type DynamicModule, Module } from '@nestjs/common';
import { CONNECTION_TESTER, type ConnectionTester } from './connection-tester';
import { ConnectionTypesController } from './connection-types.controller';
import { ConnectionTypesService } from './connection-types.service';
import { ConnectionsController } from './connections.controller';
import { ConnectionsService, LAUNCH_DIR } from './connections.service';
import { LocalServerInstaller, SERVER_INSTALLER, type ServerInstaller } from './server-installer';

/** Database Connections, the MCP Servers registered for them, and the Connection type catalog's server installs. */
@Module({})
export class ConnectionsModule {
  static forRoot(config: { tester: ConnectionTester; launchDir: string; installer?: ServerInstaller }): DynamicModule {
    return {
      module: ConnectionsModule,
      global: true,
      controllers: [ConnectionsController, ConnectionTypesController],
      providers: [
        { provide: CONNECTION_TESTER, useValue: config.tester },
        { provide: LAUNCH_DIR, useValue: config.launchDir },
        { provide: SERVER_INSTALLER, useValue: config.installer ?? new LocalServerInstaller() },
        ConnectionsService,
        ConnectionTypesService,
      ],
      exports: [ConnectionsService],
    };
  }
}
