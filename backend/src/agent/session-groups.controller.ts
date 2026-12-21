import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put } from '@nestjs/common';
import {
  createSessionGroupSchema,
  joinGroupSchema,
  patchSessionGroupSchema,
  Scope,
  type Session,
  type SessionGroup,
} from '@ops-console/shared';
import { z } from 'zod';
import { parseInput } from '../common/errors';
import { RequiresScope } from '../remote/route-scope';
import { SessionGroups } from './session-groups';
import { SessionsService } from './sessions.service';

const idParams = z.object({ id: z.string().min(1) });

/** Session groups (docs/specs/session-groups.md): the groups, and each Session's place in one. */
@RequiresScope(Scope.Sessions)
@Controller()
export class SessionGroupsController {
  constructor(
    @Inject(SessionGroups) private readonly groups: SessionGroups,
    @Inject(SessionsService) private readonly sessions: SessionsService,
  ) {}

  @Get('session-groups')
  @RequiresScope(Scope.Read)
  list(): { data: SessionGroup[]; meta: { next_cursor: null; enabled: boolean } } {
    return { data: this.groups.list(), meta: { next_cursor: null, enabled: this.groups.enabled() } };
  }

  @Post('session-groups')
  create(@Body() body: unknown): { data: SessionGroup } {
    const input = parseInput(createSessionGroupSchema, body, 'body');
    return { data: this.groups.create(input.name, input.icon ?? null, input.session_ids) };
  }

  /** Edit group (name, icon), or move it among groups. */
  @Patch('session-groups/:id')
  update(@Param() params: unknown, @Body() body: unknown): { data: SessionGroup } {
    const { id } = parseInput(idParams, params, 'params');
    const input = parseInput(patchSessionGroupSchema, body, 'body');
    return {
      data: this.groups.update(id, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.icon !== undefined ? { icon: input.icon } : {}),
        ...(input.after_id !== undefined ? { afterId: input.after_id } : {}),
      }),
    };
  }

  /** Ungroup: the Sessions stay, the group goes. */
  @Delete('session-groups/:id')
  @HttpCode(204)
  ungroup(@Param() params: unknown): void {
    this.groups.ungroup(parseInput(idParams, params, 'params').id);
  }

  /** Add to group, Move to group, or a place within its group. */
  @Put('sessions/:id/group')
  join(@Param() params: unknown, @Body() body: unknown): { data: Session } {
    const { id } = parseInput(idParams, params, 'params');
    const input = parseInput(joinGroupSchema, body, 'body');
    this.groups.join(
      [id],
      'group_id' in input
        ? { groupId: input.group_id, ...(input.after_id !== undefined ? { afterId: input.after_id } : {}) }
        : { name: input.name, icon: input.icon ?? null },
    );
    return { data: this.sessions.view(this.sessions.get(id)) };
  }

  /** Remove from group. */
  @Delete('sessions/:id/group')
  leave(@Param() params: unknown): { data: Session } {
    const { id } = parseInput(idParams, params, 'params');
    this.groups.leave([id]);
    return { data: this.sessions.view(this.sessions.get(id)) };
  }
}
