import { Module } from '@nestjs/common';
import { DesktopAppController } from './desktop-app.controller';
import { DesktopAppReports } from './desktop-app.service';

@Module({ controllers: [DesktopAppController], providers: [DesktopAppReports] })
export class DesktopAppModule {}
