import { type DynamicModule, Inject, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { ONEPASSWORD_ACCOUNT_SETTING, onePasswordAccountSchema } from '@ops-console/shared';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { SECRET_PARTS, type SecretParts } from './secret-parts';
import { SecretsController } from './secrets.controller';

/** Reads the 1Password account setting at start and on each change; a new account reads every secret afresh. */
@Injectable()
class OnePasswordAccount implements OnModuleInit {
  constructor(
    @Inject(SECRET_PARTS) private readonly parts: SecretParts,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({
      key: ONEPASSWORD_ACCOUNT_SETTING,
      schema: onePasswordAccountSchema,
      default: '',
      onChange: () => this.load(),
    });
  }

  onModuleInit(): void {
    this.load();
  }

  private load(): void {
    const account = this.settings.get(ONEPASSWORD_ACCOUNT_SETTING, onePasswordAccountSchema);
    if (account !== this.parts.account.current) this.parts.resolver.forget();
    this.parts.account.current = account;
  }
}

@Module({})
export class SecretsModule {
  static forRoot(parts: SecretParts): DynamicModule {
    return {
      module: SecretsModule,
      controllers: [SecretsController],
      providers: [{ provide: SECRET_PARTS, useValue: parts }, OnePasswordAccount],
    };
  }
}
