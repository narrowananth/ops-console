import { type DynamicModule, Module } from '@nestjs/common';
import { ActionLogService } from '../action-log/action-log.service';
import { AdminController } from './admin.controller';
import { ADMIN_HOST, AdminAccessService, type AdminHost, machineAdminHost } from './admin-access';
import { DISK_ACCESS, type DiskAccessGate, MacDiskAccess } from './disk-access';
import { LOCAL_DATABASES_ENV, LocalDatabasesScanner, LocalDatabasesService } from './local-databases';
import { LocalDatabasesController } from './local-databases.controller';
import { LOCAL_TOOLS_ENV, type LocalToolsHost, LocalToolsScanner, LocalToolsService, MachineHost } from './local-tools';
import { LocalToolsController } from './local-tools.controller';
import { MachineController } from './machine.controller';
import { ServiceStartAtLogin, START_AT_LOGIN, type StartAtLoginGate } from './start-at-login';

/** What the daemon needs from this machine: Full Disk Access, Start at login, Administrator access and its own tools. */
@Module({})
export class MachineModule {
  /** Tests pass fakes. */
  static forRoot(
    options: {
      diskAccess?: DiskAccessGate;
      startAtLogin?: StartAtLoginGate;
      localTools?: LocalToolsHost;
      /** Where Administrator access runs; the daemon's own when left out. */
      admin?: Partial<AdminHost>;
    } = {},
  ): DynamicModule {
    const localTools = options.localTools ?? new MachineHost();
    return {
      module: MachineModule,
      // The Setup tools find local databases through it.
      global: true,
      controllers: [MachineController, AdminController, LocalToolsController, LocalDatabasesController],
      providers: [
        { provide: DISK_ACCESS, useValue: options.diskAccess ?? new MacDiskAccess() },
        { provide: START_AT_LOGIN, useValue: options.startAtLogin ?? new ServiceStartAtLogin() },
        { provide: LOCAL_TOOLS_ENV, useValue: new LocalToolsScanner(localTools) },
        LocalToolsService,
        ActionLogService,
        { provide: ADMIN_HOST, useValue: { ...machineAdminHost(), ...options.admin } },
        AdminAccessService,
        { provide: LOCAL_DATABASES_ENV, useValue: new LocalDatabasesScanner(localTools) },
        LocalDatabasesService,
      ],
      exports: [LocalDatabasesService],
    };
  }
}
