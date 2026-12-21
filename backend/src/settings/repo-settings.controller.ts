import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Put, Query } from '@nestjs/common';
import { putRepoSettingSchema, type RepoSettingOverride, Scope, type Settings } from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { RepoSettingsService } from './repo-settings.service';

const repoParams = z.object({ id: z.string().min(1) });
const settingParams = repoParams.extend({ setting_id: z.string().min(1) });
const resetAllQuery = z.object({ repo_id: z.union([z.string(), z.array(z.string())]).optional() });

/** Repo overrides and the defaults the inheritance chain ends in (docs/specs/settings-scopes.md). */
@RequiresScope(Scope.Settings)
@Controller()
export class RepoSettingsController {
  constructor(@Inject(RepoSettingsService) private readonly repoSettings: RepoSettingsService) {}

  @Get('settings/defaults')
  defaults(): { data: Settings } {
    return { data: this.repoSettings.defaults() };
  }

  @Get('settings/repo-overrides')
  list(): { data: RepoSettingOverride[]; meta: { next_cursor: null } } {
    return { data: this.repoSettings.list(), meta: { next_cursor: null } };
  }

  /** Reset all: every Repo named by `repo_id`, or every Repo, inherits the setting again. */
  @Delete('settings/repo-overrides/:setting_id')
  @HttpCode(204)
  resetSetting(@Param('setting_id') settingId: string, @Query() query: unknown): void {
    const { repo_id } = parseInput(resetAllQuery, query, 'query');
    this.repoSettings.resetSetting(settingId, repo_id === undefined ? undefined : [repo_id].flat());
  }

  @Put('repos/:id/settings/:setting_id')
  set(@Param() params: unknown, @Body() body: unknown): { data: RepoSettingOverride } {
    const { id, setting_id } = parseInput(settingParams, params, 'params');
    return { data: this.repoSettings.set(id, setting_id, parseInput(putRepoSettingSchema, body, 'body').value) };
  }

  @Delete('repos/:id/settings/:setting_id')
  @HttpCode(204)
  reset(@Param() params: unknown): void {
    const { id, setting_id } = parseInput(settingParams, params, 'params');
    this.repoSettings.reset(id, setting_id);
  }

  @Delete('repos/:id/settings')
  @HttpCode(204)
  resetRepo(@Param() params: unknown): void {
    this.repoSettings.resetRepo(parseInput(repoParams, params, 'params').id);
  }
}
