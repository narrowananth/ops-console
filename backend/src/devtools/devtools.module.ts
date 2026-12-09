import { type DynamicModule, Module } from '@nestjs/common';
import { DevtoolsSessionsService } from './devtools-sessions.service';

/** Dev tools: earlier `devtools` Sessions. */
@Module({})
export class DevtoolsModule {
  static forRoot(): DynamicModule {
    return {
      module: DevtoolsModule,
      global: true,
      providers: [DevtoolsSessionsService],
      exports: [DevtoolsSessionsService],
    };
  }
}
