import { Body, Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import {
  type CleanedWorktrees,
  type StoppedWorktreeProcesses,
  stopWorktreeProcessesSchema,
  type WorktreeList,
} from '@ops-console/shared';
import { parseInput } from '../common/errors';
import { WorktreeCleanup } from './worktree-cleanup.service';

/** Storage & privacy's Worktrees: what Clean up now would remove, removing it, and stopping what holds one. */
@Controller('privacy/worktrees')
export class WorktreeCleanupController {
  constructor(@Inject(WorktreeCleanup) private readonly worktrees: WorktreeCleanup) {}

  @Get()
  async list(): Promise<{ data: WorktreeList }> {
    return { data: { worktrees: await this.worktrees.list() } };
  }

  @Post('clean')
  @HttpCode(200)
  async clean(): Promise<{ data: CleanedWorktrees }> {
    return { data: await this.worktrees.clean() };
  }

  @Post('stop-processes')
  @HttpCode(200)
  async stopProcesses(@Body() body: unknown): Promise<{ data: StoppedWorktreeProcesses }> {
    const { path } = parseInput(stopWorktreeProcessesSchema, body, 'body');
    return { data: { stopped: await this.worktrees.stopProcesses(path) } };
  }
}
