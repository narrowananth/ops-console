import { type DynamicModule, Module } from '@nestjs/common';
import { LOCAL_KEYCHAIN, type LocalKeychain } from './local-sources';
import { systemLocalKeychain } from './os-keychains';
import { PastedSecretsController, SetupToolsController } from './setup-tools.controller';
import { SetupToolsService } from './setup-tools.service';

/** The Setup tools of every Session's chat: Connections, Connectors, MCP Servers, local reads, masked secrets. */
@Module({})
export class SetupToolsModule {
  /** `localKeychain` is where the agent finds other apps' saved passwords; tests pass a fake. */
  static forRoot(options: { localKeychain?: LocalKeychain } = {}): DynamicModule {
    return {
      module: SetupToolsModule,
      controllers: [SetupToolsController, PastedSecretsController],
      providers: [
        SetupToolsService,
        { provide: LOCAL_KEYCHAIN, useValue: options.localKeychain ?? systemLocalKeychain() },
      ],
    };
  }
}
