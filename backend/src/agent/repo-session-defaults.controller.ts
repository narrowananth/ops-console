import { Body, Controller, Get, Inject, Param, Put } from '@nestjs/common';
import { ErrorCode, type RepoSessionDefaults, repoSessionDefaultsSchema } from '@ops-console/shared';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { ApiError, parseInput } from '../common/errors';
import { nowIso, repoSessionDefaults, repos } from '../db/schema';
import { STORE, type Store } from '../db/store';
import { SettingsService } from '../settings/settings.service';

const idParams = z.object({ id: z.string().min(1) });

/** A Repo's own model and effort for new Sessions; both null inherit the Session defaults. */
@Controller('repos/:id/session-defaults')
export class RepoSessionDefaultsController {
  constructor(
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  @Get()
  read(@Param() params: unknown): { data: RepoSessionDefaults } {
    const repoId = this.repo(params);
    const row = this.store.db.select().from(repoSessionDefaults).where(eq(repoSessionDefaults.repoId, repoId)).get();
    return { data: { model: row?.model ?? null, effort: row?.effort ?? null } };
  }

  @Put()
  write(@Param() params: unknown, @Body() body: unknown): { data: RepoSessionDefaults } {
    const repoId = this.repo(params);
    const { model, effort } = parseInput(repoSessionDefaultsSchema, body, 'body');
    if (model !== null) this.settings.refuseRepoValue('session_defaults.model');
    if (effort !== null) this.settings.refuseRepoValue('session_defaults.effort');
    this.store.write((tx, emit) => {
      if (model === null && effort === null) {
        tx.delete(repoSessionDefaults).where(eq(repoSessionDefaults.repoId, repoId)).run();
      } else {
        tx.insert(repoSessionDefaults)
          .values({ repoId, model, effort })
          .onConflictDoUpdate({ target: repoSessionDefaults.repoId, set: { model, effort, updatedAt: nowIso } })
          .run();
      }
      emit('settings.updated', { keys: [`repo_session_defaults:${repoId}`] });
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
