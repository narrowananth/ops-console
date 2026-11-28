import { type DynamicModule, Module } from '@nestjs/common';
import { DISK_ACCESS, type DiskAccessGate, MacDiskAccess } from './disk-access';
import { LOCAL_DATABASES_ENV, LocalDatabasesScanner, LocalDatabasesService } from './local-databases';
import { LocalDatabasesController } from './local-databases.controller';
import { LOCAL_TOOLS_ENV, type LocalToolsHost, LocalToolsScanner, LocalToolsService, MacHost } from './local-tools';
import { LocalToolsController } from './local-tools.controller';
import { MachineController } from './machine.controller';
import { RUN_SANDBOX, type RunSandboxGate, SeatbeltRunSandbox } from './run-sandbox-gate';
import { MacStartAtLogin, START_AT_LOGIN, type StartAtLoginGate } from './start-at-login';

/** What the daemon needs from this Mac: Full Disk Access, Start at login, whether the Run sandbox works, and its own tools. */
@Module({})
export class MachineModule {
  /** Tests pass fakes. */
  static forRoot(
    options: {
      diskAccess?: DiskAccessGate;
      startAtLogin?: StartAtLoginGate;
      runSandbox?: RunSandboxGate;
      localTools?: LocalToolsHost;
    } = {},
  ): DynamicModule {
    const localTools = options.localTools ?? new MacHost();
    return {
      module: MachineModule,
      controllers: [MachineController, LocalToolsController, LocalDatabasesController],
      providers: [
        { provide: DISK_ACCESS, useValue: options.diskAccess ?? new MacDiskAccess() },
        { provide: RUN_SANDBOX, useValue: options.runSandbox ?? new SeatbeltRunSandbox() },
        { provide: START_AT_LOGIN, useValue: options.startAtLogin ?? new MacStartAtLogin() },
        { provide: LOCAL_TOOLS_ENV, useValue: new LocalToolsScanner(localTools) },
        LocalToolsService,
        { provide: LOCAL_DATABASES_ENV, useValue: new LocalDatabasesScanner(localTools) },
        LocalDatabasesService,
      ],
    };
  }
}
