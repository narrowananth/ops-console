import { type DynamicModule, Module } from '@nestjs/common';
import { OpenVsx } from './open-vsx';
import { ThemesController } from './themes.controller';
import { ThemesService } from './themes.service';

/** Published themes and the Environment theme, and the Open VSX theme search; `openVsx` is the registry's address. */
@Module({})
export class ThemesModule {
  static forRoot(parts: { openVsx?: string } = {}): DynamicModule {
    return {
      module: ThemesModule,
      controllers: [ThemesController],
      providers: [ThemesService, { provide: OpenVsx, useValue: new OpenVsx(parts.openVsx) }],
      exports: [ThemesService],
    };
  }
}
