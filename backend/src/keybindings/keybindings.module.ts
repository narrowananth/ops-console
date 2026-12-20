import { type DynamicModule, Module } from '@nestjs/common';
import { KeybindingsController } from './keybindings.controller';
import { KeybindingsService } from './keybindings.service';

/** Keybindings: the commands' default keys and the operator's `keybindings.json` over them. */
@Module({})
export class KeybindingsModule {
  static forRoot(): DynamicModule {
    return { module: KeybindingsModule, controllers: [KeybindingsController], providers: [KeybindingsService] };
  }
}
