import os from 'node:os';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { type AccessMode, type DelegatedTask, ErrorCode, SessionState } from '@ops-console/shared';
import type { EnvironmentAgentTools } from '../agent/environment-tools';
import { AgentRuntime } from '../agent/runtime';
import { SessionsService } from '../agent/sessions.service';
import { ApiError } from '../common/errors';
import { DelegatedTasks } from './delegated-tasks';
import { EnvironmentIdentity } from './environment-identity';
import { LinkedEnvironments } from './linked-environments';

/** Runs the Environment tools an agent calls here, and hands them to the runtime once the daemon is up. */
@Injectable()
export class AgentEnvironmentTools implements EnvironmentAgentTools, OnApplicationBootstrap {
  constructor(
    @Inject(AgentRuntime) private readonly runtime: AgentRuntime,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(EnvironmentIdentity) private readonly identity: EnvironmentIdentity,
    @Inject(LinkedEnvironments) private readonly links: LinkedEnvironments,
    @Inject(DelegatedTasks) private readonly tasks: DelegatedTasks,
  ) {}

  onApplicationBootstrap(): void {
    this.runtime.setEnvironmentTools(this);
  }

  async read(): Promise<unknown> {
    const environment = await this.identity.describe();
    const running = this.sessions.runRows().filter((row) => row.state === SessionState.Working).length;
    return {
      environment,
      load: {
        cpus: os.availableParallelism(),
        // Windows has no load average: Node gives zeros there.
        load_average: process.platform === 'win32' ? null : os.loadavg().map((one) => Math.round(one * 100) / 100),
        memory_total_mb: Math.round(os.totalmem() / 2 ** 20),
        memory_free_mb: Math.round(os.freemem() / 2 ** 20),
        running_sessions: running,
      },
      linked_environments: this.links.list().map((link) => ({
        id: link.id,
        label: link.label,
        kind: link.kind,
        state: link.state,
        error: link.error,
        platform: link.platform,
        machine_kind: link.machine_kind,
        capabilities: link.capabilities,
        scopes: link.scopes,
      })),
    };
  }

  rename(label: string | null): Promise<unknown> {
    return this.identity.rename(label);
  }

  delegate(sessionId: string, input: { environment: string; repo: string; task: string }, access: AccessMode) {
    return this.tasks.delegate(sessionId, input, access);
  }

  status(sessionId: string, waitMs: number, signal?: AbortSignal): Promise<DelegatedTask[]> {
    return this.tasks.status(sessionId, waitMs, signal);
  }

  reply(sessionId: string, taskId: string, text: string): Promise<DelegatedTask> {
    this.own(sessionId, taskId);
    return this.tasks.reply(taskId, text);
  }

  cancel(sessionId: string, taskId: string): Promise<DelegatedTask> {
    this.own(sessionId, taskId);
    return this.tasks.cancel(taskId);
  }

  forward: EnvironmentAgentTools['forward'] = (environment, tool, input, access) =>
    this.tasks.forwardTool(environment, tool, input, access);

  ask: EnvironmentAgentTools['ask'] = (sessionId, input) => this.tasks.ask(sessionId, input);

  awaitAnswer: EnvironmentAgentTools['awaitAnswer'] = (id, waitMs, signal) =>
    this.tasks.awaitAnswer(id, waitMs, signal);

  /** An agent follows only its own Session's Delegated tasks. */
  private own(sessionId: string, taskId: string): void {
    if (!this.tasks.list(sessionId).some((task) => task.id === taskId)) {
      throw new ApiError(404, ErrorCode.NotFound, 'This Session has no Delegated task of that id');
    }
  }
}
