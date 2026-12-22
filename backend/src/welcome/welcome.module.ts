import { type DynamicModule, Module } from '@nestjs/common';
import type { CliFolders } from './past-work';
import { WelcomeController } from './welcome.controller';
import { CLI_FOLDERS, defaultCliFolders, WelcomeService } from './welcome.service';

/** Welcome: first run, and the import of the agent CLIs' past work as Repos and Sessions. Needs the Agent and Repos modules. */
@Module({})
export class WelcomeModule {
  static forRoot(config: { folders?: CliFolders } = {}): DynamicModule {
    return {
      module: WelcomeModule,
      controllers: [WelcomeController],
      providers: [{ provide: CLI_FOLDERS, useValue: config.folders ?? defaultCliFolders() }, WelcomeService],
    };
  }
}
