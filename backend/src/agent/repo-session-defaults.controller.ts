import { Body, Controller, Get, Inject, Param, Put } from '@nestjs/common';
import { ErrorCode, type RepoSessionDefaults, repoSessionDefaultsSchema } from '@ops-console/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { repos } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { RepoSettingsService } from '../settings/repo-settings.service';
import { SettingsService } from '../settings/settings.service';

const idParams = z.object({ id: z.string().min(1) });
const MODEL = 'session_defaults.model';
const EFFORT = 'session_defaults.effort';

/** A Repo's own model and effort for new Sessions, two of its Repo overrides; null inherits the Session defaults. */
@Controller('repos/:id/session-defaults')
export class RepoSessionDefaultsController {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(RepoSettingsService) private readonly repoSettings: RepoSettingsService,
  ) {}

  @Get()
  read(@Param() params: unknown): { data: RepoSessionDefaults } {
    const repoId = this.repo(params);
    const own = Object.fromEntries(this.repoSettings.stored(repoId).map((one) => [one.setting_id, one.value]));
    return { data: repoSessionDefaultsSchema.parse({ model: own[MODEL] ?? null, effort: own[EFFORT] ?? null }) };
  }

  @Put()
  write(@Param() params: unknown, @Body() body: unknown): { data: RepoSessionDefaults } {
    const repoId = this.repo(params);
    const { model, effort } = parseInput(repoSessionDefaultsSchema, body, 'body');
    if (model !== null) this.settings.refuseRepoValue(MODEL);
    if (effort !== null) this.settings.refuseRepoValue(EFFORT);
    this.store.write((tx, emit) => {
      this.repoSettings.write(tx, repoId, { [MODEL]: model ?? undefined, [EFFORT]: effort ?? undefined });
      emit('settings.updated', { keys: [`repo_session_defaults:${repoId}`] });
      emit('repo_settings.updated', { repo_ids: [repoId], setting_ids: [MODEL, EFFORT] });
    });
    return { data: { model, effort } };
  }

  private repo(params: unknown): string {
    const { id } = parseInput(idParams, params, 'params');
    const found = this.store.db
      .select({ id: repos.id })
      .from(repos)
      .where(and(eq(repos.id, id), isNull(repos.removedAt)))
      .get();
    if (!found) throw new ApiError(404, ErrorCode.NotFound, 'no such repo');
    return found.id;
  }
}
