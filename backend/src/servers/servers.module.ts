import { type DynamicModule, Module } from '@nestjs/common';
import { DATA_DIR } from '../common/data-dir';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { ServerDatabasesService } from './server-databases.service';
import { ServerTerminalGateway } from './server-terminal-gateway';
import { ServerTerminalsService } from './server-terminals.service';
import { ServerUpdatesService } from './server-updates.service';
import { ServersController, ServerTerminalsController } from './servers.controller';
import { ServersService } from './servers.service';
import { SSH, Ssh } from './ssh';

/** Servers: the machines the console reaches over SSH, their containers, terminals and databases. */
@Module({})
export class ServersModule {
  /** `ssh` is what stands in for the machine's own; tests give a scripted one. */
  static forRoot(options: { ssh?: { program?: string; userConfig?: string } } = {}): DynamicModule {
    return {
      module: ServersModule,
      global: true,
      controllers: [ServersController, ServerTerminalsController],
      providers: [
        {
          provide: SSH,
          useFactory: (dataDir: string, keychain: Keychain) => new Ssh(dataDir, keychain, options.ssh),
          inject: [DATA_DIR, KEYCHAIN],
        },
        ServersService,
        ServerDatabasesService,
        ServerTerminalsService,
        ServerUpdatesService,
        ServerTerminalGateway,
      ],
      exports: [ServersService, ServerDatabasesService, ServerUpdatesService, SSH],
    };
  }
}
