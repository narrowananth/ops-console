import { type DynamicModule, Module } from '@nestjs/common';
import { PrivacyController } from './privacy.controller';
import { PrivacyService } from './privacy.service';

/** Privacy: what the console keeps on this machine, deleting Sessions with their files, and what it cleans up by itself. */
@Module({})
export class PrivacyModule {
  static forRoot(): DynamicModule {
    return { module: PrivacyModule, controllers: [PrivacyController], providers: [PrivacyService] };
  }
}
