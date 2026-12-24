import { type DynamicModule, Module } from '@nestjs/common';
import { DraftsController } from './drafts.controller';
import { DraftsService } from './drafts.service';

/** Drafts: unsent messages, edits, answers and comments, shared by every window of the console. */
@Module({})
export class DraftsModule {
  static forRoot(): DynamicModule {
    return { module: DraftsModule, controllers: [DraftsController], providers: [DraftsService] };
  }
}
