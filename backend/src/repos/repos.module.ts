import { type DynamicModule, Module } from '@nestjs/common';
import { FOLDER_PICKER, type FolderPicker, SystemFolderPicker } from './folder-picker';
import { GIT, Git } from './git';
import { ProjectFileService } from './project-file.service';
import { ReposController } from './repos.controller';
import { ReposService } from './repos.service';

/** Settings › Repos: local git repositories the console runs Sessions in. */
@Module({})
export class ReposModule {
  static forRoot(config: { picker?: FolderPicker; git?: Git } = {}): DynamicModule {
    return {
      module: ReposModule,
      global: true,
      controllers: [ReposController],
      providers: [
        { provide: GIT, useValue: config.git ?? new Git() },
        { provide: FOLDER_PICKER, useValue: config.picker ?? new SystemFolderPicker() },
        ReposService,
        ProjectFileService,
      ],
      exports: [ReposService, ProjectFileService, GIT],
    };
  }
}
